/** Build an ExportModel from the 3D view's current state. */

import { buildingRings } from '@/data/plateau/pack';
import { usageLabelEn } from '@/data/plateau/usage-en';
import type { SiteScene } from '@/scene/site-scene';
import { buildBuildingGeometry } from '@/scene/building-geometry';
import { buildingCentroid, packLocalToLonLat } from '@/scene/site-frame';
import { gridPoint } from '@/sun/shadow-hours';
import { columnCenter } from '@/wind/voxelize/domain';
import { speedColor } from '@/wind/comfort';
import { RATIO_SCALE_MAX } from '@/scene/wind-overlay';
import { PEDESTRIAN_HEIGHT_M } from '@/wind/wind-run';
import { type ExportLayer, type ExportMesh, type ExportModel, type Vec3, gridMesh, sceneToEN } from './model';

export interface CollectOptions {
  /** Context buildings within this distance of the site centre (m). */
  contextRadius: number;
  /** Absolute projected coordinates instead of pack-local. */
  absolute: boolean;
}

function shadowColor(h: number, over: boolean): [number, number, number] | null {
  if (over) return [220, 38, 38];
  if (h <= 0) return null;
  const t = Math.min(1, h / 6);
  return [Math.round(200 - 140 * t), Math.round(190 - 150 * t), Math.round(240 - 90 * t)];
}

