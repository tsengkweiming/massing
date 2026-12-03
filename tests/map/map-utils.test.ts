import { describe, expect, it } from 'vitest';
import { createSiteFrame } from '@/data/crs';
import {
  type LonLat,
  bboxOf,
  circleRing,
  distanceM,
  isSelfIntersecting,
  normalizeRing,
  polygonArea,
  rectFromCorners,
  ringCenter,
  ringToLocal,
} from '@/map/geometry';
import { parseCoordinates } from '@/map/parse-coords';
import { parseGeoJson, parseKml, parseSiteFile } from '@/map/import';
import { checkAreaLimits, formatArea } from '@/map/limits';
import { dedupeResults, featureKind, mapPhotonFeature } from '@/map/search';
import { evaluateCoverage, validateManifest } from '@/data/coverage';

const TOKYO: LonLat = [139.767125, 35.681236];

function areaOf(ring: LonLat[]): number {
  const [lon, lat] = ringCenter(ring);
  return polygonArea(ringToLocal(createSiteFrame(lon, lat), ring));
}

describe('geometry', () => {
  it('shoelace area of a unit square and a triangle', () => {
    expect(polygonArea([[0, 0], [10, 0], [10, 10], [0, 10]])).toBe(100);
    expect(polygonArea([[0, 0], [0, 10], [10, 10], [10, 0]])).toBe(100); // orientation independent
    expect(polygonArea([[0, 0], [4, 0], [0, 3]])).toBe(6);
  });

  it('builds a north-aligned rectangle with the expected area', () => {
    // ~200 m east, ~150 m north of Tokyo Station
    const b: LonLat = [TOKYO[0] + 0.0022, TOKYO[1] + 0.00135];
    const ring = rectFromCorners(TOKYO, b);
    expect(ring).toHaveLength(4);
    const w = distanceM(ring[0], ring[1]);
    const h = distanceM(ring[1], ring[2]);
    expect(areaOf(ring) / (w * h)).toBeCloseTo(1, 3);
    // Same latitude along the south edge, same longitude along the east edge.
    expect(ring[0][1]).toBeCloseTo(ring[1][1], 4);
    expect(ring[1][0]).toBeCloseTo(ring[2][0], 4);
  });

  it('approximates a circle: area within 0.2% of pi r^2', () => {
    const r = 250;
    const ring = circleRing(TOKYO, r, 64);
    expect(ring).toHaveLength(64);
    expect(areaOf(ring) / (Math.PI * r * r)).toBeGreaterThan(0.998);
    expect(areaOf(ring) / (Math.PI * r * r)).toBeLessThan(1.0);
    for (const p of ring) expect(distanceM(TOKYO, p)).toBeCloseTo(r, 0);
  });

  it('detects self-intersection (bow tie) and accepts simple polygons', () => {
    expect(isSelfIntersecting([[0, 0], [10, 10], [10, 0], [0, 10]])).toBe(true);
    expect(isSelfIntersecting([[0, 0], [10, 0], [10, 10], [0, 10]])).toBe(false);
    expect(isSelfIntersecting([[0, 0], [10, 0], [5, 3], [10, 10], [0, 10]])).toBe(false); // concave
  });

  it('normalises closing and duplicate vertices', () => {
    expect(normalizeRing([[0, 0], [1, 0], [1, 0], [1, 1], [0, 0]])).toEqual([[0, 0], [1, 0], [1, 1]]);
  });

  it('computes bounding boxes', () => {
    expect(bboxOf([[1, 5], [3, 2], [2, 7]])).toEqual([1, 2, 3, 7]);
  });
});

