/**
 * Preset sites for the portfolio demo: one click (or ?demo=<id>) draws the
 * site, opens the 3D view and builds the envelope.
 */

import { rectFromCorners, type LonLat } from '@/map/geometry';

export interface DemoSite {
  id: string;
  label: string;
  /** Site ring in lon/lat. */
  ring: LonLat[];
  /** Road edges for the zoning tab (edge 0 = south side of a north-aligned rectangle). */
  roads: { edge: number; width: number; setback?: number }[];
  note: string;
}

/** North-aligned rectangle of w x d metres centred on (lon, lat). */
function rectAround(lon: number, lat: number, w: number, d: number): LonLat[] {
  const kx = 111320 * Math.cos((lat * Math.PI) / 180);
  const ky = 110950;
  return rectFromCorners([lon - w / 2 / kx, lat - d / 2 / ky], [lon + w / 2 / kx, lat + d / 2 / ky]);
}

export const DEMO_SITES: readonly DemoSite[] = [
  {
    id: 'nishihara',
    label: 'Nishihara, Shibuya City: Category I exclusively low-rise residential zone',
    ring: rectAround(139.6793, 35.6736, 18, 24),
    roads: [{ edge: 0, width: 4 }],
    note: 'Residential area between Yoyogi-Uehara and Hatagaya. A typical case that clears every setback plane but is stopped by the shadow regulation.',
  },
];

export function demoById(id: string | null): DemoSite | null {
  return DEMO_SITES.find((d) => d.id === id) ?? null;
}
