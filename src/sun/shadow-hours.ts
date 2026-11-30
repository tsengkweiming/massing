/**
 * Shadow hours on a horizontal measurement plane (日影時間).
 *
 * For each grid point on the plane and each sun sample, cast a ray toward the
 * sun and test it against the casting triangles. Hours = shaded samples x
 * sample length. This CPU version is the reference for the WebGPU kernel in
 * shaders/shadow-hours.wgsl (CLAUDE.md: every compute pass has a CPU
 * reference it is checked against).
 *
 * Frame: three.js scene (x east, y up, z south), metres.
 */

import type { SunSample } from './solar';

export interface PlaneGrid {
  /** Scene (x, z) of the first sample point (cell centre of cell 0, 0). */
  origin: [number, number];
  nx: number;
  nz: number;
  spacing: number;
  /** Measurement plane height y (m), e.g. 1.5 / 4 / 6.5 (別表第4). */
  height: number;
}

export function gridPoint(g: PlaneGrid, i: number, k: number): [number, number] {
  return [g.origin[0] + i * g.spacing, g.origin[1] + k * g.spacing];
}

/** Grid covering a scene-frame bounding box with a margin. */
export function gridAround(minX: number, minZ: number, maxX: number, maxZ: number, margin: number, spacing: number, height: number): PlaneGrid {
  const x0 = minX - margin;
  const z0 = minZ - margin;
  return {
    origin: [x0 + spacing / 2, z0 + spacing / 2],
    nx: Math.ceil((maxX - minX + 2 * margin) / spacing),
    nz: Math.ceil((maxZ - minZ + 2 * margin) / spacing),
    spacing,
    height,
  };
}

const EPS = 1e-7;

/** Möller–Trumbore: does the ray (o, d) hit triangle t at a positive distance? */
export function rayHitsTriangle(tris: Float32Array, t: number, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number): boolean {
  const o = 9 * t;
  const ax = tris[o], ay = tris[o + 1], az = tris[o + 2];
  const e1x = tris[o + 3] - ax, e1y = tris[o + 4] - ay, e1z = tris[o + 5] - az;
  const e2x = tris[o + 6] - ax, e2y = tris[o + 7] - ay, e2z = tris[o + 8] - az;
  const px = dy * e2z - dz * e2y;
  const py = dz * e2x - dx * e2z;
  const pz = dx * e2y - dy * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < EPS) return false;
  const inv = 1 / det;
  const sx = ox - ax, sy = oy - ay, sz = oz - az;
  const u = (sx * px + sy * py + sz * pz) * inv;
  if (u < 0 || u > 1) return false;
  const qx = sy * e1z - sz * e1y;
  const qy = sz * e1x - sx * e1z;
  const qz = sx * e1y - sy * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * inv;
  if (v < 0 || u + v > 1) return false;
  const dist = (e2x * qx + e2y * qy + e2z * qz) * inv;
  return dist > 1e-4;
}

/** Hours of shadow per grid point (index i + nx * k). */
export function shadowHoursCpu(tris: Float32Array, grid: PlaneGrid, suns: SunSample[], hoursPerSample: number): Float32Array {
  const out = new Float32Array(grid.nx * grid.nz);
  const nt = tris.length / 9;
  // Triangles entirely below the plane can never shade it (the sun is above the horizon).
  const active: number[] = [];
  for (let t = 0; t < nt; t++) {
    const o = 9 * t;
    if (Math.max(tris[o + 1], tris[o + 4], tris[o + 7]) > grid.height) active.push(t);
  }
  for (let k = 0; k < grid.nz; k++) {
    for (let i = 0; i < grid.nx; i++) {
      const [x, z] = gridPoint(grid, i, k);
      let shaded = 0;
      for (const s of suns) {
        const [dx, dy, dz] = s.dir;
        for (const t of active) {
          if (rayHitsTriangle(tris, t, x, grid.height, z, dx, dy, dz)) {
            shaded++;
            break;
          }
        }
      }
      out[i + grid.nx * k] = shaded * hoursPerSample;
    }
  }
  return out;
}
