/**
 * Area limits per analysis (todo.md §1). These are compute budgets, not
 * legal rules, so they live in code rather than the zoning JSON tables.
 */

export interface AreaLimit {
  key: 'wind' | 'shadow';
  label: string;
  maxM2: number;
  reason: string;
}

export const AREA_LIMITS: readonly AreaLimit[] = [
  {
    key: 'wind',
    label: 'Wind simulation',
    maxM2: 1_000_000,
    reason: 'LBM grid cell count and GPU memory limit',
  },
  {
    key: 'shadow',
    label: 'Shadow analysis',
    maxM2: 4_000_000,
    reason: 'shadow map resolution and number of accumulated frames',
  },
];

export interface LimitCheck extends AreaLimit {
  ok: boolean;
}

export function checkAreaLimits(areaM2: number): LimitCheck[] {
  return AREA_LIMITS.map((l) => ({ ...l, ok: areaM2 <= l.maxM2 }));
}

/** 12,345 m² below 0.1 km², otherwise km² with 2 decimals. */
export function formatArea(areaM2: number): string {
  if (areaM2 < 100_000) return `${Math.round(areaM2).toLocaleString('en-US')} m²`;
  return `${(areaM2 / 1e6).toFixed(2)} km²`;
}