describe('parseCoordinates', () => {
  it('reads decimal lat, lon and lon, lat', () => {
    expect(parseCoordinates('35.681236, 139.767125')).toEqual({ lat: 35.681236, lon: 139.767125 });
    expect(parseCoordinates('139.767125 35.681236')).toEqual({ lat: 35.681236, lon: 139.767125 });
    expect(parseCoordinates('25.0340，121.5645')).toEqual({ lat: 25.034, lon: 121.5645 });
    expect(parseCoordinates('-33.86, 151.21')).toEqual({ lat: -33.86, lon: 151.21 });
  });

  it('reads DMS with hemisphere letters in either order', () => {
    const a = parseCoordinates(`35°40'52.5"N 139°46'1.6"E`);
    expect(a?.lat).toBeCloseTo(35 + 40 / 60 + 52.5 / 3600, 9);
    expect(a?.lon).toBeCloseTo(139 + 46 / 60 + 1.6 / 3600, 9);
    const b = parseCoordinates(`139°46'1.6"E 35°40'52.5"N`);
    expect(b?.lat).toBeCloseTo(a!.lat, 9);
    expect(b?.lon).toBeCloseTo(a!.lon, 9);
    const s = parseCoordinates(`33°52'S 151°12'E`);
    expect(s?.lat).toBeCloseTo(-(33 + 52 / 60), 9);
  });

  it('reads Japanese / Chinese DMS', () => {
    const j = parseCoordinates('北緯35度40分52秒 東経139度46分2秒');
    expect(j?.lat).toBeCloseTo(35 + 40 / 60 + 52 / 3600, 9);
    expect(j?.lon).toBeCloseTo(139 + 46 / 60 + 2 / 3600, 9);
    const t = parseCoordinates('東經121度33分52秒 北緯25度2分2秒');
    expect(t?.lat).toBeCloseTo(25 + 2 / 60 + 2 / 3600, 9);
    expect(t?.lon).toBeCloseTo(121 + 33 / 60 + 52 / 3600, 9);
  });

  it('rejects text and out-of-range values', () => {
    expect(parseCoordinates('東京駅')).toBeNull();
    expect(parseCoordinates('世田谷区 3-1')).toBeNull();
    expect(parseCoordinates('95, 200')).toBeNull();
    expect(parseCoordinates(`35°70'N 139°46'E`)).toBeNull();
    expect(parseCoordinates('')).toBeNull();
  });
});

describe('site file import', () => {
  const square = [
    [139.76, 35.68],
    [139.77, 35.68],
    [139.77, 35.69],
    [139.76, 35.69],
    [139.76, 35.68],
  ];

  it('reads a GeoJSON Feature polygon and drops the closing vertex', () => {
    const r = parseGeoJson(
      JSON.stringify({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [square] } }),
    );
    expect(r.ring).toHaveLength(4);
    expect(r.warnings).toEqual([]);
  });

  it('picks the largest polygon of a MultiPolygon and warns about holes', () => {
    const small = [
      [139.0, 35.0],
      [139.001, 35.0],
      [139.001, 35.001],
      [139.0, 35.0],
    ];
    const hole = [
      [139.762, 35.682],
      [139.764, 35.682],
      [139.764, 35.684],
      [139.762, 35.682],
    ];
    const r = parseGeoJson(
      JSON.stringify({
        type: 'FeatureCollection',
        features: [
          { type: 'Feature', geometry: { type: 'MultiPolygon', coordinates: [[small], [square, hole]] } },
        ],
      }),
    );
    expect(r.ring[0]).toEqual([139.76, 35.68]);
    expect(r.warnings.some((w) => w.includes('largest'))).toBe(true);
    expect(r.warnings.some((w) => w.includes('inner rings'))).toBe(true);
  });

  it('rejects projected GeoJSON, empty files and broken JSON', () => {
    expect(() =>
      parseGeoJson(
        JSON.stringify({
          type: 'FeatureCollection',
          crs: { type: 'name', properties: { name: 'urn:ogc:def:crs:EPSG::6677' } },
          features: [{ type: 'Feature', geometry: { type: 'Polygon', coordinates: [square] } }],
        }),
      ),
    ).toThrow(/WGS84/);
    expect(() => parseGeoJson('{"type":"FeatureCollection","features":[]}')).toThrow();
    expect(() => parseGeoJson('{nope')).toThrow(/JSON/);
  });

  it('reads KML with namespaces and altitude', () => {
    const kml = `<?xml version="1.0"?>
      <kml:kml xmlns:kml="http://www.opengis.net/kml/2.2"><kml:Document><kml:Placemark>
        <kml:Polygon><kml:outerBoundaryIs><kml:LinearRing><kml:coordinates>
          139.76,35.68,0 139.77,35.68,0
          139.77,35.69,0 139.76,35.69,0 139.76,35.68,0
        </kml:coordinates></kml:LinearRing></kml:outerBoundaryIs></kml:Polygon>
      </kml:Placemark></kml:Document></kml:kml>`;
    const r = parseKml(kml);
    expect(r.ring).toEqual([
      [139.76, 35.68],
      [139.77, 35.68],
      [139.77, 35.69],
      [139.76, 35.69],
    ]);
    expect(parseSiteFile('site.KML', kml).ring).toHaveLength(4);
  });
});

