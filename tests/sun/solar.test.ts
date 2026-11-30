import { describe, expect, it } from 'vitest';
import { WINTER_SOLSTICE_DECLINATION, solarPosition, solarSamples, sunAtSolarTime, sunVector } from '@/sun/solar';

const TOKYO = { lat: 35.6812, lon: 139.7671 };

describe('solar position (NOAA)', () => {
  it('declination near the solstices and equinox', () => {
    expect(solarPosition(new Date('2026-12-21T03:00:00Z'), TOKYO.lat, TOKYO.lon).declination).toBeCloseTo(-23.44, 1);
    expect(solarPosition(new Date('2026-06-21T03:00:00Z'), TOKYO.lat, TOKYO.lon).declination).toBeCloseTo(23.44, 1);
    expect(Math.abs(solarPosition(new Date('2026-03-20T12:00:00Z'), 0, 0).declination)).toBeLessThan(0.5);
  });

  it('Tokyo winter solstice: highest elevation 90 - lat + decl, due south, near 11:38 JST', () => {
    let best = { el: -90, az: 0, minute: 0 };
    for (let m = 0; m < 24 * 60; m++) {
      const d = new Date(Date.UTC(2026, 11, 21, 0, 0) + (m - 9 * 60) * 60000); // JST minutes since midnight
      const p = solarPosition(d, TOKYO.lat, TOKYO.lon);
      if (p.elevation > best.el) best = { el: p.elevation, az: p.azimuth, minute: m };
    }
    expect(best.el).toBeCloseTo(90 - TOKYO.lat - 23.44, 0);
    expect(best.az).toBeGreaterThan(178);
    expect(best.az).toBeLessThan(182);
    // Solar noon in Tokyo in late December is about 11:38 JST (135E meridian, EoT about +2 min).
    expect(best.minute).toBeGreaterThan(11 * 60 + 33);
    expect(best.minute).toBeLessThan(11 * 60 + 43);
  });
});

describe('true solar time positions', () => {
  it('noon is due south at 90 - lat + decl', () => {
    const p = sunAtSolarTime(35.68, WINTER_SOLSTICE_DECLINATION, 12);
    expect(p.azimuth).toBeCloseTo(180, 6);
    expect(p.elevation).toBeCloseTo(90 - 35.68 - 23.44, 6);
  });

  it('morning and afternoon are mirror images about the meridian', () => {
    const am = sunAtSolarTime(35.68, -23.44, 9);
    const pm = sunAtSolarTime(35.68, -23.44, 15);
    expect(am.elevation).toBeCloseTo(pm.elevation, 9);
    expect(am.azimuth + pm.azimuth).toBeCloseTo(360, 9);
    expect(am.azimuth).toBeLessThan(180); // south-east in the morning
  });

  it('48 midpoint samples over 8-16 h, all above the horizon in Tokyo', () => {
    const s = solarSamples(35.68, -23.44, 8, 16, 10);
    expect(s).toHaveLength(48);
    expect(s[0].hours).toBeCloseTo(8 + 5 / 60, 9);
    expect(s.every((x) => x.elevation > 0)).toBe(true);
  });

  it('sun vector points up and toward the azimuth', () => {
    const v = sunVector({ elevation: 30, azimuth: 180 }); // due south
    expect(v[1]).toBeCloseTo(0.5, 9);
    expect(v[2]).toBeGreaterThan(0); // +z is south
    expect(Math.abs(v[0])).toBeLessThan(1e-12);
    expect(Math.hypot(...v)).toBeCloseTo(1, 12);
  });
});
