import { describe, expect, it } from 'vitest';
import {
  JGD_ZONE_COUNT,
  MULTI_ZONE_PREFECTURES,
  TWD97_TM2,
  TWD97_TM2_119,
  countryForPoint,
  createSiteFrame,
  fromProjected,
  jgdEpsg,
  jgdZoneForPrefecture,
  jgdZoneOrigin,
  localToLonLat,
  lonLatToLocal,
  projectedCrsFor,
  toProjected,
} from '@/data/crs';

/** Great-circle distance on the GRS80 mean radius; ~0.3% accurate, fine at site scale. */
function haversine(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const R = 6371008.8;
  const r = Math.PI / 180;
  const dLat = (lat2 - lat1) * r;
  const dLon = (lon2 - lon1) * r;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

describe('JGD2011 zones', () => {
  it('defines 19 zones with EPSG 6669-6687', () => {
    expect(JGD_ZONE_COUNT).toBe(19);
    expect(jgdEpsg(1)).toBe('EPSG:6669');
    expect(jgdEpsg(9)).toBe('EPSG:6677');
    expect(jgdEpsg(19)).toBe('EPSG:6687');
    expect(() => jgdEpsg(0)).toThrow();
    expect(() => jgdEpsg(20)).toThrow();
  });

  it('maps each zone origin to (0, 0)', () => {
    for (let zone = 1; zone <= JGD_ZONE_COUNT; zone++) {
      const o = jgdZoneOrigin(zone);
      const [e, n] = toProjected(jgdEpsg(zone), o.lon, o.lat);
      expect(Math.abs(e)).toBeLessThan(1e-6);
      expect(Math.abs(n)).toBeLessThan(1e-6);
    }
  });

  it('has the zone IX origin at 36N 139d50m E (Tokyo)', () => {
    const o = jgdZoneOrigin(9);
    expect(o.lat).toBe(36);
    expect(o.lon).toBeCloseTo(139 + 50 / 60, 12);
  });

  it('applies the 0.9999 scale factor on the central meridian', () => {
    const o = jgdZoneOrigin(9);
    const [, n] = toProjected(jgdEpsg(9), o.lon, o.lat + 0.01);
    // 0.01 deg of latitude at 36N on GRS80 is ~1109.6 m of meridian arc
    const arc = 1109.6;
    expect(n / arc).toBeCloseTo(0.9999, 3);
  });

  it('assigns prefectures per the 告示 table', () => {
    expect(jgdZoneForPrefecture(13)).toBe(9); // 東京
    expect(jgdZoneForPrefecture(27)).toBe(6); // 大阪
    expect(jgdZoneForPrefecture(40)).toBe(2); // 福岡
    expect(jgdZoneForPrefecture(42)).toBe(1); // 長崎
    expect(jgdZoneForPrefecture(32)).toBe(3); // 島根
    expect(jgdZoneForPrefecture(47)).toBe(15); // 沖縄本島
    for (let p = 1; p <= 47; p++) expect(jgdZoneForPrefecture(p)).toBeGreaterThan(0);
    expect(() => jgdZoneForPrefecture(48)).toThrow();
    expect(MULTI_ZONE_PREFECTURES.has(1)).toBe(true);
  });
});

describe('TWD97', () => {
  it('maps the TM2 origin (121E, equator) to (250000, 0)', () => {
    const [e, n] = toProjected(TWD97_TM2, 121, 0);
    expect(e).toBeCloseTo(250000, 6);
    expect(n).toBeCloseTo(0, 6);
  });

  it('puts Taipei near E 300 km, N 2770 km', () => {
    const [e, n] = toProjected(TWD97_TM2, 121.5645, 25.0340);
    expect(e).toBeGreaterThan(300_000);
    expect(e).toBeLessThan(310_000);
    expect(n).toBeGreaterThan(2_765_000);
    expect(n).toBeLessThan(2_775_000);
  });
});

describe('country and CRS selection', () => {
  it('detects Japan and Taiwan', () => {
    expect(countryForPoint(139.767, 35.681)).toBe('JP'); // 東京駅
    expect(countryForPoint(127.68, 26.21)).toBe('JP'); // 那覇
    expect(countryForPoint(141.35, 43.06)).toBe('JP'); // 札幌
    expect(countryForPoint(121.5645, 25.034)).toBe('TW'); // 台北
    expect(countryForPoint(120.30, 22.62)).toBe('TW'); // 高雄
    expect(countryForPoint(118.32, 24.43)).toBe('TW'); // 金門
    expect(countryForPoint(129.34, 34.42)).toBe('JP'); // 対馬
    expect(countryForPoint(130.56, 31.6)).toBe('JP'); // 鹿児島
    expect(countryForPoint(139.36, 33.11)).toBe('JP'); // 八丈島
    expect(countryForPoint(142.19, 27.09)).toBe('JP'); // 父島
    expect(countryForPoint(126.98, 37.57)).toBeNull(); // Seoul
    expect(countryForPoint(129.07, 35.18)).toBeNull(); // Busan
    expect(countryForPoint(131.89, 43.12)).toBeNull(); // Vladivostok
    expect(countryForPoint(121.47, 31.23)).toBeNull(); // Shanghai
    expect(countryForPoint(-0.12, 51.5)).toBeNull();
  });

  it('picks TWD97 TM2 by meridian band', () => {
    expect(projectedCrsFor(121.56, 25.03)?.code).toBe(TWD97_TM2);
    expect(projectedCrsFor(119.57, 23.57)?.code).toBe(TWD97_TM2_119); // 澎湖
    expect(projectedCrsFor(118.32, 24.43)?.code).toBe(TWD97_TM2_119); // 金門
  });

  it('falls back to the nearest JGD zone and marks it approximate', () => {
    const tokyo = projectedCrsFor(139.767, 35.681);
    expect(tokyo?.zone).toBe(9);
    expect(tokyo?.approximate).toBe(true);
    expect(projectedCrsFor(135.50, 34.69)?.zone).toBe(6); // 大阪
    expect(projectedCrsFor(130.40, 33.59)?.zone).toBe(2); // 福岡
    expect(projectedCrsFor(127.68, 26.21)?.zone).toBe(15); // 那覇
  });

  it('uses the prefecture hint when given', () => {
    const r = projectedCrsFor(139.767, 35.681, { prefectureCode: 13 });
    expect(r?.zone).toBe(9);
    expect(r?.approximate).toBe(true); // 東京都 is multi-zone
    expect(projectedCrsFor(135.5, 34.69, { prefectureCode: 27 })?.approximate).toBe(false);
  });
});

describe('site frame', () => {
  it('round-trips lon/lat <-> projected to well under a millimetre', () => {
    const [e, n] = toProjected(jgdEpsg(9), 139.767125, 35.681236);
    const [lon, lat] = fromProjected(jgdEpsg(9), e, n);
    expect(Math.abs(lon - 139.767125)).toBeLessThan(1e-9);
    expect(Math.abs(lat - 35.681236)).toBeLessThan(1e-9);
  });

  it('puts the origin at (0, 0) with x east and z south', () => {
    const f = createSiteFrame(139.767125, 35.681236);
    const [x0, z0] = lonLatToLocal(f, 139.767125, 35.681236);
    expect(Math.abs(x0)).toBeLessThan(1e-6);
    expect(Math.abs(z0)).toBeLessThan(1e-6);
    const [xe, ze] = lonLatToLocal(f, 139.768125, 35.681236);
    expect(xe).toBeGreaterThan(80); // 0.001 deg east ~ 90 m
    expect(Math.abs(ze)).toBeLessThan(1);
    const [, zn] = lonLatToLocal(f, 139.767125, 35.682236);
    expect(zn).toBeLessThan(-100); // north is -z
  });

  it('preserves site-scale distances (500 m) within 0.5%', () => {
    for (const [lon, lat] of [
      [139.767, 35.681],
      [121.5645, 25.034],
      [141.35, 43.06],
    ] as const) {
      const f = createSiteFrame(lon, lat);
      const lon2 = lon + 0.004;
      const lat2 = lat + 0.003;
      const [x, z] = lonLatToLocal(f, lon2, lat2);
      const local = Math.hypot(x, z);
      const ref = haversine(lon, lat, lon2, lat2);
      expect(Math.abs(local / ref - 1)).toBeLessThan(0.005);
    }
  });

  it('inverts local -> lon/lat', () => {
    const f = createSiteFrame(121.5645, 25.034);
    const [lon, lat] = localToLonLat(f, 123.4, -56.7);
    const [x, z] = lonLatToLocal(f, lon, lat);
    expect(x).toBeCloseTo(123.4, 6);
    expect(z).toBeCloseTo(-56.7, 6);
  });

  it('works outside coverage with a local TM', () => {
    const f = createSiteFrame(-0.1276, 51.5072);
    expect(f.country).toBeNull();
    const [x, z] = lonLatToLocal(f, -0.1276, 51.5072);
    expect(Math.abs(x)).toBeLessThan(1e-6);
    expect(Math.abs(z)).toBeLessThan(1e-6);
  });
});
