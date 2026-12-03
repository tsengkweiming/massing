/**
 * Data availability for a selected site.
 *
 * The preprocessing scripts (scripts/plateau, scripts/jp-zoning, scripts/tw)
 * register one entry per data pack in data/coverage.json (git-ignored, served
 * at /data by the Vite plugin in vite.config.ts). The UI only
 * claims a layer exists when a pack in that manifest covers the site, so it
 * never advertises data we have not actually prepared.
 */

import type { Country } from './crs';

export type LayerKey = 'buildings' | 'zoning' | 'roads' | 'terrain';

export const LAYER_LABELS: Readonly<Record<LayerKey, string>> = {
  buildings: 'Buildings',
  zoning: 'Use districts / land-use zones',
  roads: 'Roads and road widths',
  terrain: 'Terrain',
};

export const LAYER_KEYS: readonly LayerKey[] = ['buildings', 'zoning', 'roads', 'terrain'];

export interface LayerSource {
  /** Human-readable source, e.g. "PLATEAU 2023 LOD2". */
  source: string;
  /** Attribution / licence line shown in the UI. */
  license?: string;
  /** Known quality limits, shown honestly in the UI (todo.md §3). */
  note?: string;
}

export interface CoveragePack {
  id: string;
  name: string;
  /** null outside Japan and Taiwan (global layer only). */
  country: Country | null;
  /** [minLon, minLat, maxLon, maxLat] */
  bbox: [number, number, number, number];
  layers: Partial<Record<LayerKey, LayerSource>>;
  /** Pack directory relative to data/, e.g. "packs/setagaya-office/". */
  path?: string;
}

export interface CoverageManifest {
  version: 1;
  packs: CoveragePack[];
}

export type Availability = 'available' | 'partial' | 'missing';

export interface LayerAvailability {
  status: Availability;
  sources: LayerSource[];
}

type BBox = [number, number, number, number];

function contains(outer: BBox, inner: BBox): boolean {
  return inner[0] >= outer[0] && inner[1] >= outer[1] && inner[2] <= outer[2] && inner[3] <= outer[3];
}

function intersects(a: BBox, b: BBox): boolean {
  return a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
}

/**
 * Per layer: 'available' when one pack's bbox contains the whole site,
 * 'partial' when packs only overlap it, 'missing' otherwise.
 */
export function evaluateCoverage(
  manifest: CoverageManifest,
  siteBbox: BBox,
): Record<LayerKey, LayerAvailability> {
  const result = {} as Record<LayerKey, LayerAvailability>;
  for (const key of LAYER_KEYS) {
    let status: Availability = 'missing';
    const sources: LayerSource[] = [];
    for (const pack of manifest.packs) {
      const layer = pack.layers[key];
      if (!layer || !intersects(pack.bbox, siteBbox)) continue;
      sources.push(layer);
      if (contains(pack.bbox, siteBbox)) status = 'available';
      else if (status === 'missing') status = 'partial';
    }
    result[key] = { status, sources };
  }
  return result;
}

export function validateManifest(data: unknown): CoverageManifest {
  const m = data as Partial<CoverageManifest> | null;
  if (!m || m.version !== 1 || !Array.isArray(m.packs)) {
    throw new Error('coverage.json: expected { version: 1, packs: [...] }');
  }
  for (const p of m.packs) {
    if (!p.id || !Array.isArray(p.bbox) || p.bbox.length !== 4 || typeof p.layers !== 'object') {
      throw new Error(`coverage.json: malformed pack ${JSON.stringify(p).slice(0, 80)}`);
    }
  }
  return m as CoverageManifest;
}

export const DATA_BASE_URL = `${import.meta.env.BASE_URL}data/`;

/** Missing manifest (no pack converted yet) is an empty manifest, not an error. */
export async function loadCoverageManifest(url = `${DATA_BASE_URL}coverage.json`): Promise<CoverageManifest> {
  const res = await fetch(url);
  if (res.status === 404) return { version: 1, packs: [] };
  if (!res.ok) throw new Error(`coverage.json: HTTP ${res.status}`);
  return validateManifest(await res.json());
}

/** URL of a file inside a pack directory. */
export function packFileUrl(pack: CoveragePack, file: string): string | null {
  return pack.path ? `${DATA_BASE_URL}${pack.path}${file}` : null;
}
