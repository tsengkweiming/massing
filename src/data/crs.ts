/**
 * Coordinate reference systems. Every lon/lat <-> metre conversion in the
 * project goes through this module (CLAUDE.md: "轉換集中在 src/data/crs.ts").
 *
 * - Japan: JGD2011 平面直角座標系, zones I-XIX (EPSG:6669-6687).
 *   Zone origins and the prefecture assignment follow 平成14年国土交通省告示第9号
 *   (平面直角座標系の原点・適用区域), as published by 国土地理院.
 * - Taiwan: TWD97 TM2 (EPSG:3826, central meridian 121E) for Taiwan island,
 *   EPSG:3825 (119E) for Penghu, Kinmen and Matsu.
 * - Lon/lat input is WGS84. JGD2011 and TWD97 are both ITRF-based on GRS80;
 *   the offset to WGS84 is centimetre-level, so towgs84 = 0 is used.
 *
 * Local site frame (what the scene, solvers and zoning code see):
 *   origin  = site centre, in the projected CRS
 *   x       = east  (m)
 *   y       = up    (m, three.js convention)
 *   z       = south (m), i.e. north is -z
 * so a right-handed three.js scene viewed from above has north up the screen
 * when the camera looks down -y with its up vector at -z.
 */

import proj4 from 'proj4';

export const WGS84 = 'EPSG:4326';

interface ZoneDef {
  /** Roman numeral as used in Japanese documents. */
  roman: string;
  latDeg: number;
  /** Origin longitude as [degrees, minutes]. */
  lon: [number, number];
}

/** JGD2011 plane rectangular zones I-XIX; index 0 = zone I (EPSG:6669). */
const JGD_ZONES: readonly ZoneDef[] = [
  { roman: 'I', latDeg: 33, lon: [129, 30] },
  { roman: 'II', latDeg: 33, lon: [131, 0] },
  { roman: 'III', latDeg: 36, lon: [132, 10] },
  { roman: 'IV', latDeg: 33, lon: [133, 30] },
  { roman: 'V', latDeg: 36, lon: [134, 20] },
  { roman: 'VI', latDeg: 36, lon: [136, 0] },
  { roman: 'VII', latDeg: 36, lon: [137, 10] },
  { roman: 'VIII', latDeg: 36, lon: [138, 30] },
  { roman: 'IX', latDeg: 36, lon: [139, 50] },
  { roman: 'X', latDeg: 40, lon: [140, 50] },
  { roman: 'XI', latDeg: 44, lon: [140, 15] },
  { roman: 'XII', latDeg: 44, lon: [142, 15] },
  { roman: 'XIII', latDeg: 44, lon: [144, 15] },
  { roman: 'XIV', latDeg: 26, lon: [142, 0] },
  { roman: 'XV', latDeg: 26, lon: [127, 30] },
  { roman: 'XVI', latDeg: 26, lon: [124, 0] },
  { roman: 'XVII', latDeg: 26, lon: [131, 0] },
  { roman: 'XVIII', latDeg: 20, lon: [136, 0] },
  { roman: 'XIX', latDeg: 26, lon: [154, 0] },
];

export const JGD_ZONE_COUNT = JGD_ZONES.length;

export function jgdZoneOrigin(zone: number): { lat: number; lon: number; roman: string } {
  const z = JGD_ZONES[zone - 1];
  if (!z) throw new Error(`JGD2011 zone must be 1-19, got ${zone}`);
  return { lat: z.latDeg, lon: z.lon[0] + z.lon[1] / 60, roman: z.roman };
}

export function jgdEpsg(zone: number): string {
  jgdZoneOrigin(zone);
  return `EPSG:${6668 + zone}`;
}

export const TWD97_TM2 = 'EPSG:3826';
export const TWD97_TM2_119 = 'EPSG:3825';

let registered = false;

