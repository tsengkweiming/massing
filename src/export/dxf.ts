/**
 * Minimal ASCII DXF (R12) writer: one layer per export layer, meshes as
 * 3DFACE, polylines as LINE segments. Units metres ($INSUNITS 6). R12 is the
 * most widely readable dialect (AutoCAD, Rhino, Vectorworks, Jw_cad).
 */

import type { ExportModel } from './model';

function pair(out: string[], code: number, value: string | number): void {
  out.push(String(code), typeof value === 'number' ? fmt(value) : value);
}

function fmt(v: number): string {
  return Number.isInteger(v) ? String(v) : v.toFixed(4);
}

/** Nearest AutoCAD Color Index for an RGB colour (coarse: the 9 basic colours + greys). */
export function aci([r, g, b]: [number, number, number]): number {
  const palette: [number, number, number, number][] = [
    [1, 255, 0, 0], [2, 255, 255, 0], [3, 0, 255, 0], [4, 0, 255, 255], [5, 0, 0, 255], [6, 255, 0, 255],
    [7, 255, 255, 255], [8, 128, 128, 128], [9, 192, 192, 192], [30, 255, 127, 0], [140, 0, 170, 170],
  ];
  let best = 7;
  let bd = Infinity;
  for (const [i, pr, pg, pb] of palette) {
    const d = (r - pr) ** 2 + (g - pg) ** 2 + (b - pb) ** 2;
    if (d < bd) {
      bd = d;
      best = i;
    }
  }
  return best;
}

export function toDxf(model: ExportModel): string {
  const o: string[] = [];
  // Comments (999) carry the CRS so the file can be georeferenced later.
  pair(o, 999, `massing export: ${model.title}`);
  pair(o, 999, `CRS ${model.crs}; offset E ${model.offset[0].toFixed(3)} N ${model.offset[1].toFixed(3)}; origin E ${model.origin.easting.toFixed(3)} N ${model.origin.northing.toFixed(3)} elevation ${model.origin.elevation} m TP`);
  pair(o, 999, model.attribution);
  pair(o, 0, 'SECTION');
  pair(o, 2, 'HEADER');
  pair(o, 9, '$ACADVER');
  pair(o, 1, 'AC1009');
  pair(o, 9, '$INSUNITS');
  pair(o, 70, 6);
  pair(o, 0, 'ENDSEC');

  pair(o, 0, 'SECTION');
  pair(o, 2, 'TABLES');
  pair(o, 0, 'TABLE');
  pair(o, 2, 'LAYER');
  pair(o, 70, model.layers.length);
  for (const l of model.layers) {
    pair(o, 0, 'LAYER');
    pair(o, 2, l.code);
    pair(o, 70, 0);
    pair(o, 62, aci(l.color));
    pair(o, 6, 'CONTINUOUS');
  }
  pair(o, 0, 'ENDTAB');
  pair(o, 0, 'ENDSEC');

  pair(o, 0, 'SECTION');
  pair(o, 2, 'ENTITIES');
  for (const l of model.layers) {
    for (const m of l.meshes) {
      const p = m.positions;
      for (let t = 0; t < p.length; t += 9) {
        pair(o, 0, '3DFACE');
        pair(o, 8, l.code);
        for (let v = 0; v < 4; v++) {
          const s = t + 3 * Math.min(v, 2); // 4th corner repeats the 3rd for triangles
          pair(o, 10 + v, p[s]);
          pair(o, 20 + v, p[s + 1]);
          pair(o, 30 + v, p[s + 2]);
        }
      }
    }
    for (const line of l.polylines) {
      for (let k = 0; k + 1 < line.length; k++) {
        pair(o, 0, 'LINE');
        pair(o, 8, l.code);
        pair(o, 10, line[k][0]);
        pair(o, 20, line[k][1]);
        pair(o, 30, line[k][2]);
        pair(o, 11, line[k + 1][0]);
        pair(o, 21, line[k + 1][1]);
        pair(o, 31, line[k + 1][2]);
      }
    }
  }
  pair(o, 0, 'ENDSEC');
  pair(o, 0, 'EOF');
  return o.join('\r\n') + '\r\n';
}
