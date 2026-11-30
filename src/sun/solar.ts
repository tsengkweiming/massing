/**
 * Solar position.
 *
 * - solarPosition(date, lat, lon): NOAA General Solar Position algorithm
 *   (NOAA Global Monitoring Division "Solar Calculations" spreadsheet), good
 *   to about 0.01° for 1800–2100. Used for arbitrary dates and clock times.
 * - sunAtSolarTime(lat, decl, hours): position from apparent (true) solar
 *   time, as 日影規制 prescribes: 冬至日の真太陽時 8 時から 16 時
 *   (建築基準法第56条の2). No longitude or equation of time needed.
 *
 * Angles in degrees; azimuth clockwise from north.
 */

const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;

export interface SunPosition {
  elevation: number;
  azimuth: number;
  declination: number;
}

/** Declination used for 冬至日 (winter solstice). */
export const WINTER_SOLSTICE_DECLINATION = -23.44;

function julianDay(date: Date): number {
  return date.getTime() / 86400000 + 2440587.5;
}

function horizontal(latDeg: number, declDeg: number, hourAngleDeg: number): { elevation: number; azimuth: number } {
  const lat = latDeg * RAD;
  const dec = declDeg * RAD;
  const ha = hourAngleDeg * RAD;
  const sinEl = Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(ha);
  const el = Math.asin(Math.max(-1, Math.min(1, sinEl)));
  // Azimuth from north, clockwise: atan2(-sin H cos d, cos lat sin d - sin lat cos d cos H)
  const az = Math.atan2(-Math.sin(ha) * Math.cos(dec), Math.cos(lat) * Math.sin(dec) - Math.sin(lat) * Math.cos(dec) * Math.cos(ha));
  return { elevation: el * DEG, azimuth: ((az * DEG) % 360 + 360) % 360 };
}

export function solarPosition(date: Date, latDeg: number, lonDeg: number): SunPosition {
  const jd = julianDay(date);
  const T = (jd - 2451545) / 36525;
  const L0 = (((280.46646 + T * (36000.76983 + T * 0.0003032)) % 360) + 360) % 360;
  const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
  const Mr = M * RAD;
  const C = Math.sin(Mr) * (1.914602 - T * (0.004817 + 0.000014 * T)) + Math.sin(2 * Mr) * (0.019993 - 0.000101 * T) + Math.sin(3 * Mr) * 0.000289;
  const trueLong = L0 + C;
  const omega = 125.04 - 1934.136 * T;
  const lambda = trueLong - 0.00569 - 0.00478 * Math.sin(omega * RAD);
  const eps0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
  const eps = eps0 + 0.00256 * Math.cos(omega * RAD);
  const decl = Math.asin(Math.sin(eps * RAD) * Math.sin(lambda * RAD)) * DEG;
  const y = Math.tan((eps / 2) * RAD) ** 2;
  const L0r = L0 * RAD;
  const eqTime = 4 * DEG * (y * Math.sin(2 * L0r) - 2 * e * Math.sin(Mr) + 4 * e * y * Math.sin(Mr) * Math.cos(2 * L0r) - 0.5 * y * y * Math.sin(4 * L0r) - 1.25 * e * e * Math.sin(2 * Mr));
  const minutesUtc = date.getUTCHours() * 60 + date.getUTCMinutes() + date.getUTCSeconds() / 60;
  const trueSolarMinutes = (((minutesUtc + eqTime + 4 * lonDeg) % 1440) + 1440) % 1440;
  const hourAngle = trueSolarMinutes / 4 - 180;
  return { ...horizontal(latDeg, decl, hourAngle), declination: decl };
}

/** Sun position at apparent solar time `hours` (12 = solar noon). */
export function sunAtSolarTime(latDeg: number, declDeg: number, hours: number): SunPosition {
  return { ...horizontal(latDeg, declDeg, 15 * (hours - 12)), declination: declDeg };
}

/** Unit vector toward the sun in the scene frame (x east, y up, z south). */
export function sunVector(p: { elevation: number; azimuth: number }): [number, number, number] {
  const el = p.elevation * RAD;
  const az = p.azimuth * RAD;
  const east = Math.cos(el) * Math.sin(az);
  const north = Math.cos(el) * Math.cos(az);
  return [east, Math.sin(el), -north];
}

export interface SunSample {
  /** Apparent solar time (h). */
  hours: number;
  dir: [number, number, number];
  elevation: number;
  azimuth: number;
}

/**
 * Midpoint samples over [from, to] hours of solar time: with a 10-minute step
 * on 8–16 h there are 48 samples at 8:05, 8:15, ..., each worth 1/6 h.
 * Samples with the sun below the horizon are dropped.
 */
export function solarSamples(latDeg: number, declDeg: number, from: number, to: number, stepMinutes = 10): SunSample[] {
  const n = Math.round(((to - from) * 60) / stepMinutes);
  const out: SunSample[] = [];
  for (let k = 0; k < n; k++) {
    const hours = from + ((k + 0.5) * stepMinutes) / 60;
    const p = sunAtSolarTime(latDeg, declDeg, hours);
    if (p.elevation <= 0) continue;
    out.push({ hours, dir: sunVector(p), elevation: p.elevation, azimuth: p.azimuth });
  }
  return out;
}