/** Register the project CRS definitions with proj4 (idempotent). */
export function registerCrsDefinitions(): void {
  if (registered) return;
  for (let zone = 1; zone <= JGD_ZONES.length; zone++) {
    const o = jgdZoneOrigin(zone);
    proj4.defs(
      jgdEpsg(zone),
      `+proj=tmerc +lat_0=${o.lat} +lon_0=${o.lon} +k=0.9999 +x_0=0 +y_0=0 ` +
        '+ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
    );
  }
  proj4.defs(
    TWD97_TM2,
    '+proj=tmerc +lat_0=0 +lon_0=121 +k=0.9999 +x_0=250000 +y_0=0 ' +
      '+ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
  );
  proj4.defs(
    TWD97_TM2_119,
    '+proj=tmerc +lat_0=0 +lon_0=119 +k=0.9999 +x_0=250000 +y_0=0 ' +
      '+ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
  );
  registered = true;
}

/**
 * Prefecture (JIS X 0401 code 1-47) -> JGD2011 zone, per 平成14年国土交通省告示第9号.
 * Prefectures split across several zones map to the zone of their main
 * territory; MULTI_ZONE_PREFECTURES lists them so callers can warn.
 */
const PREFECTURE_ZONE: Readonly<Record<number, number>> = {
  1: 12, // 北海道: XI / XII / XIII by 振興局; XII covers 札幌
  2: 10, 3: 10, 4: 10, 5: 10, 6: 10,
  7: 9, 8: 9, 9: 9, 10: 9, 11: 9, 12: 9,
  13: 9, // 東京都: IX for the mainland and 伊豆諸島; XIV / XVIII / XIX for 小笠原 etc.
  14: 9,
  15: 8,
  16: 7, 17: 7,
  18: 6,
  19: 8, 20: 8,
  21: 7,
  22: 8,
  23: 7,
  24: 6, 25: 6, 26: 6, 27: 6,
  28: 5,
  29: 6, 30: 6,
  31: 5,
  32: 3,
  33: 5,
  34: 3, 35: 3,
  36: 4, 37: 4, 38: 4, 39: 4,
  40: 2, 41: 2,
  42: 1,
  43: 2, 44: 2, 45: 2,
  46: 2, // 鹿児島県: II for the mainland; I for the islands south-west of it (奄美 etc.)
  47: 15, // 沖縄県: XV for 沖縄本島; XVI 先島, XVII 大東
};

export const MULTI_ZONE_PREFECTURES: ReadonlySet<number> = new Set([1, 13, 46, 47]);

export function jgdZoneForPrefecture(prefectureCode: number): number {
  const z = PREFECTURE_ZONE[prefectureCode];
  if (z === undefined) throw new Error(`unknown prefecture code ${prefectureCode}`);
  return z;
}

export type Country = 'JP' | 'TW';

/** [minLon, minLat, maxLon, maxLat] */
type Box = readonly [number, number, number, number];

const TW_BOXES: readonly Box[] = [
  [118.0, 21.8, 122.3, 26.4], // Taiwan, Penghu, Kinmen, Matsu
];

const JP_BOXES: readonly Box[] = [
  [128.5, 30.9, 132.2, 34.75], // Kyushu, Goto, Tsushima (stops short of Busan)
  [130.8, 32.7, 146.0, 41.6], // Honshu, Shikoku (east of the Korean coast)
  [139.3, 41.3, 146.0, 45.6], // Hokkaido (south of the Primorye coast)
  [122.9, 24.0, 131.4, 30.9], // Nansei islands: Okinawa, Amami, Sakishima, Daito
  [139.0, 29.7, 140.5, 32.7], // Izu islands
  [136.0, 20.0, 154.0, 27.8], // Ogasawara, Okinotorishima, Minamitorishima
];

function inBoxes(boxes: readonly Box[], lon: number, lat: number): boolean {
  return boxes.some(([x0, y0, x1, y1]) => lon >= x0 && lon <= x1 && lat >= y0 && lat <= y1);
}

/**
 * Coarse country test by bounding boxes, good enough to pick a CRS and to
 * tell the user a site is outside coverage. Not a border: some foreign
 * territory falls inside a box (e.g. 鬱陵島 in the Honshu box) and some
 * Japanese sea area falls outside. Data availability is decided by the
 * coverage manifest, not by this function.
 */
export function countryForPoint(lon: number, lat: number): Country | null {
  if (inBoxes(TW_BOXES, lon, lat)) return 'TW';
  if (inBoxes(JP_BOXES, lon, lat)) return 'JP';
  return null;
}

