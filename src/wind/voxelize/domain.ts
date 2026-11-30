/**
 * Wind computational domain around a site.
 *
 * The lattice is aligned with the wind: lattice x runs downwind, y up,
 * z across. Changing the wind direction rotates the buildings into this
 * frame rather than rotating the flow.
 *
 * Direction convention (meteorological): `directionDeg` is where the wind
 * comes FROM, clockwise from north. In the scene frame (x east, z south) the
 * flow direction is d = (-sin t, cos t): wind from the north blows toward +z.
 *
 * Sizing. Guidelines such as COST 732 / AIJ ask for about 5H upstream, 15H
 * downstream and 5H to the sides and top, which at 2 m cells would need tens
 * of millions of cells. We keep the explicitly modelled area to the site plus
 * a ring of neighbours and use shorter margins, then coarsen dx until the
 * grid fits the cell budget. The chosen dx is reported so the UI can warn.
 */

import type { BuildingPack } from '@/data/plateau/pack';
import { extrusionOf } from '@/scene/building-geometry';
import { buildingCentroid } from '@/scene/site-frame';

export interface WindDomainInput {
  pack: BuildingPack;
  /** Site centre in the pack frame (x, z). */
  center: [number, number];
  /** Site radius (m). */
  siteRadius: number;
  directionDeg: number;
  /** Maximum lattice cells (GPU memory bound). */
  cellBudget: number;
  /** Finest grid spacing to try (m). Default 2. */
  dxMin?: number;
  /** Ring of neighbouring buildings modelled around the site (m). Default 100. */
  neighbourRing?: number;
}

export interface WindDomain {
  dx: number;
  nx: number;
  ny: number;
  nz: number;
  /** Scene position (x, z) of lattice corner (0, 0). */
  origin: [number, number];
  /** Downwind unit vector in the scene (x, z). */
  dir: [number, number];
  /** Cross-wind unit vector in the scene (x, z), lattice +z. */
  perp: [number, number];
  /** Buildings with centroids inside this radius of the centre are modelled. */
  includeRadius: number;
  /** Tallest modelled building (m above its own ground). */
  hMax: number;
  /** Distances used for sizing (m). */
  margins: { upstream: number; downstream: number; lateral: number; top: number };
  directionDeg: number;
}

/** Grid spacings tried in order when the budget is exceeded. */
export const DX_STEPS = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];

export function windVectors(directionDeg: number): { dir: [number, number]; perp: [number, number] } {
  const t = (directionDeg * Math.PI) / 180;
  return { dir: [-Math.sin(t), Math.cos(t)], perp: [Math.cos(t), Math.sin(t)] };
}

/** Building height above its own ground: LOD2 roof top when present, else the LOD1 extrusion. */
export function buildingTop(pack: BuildingPack, i: number): number {
  const { base, height } = extrusionOf(pack, i);
  const t0 = pack.trng[i];
  const t1 = pack.trng[i + 1];
  if (t1 > t0) {
    let top = -Infinity;
    for (let k = 9 * t0 + 1; k < 9 * t1; k += 3) top = Math.max(top, pack.tpos[k]);
    return top - base;
  }
  return height;
}

export function modelledBuildings(pack: BuildingPack, center: [number, number], radius: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < pack.count; i++) {
    const [x, z] = buildingCentroid(pack, i);
    if (Number.isFinite(x) && Math.hypot(x - center[0], z - center[1]) <= radius) out.push(i);
  }
  return out;
}

export function computeWindDomain(input: WindDomainInput): WindDomain {
  const { pack, center, siteRadius, directionDeg, cellBudget } = input;
  const includeRadius = siteRadius + (input.neighbourRing ?? 100);
  let hMax = 0;
  for (const i of modelledBuildings(pack, center, includeRadius)) hMax = Math.max(hMax, buildingTop(pack, i));
  const margins = {
    upstream: Math.max(1.5 * hMax, 40),
    downstream: Math.max(3 * hMax, 80),
    lateral: Math.max(hMax, 40),
    top: Math.max(2.5 * hMax, hMax + 40, 60),
  };
  const length = 2 * includeRadius + margins.upstream + margins.downstream;
  const width = 2 * includeRadius + 2 * margins.lateral;
  const height = margins.top;

  const steps = DX_STEPS.filter((d) => d >= (input.dxMin ?? 2));
  let dx = steps[steps.length - 1];
  for (const d of steps) {
    const cells = Math.ceil(length / d) * Math.ceil(height / d) * Math.ceil(width / d);
    if (cells <= cellBudget) {
      dx = d;
      break;
    }
  }
  const nx = Math.max(8, Math.ceil(length / dx));
  const ny = Math.max(8, Math.ceil(height / dx));
  const nz = Math.max(8, Math.ceil(width / dx));
  const { dir, perp } = windVectors(directionDeg);
  const back = includeRadius + margins.upstream;
  const side = (nz * dx) / 2;
  const origin: [number, number] = [
    center[0] - back * dir[0] - side * perp[0],
    center[1] - back * dir[1] - side * perp[1],
  ];
  return { dx, nx, ny, nz, origin, dir, perp, includeRadius, hMax, margins, directionDeg };
}

/** Scene (x, z) of lattice column centre (i, k). */
export function columnCenter(d: WindDomain, i: number, k: number): [number, number] {
  const a = (i + 0.5) * d.dx;
  const b = (k + 0.5) * d.dx;
  return [d.origin[0] + a * d.dir[0] + b * d.perp[0], d.origin[1] + a * d.dir[1] + b * d.perp[1]];
}

/** Scene (x, z) -> continuous lattice coordinates (i, k) in cell units. */
export function sceneToLattice(d: WindDomain, x: number, z: number): [number, number] {
  const rx = x - d.origin[0];
  const rz = z - d.origin[1];
  return [(rx * d.dir[0] + rz * d.dir[1]) / d.dx, (rx * d.perp[0] + rz * d.perp[1]) / d.dx];
}