export function collectExportModel(scene: SiteScene, opts: CollectOptions): ExportModel {
  const { pack, meta, entry } = scene.loaded;
  const offset: [number, number] = opts.absolute ? [pack.origin.easting, pack.origin.northing] : [0, 0];
  const en = (x: number, y: number, z: number): Vec3 => [x + offset[0], -z + offset[1], y];
  const layers: ExportLayer[] = [];
  const layer = (name: string, code: string, color: [number, number, number]): ExportLayer => {
    const l: ExportLayer = { name, code, color, meshes: [], polylines: [] };
    layers.push(l);
    return l;
  };

  // Site boundary and roads.
  const site = layer('Site', 'SITE', [232, 89, 12]);
  const ring = scene.siteLocal;
  site.polylines.push([...ring, ring[0]].map(([x, z]) => en(x, 0, z)));
  if (scene.results.roads?.length) {
    const roads = layer('Roads', 'ROAD', [37, 99, 235]);
    for (const r of scene.results.roads) {
      const tx = r.b[0] - r.a[0];
      const ty = r.b[1] - r.a[1];
      const len = Math.hypot(tx, ty) || 1;
      const ox = (ty / len) * r.width;
      const oy = (-tx / len) * r.width;
      // (east, north) ring -> scene x = east, z = -north
      const pts: [number, number][] = [r.a, r.b, [r.b[0] + ox, r.b[1] + oy], [r.a[0] + ox, r.a[1] + oy], r.a];
      roads.polylines.push(pts.map(([e, n]) => en(e, 0, -n)));
    }
  }

  // Buildings: one mesh per building with its PLATEAU attributes.
  const built = buildBuildingGeometry(pack);
  const all = built.geometry.getAttribute('position').array as Float32Array;
  const context = layer('Surrounding buildings', 'CONTEXT', [170, 176, 186]);
  const onSite = layer('Existing buildings on site', 'CONTEXT_ONSITE', [232, 150, 90]);
  const rows: (string | number)[][] = [];
  const [cx, cz] = scene.siteCenter;
  for (let i = 0; i < pack.count; i++) {
    const [bx, bz] = buildingCentroid(pack, i);
    if (!Number.isFinite(bx) || Math.hypot(bx - cx, bz - cz) > opts.contextRadius) continue;
    const t0 = built.buildingTriangleStart[i];
    const t1 = built.buildingTriangleStart[i + 1];
    if (t1 <= t0) continue;
    const usage = pack.usage[i] ? usageLabelEn(pack.usage[i]) : '';
    const attributes: Record<string, string> = {
      'gml:id': pack.id(i),
      usage,
      height_lod1_m: Number.isFinite(pack.heightLod1[i]) ? pack.heightLod1[i].toFixed(2) : '',
      measured_height_m: Number.isFinite(pack.measuredHeight[i]) ? pack.measuredHeight[i].toFixed(2) : '',
      storeys: pack.storeysAbove[i] >= 0 ? String(pack.storeysAbove[i]) : '',
      LOD: pack.trng[i + 1] > pack.trng[i] ? 'LOD2' : 'LOD1',
    };
    const mesh: ExportMesh = { positions: sceneToEN(all.subarray(9 * t0, 9 * t1), offset), name: pack.id(i), attributes };
    (scene.onSite.has(i) ? onSite : context).meshes.push(mesh);
    const [lon, lat] = packLocalToLonLat(pack, bx, bz);
    rows.push([pack.id(i), usage, attributes['height_lod1_m'], attributes['measured_height_m'], attributes['storeys'], attributes['LOD'], scene.onSite.has(i) ? 1 : 0, +lon.toFixed(7), +lat.toFixed(7), buildingRings(pack, i).length]);
  }
  built.geometry.dispose();

  if (scene.envelope) {
    layer('Zoning envelope', 'ENVELOPE', [20, 184, 166]).meshes.push({ positions: sceneToEN(scene.envelope.positions, offset), name: 'Zoning envelope' });
    (scene.results.envelopeParts ?? []).forEach((p, k) => {
      layer(`Envelope cut - ${p.label}`, `ENVELOPE_CUT_${k + 1}`, [239, 68, 68]).meshes.push({ positions: sceneToEN(p.positions, offset), name: p.label });
    });
  }
  if (scene.massing?.positions.length) {
    layer('Design massing', 'DESIGN', [241, 233, 218]).meshes.push({ positions: sceneToEN(scene.massing.positions, offset), name: 'Design massing' });
  }

  const tables: ExportModel['tables'] = [
    { name: 'buildings', header: ['gml_id', 'usage', 'height_lod1_m', 'measured_height_m', 'storeys', 'lod', 'on_site', 'lon', 'lat', 'rings'], rows },
  ];

  const shadow = scene.results.shadow;
  if (shadow) {
    const { grid, hours, over, band } = shadow;
    layer('Shadow hours', 'SHADOW', [99, 70, 180]).meshes.push(
      gridMesh(
        grid.nx,
        grid.nz,
        (i, k) => {
          const [x, z] = gridPoint(grid, i, k);
          return en(x, grid.height, z);
        },
        (i, k) => shadowColor(hours[i + grid.nx * k], over[i + grid.nx * k] === 1),
      ),
    );
    const sRows: (string | number)[][] = [];
    for (let k = 0; k < grid.nz; k++) {
      for (let i = 0; i < grid.nx; i++) {
        const idx = i + grid.nx * k;
        if (hours[idx] <= 0) continue;
        const [x, z] = gridPoint(grid, i, k);
        const [lon, lat] = packLocalToLonLat(pack, x, z);
        const p = en(x, grid.height, z);
        sRows.push([+p[0].toFixed(2), +p[1].toFixed(2), +lon.toFixed(7), +lat.toFixed(7), +hours[idx].toFixed(3), band[idx], over[idx]]);
      }
    }
    tables.push({ name: 'shadow-hours', header: ['east_m', 'north_m', 'lon', 'lat', 'hours', 'band', 'over_limit'], rows: sRows });
  }

  const wind = scene.results.wind;
  if (wind) {
    const { domain, ratio, u10 } = wind;
    layer('Pedestrian wind 1.5 m', 'WIND', [40, 170, 200]).meshes.push(
      gridMesh(
        domain.nx,
        domain.nz,
        (i, k) => {
          const [x, z] = columnCenter(domain, i, k);
          return en(x, PEDESTRIAN_HEIGHT_M, z);
        },
        (i, k) => {
          const r = ratio[i + domain.nx * k];
          if (r < 0) return null;
          return speedColor(r / RATIO_SCALE_MAX).map(Math.round) as [number, number, number];
        },
      ),
    );
    const wRows: (string | number)[][] = [];
    for (let k = 0; k < domain.nz; k++) {
      for (let i = 0; i < domain.nx; i++) {
        const r = ratio[i + domain.nx * k];
        if (r < 0) continue;
        const [x, z] = columnCenter(domain, i, k);
        const [lon, lat] = packLocalToLonLat(pack, x, z);
        const p = en(x, PEDESTRIAN_HEIGHT_M, z);
        wRows.push([+p[0].toFixed(2), +p[1].toFixed(2), +lon.toFixed(7), +lat.toFixed(7), +r.toFixed(4), +(r * u10).toFixed(3)]);
      }
    }
    tables.push({ name: 'wind-1.5m', header: ['east_m', 'north_m', 'lon', 'lat', 'ratio_u10', `speed_ms_at_u10_${u10}`], rows: wRows });
  }

  return {
    title: `${meta.name ?? entry.name}`,
    crs: pack.crs,
    origin: { ...pack.origin },
    offset,
    attribution: `${scene.loaded.meta.license ?? 'Source: MLIT Project PLATEAU (CC BY 4.0)'}. Zoning interpretation has not been reviewed by an architect.`,
    createdAt: new Date().toISOString(),
    layers: layers.filter((l) => l.meshes.length || l.polylines.length),
    tables,
  };
}
