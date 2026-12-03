import { describe, expect, it } from 'vitest';
import rhino3dm from 'rhino3dm';
import { toCsv } from '@/export/csv';
import { aci, toDxf } from '@/export/dxf';
import { type ExportModel, gridMesh, sceneToEN, weld } from '@/export/model';
import { to3dm } from '@/export/rhino';

/** Unit cube as a triangle soup in (east, north, up). */
function cube(): Float32Array {
  const p = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
  const q = (a: number, b: number, c: number, d: number) => [...p[a], ...p[b], ...p[c], ...p[a], ...p[c], ...p[d]];
  return new Float32Array([...q(0, 3, 2, 1), ...q(4, 5, 6, 7), ...q(0, 1, 5, 4), ...q(1, 2, 6, 5), ...q(2, 3, 7, 6), ...q(3, 0, 4, 7)]);
}

function model(): ExportModel {
  const heat = gridMesh(3, 3, (i, k) => [i, k, 1.5], (i, k) => (i === 2 && k === 2 ? null : [i * 100, k * 100, 50]));
  return {
    title: 'test',
    crs: 'EPSG:6677',
    origin: { easting: -13943.8, northing: -36201.5, lon: 139.6793, lat: 35.6736, elevation: 38.74 },
    offset: [0, 0],
    attribution: 'Source: MLIT Project PLATEAU',
    createdAt: '2026-12-01T00:00:00Z',
    layers: [
      { name: 'Site', code: 'SITE', color: [232, 89, 12], meshes: [], polylines: [[[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 0, 0]]] },
      { name: 'Surrounding buildings', code: 'CONTEXT', color: [170, 176, 186], meshes: [{ positions: cube(), name: 'bldg_A', attributes: { 'gml:id': 'bldg_A', usage: 'Detached house' } }], polylines: [] },
      { name: 'Shadow hours', code: 'SHADOW', color: [99, 70, 180], meshes: [heat], polylines: [] },
    ],
    tables: [],
  };
}

describe('export helpers', () => {
  it('converts the scene frame to (east, north, up) with an offset', () => {
    expect([...sceneToEN(new Float32Array([1, 2, 3]), [100, 200])]).toEqual([101, 197, 2]);
  });

  it('welds a cube to 8 vertices and 12 triangles', () => {
    const w = weld(cube());
    expect(w.vertices.length / 3).toBe(8);
    expect(w.indices.length / 3).toBe(12);
  });

  it('builds coloured grid quads and skips cells touching a null sample', () => {
    const g = gridMesh(3, 3, (i, k) => [i, k, 0], (i, k) => (i === 2 && k === 2 ? null : [1, 2, 3]));
    // 4 quads, the one touching (2, 2) dropped -> 3 quads, 6 triangles
    expect(g.positions.length / 9).toBe(6);
    expect(g.colors!.length).toBe(g.positions.length);
  });
});

describe('DXF', () => {
  const text = toDxf(model());
  it('has header, layer table and entities', () => {
    expect(text).toContain('AC1009');
    expect(text).toContain('$INSUNITS');
    expect(text.match(/\r\nLAYER\r\n/g)?.length).toBe(3 + 1); // table header + 3 layers
    expect(text.match(/\r\n3DFACE\r\n/g)?.length).toBe(12 + 6);
    expect(text.match(/\r\nLINE\r\n/g)?.length).toBe(3);
    expect(text).toContain('EPSG:6677');
    expect(text.trimEnd().endsWith('EOF')).toBe(true);
  });

  it('maps colours to the nearest ACI index', () => {
    expect(aci([250, 5, 5])).toBe(1);
    expect(aci([128, 128, 128])).toBe(8);
  });
});

describe('CSV', () => {
  it('writes a BOM and escapes commas and quotes', () => {
    const t = toCsv(['a', 'b'], [[1.5, 'x,y'], [2, 'say "hi"']]);
    expect(t.startsWith('﻿')).toBe(true);
    expect(t).toContain('1.5,"x,y"');
    expect(t).toContain('2,"say ""hi"""');
  });
});

describe('Rhino .3dm', () => {
  it('round-trips layers, meshes, attributes, vertex colours and document strings', async () => {
    const bytes = await to3dm(model());
    const rh = await rhino3dm();
    const doc = rh.File3dm.fromByteArray(bytes);
    expect(doc.settings().modelUnitSystem).toBe(rh.UnitSystem.Meters);
    const names = Array.from({ length: doc.layers().count }, (_, k) => doc.layers().get(k).name);
    expect(names).toEqual(['Site', 'Surrounding buildings', 'Shadow hours']);
    expect(doc.objects().count).toBe(3);
    let found = false;
    let colours = 0;
    for (let k = 0; k < doc.objects().count; k++) {
      const o = doc.objects().get(k);
      const att = o.attributes();
      if (att.getUserString('gml:id') === 'bldg_A') {
        found = true;
        expect(att.getUserString('usage')).toBe('Detached house');
        const g = o.geometry() as unknown as { faces(): { count: number }; vertices(): { count: number } };
        expect(g.faces().count).toBe(12);
        expect(g.vertices().count).toBe(8);
      }
      const geom = o.geometry() as unknown as { vertexColors?: () => { count: number } };
      if (geom.vertexColors) colours = Math.max(colours, geom.vertexColors().count);
    }
    expect(found).toBe(true);
    expect(colours).toBeGreaterThan(0);
    // The string table is indexed; get(i) returns [key, value].
    const table = doc.strings();
    const entries = Array.from({ length: table.count }, (_, i) => table.get(i) as unknown as [string, string]);
    expect(Object.fromEntries(entries)['massing:crs']).toBe('EPSG:6677');
  });
});
