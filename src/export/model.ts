/**
 * What gets exported, independent of file format.
 *
 * Geometry is in (east, north, up) metres relative to the pack origin, or in
 * absolute projected coordinates (JGD2011 plane rectangular / TWD97) when
 * `absolute` is set. Rhino, AutoCAD and Grasshopper are Z-up, so this is the
 * frame they expect; glTF is converted back to Y-up by its writer.
 */

export type Vec3 = [number, number, number];

export interface ExportMesh {
  /** Triangle soup, 9 floats per triangle, (east, north, up). */
  positions: Float32Array;
  /** Optional per-vertex colours (r, g, b in 0..255), 3 per vertex. */
  colors?: Uint8Array;
  name?: string;
  /** Key/value attributes (gml:id, usage, heights...). */
  attributes?: Record<string, string>;
}

export interface ExportLayer {
  /** Display name (Japanese/Chinese allowed). */
  name: string;
  /** ASCII name for formats that need one (DXF R12). */
  code: string;
  color: [number, number, number];
  meshes: ExportMesh[];
  /** Polylines as point lists (east, north, up); closed when the last point repeats the first. */
  polylines: Vec3[][];
}

export interface ExportModel {
  title: string;
  crs: string;
  /** Pack origin in the projected CRS and geographic coordinates. */
  origin: { easting: number; northing: number; lon: number; lat: number; elevation: number };
  /** Added to every coordinate (zero for local, the origin for absolute). */
  offset: [number, number];
  attribution: string;
  createdAt: string;
  layers: ExportLayer[];
  /** Tabular results (CSV). */
  tables: { name: string; header: string[]; rows: (string | number)[][] }[];
}

/** Scene frame (x east, y up, z south) -> (east, north, up), plus an offset. */
export function sceneToEN(positions: Float32Array, offset: [number, number] = [0, 0]): Float32Array {
  const out = new Float32Array(positions.length);
  for (let k = 0; k < positions.length; k += 3) {
    out[k] = positions[k] + offset[0];
    out[k + 1] = -positions[k + 2] + offset[1];
    out[k + 2] = positions[k + 1];
  }
  return out;
}

/**
 * Weld a triangle soup into an indexed mesh (vertices within 0.1 mm merge).
 * Returns vertex positions and triangle indices.
 */
export function weld(positions: Float32Array, colors?: Uint8Array): { vertices: Float64Array; colors?: Uint8Array; indices: Uint32Array } {
  const map = new Map<string, number>();
  const verts: number[] = [];
  const cols: number[] = [];
  const idx = new Uint32Array(positions.length / 3);
  for (let v = 0; v < positions.length / 3; v++) {
    const x = positions[3 * v];
    const y = positions[3 * v + 1];
    const z = positions[3 * v + 2];
    const key = `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}${colors ? `,${colors[3 * v]},${colors[3 * v + 1]},${colors[3 * v + 2]}` : ''}`;
    let i = map.get(key);
    if (i === undefined) {
      i = verts.length / 3;
      map.set(key, i);
      verts.push(x, y, z);
      if (colors) cols.push(colors[3 * v], colors[3 * v + 1], colors[3 * v + 2]);
    }
    idx[v] = i;
  }
  return { vertices: Float64Array.from(verts), ...(colors ? { colors: Uint8Array.from(cols) } : {}), indices: idx };
}

/** Grid of coloured quads (two triangles each) from cell-centre samples; skips cells where `skip` is true. */
export function gridMesh(
  nx: number,
  nz: number,
  point: (i: number, k: number) => Vec3,
  color: (i: number, k: number) => [number, number, number] | null,
): ExportMesh {
  const pos: number[] = [];
  const col: number[] = [];
  for (let k = 0; k + 1 < nz; k++) {
    for (let i = 0; i + 1 < nx; i++) {
      const c = [color(i, k), color(i + 1, k), color(i + 1, k + 1), color(i, k + 1)];
      if (c.some((x) => x === null)) continue;
      const p = [point(i, k), point(i + 1, k), point(i + 1, k + 1), point(i, k + 1)];
      for (const q of [0, 1, 2, 0, 2, 3]) {
        pos.push(...p[q]);
        col.push(...(c[q] as [number, number, number]));
      }
    }
  }
  return { positions: Float32Array.from(pos), colors: Uint8Array.from(col) };
}
