/**
 * Pedestrian wind comfort.
 *
 * Lawson criteria as used by the London Docklands Development Corporation
 * (Lawson 2001, "The determination of the wind environment of a building
 * complex before construction"). The thresholds are mean wind speeds at
 * pedestrian height that should not be exceeded more than 5% of the time.
 *
 * What we can say honestly at this stage: the solver gives one wind
 * direction at a time and a time-averaged speed ratio U(1.5 m) / U10. Until
 * the annual wind statistics (todo.md: ERA5 via Open-Meteo, 16 directions)
 * are wired in, the class shown is "the Lawson class this spot would get if
 * the reference wind blew at the chosen speed", not a frequency assessment.
 * The UI must say so.
 */

export interface ComfortClass {
  id: string;
  label: string;
  /** Upper bound of mean speed for this class (m/s); Infinity for the last. */
  maxSpeed: number;
  /** sRGB colour for maps. */
  color: [number, number, number];
}

/** Lawson (LDDC) comfort classes, 5% exceedance thresholds. */
export const LAWSON: readonly ComfortClass[] = [
  { id: 'sitting', label: 'Sitting (cafe seating)', maxSpeed: 4, color: [46, 125, 200] },
  { id: 'standing', label: 'Standing (bus stops, entrances)', maxSpeed: 6, color: [76, 175, 120] },
  { id: 'strolling', label: 'Strolling', maxSpeed: 8, color: [230, 200, 60] },
  { id: 'walking', label: 'Business walking', maxSpeed: 10, color: [240, 140, 40] },
  { id: 'uncomfortable', label: 'Uncomfortable', maxSpeed: Infinity, color: [210, 50, 50] },
];

export function lawsonClass(speed: number): ComfortClass {
  for (const c of LAWSON) if (speed <= c.maxSpeed) return c;
  return LAWSON[LAWSON.length - 1];
}

/**
 * Sequential speed colour map (dark blue -> cyan -> yellow -> red), t in [0, 1].
 * Piecewise linear through four stops; perceptually ordered and readable on
 * the light ground of the 3D view.
 */
export function speedColor(t: number): [number, number, number] {
  const stops: [number, number, number, number][] = [
    [0, 30, 60, 140],
    [0.35, 40, 170, 200],
    [0.7, 245, 210, 60],
    [1, 200, 40, 40],
  ];
  const x = Math.min(1, Math.max(0, t));
  for (let k = 1; k < stops.length; k++) {
    if (x <= stops[k][0]) {
      const [t0, r0, g0, b0] = stops[k - 1];
      const [t1, r1, g1, b1] = stops[k];
      const a = (x - t0) / (t1 - t0);
      return [r0 + a * (r1 - r0), g0 + a * (g1 - g0), b0 + a * (b1 - b0)];
    }
  }
  return [stops[3][1], stops[3][2], stops[3][3]];
}

export interface SliceStats {
  /** Fluid columns considered. */
  count: number;
  /** Share of fluid columns per Lawson class id. */
  shares: Record<string, number>;
  /** Mean and 95th percentile of the speed ratio. */
  meanRatio: number;
  p95Ratio: number;
}

/**
 * Summarise speed ratios (U / U10) over an area. `mask` selects the columns
 * to count (e.g. inside the site); ratios < 0 mark solids and are skipped.
 */
export function summarizeRatios(ratios: Float32Array, u10: number, mask?: (index: number) => boolean): SliceStats {
  const shares: Record<string, number> = Object.fromEntries(LAWSON.map((c) => [c.id, 0]));
  const values: number[] = [];
  for (let k = 0; k < ratios.length; k++) {
    const r = ratios[k];
    if (!(r >= 0) || (mask && !mask(k))) continue;
    values.push(r);
    shares[lawsonClass(r * u10).id]++;
  }
  const count = values.length;
  if (count) for (const id of Object.keys(shares)) shares[id] /= count;
  values.sort((a, b) => a - b);
  const meanRatio = count ? values.reduce((s, v) => s + v, 0) / count : 0;
  const p95Ratio = count ? values[Math.min(count - 1, Math.floor(0.95 * count))] : 0;
  return { count, shares, meanRatio, p95Ratio };
}
