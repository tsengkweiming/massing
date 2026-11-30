import { describe, expect, it } from 'vitest';
import { type Volume, buildMassing, overflow, volumeFootprint } from '@/design/massing';
import { computeEnvelope } from '@/zoning/envelope';
import { jpRules, type JpZoningInput } from '@/zoning/jp/rules';

const vol = (over: Partial<Volume>): Volume => ({ id: 'a', name: 'A', cx: 0, cy: 0, width: 10, depth: 20, rotationDeg: 0, baseFloor: 0, floors: 3, ...over });

describe('massing', () => {
  it('footprint is counter-clockwise and rotates about the centre', () => {
    const f = volumeFootprint(vol({ cx: 5, cy: 5, rotationDeg: 90 }));
    // width axis now points north: corner (+w/2, -d/2) = (5, -10) maps to centre + 5 north + 10 east
    expect(f[1][0]).toBeCloseTo(5 + 10, 9);
    expect(f[1][1]).toBeCloseTo(5 + 5, 9);
    let s = 0;
    for (let i = 0, j = f.length - 1; i < f.length; j = i++) s += f[j][0] * f[i][1] - f[i][0] * f[j][1];
    expect(s / 2).toBeCloseTo(200, 9);
  });

  it('single box: volume, building area, floor areas', async () => {
    const m = await buildMassing([vol({})], 3);
    expect(m.volume).toBeCloseTo(10 * 20 * 9, 6);
    expect(m.buildingArea).toBeCloseTo(200, 6);
    expect(m.floorAreas).toEqual([200, 200, 200].map((a) => expect.closeTo(a, 6)));
    expect(m.grossFloorArea).toBeCloseTo(600, 6);
    expect(m.maxHeight).toBeCloseTo(9, 9);
    expect(m.storeys).toBe(3);
  });

  it('overlapping volumes count shared floors once; a tower on a podium adds only its floors', async () => {
    const podium = vol({ width: 20, depth: 20, floors: 2 });
    const tower = vol({ id: 'b', width: 8, depth: 8, floors: 6 }); // overlaps floors 1-2
    const m = await buildMassing([podium, tower], 3);
    expect(m.buildingArea).toBeCloseTo(400, 6);
    expect(m.grossFloorArea).toBeCloseTo(2 * 400 + 4 * 64, 6);
    expect(m.storeys).toBe(6);
  });

  it('upper volumes start at their base floor', async () => {
    const m = await buildMassing([vol({ baseFloor: 2, floors: 1 })], 3.5);
    expect(m.floorAreas).toEqual([0, 0, expect.closeTo(200, 6)]);
    expect(m.buildingArea).toBeCloseTo(200, 6);
  });

  it('reports the part outside the envelope', async () => {
    // 第1種住居, road 6 m on the south edge of a 20 x 20 site at (0..20, 0..20).
    const input: JpZoningInput = {
      ring: [[0, 0], [20, 0], [20, 20], [0, 20]],
      edges: [{ kind: 'road', roadWidth: 6 }, { kind: 'adjacent' }, { kind: 'adjacent' }, { kind: 'adjacent' }],
      zoneCode: 5,
      floorAreaRate: 300,
      buildingCoverageRate: 60,
    };
    const env = await computeEnvelope(input, jpRules(input).filter((r) => r.group === 'road'));
    // Road slant: height <= 1.25 (y + 6). A 6-storey box (18 m) right at the road breaks it near y = 0.
    const box = await buildMassing([vol({ cx: 10, cy: 5, width: 10, depth: 10, floors: 6 })], 3);
    const out = await overflow(box.meshEN, env.meshEN);
    // Over y in 0..10: excess = max(0, 18 - 1.25 (y + 6)) -> positive for y < 8.4; integral x width 10.
    const expected = 10 * (((18 - 7.5) * 8.4) / 2);
    expect(out.volume).toBeCloseTo(expected, 3);
    expect(out.positions.length).toBeGreaterThan(0);
    const inside = await buildMassing([vol({ cx: 10, cy: 15, width: 10, depth: 8, floors: 3 })], 3);
    expect((await overflow(inside.meshEN, env.meshEN)).volume).toBeCloseTo(0, 6);
  });
});
