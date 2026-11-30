/**
 * Place / address search.
 *
 * Coordinates are parsed locally (parse-coords.ts). Text queries go to the
 * public Photon geocoder (komoot, OpenStreetMap data, ODbL), which allows
 * search-as-you-type; Nominatim's usage policy forbids autocomplete. Results
 * are limited to a box around Japan and Taiwan and filtered by country code.
 *
 * TODO: the public Photon instance is fair-use only. Before the portfolio
 * goes public, self-host Photon or switch to a keyless provider with a usage
 * agreement (recorded in docs/data-sources.md).
 */

import { parseCoordinates } from './parse-coords';
import type { LonLat } from './geometry';

export const PHOTON_URL = 'https://photon.komoot.io/api/';

/** Covers Japan (incl. Ogasawara) and Taiwan: minLon, minLat, maxLon, maxLat. */
const SEARCH_BBOX = '118,20,154,46';

export interface SearchResult {
  label: string;
  /** Short feature type in Chinese (車站, 建物, 道路...), empty when unknown. */
  kind: string;
  detail: string;
  center: LonLat;
  /** [minLon, minLat, maxLon, maxLat] when the place has an extent. */
  bbox?: [number, number, number, number];
  source: 'coordinates' | 'photon';
}

interface PhotonFeature {
  geometry?: { type?: string; coordinates?: number[] };
  properties?: Record<string, unknown>;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** OSM key/value -> short type label, so same-name results can be told apart. */
export function featureKind(osmKey: string, osmValue: string): string {
  if (osmKey === 'railway' && ['station', 'stop', 'halt', 'subway_entrance'].includes(osmValue)) return '車站';
  if (osmKey === 'public_transport') return '車站';
  if (osmKey === 'highway') {
    if (osmValue === 'bus_stop') return '公車站';
    if (['footway', 'steps', 'path', 'pedestrian', 'corridor', 'cycleway'].includes(osmValue)) return '步道';
    return '道路';
  }
  if (osmKey === 'building') return '建物';
  if (osmKey === 'place') return '地名';
  if (osmKey === 'boundary') return '行政區';
  if (osmKey === 'amenity') return '設施';
  if (osmKey === 'shop') return '商店';
  if (osmKey === 'leisure' || osmKey === 'park') return '公園';
  if (osmKey === 'landuse') return '土地使用';
  if (osmKey === 'tourism' || osmKey === 'historic') return '景點';
  return '';
}

/** Map one Photon GeoJSON feature to a result; null when unusable or outside JP/TW. */
export function mapPhotonFeature(f: PhotonFeature): SearchResult | null {
  const c = f.geometry?.coordinates;
  if (f.geometry?.type !== 'Point' || !c || c.length < 2) return null;
  const p = f.properties ?? {};
  const cc = str(p['countrycode']).toUpperCase();
  if (cc !== 'JP' && cc !== 'TW') return null;

  const street = [str(p['street']), str(p['housenumber'])].filter(Boolean).join(' ');
  const name = str(p['name']) || street || str(p['city']);
  if (!name) return null;
  const detail = [str(p['district']), str(p['city']), str(p['county']), str(p['state']), str(p['country'])]
    .filter((s, i, arr) => s && s !== name && arr.indexOf(s) === i)
    .join('、');

  const result: SearchResult = {
    label: name,
    kind: featureKind(str(p['osm_key']), str(p['osm_value'])),
    detail,
    center: [c[0], c[1]],
    source: 'photon',
  };
  const ext = p['extent'];
  if (Array.isArray(ext) && ext.length === 4 && ext.every((v) => typeof v === 'number')) {
    // Photon extent is [minLon, maxLat, maxLon, minLat]; normalise defensively.
    const [a, b, cc2, d] = ext as number[];
    result.bbox = [Math.min(a, cc2), Math.min(b, d), Math.max(a, cc2), Math.max(b, d)];
  }
  return result;
}

export interface SearchOptions {
  signal?: AbortSignal;
  /** Bias results towards the current map view. */
  near?: LonLat;
  limit?: number;
}

export async function searchPlaces(query: string, opts: SearchOptions = {}): Promise<SearchResult[]> {
  const q = query.trim();
  if (q.length === 0) return [];

  const coords = parseCoordinates(q);
  if (coords) {
    return [
      {
        label: `${coords.lat.toFixed(6)}, ${coords.lon.toFixed(6)}`,
        kind: '座標',
        detail: '',
        center: [coords.lon, coords.lat],
        source: 'coordinates',
      },
    ];
  }
  if (q.length < 2) return [];

  const url = new URL(PHOTON_URL);
  url.searchParams.set('q', q);
  url.searchParams.set('limit', String(opts.limit ?? 8));
  url.searchParams.set('bbox', SEARCH_BBOX);
  // Without lang, Photon follows the browser Accept-Language and returns English
  // names; "default" returns the local name tag (東京駅, 臺北車站).
  url.searchParams.set('lang', 'default');
  if (opts.near) {
    url.searchParams.set('lon', opts.near[0].toFixed(3));
    url.searchParams.set('lat', opts.near[1].toFixed(3));
  }
  const res = await fetch(url, opts.signal ? { signal: opts.signal } : {});
  if (!res.ok) throw new Error(`搜尋服務回應 ${res.status}`);
  const data = (await res.json()) as { features?: PhotonFeature[] };
  return dedupeResults(
    (data.features ?? []).map(mapPhotonFeature).filter((r): r is SearchResult => r !== null),
  );
}

/**
 * OSM often has several objects for one place (station node, station area,
 * platform, entrance). Keep the first of each label + kind within about 500 m.
 */
export function dedupeResults(results: SearchResult[]): SearchResult[] {
  const kept: SearchResult[] = [];
  for (const r of results) {
    const dup = kept.some(
      (k) =>
        k.label === r.label &&
        k.kind === r.kind &&
        Math.abs(k.center[0] - r.center[0]) < 0.005 &&
        Math.abs(k.center[1] - r.center[1]) < 0.005,
    );
    if (!dup) kept.push(r);
  }
  return kept;
}
