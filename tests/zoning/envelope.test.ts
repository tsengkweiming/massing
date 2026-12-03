import { describe, expect, it } from 'vitest';
import { ccw, computeEnvelope, limitAt, ringArea } from '@/zoning/envelope';
import { type EdgeSpec, type JpZoningInput, type Vec2, effectiveFloorAreaRate, jpRules, roadApplicationDistance, zoneInfo } from '@/zoning/jp/rules';

/** Axis-aligned site [0, w] x [0, d] (east x north), counter-clockwise from the south-west corner. */
function rect(w: number, d: number): Vec2[] {
  return [
    [0, 0],
    [w, 0],
    [w, d],
    [0, d],
  ];
}

/** Edges for rect(): 0 south, 1 east, 2 north, 3 west. */
function edges(spec: Partial<Record<0 | 1 | 2 | 3, EdgeSpec>>): EdgeSpec[] {
  return [0, 1, 2, 3].map((k) => spec[k as 0] ?? { kind: 'adjacent' });
}

/** Highest point of the envelope above (X, Y), from the scene-frame triangle list. */
function topAt(positions: Float32Array, X: number, Y: number): number {
  const x = X;
  const z = -Y;
  let top = -Infinity;
  for (let o = 0; o < positions.length; o += 9) {
    const ax = positions[o], ay = positions[o + 1], az = positions[o + 2];
    const bx = positions[o + 3], by = positions[o + 4], bz = positions[o + 5];
    const cx = positions[o + 6], cy = positions[o + 7], cz = positions[o + 8];
    const d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
    if (Math.abs(d) < 1e-12) continue;
    const l1 = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / d;
    const l2 = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / d;
    const l3 = 1 - l1 - l2;
    if (l1 < -1e-9 || l2 < -1e-9 || l3 < -1e-9) continue;
    top = Math.max(top, l1 * ay + l2 * by + l3 * cy);
  }
  return top;
}

const base = { floorAreaRate: 300, buildingCoverageRate: 60 };

describe('zoning tables', () => {
  it('maps PLATEAU codes to zones and categories', () => {
    expect(zoneInfo(1)).toMatchObject({ name: 'Category I exclusively low-rise residential zone', category: 'lowRise' });
    expect(zoneInfo(10).category).toBe('commercial');
    expect(zoneInfo(10).rules.road?.slope).toBe(1.5);
    expect(zoneInfo(3).rules.north?.rise).toBe(10);
    expect(() => zoneInfo(14)).toThrow();
  });

  it('looks up 別表第3 application distances', () => {
    expect(roadApplicationDistance('lowRise', 150)).toBe(20);
    expect(roadApplicationDistance('residential', 300)).toBe(25);
    expect(roadApplicationDistance('residential', 500)).toBe(35);
    expect(roadApplicationDistance('commercial', 400)).toBe(20);
    expect(roadApplicationDistance('commercial', 800)).toBe(30);
    expect(roadApplicationDistance('commercial', 1300)).toBe(50);
  });

  it('caps FAR by road width under 12 m (法52条2項)', () => {
    const input = (W: number, far: number, zoneCode = 5): JpZoningInput => ({ ring: rect(10, 10), edges: edges({ 0: { kind: 'road', roadWidth: W } }), zoneCode, floorAreaRate: far, buildingCoverageRate: 60 });
    expect(effectiveFloorAreaRate(input(4, 300)).rate).toBe(160); // 4 x 0.4
    expect(effectiveFloorAreaRate(input(4, 150)).rate).toBe(150);
    expect(effectiveFloorAreaRate(input(4, 600, 10)).rate).toBe(240); // commercial 0.6
    expect(effectiveFloorAreaRate(input(12, 600, 10)).rate).toBe(600);
  });
});

