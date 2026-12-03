/**
 * Merge a building pack into one BufferGeometry for display.
 *
 * - Buildings with LOD2 use their triangles as-is (already in the local frame).
 * - Others are extruded from the footprint: walls per ring edge plus a roof
 *   cap triangulated with holes. No bottom cap (the ground hides it); the
 *   closed solids needed for voxelization are built separately in wind/.
 * - Every triangle gets a flat normal facing outward and a vertex colour by
 *   surface type. `triangleBuilding` maps triangle index -> building index so
 *   a raycast hit (faceIndex) identifies the building.
 *
 * CLAUDE.md: surrounding buildings are merged into few draw calls.
 */

import { BufferAttribute, BufferGeometry, ShapeUtils, Vector2 } from 'three';
import { type BuildingPack, SURF_GROUND, SURF_ROOF, SURF_WALL, buildingRings } from '@/data/plateau/pack';

/** Height used when a building has neither an LOD1 extrusion nor a measured height. */
export const FALLBACK_HEIGHT_M = 3;

export type RGB = [number, number, number];

export interface BuildingPalette {
  roof: RGB;
  wall: RGB;
  ground: RGB;
  /** Buildings whose height had to be guessed. */
  unknownHeight: RGB;
  /** Buildings inside the selected site. */
  onSite: RGB;
}

export const DEFAULT_PALETTE: BuildingPalette = {
  roof: [0.86, 0.87, 0.89],
  wall: [0.7, 0.72, 0.76],
  ground: [0.55, 0.57, 0.6],
  unknownHeight: [0.85, 0.64, 0.25],
  onSite: [0.91, 0.35, 0.05],
};

export interface BuildingGeometryOptions {
  palette?: BuildingPalette;
  /** Building indices to tint as "on site". */
  onSite?: ReadonlySet<number>;
  /** Use LOD2 triangles when available (default true). */
  preferLod2?: boolean;
  /** Building indices to leave out entirely (e.g. hidden to show a massing). */
  exclude?: ReadonlySet<number>;
}

export interface BuildingGeometryResult {
  geometry: BufferGeometry;
  /** Building index for each triangle. */
  triangleBuilding: Uint32Array;
  /** First triangle of each building, length count + 1. */
  buildingTriangleStart: Uint32Array;
  /** How each building was built. */
  source: Uint8Array;
  stats: { triangles: number; lod2: number; lod1: number; guessedHeight: number; skipped: number };
}

export const SOURCE_SKIPPED = 0;
export const SOURCE_LOD1 = 1;
export const SOURCE_LOD2 = 2;

