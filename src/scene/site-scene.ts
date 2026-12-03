/**
 * 3D site view: PLATEAU buildings around the selected site in the pack's
 * local frame (x east, y up, z south; see src/data/crs.ts).
 *
 * Renderer: three.js WebGPURenderer. It uses WebGPU when available and falls
 * back to WebGL2 on its own (CLAUDE.md: WebGPU first, WebGL2 fallback). Its
 * WebGPU backend accepts an external GPUDevice, so the LBM solver can later
 * share buffers with the renderer instead of reading them back.
 */

import {
  AmbientLight,
  BufferAttribute,
  BufferGeometry,
  Color,
  DirectionalLight,
  DoubleSide,
  GridHelper,
  HemisphereLight,
  LineBasicMaterial,
  Line,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Raycaster,
  Scene,
  Vector2,
  Vector3,
} from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { LoadedPack } from '@/data/plateau/pack-cache';
import { usageLabelEn } from '@/data/plateau/usage-en';
import type { PlaneGrid } from '@/sun/shadow-hours';
import type { WindDomain } from '@/wind/voxelize/domain';
import type { LonLat } from '@/map/geometry';
import { SOURCE_LOD2, buildBuildingGeometry, extrusionOf } from './building-geometry';
import { buildingsOnSite, ringToPackLocal } from './site-frame';

const BACKGROUND = 0xeef0f3;
const GROUND = 0xe2e5e9;
const ACCENT = 0xe8590c;
/** Picked building; blue so it stays visible against the orange on-site tint. */
const PICK = 0x2563eb;

export interface SiteSceneOptions {
  loaded: LoadedPack;
  /** Site ring in lon/lat; the camera frames it and on-site buildings are tinted. */
  siteRing: LonLat[];
  onClose?: () => void;
  /** Force the WebGL2 backend (for testing the fallback path). */
  forceWebGL?: boolean;
}

export interface PickedBuilding {
  index: number;
  gmlId: string;
  usage: string;
  heightLod1: number;
  measuredHeight: number;
  storeys: number;
  lod: 'LOD2' | 'LOD1';
  guessedHeight: boolean;
}

const FENCE_HEIGHT_M = 3;

/** Highest vertex y within `radius` (horizontal) of (cx, cz). */
function tallestNear(pos: Float32Array, cx: number, cz: number, radius: number): number {
  let top = 0;
  const r2 = radius * radius;
  for (let k = 0; k < pos.length; k += 3) {
    const dx = pos[k] - cx;
    const dz = pos[k + 2] - cz;
    if (dx * dx + dz * dz <= r2 && pos[k + 1] > top) top = pos[k + 1];
  }
  return top;
}

/** Vertical translucent band along the site boundary. */
function siteFence(ring: readonly [number, number][], height: number): Mesh {
  const pos: number[] = [];
  for (let k = 0; k < ring.length; k++) {
    const [x0, z0] = ring[k];
    const [x1, z1] = ring[(k + 1) % ring.length];
    pos.push(x0, 0, z0, x1, 0, z1, x1, height, z1, x0, 0, z0, x1, height, z1, x0, height, z0);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  // TSL warns every frame about meshes without normals, even for unlit materials.
  g.computeVertexNormals();
  const fence = new Mesh(g, new MeshBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.35, side: DoubleSide, depthWrite: false }));
  fence.renderOrder = 5;
  return fence;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

