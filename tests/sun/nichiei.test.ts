import { describe, expect, it } from 'vitest';
import { BAND_FAR, BAND_NEAR, BAND_NONE, checkShadow, distanceToRing, isShadowTarget, regulationHours, shadowGroupFor } from '@/sun/nichiei';
import { gridAround, shadowHoursCpu } from '@/sun/shadow-hours';
import { solarSamples } from '@/sun/solar';
import { boxTris } from './helpers';

describe('別表第4 groups', () => {
  it('maps zones to groups and limits', () => {
    expect(shadowGroupFor(1)?.id).toBe('lowRise');
    expect(shadowGroupFor(1)?.measureHeights).toEqual([1.5]);
    expect(shadowGroupFor(1)?.classes['1']).toEqual({ near: 3, far: 2 });
    expect(shadowGroupFor(3)?.measureHeights).toEqual([4, 6.5]);
    expect(shadowGroupFor(9)?.classes['2']).toEqual({ near: 5, far: 3 });
    expect(shadowGroupFor(10)).toBeNull(); // 商業地域: 対象外
  });

  it('target buildings', () => {
    const low = shadowGroupFor(1)!;
    expect(isShadowTarget(low, 7.5, 2)).toBe(true); // eave > 7 m
    expect(isShadowTarget(low, 6.9, 3)).toBe(true); // 3 storeys
    expect(isShadowTarget(low, 6.9, 2)).toBe(false);
    expect(isShadowTarget(shadowGroupFor(5)!, 10, 4)).toBe(false); // > 10 m required
  });

  it('regulation hours', () => {
    expect(regulationHours(35.7)).toEqual([8, 16]);
    expect(regulationHours(43.06)).toEqual([9, 15]);
    expect(regulationHours(43.06, 13)).toEqual([8, 16]);
  });
});

describe('shadow check', () => {
  const ring: [number, number][] = [[-5, 5], [5, 5], [5, -5], [-5, -5]]; // scene (x, z), 10 x 10 site

  it('measures distance to the boundary', () => {
    expect(distanceToRing(0, -12, ring)).toBeCloseTo(7, 12);
    expect(distanceToRing(8, -9, ring)).toBeCloseTo(5, 12); // corner: 3-4-5
  });

  it('bands points and flags those over the limit', () => {
    // 12 m block filling the site: long shadows to the north on the winter solstice.
    const tris = boxTris(-5, 5, -5, 5, 12);
    const grid = gridAround(-5, -5, 5, 5, 40, 1, 1.5);
    const h = shadowHoursCpu(tris, grid, solarSamples(35.68, -23.44, 8, 16, 10), 1 / 6);
    const c = checkShadow(h, grid, ring, { near: 3, far: 2 });
    let near = 0;
    let far = 0;
    let none = 0;
    for (const b of c.band) {
      if (b === BAND_NEAR) near++;
      else if (b === BAND_FAR) far++;
      else if (b === BAND_NONE) none++;
    }
    expect(near).toBeGreaterThan(0);
    expect(far).toBeGreaterThan(0);
    expect(none).toBeGreaterThan(0);
    // A 12 m block on a 10 m lot exceeds 3 h just north of the 5 m line.
    expect(c.maxNear).toBeGreaterThan(3);
    expect(c.pass).toBe(false);
    expect(c.overNearArea).toBeGreaterThan(0);
    // A 4 m block on the same lot is fine.
    const low = shadowHoursCpu(boxTris(-5, 5, -5, 5, 4), grid, solarSamples(35.68, -23.44, 8, 16, 10), 1 / 6);
    expect(checkShadow(low, grid, ring, { near: 3, far: 2 }).pass).toBe(true);
  });
});
