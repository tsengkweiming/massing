import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseBuildingPack } from '@/data/plateau/pack';
import { type WindDomain, buildingTop, columnCenter, computeWindDomain, sceneToLattice, windVectors } from '@/wind/voxelize/domain';
import { voxelizeBuildings } from '@/wind/voxelize/voxelize';
import { ROUGHNESS, Z_REF, powerLawSpeed, roughnessById, windUnits } from '@/wind/inflow';
import { MAX_MACH } from '@/wind/units';

const fixture = fileURLToPath(new URL('../fixtures/plateau/pack/buildings.bin', import.meta.url));
function loadPack() {
  const b = readFileSync(fixture);
  return parseBuildingPack(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
}

describe('inflow profile', () => {
  it('has five roughness categories with increasing exponent', () => {
    expect(ROUGHNESS.map((r) => r.id)).toEqual(['I', 'II', 'III', 'IV', 'V']);
    for (let k = 1; k < ROUGHNESS.length; k++) expect(ROUGHNESS[k].alpha).toBeGreaterThan(ROUGHNESS[k - 1].alpha);
  });

  it('follows the power law, constant below Zb', () => {
    const iv = roughnessById('IV');
    expect(powerLawSpeed(Z_REF, 5, iv)).toBeCloseTo(5 * (Math.max(Z_REF, iv.zb) / Z_REF) ** iv.alpha, 12);
    expect(powerLawSpeed(1, 5, iv)).toBe(powerLawSpeed(iv.zb, 5, iv));
    expect(powerLawSpeed(100, 5, iv)).toBeCloseTo(5 * 10 ** iv.alpha, 9);
  });

  it('scales to lattice units with the top speed at the Mach limit', () => {
    const u = windUnits({ dx: 2, ny: 60, u10: 5, category: roughnessById('IV') });
    expect(u.profile).toHaveLength(60);
    expect(Math.max(...u.profile)).toBeCloseTo(0.05, 6);
    expect(u.mach).toBeLessThanOrEqual(MAX_MACH);
    expect(u.profile[59] * u.velocityScale).toBeCloseTo(powerLawSpeed(119, 5, roughnessById('IV')), 4);
    expect(u.dt).toBeCloseTo(2 / u.velocityScale, 12);
    // Air at 2 m cells: tau0 is within 1e-4 of 0.5, hence LES + regularization.
    expect(u.tau0 - 0.5).toBeGreaterThan(0);
    expect(u.tau0 - 0.5).toBeLessThan(1e-4);
  });
});

describe('wind domain', () => {
  const pack = loadPack();

  it('maps meteorological directions to flow vectors', () => {
    const north = windVectors(0);
    expect(north.dir[0]).toBeCloseTo(0, 12);
    expect(north.dir[1]).toBeCloseTo(1, 12); // from north -> toward +z (south)
    const east = windVectors(90);
    expect(east.dir[0]).toBeCloseTo(-1, 12); // from east -> toward west
  });

  it('round-trips scene and lattice coordinates', () => {
    const d = computeWindDomain({ pack, center: [0, 0], siteRadius: 30, directionDeg: 37, cellBudget: 2e6 });
    const [x, z] = columnCenter(d, 12, 7);
    const [i, k] = sceneToLattice(d, x, z);
    expect(i).toBeCloseTo(12.5, 9);
    expect(k).toBeCloseTo(7.5, 9);
  });

  it('coarsens the grid to fit the cell budget', () => {
    const fine = computeWindDomain({ pack, center: [0, 0], siteRadius: 30, directionDeg: 0, cellBudget: 1e8 });
    const coarse = computeWindDomain({ pack, center: [0, 0], siteRadius: 30, directionDeg: 0, cellBudget: 5e4 });
    expect(fine.dx).toBe(2);
    expect(coarse.dx).toBeGreaterThan(2);
    expect(coarse.nx * coarse.ny * coarse.nz).toBeLessThanOrEqual(5e4 * 1.3);
    expect(fine.hMax).toBeCloseTo(9, 3); // bldg_C_p1 is the tallest (9 m)
  });

  it('reports LOD2 roof height above ground', () => {
    const b = [...Array(pack.count).keys()].find((i) => pack.id(i) === 'bldg_B')!;
    expect(buildingTop(pack, b)).toBeCloseTo(6, 4); // ridge 41.5 - base 35.5
  });
});

/** Axis-aligned domain whose cell faces fall on whole metres, for exact volume checks. */
function alignedDomain(dx: number): WindDomain {
  // Wind from the north: lattice x runs toward +z (south), lattice z toward +x (east).
  const { dir, perp } = windVectors(0);
  return {
    dx, nx: Math.round(100 / dx), ny: Math.round(20 / dx), nz: Math.round(80 / dx),
    origin: [-10, -70], dir, perp, includeRadius: 500, hMax: 9,
    margins: { upstream: 0, downstream: 0, lateral: 0, top: 20 }, directionDeg: 0,
  };
}

describe('voxelization', () => {
  const pack = loadPack();
  const idx = (id: string) => [...Array(pack.count).keys()].find((i) => pack.id(i) === id)!;
  const solidVolume = (grid: ReturnType<typeof voxelizeBuildings>, dx: number) => grid.stats.solidCells * dx ** 3;

  it('fills an LOD1 box exactly when cells align with its faces', () => {
    const others = new Set([idx('bldg_B'), idx('bldg_C_p1'), idx('bldg_C_p2')]);
    const g = voxelizeBuildings(pack, alignedDomain(1), [0, 0], { exclude: others });
    // 10 x 20 m footprint, 6.5 m tall: cell centres 0.5..5.5 are below the roof -> 6 layers.
    expect(g.stats.solidCells).toBe(10 * 20 * 6);
    expect(g.stats.buildings).toBe(1);
  });

  it('approximates the LOD2 gable volume', () => {
    const others = new Set([idx('bldg_A'), idx('bldg_C_p1'), idx('bldg_C_p2')]);
    const g = voxelizeBuildings(pack, alignedDomain(1), [0, 0], { exclude: others });
    // 12 x 8 m, walls 4 m, ridge 2 m above the eaves: 384 + 96 = 480 m^3.
    expect(solidVolume(g, 1)).toBeGreaterThan(480 * 0.9);
    expect(solidVolume(g, 1)).toBeLessThan(480 * 1.1);
    expect(g.stats.lod2Buildings).toBe(1);
  });

  it('keeps courtyards open', () => {
    const others = new Set([idx('bldg_A'), idx('bldg_B'), idx('bldg_C_p2')]);
    const g = voxelizeBuildings(pack, alignedDomain(1), [0, 0], { exclude: others });
    // 20 x 20 m minus a 4 x 4 m courtyard, 9 m tall: 384 m^2 x 9 layers.
    expect(g.stats.solidCells).toBe(384 * 9);
  });

  it('gives the same total volume for any wind direction (within 5%)', () => {
    const volumes = [0, 30, 45, 90, 200].map((deg) => {
      const d = computeWindDomain({ pack, center: [15, -25], siteRadius: 40, directionDeg: deg, cellBudget: 4e6, dxMin: 1 });
      return solidVolume(voxelizeBuildings(pack, d, [15, -25]), d.dx);
    });
    const ref = volumes[0];
    for (const v of volumes) expect(Math.abs(v / ref - 1)).toBeLessThan(0.05);
  });

  it('drops buildings lower than half a cell and counts them', () => {
    const coarse = alignedDomain(20);
    const g = voxelizeBuildings(pack, { ...coarse, ny: 2 }, [0, 0]);
    expect(g.stats.lostTooLow).toBeGreaterThan(0);
  });
});

describe('prepareWind', () => {
  it('chains domain, voxels and units within the budget', async () => {
    const { prepareWind } = await import('@/wind/wind-run');
    const pack = loadPack();
    const s = prepareWind({ pack, center: [15, -25], siteRadius: 40, directionDeg: 315, u10: 5, roughness: roughnessById('IV'), cellBudget: 3e5 });
    const cells = s.domain.nx * s.domain.ny * s.domain.nz;
    expect(cells).toBeLessThanOrEqual(3e5 * 1.3);
    expect(s.voxels.solid.length).toBe(cells);
    expect(s.voxels.stats.buildings).toBe(4);
    expect(s.units.profile).toHaveLength(s.domain.ny);
    expect(s.flowThroughSteps).toBeGreaterThan(s.domain.nx * 10);
  });
});

describe('design massing in the voxel grid', () => {
  it('adds extra triangles as solid columns', async () => {
    const { boxTris } = await import('../sun/helpers');
    const pack = loadPack();
    const all = new Set([...Array(pack.count).keys()]);
    // 10 x 10 x 6 m box at x 20..30, z -50..-40 (well clear of the fixture buildings).
    const tris = boxTris(20, 30, -50, -40, 6);
    const g = voxelizeBuildings(pack, alignedDomain(1), [0, 0], { exclude: all, extraTriangles: tris });
    expect(g.stats.buildings).toBe(0);
    expect(g.stats.solidCells).toBe(10 * 10 * 6);
  });
});
