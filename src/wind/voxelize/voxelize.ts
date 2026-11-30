/**
 * Buildings -> lattice occupancy (CPU).
 *
 * Column approach: for each lattice column (i, k) find the roof height of the
 * building above it, then mark cells whose centres lie below the roof as
 * solid. LOD1 buildings use point-in-footprint and their extrusion height;
 * LOD2 buildings cast a vertical ray against their own triangles and take the
 * highest hit. This is 2.5D: overhangs and passages under buildings are
 * filled, which is acceptable at 2 m cells.
 *
 * Terrain is flattened: each building stands on y = 0 with its height above
 * its own ground (todo.md: terrain as the bottom boundary comes later).
 *
 * The site's own buildings can be excluded so a design massing can replace
 * them (design feedback loop, todo.md §7).
 */

import type { BuildingPack } from '@/data/plateau/pack';
import { buildingRings } from '@/data/plateau/pack';
import { extrusionOf } from '@/scene/building-geometry';
import { type WindDomain, columnCenter, modelledBuildings, sceneToLattice } from './domain';

export interface VoxelGrid {
  nx: number;
  ny: number;
  nz: number;
  /** 1 = solid, index x + nx * (y + ny * z). */
  solid: Uint8Array;
  /** Roof height above ground per column (m), index i + nx * k. */
  height: Float32Array;
  stats: { buildings: number; lostTooLow: number; solidCells: number; lod2Buildings: number };
}

export interface VoxelizeOptions {
  /** Building indices to leave out (e.g. the existing buildings on the site). */
  exclude?: ReadonlySet<number>;
  /**
   * Extra closed solids as triangles in the scene frame (x east, y up, z south),
   * e.g. a design massing standing on y = 0. Voxelized like LOD2 buildings.
   */
  extraTriangles?: Float32Array;
}

function insideRings(rings: { xz: Float32Array; hole: boolean }[], x: number, z: number): boolean {
  let inside = false;
  for (const ring of rings) {
    const p = ring.xz;
    const n = p.length / 2;
    for (let a = 0, b = n - 1; a < n; b = a++) {
      const xa = p[2 * a], za = p[2 * a + 1];
      const xb = p[2 * b], zb = p[2 * b + 1];
      if (za > z !== zb > z && x < ((xb - xa) * (z - za)) / (zb - za) + xa) inside = !inside;
    }
  }
  return inside; // even-odd over exterior and holes
}

/** Highest intersection of the vertical line through (x, z) with triangles [t0, t1). */
function rayTop(tpos: Float32Array, t0: number, t1: number, x: number, z: number): number {
  let top = -Infinity;
  for (let t = t0; t < t1; t++) {
    const o = 9 * t;
    const ax = tpos[o], ay = tpos[o + 1], az = tpos[o + 2];
    const bx = tpos[o + 3], by = tpos[o + 4], bz = tpos[o + 5];
    const cx = tpos[o + 6], cy = tpos[o + 7], cz = tpos[o + 8];
    // Barycentric test in the (x, z) plane.
    const d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
    if (Math.abs(d) < 1e-12) continue; // vertical triangle
    const l1 = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / d;
    const l2 = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / d;
    const l3 = 1 - l1 - l2;
    if (l1 < 0 || l2 < 0 || l3 < 0) continue;
    const y = l1 * ay + l2 * by + l3 * cy;
    if (y > top) top = y;
  }
  return top;
}

export function voxelizeBuildings(pack: BuildingPack, domain: WindDomain, center: [number, number], opts: VoxelizeOptions = {}): VoxelGrid {
  const { nx, ny, nz, dx } = domain;
  const height = new Float32Array(nx * nz);
  const ids = modelledBuildings(pack, center, domain.includeRadius).filter((i) => !opts.exclude?.has(i));
  let lostTooLow = 0;
  let lod2Buildings = 0;

  for (const b of ids) {
    const rings = buildingRings(pack, b);
    // Lattice-space bounding box of the footprint.
    let i0 = Infinity, i1 = -Infinity, k0 = Infinity, k1 = -Infinity;
    for (const r of rings) {
      for (let q = 0; q < r.xz.length; q += 2) {
        const [li, lk] = sceneToLattice(domain, r.xz[q], r.xz[q + 1]);
        i0 = Math.min(i0, li); i1 = Math.max(i1, li);
        k0 = Math.min(k0, lk); k1 = Math.max(k1, lk);
      }
    }
    const ia = Math.max(0, Math.floor(i0 - 1)), ib = Math.min(nx - 1, Math.ceil(i1 + 1));
    const ka = Math.max(0, Math.floor(k0 - 1)), kb = Math.min(nz - 1, Math.ceil(k1 + 1));
    const t0 = pack.trng[b];
    const t1 = pack.trng[b + 1];
    const { base, height: h1 } = extrusionOf(pack, b);
    const lod2 = t1 > t0;
    if (lod2) lod2Buildings++;
    let covered = false;
    for (let k = ka; k <= kb; k++) {
      for (let i = ia; i <= ib; i++) {
        const [x, z] = columnCenter(domain, i, k);
        let h: number;
        if (lod2) {
          const top = rayTop(pack.tpos, t0, t1, x, z);
          if (!Number.isFinite(top)) continue;
          h = top - base;
        } else {
          if (!insideRings(rings, x, z)) continue;
          h = h1;
        }
        const c = i + nx * k;
        if (h > height[c]) height[c] = h;
        if (h >= dx / 2) covered = true;
      }
    }
    if (!covered) lostTooLow++;
  }

  if (opts.extraTriangles && opts.extraTriangles.length >= 9) {
    const tris = opts.extraTriangles;
    const nt = tris.length / 9;
    let i0 = Infinity, i1 = -Infinity, k0 = Infinity, k1 = -Infinity;
    for (let q = 0; q < tris.length; q += 3) {
      const [li, lk] = sceneToLattice(domain, tris[q], tris[q + 2]);
      i0 = Math.min(i0, li); i1 = Math.max(i1, li);
      k0 = Math.min(k0, lk); k1 = Math.max(k1, lk);
    }
    for (let k = Math.max(0, Math.floor(k0 - 1)); k <= Math.min(nz - 1, Math.ceil(k1 + 1)); k++) {
      for (let i = Math.max(0, Math.floor(i0 - 1)); i <= Math.min(nx - 1, Math.ceil(i1 + 1)); i++) {
        const [x, z] = columnCenter(domain, i, k);
        const top = rayTop(tris, 0, nt, x, z);
        if (Number.isFinite(top) && top > height[i + nx * k]) height[i + nx * k] = top;
      }
    }
  }

  const solid = new Uint8Array(nx * ny * nz);
  let solidCells = 0;
  for (let k = 0; k < nz; k++) {
    for (let i = 0; i < nx; i++) {
      const h = height[i + nx * k];
      if (h <= 0) continue;
      // Cell j is solid when its centre (j + 0.5) dx is under the roof.
      const top = Math.min(ny, Math.ceil(h / dx - 0.5));
      for (let j = 0; j < top; j++) {
        solid[i + nx * (j + ny * k)] = 1;
        solidCells++;
      }
    }
  }
  return { nx, ny, nz, solid, height, stats: { buildings: ids.length, lostTooLow, solidCells, lod2Buildings } };
}
