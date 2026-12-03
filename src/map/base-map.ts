/**
 * MapLibre base map on OpenFreeMap vector tiles (no API key). Attribution
 * for OpenFreeMap / OpenMapTiles / OpenStreetMap comes from the style itself.
 */

import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { LonLat } from './geometry';

export const OPENFREEMAP_STYLE = 'https://tiles.openfreemap.org/styles/positron';

export const PRESET_VIEWS: readonly { label: string; center: LonLat; zoom: number }[] = [
  { label: 'Tokyo', center: [139.767, 35.681], zoom: 14 },
  { label: 'Osaka', center: [135.498, 34.702], zoom: 14 },
  { label: 'Taipei', center: [121.517, 25.047], zoom: 14 },
];

/**
 * Label expression for an English-only UI (docs/ui-glossary.md): the English
 * name, else the Latin transliteration OpenMapTiles stores in `name:latin`,
 * else the local name as a last resort.
 */
export const ENGLISH_LABEL: maplibregl.ExpressionSpecification = [
  'coalesce',
  ['get', 'name:en'],
  ['get', 'name_en'],
  ['get', 'name:latin'],
  ['get', 'name'],
];

/** Point every place / road / POI label of the loaded style at the English name. */
export function useEnglishLabels(map: maplibregl.Map): number {
  let changed = 0;
  for (const layer of map.getStyle().layers ?? []) {
    if (layer.type !== 'symbol') continue;
    const field = map.getLayoutProperty(layer.id, 'text-field') as unknown;
    // Only labels built from a name (house numbers, shields with refs stay as they are).
    if (field === undefined || !JSON.stringify(field).includes('name')) continue;
    map.setLayoutProperty(layer.id, 'text-field', ENGLISH_LABEL);
    changed++;
  }
  return changed;
}

export function createBaseMap(container: HTMLElement): maplibregl.Map {
  const map = new maplibregl.Map({
    container,
    style: OPENFREEMAP_STYLE,
    center: PRESET_VIEWS[0].center,
    zoom: PRESET_VIEWS[0].zoom,
    attributionControl: { compact: true },
    // Site editing needs a stable north-up view; rotation comes back with the 3D scene.
    // Pitch is still available programmatically for the LOD1 preview.
    dragRotate: false,
    pitchWithRotate: false,
    maxPitch: 70,
  });
  map.touchZoomRotate.disableRotation();
  map.on('style.load', () => useEnglishLabels(map));
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
  map.addControl(new maplibregl.ScaleControl({ unit: 'metric', maxWidth: 160 }), 'bottom-right');
  return map;
}
