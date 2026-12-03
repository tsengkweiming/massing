/**
 * A site opened on the global layer (no preprocessed pack covers it): fetch
 * OSM buildings around it and present them as a LoadedPack, so the 3D scene,
 * the solvers and the exporters do not need to know where buildings came from.
 */

import { countryForPoint, createSiteFrame } from '@/data/crs';
import type { CoveragePack } from '@/data/coverage';
import type { LoadedPack } from '@/data/plateau/pack-cache';
import { OMT_LICENSE, loadGlobalBuildings } from './omt-buildings';

/** Same radius as the preprocessed site packs (scripts/plateau/convert.py --radius). */
export const GLOBAL_RADIUS_M = 500;

export const GLOBAL_SOURCE_NAME = 'OpenStreetMap 建物（全球通用層）';

export async function loadGlobalSite(lon: number, lat: number, radius = GLOBAL_RADIUS_M): Promise<LoadedPack> {
  const frame = createSiteFrame(lon, lat);
  const { pack, tiles, stats } = await loadGlobalBuildings(frame, radius);
  const dLat = radius / 111_320;
  const dLon = radius / (111_320 * Math.cos((lat * Math.PI) / 180));
  const guessed = pack.heightSource.reduce((a, s) => a + (s === 2 ? 1 : 0), 0);
  const entry: CoveragePack = {
    id: `osm@${lon.toFixed(5)},${lat.toFixed(5)}`,
    name: GLOBAL_SOURCE_NAME,
    country: countryForPoint(lon, lat),
    bbox: [lon - dLon, lat - dLat, lon + dLon, lat + dLat],
    layers: {
      buildings: {
        source: `OpenStreetMap（OpenFreeMap 向量切片 z14，${pack.count} 棟）`,
        license: OMT_LICENSE,
        note: `高度取自 OSM 標籤（height，或樓層 × 3.66 m，整數公尺）；${guessed} 棟沒有標籤，以預設 5 m 顯示`,
      },
    },
  };
  return {
    entry,
    pack,
    meta: {
      id: entry.id,
      name: `${GLOBAL_SOURCE_NAME} ${radius} m`,
      license: OMT_LICENSE,
      stats: { buildings: pack.count, tiles, polygons: stats.polygons, guessed },
    },
  };
}