describe('limits', () => {
  it('flags analyses whose area budget is exceeded', () => {
    const r = checkAreaLimits(2_000_000);
    expect(r.find((l) => l.key === 'wind')?.ok).toBe(false);
    expect(r.find((l) => l.key === 'shadow')?.ok).toBe(true);
    expect(checkAreaLimits(500_000).every((l) => l.ok)).toBe(true);
  });

  it('formats areas', () => {
    expect(formatArea(12_345.6)).toBe('12,346 m²');
    expect(formatArea(1_234_567)).toBe('1.23 km²');
  });
});

describe('Photon mapping', () => {
  it('maps a Japanese result with extent', () => {
    const r = mapPhotonFeature({
      geometry: { type: 'Point', coordinates: [139.767, 35.681] },
      properties: {
        name: '東京駅',
        countrycode: 'JP',
        osm_key: 'railway',
        osm_value: 'station',
        city: '千代田区',
        state: '東京都',
        country: '日本',
        extent: [139.76, 35.69, 139.77, 35.67],
      },
    });
    expect(r?.label).toBe('東京駅');
    expect(r?.kind).toBe('Station');
    expect(r?.detail).toBe('千代田区, 東京都, 日本'); // names come from OSM as given
    expect(r?.bbox).toEqual([139.76, 35.67, 139.77, 35.69]);
  });

  it('dedupes the same place reported by several OSM objects', () => {
    const a = { label: '台北車站', kind: 'Station', detail: '中正區', center: [121.5175, 25.0462] as LonLat, source: 'photon' as const };
    const mrt = { ...a, center: [121.5143, 25.0485] as LonLat }; // ~380 m away, same name and kind
    const building = { ...a, kind: 'Building', center: [121.5143, 25.0487] as LonLat };
    const far = { ...a, center: [121.6, 25.1] as LonLat };
    const other = { ...a, label: '臺北車站' };
    expect(dedupeResults([a, mrt, building, far, other])).toEqual([a, building, far, other]);
  });

  it('labels OSM feature types', () => {
    expect(featureKind('railway', 'station')).toBe('Station');
    expect(featureKind('highway', 'steps')).toBe('Footpath');
    expect(featureKind('highway', 'residential')).toBe('Road');
    expect(featureKind('building', 'yes')).toBe('Building');
    expect(featureKind('craft', 'brewery')).toBe('');
  });

  it('drops results outside Japan / Taiwan and malformed ones', () => {
    expect(
      mapPhotonFeature({ geometry: { type: 'Point', coordinates: [126.9, 37.5] }, properties: { name: 'x', countrycode: 'KR' } }),
    ).toBeNull();
    expect(mapPhotonFeature({ properties: { name: 'x', countrycode: 'JP' } })).toBeNull();
  });
});

describe('coverage', () => {
  const manifest = validateManifest({
    version: 1,
    packs: [
      {
        id: 'tokyo-chiyoda',
        name: 'Chiyoda',
        country: 'JP',
        bbox: [139.73, 35.66, 139.79, 35.70],
        layers: { buildings: { source: 'PLATEAU LOD2' }, terrain: { source: 'DEM5A' } },
      },
    ],
  });

  it('reports available / partial / missing per layer', () => {
    const inside = evaluateCoverage(manifest, [139.76, 35.68, 139.77, 35.69]);
    expect(inside.buildings.status).toBe('available');
    expect(inside.zoning.status).toBe('missing');
    const edge = evaluateCoverage(manifest, [139.78, 35.68, 139.80, 35.69]);
    expect(edge.buildings.status).toBe('partial');
    const away = evaluateCoverage(manifest, [121.5, 25.0, 121.6, 25.1]);
    expect(away.buildings.status).toBe('missing');
  });

  it('rejects malformed manifests', () => {
    expect(() => validateManifest({ version: 2, packs: [] })).toThrow();
    expect(() => validateManifest({ version: 1, packs: [{ id: 'x' }] })).toThrow();
  });
});
