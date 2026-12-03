/** Site-selection state shared by the map and the side panel. */

import { createStore } from 'zustand/vanilla';
import type { LonLat } from './geometry';

export type Tool = 'none' | 'rect' | 'circle' | 'polygon';

export interface Site {
  kind: 'rect' | 'circle' | 'polygon' | 'import';
  /** Open ring in lon/lat. */
  ring: LonLat[];
  /** Exact radius for circles; the ring is a 64-gon approximation. */
  radiusM?: number;
  /** File name for imported sites. */
  name?: string;
  /** Non-fatal notes from import (dropped holes, etc.). */
  warnings?: string[];
}

export interface SiteState {
  tool: Tool;
  site: Site | null;
  /** One-line instruction for the active tool or the last error. */
  hint: string | null;
  setTool: (tool: Tool) => void;
  setSite: (site: Site | null) => void;
  setHint: (hint: string | null) => void;
}

export const TOOL_HINTS: Readonly<Record<Tool, string | null>> = {
  none: null,
  rect: 'Press and drag to draw a rectangle. Esc cancels.',
  circle: 'Press at the center and drag to set the radius. Esc cancels.',
  polygon: 'Click to add vertices. Double-click or click the first point to finish. Backspace removes the last point, Esc cancels.',
};

export const siteStore = createStore<SiteState>()((set) => ({
  tool: 'none',
  site: null,
  hint: null,
  setTool: (tool) => set({ tool, hint: TOOL_HINTS[tool] }),
  setSite: (site) => set({ site }),
  setHint: (hint) => set({ hint }),
}));
