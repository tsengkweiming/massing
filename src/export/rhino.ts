/**
 * Rhino .3dm writer (rhino3dm.js, CLAUDE.md: 建築師用 Rhino).
 *
 * One Rhino layer per export layer with its colour; meshes are welded and
 * carry their attributes as user strings (gml:id, 用途, heights), so an
 * architect can select PLATEAU buildings by property in Rhino. The CRS and
 * offset go into the document's string table.
 */

import rhino3dm from 'rhino3dm';
import rhinoWasmUrl from 'rhino3dm/rhino3dm.wasm?url';
import type { ExportModel } from './model';
import { weld } from './model';

type Rhino = Awaited<ReturnType<typeof rhino3dm>>;

/** Embind objects have delete() at runtime; the published typings omit it. */
function free(o: unknown): void {
  (o as { delete?: () => void }).delete?.();
}
let module: Promise<Rhino> | null = null;

export function getRhino(): Promise<Rhino> {
  if (!module) {
    const inBrowser = typeof window !== 'undefined' && typeof document !== 'undefined';
    // Same reason as manifold-3d: in the browser point the loader at the bundled wasm.
    module = rhino3dm(inBrowser ? { locateFile: () => rhinoWasmUrl } : undefined);
  }
  return module;
}

export async function to3dm(model: ExportModel): Promise<Uint8Array> {
  const rh = await getRhino();
  const doc = new rh.File3dm();
  doc.settings().modelUnitSystem = rh.UnitSystem.Meters;
  const strings = doc.strings();
  strings.set('massing:title', model.title);
  strings.set('massing:crs', model.crs);
  strings.set('massing:offset', `${model.offset[0]} ${model.offset[1]}`);
  strings.set('massing:origin', `${model.origin.easting} ${model.origin.northing} ${model.origin.lon} ${model.origin.lat} ${model.origin.elevation}`);
  strings.set('massing:attribution', model.attribution);
  strings.set('massing:createdAt', model.createdAt);

  for (const l of model.layers) {
    const layer = new rh.Layer();
    layer.name = l.name;
    layer.color = { r: l.color[0], g: l.color[1], b: l.color[2], a: 255 };
    const li = doc.layers().add(layer);
    for (const m of l.meshes) {
      if (m.positions.length < 9) continue;
      const w = weld(m.positions, m.colors);
      const mesh = new rh.Mesh();
      const verts = mesh.vertices();
      for (let v = 0; v < w.vertices.length; v += 3) verts.add(w.vertices[v], w.vertices[v + 1], w.vertices[v + 2]);
      const faces = mesh.faces();
      for (let t = 0; t < w.indices.length; t += 3) faces.addTriFace(w.indices[t], w.indices[t + 1], w.indices[t + 2]);
      if (w.colors) {
        const vc = mesh.vertexColors();
        for (let v = 0; v < w.colors.length; v += 3) vc.add(w.colors[v], w.colors[v + 1], w.colors[v + 2]);
      }
      mesh.normals().computeNormals();
      mesh.compact();
      const att = new rh.ObjectAttributes();
      att.layerIndex = li;
      if (m.name) att.name = m.name;
      for (const [k, v] of Object.entries(m.attributes ?? {})) att.setUserString(k, v);
      doc.objects().add(mesh, att);
      free(mesh);
      free(att);
    }
    for (const pts of l.polylines) {
      if (pts.length < 2) continue;
      const curve = new rh.PolylineCurve(pts);
      const att = new rh.ObjectAttributes();
      att.layerIndex = li;
      doc.objects().add(curve, att);
      free(curve);
      free(att);
    }
    free(layer);
  }
  const bytes = doc.toByteArray();
  free(doc);
  return bytes;
}
