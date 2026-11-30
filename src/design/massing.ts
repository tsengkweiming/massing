/**
 * Design massing: a set of rotated rectangular volumes stacked by storey.
 *
 * All volumes share one storey height so overlapping volumes never count a
 * floor twice: floor areas come from slicing the union at each storey.
 * Frame for geometry: (east, north, up); scene output in (x east, y up, z south).
 */

import type { Manifold, ManifoldToplevel } from 'manifold-3d';
import { getManifold } from '@/zoning/envelope';

export type Vec2 = [number, number];

export interface Volume {
  id: string;
  name: string;
  /** Centre in (east, north) metres, pack frame. */
  cx: number;
  cy: number;
  width: number;
  depth: number;
  /** Counter-clockwise rotation of the width axis from east, degrees. */
  rotationDeg: number;
  /** First storey (0 = ground floor). */
  baseFloor: number;
  floors: number;
}

export interface MeshEN {
  vertProperties: Float32Array;
  triVerts: Uint32Array;
}

export interface MassingResult {
  volume: number;
  /** 建築面積: area of the union of footprints (m^2). */
  buildingArea: number;
  /** Floor plate per storey from the ground (m^2). */
  floorAreas: number[];
  /** 延べ面積 without any exemptions (m^2). */
  grossFloorArea: number;
  maxHeight: number;
  storeys: number;
  positions: Float32Array;
  meshEN: MeshEN;
}

/** Footprint corners, counter-clockwise in (east, north). */
export function volumeFootprint(v: Volume): Vec2[] {
  const t = (v.rotationDeg * Math.PI) / 180;
  const ux: Vec2 = [Math.cos(t), Math.sin(t)];
  const uy: Vec2 = [-Math.sin(t), Math.cos(t)];
  const hw = v.width / 2;
  const hd = v.depth / 2;
  return [
    [-hw, -hd],
    [hw, -hd],
    [hw, hd],
    [-hw, hd],
  ].map(([a, b]) => [v.cx + a * ux[0] + b * uy[0], v.cy + a * ux[1] + b * uy[1]]);
}

function volumeSolid(M: ManifoldToplevel, v: Volume, storey: number): Manifold | null {
  if (v.width <= 0 || v.depth <= 0 || v.floors <= 0) return null;
  const cs = new M.CrossSection([volumeFootprint(v)]);
  const solid = M.Manifold.extrude(cs, v.floors * storey).translate([0, 0, v.baseFloor * storey]);
  cs.delete();
  return solid;
}

function toScene(m: Manifold): { positions: Float32Array; meshEN: MeshEN } {
  const mesh = m.getMesh();
  const np = mesh.numProp;
  const nv = mesh.vertProperties.length / np;
  const vp = new Float32Array(nv * 3);
  for (let v = 0; v < nv; v++) for (let c = 0; c < 3; c++) vp[3 * v + c] = mesh.vertProperties[v * np + c];
  const tri = Uint32Array.from(mesh.triVerts);
  const positions = new Float32Array(tri.length * 3);
  for (let t = 0; t < tri.length; t++) {
    const o = 3 * tri[t];
    positions[3 * t] = vp[o];
    positions[3 * t + 1] = vp[o + 2];
    positions[3 * t + 2] = -vp[o + 1];
  }
  return { positions, meshEN: { vertProperties: vp, triVerts: tri } };
}

export function solidFromMesh(M: ManifoldToplevel, mesh: MeshEN): Manifold {
  const m = new M.Mesh({ numProp: 3, vertProperties: mesh.vertProperties, triVerts: mesh.triVerts });
  m.merge();
  return new M.Manifold(m);
}

export async function buildMassing(volumes: Volume[], storeyHeight: number): Promise<MassingResult> {
  const M = await getManifold();
  const solids = volumes.map((v) => volumeSolid(M, v, storeyHeight)).filter((s): s is Manifold => s !== null);
  if (solids.length === 0) {
    return { volume: 0, buildingArea: 0, floorAreas: [], grossFloorArea: 0, maxHeight: 0, storeys: 0, positions: new Float32Array(0), meshEN: { vertProperties: new Float32Array(0), triVerts: new Uint32Array(0) } };
  }
  const union = solids.length === 1 ? solids[0] : M.Manifold.union(solids);
  const volume = union.volume();
  const bb = union.boundingBox();
  const maxHeight = bb.max[2];
  const storeys = Math.round(maxHeight / storeyHeight);
  const floorAreas: number[] = [];
  for (let k = 0; k < storeys; k++) {
    const s = union.slice((k + 0.5) * storeyHeight);
    floorAreas.push(s.area());
    s.delete();
  }
  const projection = union.project();
  const buildingArea = projection.area();
  projection.delete();
  const { positions, meshEN } = toScene(union);
  if (union !== solids[0]) union.delete();
  for (const s of solids) s.delete();
  return { volume, buildingArea, floorAreas, grossFloorArea: floorAreas.reduce((a, b) => a + b, 0), maxHeight, storeys, positions, meshEN };
}

/** Part of the massing outside the envelope: volume and scene triangles. */
export async function overflow(massing: MeshEN, envelope: MeshEN): Promise<{ volume: number; positions: Float32Array }> {
  const M = await getManifold();
  if (massing.triVerts.length === 0) return { volume: 0, positions: new Float32Array(0) };
  const a = solidFromMesh(M, massing);
  const b = solidFromMesh(M, envelope);
  const out = a.subtract(b);
  const volume = out.volume();
  const positions = volume > 1e-6 ? toScene(out).positions : new Float32Array(0);
  for (const m of [a, b, out]) m.delete();
  return { volume, positions };
}

let nextId = 1;
export function newVolumeId(): string {
  return `v${nextId++}`;
}