describe('envelope geometry', () => {
  it('road slant alone: volume matches the integral', async () => {
    // 第1種住居, road on the south edge, W = 4, slope 1.25, site 10 x 10; within the 25 m application distance.
    const input: JpZoningInput = { ring: rect(10, 10), edges: edges({ 0: { kind: 'road', roadWidth: 4 } }), zoneCode: 5, ...base };
    const rules = jpRules(input).filter((r) => r.group === 'road');
    const env = await computeEnvelope(input, rules);
    // ∫0^10 1.25 (y + 4) dy x 10 = 1125
    expect(env.volume).toBeCloseTo(1125, 3);
    expect(env.maxHeight).toBeCloseTo(1.25 * 14, 6);
  });

  it('setback relaxation moves the reference line out and empties the strip', async () => {
    const input: JpZoningInput = { ring: rect(10, 10), edges: edges({ 0: { kind: 'road', roadWidth: 4, setback: 1 } }), zoneCode: 5, ...base };
    const rules = jpRules(input).filter((r) => r.group === 'road');
    const env = await computeEnvelope(input, rules);
    // ∫1^10 1.25 (y + 4 + 1) dy x 10 = 1181.25
    expect(env.volume).toBeCloseTo(1181.25, 3);
    expect(topAt(env.positions, 5, 0.5)).toBe(-Infinity); // nothing inside the setback strip
  });

  it('road slant stops at the application distance', async () => {
    // Deep site: d_ref = y + 4 reaches 25 m at y = 21; beyond that only the cap limits.
    const input: JpZoningInput = { ring: rect(10, 30), edges: edges({ 0: { kind: 'road', roadWidth: 4 } }), zoneCode: 5, ...base };
    const rules = jpRules(input).filter((r) => r.group === 'road');
    const env = await computeEnvelope(input, rules, { heightCap: 60 });
    expect(topAt(env.positions, 5, 10)).toBeCloseTo(1.25 * 14, 4);
    expect(topAt(env.positions, 5, 25)).toBeCloseTo(60, 4);
  });

  it('north slant on a rotated site follows the due-north distance', async () => {
    // Square rotated 30°, low-rise zone, all neighbours: 北側斜線 5 m + 1.25 x (distance due north to the boundary).
    const t = (30 * Math.PI) / 180;
    const ring = ccw(rect(20, 20).map(([x, y]) => [x * Math.cos(t) - y * Math.sin(t), x * Math.sin(t) + y * Math.cos(t)] as Vec2));
    const input: JpZoningInput = { ring, edges: ring.map(() => ({ kind: 'adjacent' })), zoneCode: 1, floorAreaRate: 150, buildingCoverageRate: 60 };
    const rules = jpRules(input).filter((r) => r.group === 'north');
    expect(rules.length).toBe(2); // two edges face north
    const env = await computeEnvelope(input, rules, { heightCap: 80 });
    for (const p of [[0, 10], [-3, 15], [2, 20], [5, 18]] as Vec2[]) { // all inside the rotated site
      expect(topAt(env.positions, p[0], p[1])).toBeCloseTo(limitAt(rules, p, 80), 3);
    }
  });

  it('Tokyo 第2種高度地区 is the lower of its two segments', () => {
    const input: JpZoningInput = { ring: rect(10, 30), edges: edges({}), zoneCode: 1, floorAreaRate: 150, buildingCoverageRate: 60, tokyoHeightDistrict: '2' };
    const hd = jpRules(input).filter((r) => r.group === 'tokyoHeight');
    expect(hd).toHaveLength(1);
    // d = distance due north to the north edge at y = 30
    expect(hd[0].heightAt([5, 30 - 4])).toBeCloseTo(5 + 1.25 * 4, 9);
    expect(hd[0].heightAt([5, 30 - 20])).toBeCloseTo(15 + 0.6 * 12, 9);
  });

  it('combined low-rise rules: envelope surface equals the minimum of all rules', async () => {
    // 西原-like: 第1種低層, 150 %, 絶対高さ 10 m, road 6 m on the south edge.
    const input: JpZoningInput = {
      ring: rect(16, 22),
      edges: edges({ 0: { kind: 'road', roadWidth: 6 } }),
      zoneCode: 1,
      floorAreaRate: 150,
      buildingCoverageRate: 60,
      absoluteHeight: 10,
    };
    const rules = jpRules(input);
    expect(rules.map((r) => r.group).sort()).toEqual(['absolute', 'north', 'road']);
    const env = await computeEnvelope(input, rules);
    for (const p of [[8, 1], [8, 5], [3, 12], [8, 18], [15, 21.5], [1, 0.5]] as Vec2[]) {
      expect(topAt(env.positions, p[0], p[1])).toBeCloseTo(limitAt(rules, p), 3);
    }
    expect(env.maxHeight).toBeCloseTo(10, 6);
    // Every group removes something here, and removals are non-negative.
    for (const g of env.groups) expect(g.removed).toBeGreaterThan(0);
    expect(env.siteArea).toBeCloseTo(352, 9);
    expect(env.coverageArea).toBeCloseTo(352 * 0.6, 9);
    expect(env.farArea).toBeCloseTo(352 * 1.5, 9);
    // 3 storeys under 10 m; each plate capped at the 60 % coverage.
    expect(env.floors.length).toBe(3);
    for (const f of env.floors) expect(f.usable).toBeLessThanOrEqual(env.coverageArea + 1e-9);
  });

  it('commercial zone: adjacent slant 31 m + 2.5 applies only above 31 m', async () => {
    const input: JpZoningInput = { ring: rect(20, 20), edges: edges({ 0: { kind: 'road', roadWidth: 20 } }), zoneCode: 10, floorAreaRate: 800, buildingCoverageRate: 80 };
    const rules = jpRules(input).filter((r) => r.group === 'adjacent');
    expect(rules).toHaveLength(3);
    const env = await computeEnvelope(input, rules, { heightCap: 120 });
    // Centre of the site: 10 m from the nearest side boundary -> 31 + 2.5 x 10 = 56 m.
    expect(topAt(env.positions, 10, 10)).toBeCloseTo(56, 3);
  });

  it('orients rings and rejects bad input', async () => {
    expect(ringArea(ccw([[0, 0], [0, 1], [1, 1], [1, 0]]))).toBeGreaterThan(0);
    const input: JpZoningInput = { ring: rect(5, 5), edges: edges({}), zoneCode: 1, ...base };
    await expect(computeEnvelope({ ...input, ring: [...input.ring].reverse() }, [])).rejects.toThrow(/counter-clockwise/);
    expect(() => jpRules({ ...input, edges: [] })).toThrow(/EdgeSpec/);
  });
});
