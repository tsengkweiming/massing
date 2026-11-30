/**
 * Maximum buildable envelope: the site prism intersected with every rule's
 * allowed region (manifold-3d booleans), plus the per-group volume each rule
 * removes, floor-by-floor areas and the FAR / coverage checks.
 *
 * Frame: X east, Y north, Z up. sceneMesh() converts to the three.js scene
 * frame (x east, y up, z south).
 */

import Module, { type Manifold, type ManifoldToplevel } from 'manifold-3d';
import manifoldWasmUrl from 'manifold-3d/manifold.wasm?url';
import { type BoxSpec, GROUP_LABELS, type JpZoningInput, type LimitRule, type RuleGroup, type Vec2, effectiveFloorAreaRate } from './jp/rules';

let manifoldModule: Promise<ManifoldToplevel> | null = null;

export function getManifold(): Promise<ManifoldToplevel> {
  if (!manifoldModule) {
    // In the browser the Emscripten loader would fetch manifold.wasm relative to
    // the page (Vite then serves index.html); point it at the bundled asset.
    // Node (Vitest) keeps the default lookup next to manifold.js.
    const inBrowser = typeof window !== 'undefined' && typeof document !== 'undefined';
    manifoldModule = Module(inBrowser ? { locateFile: () => manifoldWasmUrl } : undefined).then((m) => {
      m.setup();
      return m;
    });
  }
  return manifoldModule;
}

export interface GroupRemoval {
  group: RuleGroup;
  label: string;
  laws: string[];
  /** Volume this group alone removes from the envelope (m^3). */
  removed: number;
  /** The removed part as triangles in the three.js frame (with `withRemovedMeshes`). */
  positions?: Float32Array;
}

export interface FloorArea {
  level: number;
  /** Envelope cross-section at the top of the floor (m^2). */
  envelopeArea: number;
  /** Usable plate after the coverage cap (m^2). */
  usable: number;
}

export interface EnvelopeResult {
  siteArea: number;
  volume: number;
  maxHeight: number;
  /** Vertices (x, y, z) per triangle in the three.js frame. */
  positions: Float32Array;
  /** Indexed mesh in (east, north, up), to rebuild the solid (design checks). */
  meshEN: { vertProperties: Float32Array; triVerts: Uint32Array };
  groups: GroupRemoval[];
  floors: FloorArea[];
  /** Coverage limit on any floor plate (m^2). */
  coverageArea: number;
  /** FAR limit on total floor area (m^2), after 法52条2項. */
  farArea: number;
  farRate: number;
  farRoadLimited: boolean;
  /** Floor area the envelope can hold with the coverage cap (m^2). */
  envelopeFloorArea: number;
  /** Which constraint governs total floor area. */
  governing: 'far' | 'envelope';
}

export interface EnvelopeOptions {
  /** Height of the bounding prism (m); must exceed any rule height that matters. */
  heightCap?: number;
  floorHeight?: number;
  /** 建蔽率の緩和 (percentage points), e.g. 角地 +10, 防火地域内耐火 +10 (法53条3項). */
  coverageBonus?: number;
  /** Also return each group's removed part as a mesh (for the decomposition view). */
  withRemovedMeshes?: boolean;
}

export function ringArea(ring: Vec2[]): number {
  let s = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) s += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  return s / 2;
}

/** Ensure counter-clockwise (positive area) orientation. */
export function ccw(ring: Vec2[]): Vec2[] {
  return ringArea(ring) < 0 ? [...ring].reverse() : ring;
}

function intersectAll(base: Manifold, solids: Manifold[]): Manifold {
  let m = base;
  for (const s of solids) m = m.intersect(s);
  return m;
}

/** Mesh (X, Y, Z) -> three.js frame (x, y, z) = (X, Z, -Y); a proper rotation, winding preserved. */
function sceneMesh(m: Manifold): Float32Array {
  const mesh = m.getMesh();
  const p = mesh.vertProperties;
  const np = mesh.numProp;
  const tri = mesh.triVerts;
  const out = new Float32Array(tri.length * 3);
  for (let t = 0; t < tri.length; t++) {
    const v = tri[t] * np;
    out[3 * t] = p[v];
    out[3 * t + 1] = p[v + 2];
    out[3 * t + 2] = -p[v + 1];
  }
  return out;
}