/** Growable float buffer: avoids sizing everything twice. */
class FloatBuf {
  data: Float32Array;
  length = 0;
  constructor(initial = 1024) {
    this.data = new Float32Array(initial);
  }
  push3(a: number, b: number, c: number): void {
    if (this.length + 3 > this.data.length) {
      const next = new Float32Array(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
    this.data[this.length++] = a;
    this.data[this.length++] = b;
    this.data[this.length++] = c;
  }
  view(): Float32Array {
    return this.data.slice(0, this.length);
  }
}

interface Emit {
  pos: FloatBuf;
  nrm: FloatBuf;
  col: FloatBuf;
}

/**
 * Emit one triangle with a flat normal. If `facing` is given, the winding is
 * flipped when needed so the normal points along it (front face = outward).
 */
function triangle(
  e: Emit,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  color: RGB,
  facing?: [number, number, number],
): boolean {
  const ux = bx - ax, uy = by - ay, uz = bz - az;
  const vx = cx - ax, vy = cy - ay, vz = cz - az;
  let nx = uy * vz - uz * vy;
  let ny = uz * vx - ux * vz;
  let nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-9) return false; // degenerate
  nx /= len;
  ny /= len;
  nz /= len;
  if (facing && nx * facing[0] + ny * facing[1] + nz * facing[2] < 0) {
    // Swap b and c.
    [bx, cx] = [cx, bx];
    [by, cy] = [cy, by];
    [bz, cz] = [cz, bz];
    nx = -nx;
    ny = -ny;
    nz = -nz;
  }
  e.pos.push3(ax, ay, az);
  e.pos.push3(bx, by, bz);
  e.pos.push3(cx, cy, cz);
  for (let k = 0; k < 3; k++) {
    e.nrm.push3(nx, ny, nz);
    e.col.push3(color[0], color[1], color[2]);
  }
  return true;
}

function tint(c: RGB, t: RGB, amount: number): RGB {
  return [c[0] + (t[0] - c[0]) * amount, c[1] + (t[1] - c[1]) * amount, c[2] + (t[2] - c[2]) * amount];
}

/** Base elevation and height of building i for LOD1 extrusion. */
export function extrusionOf(pack: BuildingPack, i: number): { base: number; height: number; guessed: boolean } {
  const base = Number.isFinite(pack.base[i]) ? pack.base[i] : 0;
  let height = pack.heightLod1[i];
  let guessed = false;
  if (!(height > 0)) height = pack.measuredHeight[i];
  if (!(height > 0)) {
    height = FALLBACK_HEIGHT_M;
    guessed = true;
  }
  if (pack.heightSource[i] === 2) guessed = true;
  return { base, height, guessed };
}

function emitLod1(e: Emit, pack: BuildingPack, i: number, colors: { roof: RGB; wall: RGB }): number {
  const rings = buildingRings(pack, i);
  const { base, height } = extrusionOf(pack, i);
  const top = base + height;
  let count = 0;

  // Walls. Exterior rings are CCW in (east, north) and holes CW, so the
  // right-hand normal of each edge points away from the building material.
  // In local (x, z) with north = -z that normal is (-dz, 0, dx).
  for (const ring of rings) {
    const xz = ring.xz;
    const n = xz.length / 2;
    for (let k = 0; k < n; k++) {
      const x0 = xz[2 * k], z0 = xz[2 * k + 1];
      const k1 = (k + 1) % n;
      const x1 = xz[2 * k1], z1 = xz[2 * k1 + 1];
      const out: [number, number, number] = [-(z1 - z0), 0, x1 - x0];
      if (triangle(e, x0, base, z0, x1, base, z1, x1, top, z1, colors.wall, out)) count++;
      if (triangle(e, x0, base, z0, x1, top, z1, x0, top, z0, colors.wall, out)) count++;
    }
  }

  // Roof caps: each exterior ring with the holes that follow it.
  let k = 0;
  while (k < rings.length) {
    const outer = rings[k];
    const holes: Float32Array[] = [];
    k++;
    while (k < rings.length && rings[k].hole) holes.push(rings[k++].xz);
    if (outer.hole) continue; // stray hole without an exterior
    const toV2 = (xz: Float32Array) => {
      const pts: Vector2[] = [];
      for (let j = 0; j < xz.length; j += 2) pts.push(new Vector2(xz[j], xz[j + 1]));
      return pts;
    };
    const contour = toV2(outer.xz);
    const holePts = holes.map(toV2);
    const all = [...contour, ...holePts.flat()];
    for (const [a, b, c] of ShapeUtils.triangulateShape(contour, holePts)) {
      const pa = all[a], pb = all[b], pc = all[c];
      if (triangle(e, pa.x, top, pa.y, pb.x, top, pb.y, pc.x, top, pc.y, colors.roof, [0, 1, 0])) count++;
    }
  }
  return count;
}

function emitLod2(e: Emit, pack: BuildingPack, i: number, colors: { roof: RGB; wall: RGB; ground: RGB }): number {
  const t0 = pack.trng[i];
  const t1 = pack.trng[i + 1];
  const p = pack.tpos;
  let count = 0;
  for (let t = t0; t < t1; t++) {
    const o = 9 * t;
    const s = pack.tsrf[t];
    const color = s === SURF_ROOF ? colors.roof : s === SURF_GROUND ? colors.ground : s === SURF_WALL ? colors.wall : colors.wall;
    // The converter already oriented LOD2 triangles outward (CityGML convention).
    if (triangle(e, p[o], p[o + 1], p[o + 2], p[o + 3], p[o + 4], p[o + 5], p[o + 6], p[o + 7], p[o + 8], color)) count++;
  }
  return count;
}

export function buildBuildingGeometry(pack: BuildingPack, opts: BuildingGeometryOptions = {}): BuildingGeometryResult {
  const palette = opts.palette ?? DEFAULT_PALETTE;
  const preferLod2 = opts.preferLod2 ?? true;
  const e: Emit = { pos: new FloatBuf(), nrm: new FloatBuf(), col: new FloatBuf() };
  const buildingTriangleStart = new Uint32Array(pack.count + 1);
  const source = new Uint8Array(pack.count);
  const stats = { triangles: 0, lod2: 0, lod1: 0, guessedHeight: 0, skipped: 0 };

  for (let i = 0; i < pack.count; i++) {
    buildingTriangleStart[i] = stats.triangles;
    if (opts.exclude?.has(i)) {
      source[i] = SOURCE_SKIPPED;
      continue;
    }
    const onSite = opts.onSite?.has(i) ?? false;
    const hasLod2 = pack.trng[i + 1] > pack.trng[i];
    let n = 0;
    if (preferLod2 && hasLod2) {
      const amt = onSite ? 0.75 : 0;
      n = emitLod2(e, pack, i, {
        roof: tint(palette.roof, palette.onSite, amt),
        wall: tint(palette.wall, palette.onSite, amt),
        ground: palette.ground,
      });
      if (n > 0) {
        source[i] = SOURCE_LOD2;
        stats.lod2++;
      }
    }
    if (n === 0) {
      const { guessed } = extrusionOf(pack, i);
      const baseRoof = guessed ? palette.unknownHeight : palette.roof;
      const baseWall = guessed ? tint(palette.unknownHeight, [0, 0, 0], 0.15) : palette.wall;
      const amt = onSite ? 0.75 : 0;
      n = emitLod1(e, pack, i, { roof: tint(baseRoof, palette.onSite, amt), wall: tint(baseWall, palette.onSite, amt) });
      if (n > 0) {
        source[i] = SOURCE_LOD1;
        stats.lod1++;
        if (guessed) stats.guessedHeight++;
      } else {
        source[i] = SOURCE_SKIPPED;
        stats.skipped++;
      }
    }
    stats.triangles += n;
  }
  buildingTriangleStart[pack.count] = stats.triangles;

  const triangleBuilding = new Uint32Array(stats.triangles);
  for (let i = 0; i < pack.count; i++) {
    triangleBuilding.fill(i, buildingTriangleStart[i], buildingTriangleStart[i + 1]);
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(e.pos.view(), 3));
  geometry.setAttribute('normal', new BufferAttribute(e.nrm.view(), 3));
  geometry.setAttribute('color', new BufferAttribute(e.col.view(), 3));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return { geometry, triangleBuilding, buildingTriangleStart, source, stats };
}
