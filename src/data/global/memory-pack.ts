/**
 * Build a BuildingPack in memory, so buildings fetched at runtime (global
 * layer) go through the same scene, solver and export code as the
 * preprocessed packs (docs/formats/building-pack.md).
 */

import type { BuildingPack, PackOrigin } from '@/data/plateau/pack';
import { signedAreaEN } from '@/data/plateau/pack';

export const HEIGHT_FROM_GEOMETRY = 0;
export const HEIGHT_FROM_STOREYS = 1;
export const HEIGHT_GUESSED = 2;

export interface MemoryBuilding {
  id: string;
  /** Rings in the local frame as flat (x, z) pairs, open (first vertex not repeated). */
  rings: { xz: number[]; hole: boolean }[];
  /** Bottom of the prism (m above y = 0). */
  base: number;
  /** Prism height above `base` (m). */
  height: number;
  heightSource: number;
}

/** Drop rings below this area (m²): slivers from tile clipping. */
const MIN_RING_AREA = 0.5;

/**
 * Pack the buildings. Rings are re-oriented to the pack convention
 * (exterior counter-clockwise in east-north, holes clockwise) and buildings
 * whose exterior collapses are dropped.
 */
export function packFromBuildings(buildings: readonly MemoryBuilding[], crs: string, origin: PackOrigin): BuildingPack {
  const kept: MemoryBuilding[] = [];
  for (const b of buildings) {
    const rings: MemoryBuilding['rings'] = [];
    for (const r of b.rings) {
      const area = signedAreaEN(r.xz);
      if (Math.abs(area) < MIN_RING_AREA || r.xz.length < 6) continue;
      const wantPositive = !r.hole;
      rings.push({ xz: area > 0 === wantPositive ? r.xz : reverse(r.xz), hole: r.hole });
    }
    // An exterior must come first; holes without one are discarded with it.
    const firstExterior = rings.findIndex((r) => !r.hole);
    if (firstExterior < 0) continue;
    kept.push({ ...b, rings: rings.slice(firstExterior) });
  }

  const count = kept.length;
  const ringCount = kept.reduce((a, b) => a + b.rings.length, 0);
  const vertexCount = kept.reduce((a, b) => a + b.rings.reduce((s, r) => s + r.xz.length / 2, 0), 0);
  const brng = new Uint32Array(count + 1);
  const rvtx = new Uint32Array(ringCount + 1);
  const rtyp = new Uint8Array(ringCount);
  const fxz = new Float32Array(2 * vertexCount);
  const base = new Float32Array(count);
  const heightLod1 = new Float32Array(count);
  const measuredHeight = new Float32Array(count).fill(Number.NaN);
  const storeysAbove = new Int16Array(count).fill(-1);
  const storeysBelow = new Int16Array(count).fill(-1);
  const heightSource = new Uint8Array(count);
  let r = 0;
  let v = 0;
  kept.forEach((b, i) => {
    brng[i] = r;
    for (const ring of b.rings) {
      rvtx[r] = v;
      rtyp[r] = ring.hole ? 1 : 0;
      fxz.set(ring.xz, 2 * v);
      v += ring.xz.length / 2;
      r++;
    }
    base[i] = b.base;
    heightLod1[i] = b.height;
    heightSource[i] = b.heightSource;
  });
  brng[count] = r;
  rvtx[ringCount] = v;
  const ids = kept.map((b) => b.id);

  return {
    count,
    crs,
    origin,
    brng,
    rvtx,
    rtyp,
    fxz,
    base,
    heightLod1,
    measuredHeight,
    storeysAbove,
    storeysBelow,
    usage: new Uint16Array(count),
    year: new Int16Array(count).fill(-1),
    trng: new Uint32Array(count + 1),
    tpos: new Float32Array(0),
    tsrf: new Uint8Array(0),
    heightSource,
    id: (i) => ids[i] ?? '',
  };
}

function reverse(xz: number[]): number[] {
  const out = new Array<number>(xz.length);
  const n = xz.length / 2;
  for (let k = 0; k < n; k++) {
    out[2 * k] = xz[2 * (n - 1 - k)]!;
    out[2 * k + 1] = xz[2 * (n - 1 - k) + 1]!;
  }
  return out;
}