export async function computeEnvelope(input: JpZoningInput, rules: LimitRule[], opts: EnvelopeOptions = {}): Promise<EnvelopeResult> {
  const M = await getManifold();
  const ring = input.ring;
  if (ringArea(ring) <= 0) throw new Error('site ring must be counter-clockwise in (east, north)');
  const cap = opts.heightCap ?? 300;
  const floorHeight = opts.floorHeight ?? 3;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of ring) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  const margin = 5;
  const box: BoxSpec = { min: [minX - margin, minY - margin], max: [maxX + margin, maxY + margin], height: cap };

  const prism = M.Manifold.extrude(new M.CrossSection([ring.map(([x, y]) => [x, y] as [number, number])]), cap);
  const solids = rules.map((r) => r.build(M, box));
  const envelope = intersectAll(prism, solids);
  const volume = envelope.volume();
  const bb = envelope.boundingBox();
  const maxHeight = volume > 0 ? bb.max[2] : 0;

  // Per-group removal: envelope with that group switched off, minus the envelope.
  const groupIds = [...new Set(rules.map((r) => r.group))];
  const groups: GroupRemoval[] = groupIds.map((g) => {
    const others = solids.filter((_, k) => rules[k].group !== g);
    const withoutSolid = intersectAll(prism, others);
    const without = withoutSolid.volume();
    const removal: GroupRemoval = {
      group: g,
      label: GROUP_LABELS[g],
      laws: [...new Set(rules.filter((r) => r.group === g).map((r) => r.law))],
      removed: Math.max(0, without - volume),
    };
    if (opts.withRemovedMeshes && removal.removed > 1e-6) {
      const part = withoutSolid.subtract(envelope);
      removal.positions = sceneMesh(part);
      part.delete();
    }
    // intersectAll returns the prism itself when no other rule is left.
    if (withoutSolid !== prism) withoutSolid.delete();
    return removal;
  });
  groups.sort((a, b) => b.removed - a.removed);

  // Floors: cross-section at the top of each storey, capped by 建蔽率.
  const siteArea = ringArea(ring);
  const coverageArea = (siteArea * Math.min(100, input.buildingCoverageRate + (opts.coverageBonus ?? 0))) / 100;
  const floors: FloorArea[] = [];
  for (let level = 0; (level + 1) * floorHeight <= maxHeight + 1e-6 && level < 200; level++) {
    const area = envelope.slice((level + 1) * floorHeight - 1e-3).area();
    if (area <= 1e-6) break;
    floors.push({ level: level + 1, envelopeArea: area, usable: Math.min(area, coverageArea) });
  }
  const envelopeFloorArea = floors.reduce((s, f) => s + f.usable, 0);
  const far = effectiveFloorAreaRate(input);
  const farArea = (siteArea * far.rate) / 100;

  const positions = sceneMesh(envelope);
  const raw = envelope.getMesh();
  const meshEN = {
    vertProperties: new Float32Array(raw.vertProperties.length / raw.numProp * 3),
    triVerts: Uint32Array.from(raw.triVerts),
  };
  for (let v = 0; v < meshEN.vertProperties.length / 3; v++) {
    for (let c = 0; c < 3; c++) meshEN.vertProperties[3 * v + c] = raw.vertProperties[v * raw.numProp + c];
  }
  for (const s of solids) s.delete();
  if (envelope !== prism) envelope.delete();
  prism.delete();
  return {
    siteArea,
    volume,
    maxHeight,
    positions,
    meshEN,
    groups,
    floors,
    coverageArea,
    farArea,
    farRate: far.rate,
    farRoadLimited: far.roadLimited,
    envelopeFloorArea,
    governing: farArea <= envelopeFloorArea ? 'far' : 'envelope',
  };
}

/** Lowest rule height at plan point p (analytic, for probes and tests). */
export function limitAt(rules: LimitRule[], p: Vec2, cap = Infinity): number {
  let h = cap;
  for (const r of rules) h = Math.min(h, r.heightAt(p));
  return h;
}