export class SiteScene {
  readonly root: HTMLElement;
  private readonly renderer: WebGPURenderer;
  readonly scene = new Scene();
  private readonly camera: PerspectiveCamera;
  private readonly controls: OrbitControls;
  private buildingsMesh: Mesh;
  private triangleBuilding: Uint32Array;
  private buildingTriangleStart: Uint32Array;
  private source: Uint8Array;
  private highlight: Mesh | null = null;
  private readonly compass: HTMLElement;
  private readonly info: HTMLElement;
  private readonly resizeObserver: ResizeObserver;
  readonly loaded: LoadedPack;
  readonly onSite: Set<number>;
  /** Site ring, centre and radius in the pack frame. */
  readonly siteLocal: [number, number][];
  readonly siteCenter: [number, number];
  readonly siteRadius: number;
  private readonly disposers: (() => void)[] = [];
  /** Latest envelope from the zoning panel, read by the shadow panel. */
  envelope: {
    positions: Float32Array;
    meshEN: { vertProperties: Float32Array; triVerts: Uint32Array };
    zoneCode: number;
    maxHeight: number;
    storeys: number;
    farArea: number;
    coverageArea: number;
    siteArea: number;
  } | null = null;
  /** Envelope mesh drawn by the zoning tab (so the design tab can ghost it). */
  envelopeMesh: Mesh | null = null;
  /** Latest design massing from the design tab (scene-frame triangles). */
  massing: { positions: Float32Array } | null = null;
  /**
   * Latest results of the other tabs, read by the export tab. Scene-frame
   * geometry; grids in the frames their modules define.
   */
  results: {
    envelopeParts?: { label: string; positions: Float32Array }[];
    roads?: { a: [number, number]; b: [number, number]; width: number }[];
    shadow?: { grid: PlaneGrid; hours: Float32Array; over: Uint8Array; band: Uint8Array };
    wind?: { domain: WindDomain; ratio: Float32Array; u10: number; averaged: boolean; directionDeg: number };
  } = {};
  private disposed = false;
  private pointerDown: { x: number; y: number } | null = null;