/**
 * Pick a projected CRS for a point.
 *
 * Japan: when the prefecture is known use the official zone; otherwise fall
 * back to the zone whose origin is nearest. The fallback can pick the
 * neighbouring zone near a boundary. That only costs a scale error of about
 * 1e-4 inside the site frame, but data delivered in a specific zone (e.g. 基盤地図情報)
 * must be reprojected with the zone it was published in, not this guess.
 */
export function projectedCrsFor(
  lon: number,
  lat: number,
  hint?: { prefectureCode?: number },
): { code: string; country: Country; zone?: number; approximate: boolean } | null {
  const country = countryForPoint(lon, lat);
  if (country === 'TW') {
    return { code: lon < 120 ? TWD97_TM2_119 : TWD97_TM2, country, approximate: false };
  }
  if (country === 'JP') {
    if (hint?.prefectureCode !== undefined) {
      const zone = jgdZoneForPrefecture(hint.prefectureCode);
      return {
        code: jgdEpsg(zone),
        country,
        zone,
        approximate: MULTI_ZONE_PREFECTURES.has(hint.prefectureCode),
      };
    }
    let best = 1;
    let bestD = Infinity;
    for (let zone = 1; zone <= JGD_ZONES.length; zone++) {
      const o = jgdZoneOrigin(zone);
      const dLon = (lon - o.lon) * Math.cos((lat * Math.PI) / 180);
      const dLat = lat - o.lat;
      // Distance to the central meridian dominates the TM scale error, so
      // weight longitude more than latitude.
      const d = 4 * dLon * dLon + dLat * dLat;
      if (d < bestD) {
        bestD = d;
        best = zone;
      }
    }
    return { code: jgdEpsg(best), country, zone: best, approximate: true };
  }
  return null;
}

/** lon/lat (WGS84) -> projected [easting, northing] in metres. */
export function toProjected(code: string, lon: number, lat: number): [number, number] {
  registerCrsDefinitions();
  const [e, n] = proj4(WGS84, code, [lon, lat]);
  return [e as number, n as number];
}

/** Projected [easting, northing] -> lon/lat (WGS84). */
export function fromProjected(code: string, easting: number, northing: number): [number, number] {
  registerCrsDefinitions();
  const [lon, lat] = proj4(code, WGS84, [easting, northing]);
  return [lon as number, lat as number];
}

export interface SiteFrame {
  /** Projected CRS the frame is anchored in. */
  crs: string;
  country: Country | null;
  /** Site centre in lon/lat. */
  originLonLat: [number, number];
  /** Site centre in the projected CRS. */
  originProjected: [number, number];
  /** True when the CRS was guessed from location rather than an authoritative zone. */
  approximate: boolean;
}

/**
 * Build a site-centred local frame. Outside Japan/Taiwan a local transverse
 * Mercator on the site meridian is used so the tool still works for testing.
 */
export function createSiteFrame(
  lon: number,
  lat: number,
  hint?: { prefectureCode?: number },
): SiteFrame {
  registerCrsDefinitions();
  const picked = projectedCrsFor(lon, lat, hint);
  let crs: string;
  if (picked) {
    crs = picked.code;
  } else {
    crs = `LOCAL_TM:${lon.toFixed(6)},${lat.toFixed(6)}`;
    proj4.defs(crs, `+proj=tmerc +lat_0=${lat} +lon_0=${lon} +k=1 +x_0=0 +y_0=0 +ellps=WGS84 +units=m +no_defs`);
  }
  return {
    crs,
    country: picked?.country ?? null,
    originLonLat: [lon, lat],
    originProjected: toProjected(crs, lon, lat),
    approximate: picked?.approximate ?? true,
  };
}

/** lon/lat -> local [x (east), z (south)] in metres. */
export function lonLatToLocal(frame: SiteFrame, lon: number, lat: number): [number, number] {
  const [e, n] = toProjected(frame.crs, lon, lat);
  return [e - frame.originProjected[0], -(n - frame.originProjected[1])];
}

/** Local [x (east), z (south)] -> lon/lat. */
export function localToLonLat(frame: SiteFrame, x: number, z: number): [number, number] {
  return fromProjected(frame.crs, x + frame.originProjected[0], frame.originProjected[1] - z);
}
