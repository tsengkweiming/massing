/**
 * MapLibre base map on OpenFreeMap vector tiles (no API key). Attribution
 * for OpenFreeMap / OpenMapTiles / OpenStreetMap comes from the style itself.
 */

import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { LonLat } from './geometry';

export const OPENFREEMAP_STYLE = 'https://tiles.openfreemap.org/styles/positron';

export const PRESET_VIEWS: readonly { label: string; center: LonLat; zoom: number }[] = [
  { label: '東京', center: [139.767, 35.681], zoom: 14 },
  { label: '大阪', center: [135.498, 34.702], zoom: 14 },
  { label: '台北', center: [121.517, 25.047], zoom: 14 },
];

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
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
  map.addControl(new maplibregl.ScaleControl({ unit: 'metric', maxWidth: 160 }), 'bottom-right');
  return map;
}
