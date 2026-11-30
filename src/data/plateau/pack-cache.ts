/** Load each building pack once and share it between the map preview and the 3D scene. */

import { type CoveragePack, packFileUrl } from '@/data/coverage';
import { type BuildingPack, loadBuildingPack } from './pack';

export interface PackMeta {
  id?: string;
  name?: string;
  usageLabels?: Record<string, string>;
  license?: string;
  stats?: Record<string, number>;
}

export interface LoadedPack {
  entry: CoveragePack;
  pack: BuildingPack;
  meta: PackMeta;
}

const cache = new Map<string, Promise<LoadedPack>>();

export function getPack(entry: CoveragePack): Promise<LoadedPack> {
  let p = cache.get(entry.id);
  if (!p) {
    const binUrl = packFileUrl(entry, 'buildings.bin');
    const metaUrl = packFileUrl(entry, 'pack.json');
    if (!binUrl || !metaUrl) return Promise.reject(new Error(`pack ${entry.id} has no path`));
    p = Promise.all([
      loadBuildingPack(binUrl),
      fetch(metaUrl).then((r): Promise<PackMeta> => (r.ok ? r.json() : Promise.resolve({}))),
    ]).then(([pack, meta]) => ({ entry, pack, meta }));
    // Do not cache failures, so a retry can succeed.
    p.catch(() => cache.delete(entry.id));
    cache.set(entry.id, p);
  }
  return p;
}

/** The pack with a buildings layer whose bbox contains the point, smallest first. */
export function packForPoint(packs: readonly CoveragePack[], lon: number, lat: number): CoveragePack | null {
  const hits = packs.filter(
    (p) => p.layers.buildings && p.path && lon >= p.bbox[0] && lon <= p.bbox[2] && lat >= p.bbox[1] && lat <= p.bbox[3],
  );
  hits.sort((a, b) => (a.bbox[2] - a.bbox[0]) * (a.bbox[3] - a.bbox[1]) - (b.bbox[2] - b.bbox[0]) * (b.bbox[3] - b.bbox[1]));
  return hits[0] ?? null;
}
