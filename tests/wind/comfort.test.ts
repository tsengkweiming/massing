import { describe, expect, it } from 'vitest';
import { LAWSON, lawsonClass, speedColor, summarizeRatios } from '@/wind/comfort';

describe('Lawson comfort classes', () => {
  it('has increasing thresholds ending at infinity', () => {
    for (let k = 1; k < LAWSON.length; k++) expect(LAWSON[k].maxSpeed).toBeGreaterThan(LAWSON[k - 1].maxSpeed);
    expect(LAWSON[LAWSON.length - 1].maxSpeed).toBe(Infinity);
  });

  it('classifies speeds at and around the thresholds', () => {
    expect(lawsonClass(0).id).toBe('sitting');
    expect(lawsonClass(4).id).toBe('sitting');
    expect(lawsonClass(4.01).id).toBe('standing');
    expect(lawsonClass(7.9).id).toBe('strolling');
    expect(lawsonClass(10).id).toBe('walking');
    expect(lawsonClass(25).id).toBe('uncomfortable');
  });
});

describe('speed colour map', () => {
  it('clamps and interpolates', () => {
    expect(speedColor(-1)).toEqual(speedColor(0));
    expect(speedColor(2)).toEqual(speedColor(1));
    const mid = speedColor(0.175);
    expect(mid[0]).toBeCloseTo(35, 6);
  });
});

describe('summarizeRatios', () => {
  it('skips solids and masked columns, reports shares and percentiles', () => {
    const r = new Float32Array([0.2, 0.5, 0.9, 1.5, -1, 0.3]);
    const s = summarizeRatios(r, 10);
    expect(s.count).toBe(5);
    // speeds 2, 5, 9, 15, 3 m/s -> sitting 2, standing 1, walking 1, uncomfortable 1
    expect(s.shares['sitting']).toBeCloseTo(0.4, 12);
    expect(s.shares['standing']).toBeCloseTo(0.2, 12);
    expect(s.shares['walking']).toBeCloseTo(0.2, 12);
    expect(s.shares['uncomfortable']).toBeCloseTo(0.2, 12);
    expect(s.meanRatio).toBeCloseTo((0.2 + 0.5 + 0.9 + 1.5 + 0.3) / 5, 6);
    expect(s.p95Ratio).toBeCloseTo(1.5, 6);
    const masked = summarizeRatios(r, 10, (k) => k < 2);
    expect(masked.count).toBe(2);
  });
});