  private constructor(container: HTMLElement, opts: SiteSceneOptions, renderer: WebGPURenderer) {
    this.loaded = opts.loaded;
    const { pack } = opts.loaded;
    this.renderer = renderer;

    this.root = el('div', 'absolute inset-0 z-20 bg-[#eef0f3]');
    container.append(this.root);
    this.root.append(renderer.domElement);
    renderer.domElement.className = 'block h-full w-full';

    // Overlay UI
    const top = el('div', 'absolute left-3 top-3 flex items-center gap-2');
    const back = el('button', 'rounded bg-neutral-900/85 px-3 py-1.5 text-sm text-neutral-100 hover:bg-neutral-800', '← Back to map');
    back.type = 'button';
    back.addEventListener('click', () => opts.onClose?.());
    const backendLabel = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'WebGPU' : 'WebGL2';
    const badge = el('span', 'rounded bg-neutral-900/70 px-2 py-1 font-mono text-[11px] text-neutral-300');
    top.append(back, badge);
    this.compass = el('div', 'absolute right-3 top-3 flex h-12 w-12 items-center justify-center rounded-full bg-neutral-900/80 text-xs font-semibold text-white');
    this.compass.title = 'North';
    this.compass.innerHTML =
      '<svg viewBox="0 0 24 24" class="h-8 w-8"><path d="M12 2 L16 14 L12 11.5 L8 14 Z" fill="#e8590c"/><path d="M12 22 L8 14 L12 16.5 L16 14 Z" fill="#9ca3af"/></svg>';
    const n = el('span', 'absolute -top-0.5 text-[10px] text-white', 'N');
    this.compass.append(n);
    this.info = el('div', 'absolute bottom-3 left-3 max-w-xs rounded bg-neutral-900/85 p-3 text-xs text-neutral-200');
    this.root.append(top, this.compass, this.info);

    // Scene
    this.scene.background = new Color(BACKGROUND);
    this.scene.add(new HemisphereLight(0xffffff, 0x8a8f96, 1.6));
    this.scene.add(new AmbientLight(0xffffff, 0.35));
    const sun = new DirectionalLight(0xffffff, 1.6);
    // Placeholder light from the south-west, high; the sun chapter replaces it with real positions.
    sun.position.set(-300, 600, 400);
    this.scene.add(sun);

    this.onSite = buildingsOnSite(pack, opts.siteRing);
    const built = buildBuildingGeometry(pack, { onSite: this.onSite });
    this.triangleBuilding = built.triangleBuilding;
    this.buildingTriangleStart = built.buildingTriangleStart;
    this.source = built.source;
    this.buildingsMesh = new Mesh(
      built.geometry,
      new MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0 }),
    );
    this.scene.add(this.buildingsMesh);

    // Ground and grid sized to the pack.
    const box = built.geometry.boundingBox!;
    const extent = Math.max(box.max.x - box.min.x, box.max.z - box.min.z, 200) * 1.6;
    const ground = new Mesh(new PlaneGeometry(extent, extent), new MeshStandardMaterial({ color: GROUND, roughness: 1 }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.set((box.min.x + box.max.x) / 2, -0.05, (box.min.z + box.max.z) / 2);
    this.scene.add(ground);
    const cells = Math.round(extent / 50);
    const grid = new GridHelper(cells * 50, cells, 0xb9bfc7, 0xd3d7dc);
    grid.position.set(ground.position.x, 0.02, ground.position.z);
    this.scene.add(grid);

    // Site boundary: a closed Line (WebGPU has no line-loop primitive, so three's
    // WebGPURenderer does not draw LineLoop) plus a low translucent fence that
    // stays readable between buildings where a 1 px line would not.
    const siteLocal = ringToPackLocal(pack, opts.siteRing);
    const closed = [...siteLocal, siteLocal[0]];
    const outline = new BufferGeometry();
    outline.setAttribute('position', new BufferAttribute(new Float32Array(closed.flatMap(([x, z]) => [x, 0.3, z])), 3));
    const outlineLine = new Line(outline, new LineBasicMaterial({ color: ACCENT, depthTest: false, transparent: true, opacity: 0.9 }));
    outlineLine.renderOrder = 10;
    this.scene.add(outlineLine);
    this.scene.add(siteFence(siteLocal, FENCE_HEIGHT_M));
    let cx = 0;
    let cz = 0;
    let r = 0;
    for (const [x, z] of siteLocal) {
      cx += x / siteLocal.length;
      cz += z / siteLocal.length;
    }
    for (const [x, z] of siteLocal) r = Math.max(r, Math.hypot(x - cx, z - cz));
    this.siteLocal = siteLocal;
    this.siteCenter = [cx, cz];
    this.siteRadius = r;
    r = Math.max(r, 60);

    // Camera south of the site looking north, so north is up the screen at start.
    const aspect = Math.max(container.clientWidth, 1) / Math.max(container.clientHeight, 1);
    this.camera = new PerspectiveCamera(45, aspect, 1, 20_000);
    // Start south of the site (north up the screen). Among low-rise blocks a 40°
    // view reads best; when towers taller than the site radius stand nearby
    // (渋谷 has 200 m+), any shallow view is blocked, so look down at 65°.
    // Distance fits the site at a 45° vertical FOV and clears the tallest roof.
    const tallest = tallestNear(built.geometry.getAttribute('position').array as Float32Array, cx, cz, r * 3);
    const elevation = ((tallest > r ? 65 : 40) * Math.PI) / 180;
    const azimuth = 0.15; // slightly east of due south
    const distance = Math.max(r * 3.2, (tallest * 1.3) / Math.sin(elevation));
    this.camera.position.set(
      cx + distance * Math.cos(elevation) * Math.sin(azimuth),
      distance * Math.sin(elevation),
      cz + distance * Math.cos(elevation) * Math.cos(azimuth),
    );
    this.controls = new OrbitControls(this.camera, renderer.domElement);
    this.controls.target.set(cx, 0, cz);
    this.controls.enableDamping = true;
    this.controls.maxPolarAngle = Math.PI * 0.49; // stay above ground
    this.controls.minDistance = 20;
    this.controls.maxDistance = extent * 1.5;
    this.controls.update();

    badge.textContent = `${backendLabel} | ${built.stats.triangles.toLocaleString('en-US')} triangles`;
    this.renderInfo(null, built.stats);

    renderer.domElement.addEventListener('pointerdown', this.onPointerDown);
    renderer.domElement.addEventListener('pointerup', this.onPointerUp);
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.root);
    this.resize();
    renderer.setAnimationLoop(this.frame);
  }

  /** Create the renderer (async init picks WebGPU or WebGL2) and the scene. */
  static async create(container: HTMLElement, opts: SiteSceneOptions): Promise<SiteScene> {
    const renderer = new WebGPURenderer({ antialias: true, forceWebGL: opts.forceWebGL ?? false });
    await renderer.init();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    return new SiteScene(container, opts, renderer);
  }

  get backend(): 'WebGPU' | 'WebGL2' {
    return (this.renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'WebGPU' : 'WebGL2';
  }

  get onSiteCount(): number {
    return this.onSite.size;
  }

  private resize(): void {
    const w = Math.max(this.root.clientWidth, 1);
    const h = Math.max(this.root.clientHeight, 1);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  private frame = (): void => {
    if (this.disposed) return;
    this.controls.update();
    // OrbitControls azimuth is 0 with the camera south of the target (north up the screen).
    this.compass.style.transform = `rotate(${this.controls.getAzimuthalAngle()}rad)`;
    this.renderer.render(this.scene, this.camera);
  };

  private onPointerDown = (e: PointerEvent): void => {
    this.pointerDown = { x: e.clientX, y: e.clientY };
  };

  /** A click (not a drag) picks the building under the cursor. */
  private onPointerUp = (e: PointerEvent): void => {
    const down = this.pointerDown;
    this.pointerDown = null;
    if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    const picked = this.pickAt(ndc);
    this.select(picked?.index ?? null);
  };

  /** Raycast at normalised device coordinates. */
  pickAt(ndc: Vector2): PickedBuilding | null {
    const ray = new Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const hit = ray.intersectObject(this.buildingsMesh, false)[0];
    if (!hit || hit.faceIndex == null) return null;
    return this.describe(this.triangleBuilding[hit.faceIndex]);
  }

  describe(i: number): PickedBuilding {
    const { pack } = this.loaded;
    const code = pack.usage[i];
    return {
      index: i,
      gmlId: pack.id(i),
      usage: usageLabelEn(code),
      heightLod1: pack.heightLod1[i],
      measuredHeight: pack.measuredHeight[i],
      storeys: pack.storeysAbove[i],
      lod: this.source[i] === SOURCE_LOD2 ? 'LOD2' : 'LOD1',
      guessedHeight: extrusionOf(pack, i).guessed && this.source[i] !== SOURCE_LOD2,
    };
  }

  /** Highlight building i (or clear with null) and show its attributes. */
  select(i: number | null): void {
    if (this.highlight) {
      this.scene.remove(this.highlight);
      this.highlight.geometry.dispose();
      this.highlight = null;
    }
    if (i === null) {
      this.renderInfo(null);
      return;
    }
    const t0 = this.buildingTriangleStart[i];
    const t1 = this.buildingTriangleStart[i + 1];
    const src = this.buildingsMesh.geometry.getAttribute('position').array as Float32Array;
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(src.slice(9 * t0, 9 * t1), 3));
    const nrm = this.buildingsMesh.geometry.getAttribute('normal').array as Float32Array;
    g.setAttribute('normal', new BufferAttribute(nrm.slice(9 * t0, 9 * t1), 3));
    this.highlight = new Mesh(
      g,
      new MeshBasicMaterial({
        color: PICK,
        transparent: true,
        opacity: 0.7,
        side: DoubleSide,
        depthTest: true,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      }),
    );
    this.scene.add(this.highlight);
    this.renderInfo(this.describe(i));
  }

  private renderInfo(b: PickedBuilding | null, stats?: { lod1: number; lod2: number; guessedHeight: number }): void {
    this.info.replaceChildren();
    const { entry, meta } = this.loaded;
    if (!b) {
      this.info.append(el('p', 'font-semibold text-neutral-100', meta.name ?? entry.name));
      if (stats) {
        this.info.append(
          el('p', '', `LOD2 ${stats.lod2.toLocaleString('en-US')} buildings, LOD1 ${stats.lod1.toLocaleString('en-US')} buildings${stats.guessedHeight ? ` (${stats.guessedHeight} with estimated height, yellow)` : ''}`),
        );
      }
      this.info.append(el('p', '', `${this.onSite.size} existing buildings on site (orange). Click a building to see its attributes.`));
      this.info.append(el('p', 'mt-1 text-neutral-500', meta.license ?? 'Source: MLIT Project PLATEAU'));
      const note = entry.layers.buildings?.note;
      if (note) this.info.append(el('p', 'text-neutral-500', note));
      return;
    }
    const fmt = (h: number) => (Number.isFinite(h) ? `${h.toFixed(1)} m` : 'Unknown');
    const dl = el('dl', 'grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5');
    const row = (k: string, v: string) => dl.append(el('dt', 'text-neutral-500', k), el('dd', '', v));
    row('Usage', b.usage);
    row('Geometry', b.lod);
    row('LOD1 height', fmt(b.heightLod1));
    row('Measured height', fmt(b.measuredHeight));
    row('Storeys above ground', b.storeys >= 0 ? String(b.storeys) : 'Unknown');
    row('gml:id', b.gmlId);
    this.info.append(dl);
    if (b.guessedHeight) this.info.append(el('p', 'mt-1 text-amber-300', 'Estimated height (no height in the data)'));
    if (this.onSite.has(b.index)) this.info.append(el('p', 'mt-1 text-orange-300', 'Within the site'));
  }

  /** Show or hide the existing buildings on the site (to see a massing in their place). */
  setOnSiteVisible(visible: boolean): void {
    const built = buildBuildingGeometry(this.loaded.pack, { onSite: this.onSite, ...(visible ? {} : { exclude: this.onSite }) });
    this.select(null);
    this.buildingsMesh.geometry.dispose();
    this.buildingsMesh.geometry = built.geometry;
    this.triangleBuilding = built.triangleBuilding;
    this.buildingTriangleStart = built.buildingTriangleStart;
    this.source = built.source;
  }

  /** Triangles (scene frame) of the given buildings only. */
  trianglesOf(indices: ReadonlySet<number>): Float32Array {
    const { pack } = this.loaded;
    const exclude = new Set<number>();
    for (let i = 0; i < pack.count; i++) if (!indices.has(i)) exclude.add(i);
    const g = buildBuildingGeometry(pack, { exclude });
    const pos = g.geometry.getAttribute('position').array as Float32Array;
    g.geometry.dispose();
    return pos;
  }

  /** World position of the orbit target, for tests and debugging. */
  get target(): Vector3 {
    return this.controls.target.clone();
  }

  /** Run `fn` when the scene is disposed (panels, simulations). */
  onDispose(fn: () => void): void {
    this.disposers.push(fn);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const fn of this.disposers.splice(0)) fn();
    this.renderer.setAnimationLoop(null);
    this.resizeObserver.disconnect();
    this.renderer.domElement.removeEventListener('pointerdown', this.onPointerDown);
    this.renderer.domElement.removeEventListener('pointerup', this.onPointerUp);
    this.controls.dispose();
    this.scene.traverse((o) => {
      const m = o as Mesh;
      m.geometry?.dispose();
      const mat = m.material as { dispose?: () => void } | undefined;
      mat?.dispose?.();
    });
    this.renderer.dispose();
    this.root.remove();
  }
}
