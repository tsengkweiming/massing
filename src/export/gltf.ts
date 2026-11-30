/** Binary glTF (.glb) via three.js GLTFExporter; layers become named nodes. */

import { BufferAttribute, BufferGeometry, Group, Mesh, MeshStandardMaterial } from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import type { ExportModel } from './model';

export async function toGlb(model: ExportModel): Promise<ArrayBuffer> {
  const root = new Group();
  root.name = model.title;
  root.userData = { crs: model.crs, offset: model.offset, origin: model.origin, attribution: model.attribution };
  for (const l of model.layers) {
    const g = new Group();
    g.name = l.name;
    for (const m of l.meshes) {
      if (m.positions.length < 9) continue;
      // (east, north, up) -> glTF Y-up (x, y, z) = (east, up, -north)
      const p = m.positions;
      const yUp = new Float32Array(p.length);
      for (let k = 0; k < p.length; k += 3) {
        yUp[k] = p[k];
        yUp[k + 1] = p[k + 2];
        yUp[k + 2] = -p[k + 1];
      }
      const geo = new BufferGeometry();
      geo.setAttribute('position', new BufferAttribute(yUp, 3));
      if (m.colors) geo.setAttribute('color', new BufferAttribute(Float32Array.from(m.colors, (c) => c / 255), 3));
      geo.computeVertexNormals();
      const mat = new MeshStandardMaterial({ color: m.colors ? 0xffffff : (l.color[0] << 16) | (l.color[1] << 8) | l.color[2], vertexColors: !!m.colors, roughness: 0.9 });
      const mesh = new Mesh(geo, mat);
      mesh.name = m.name ?? l.name;
      if (m.attributes) mesh.userData = { ...m.attributes };
      g.add(mesh);
    }
    root.add(g);
  }
  const exporter = new GLTFExporter();
  const out = await exporter.parseAsync(root, { binary: true });
  return out as ArrayBuffer;
}
