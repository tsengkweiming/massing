/**
 * Pedestrian-level wind slice drawn as a textured quad in the 3D scene.
 * The quad spans the wind-aligned lattice, so it rotates with the wind
 * direction; texel (i, k) is lattice column (i, k).
 */

import { BufferAttribute, BufferGeometry, DataTexture, DoubleSide, LinearFilter, Mesh, MeshBasicMaterial, RGBAFormat, SRGBColorSpace, UnsignedByteType } from 'three';
import type { WindDomain } from '@/wind/voxelize/domain';
import { lawsonClass, speedColor } from '@/wind/comfort';

export type WindDisplay = 'ratio' | 'comfort';

/** Speed ratio mapped to the top of the colour scale. */
export const RATIO_SCALE_MAX = 1.2;

export class WindOverlay {
  readonly mesh: Mesh;
  private readonly texture: DataTexture;
  private readonly pixels: Uint8Array;
  private readonly domain: WindDomain;

  constructor(domain: WindDomain, height: number) {
    this.domain = domain;
    const { nx, nz, dx, origin, dir, perp } = domain;
    const corner = (i: number, k: number) => [origin[0] + i * dx * dir[0] + k * dx * perp[0], height, origin[1] + i * dx * dir[1] + k * dx * perp[1]];
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array([...corner(0, 0), ...corner(nx, 0), ...corner(nx, nz), ...corner(0, nz)]), 3));
    g.setAttribute('uv', new BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2));
    g.setAttribute('normal', new BufferAttribute(new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]), 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    this.pixels = new Uint8Array(nx * nz * 4);
    this.texture = new DataTexture(this.pixels, nx, nz, RGBAFormat, UnsignedByteType);
    this.texture.colorSpace = SRGBColorSpace;
    this.texture.magFilter = LinearFilter;
    this.texture.minFilter = LinearFilter;
    this.texture.needsUpdate = true;
    this.mesh = new Mesh(g, new MeshBasicMaterial({ map: this.texture, transparent: true, side: DoubleSide, depthWrite: false, opacity: 0.92 }));
    this.mesh.renderOrder = 3;
  }

  /** Colour the slice: speed ratio ramp, or Lawson classes at reference speed u10. */
  update(ratio: Float32Array, mode: WindDisplay, u10: number): void {
    const p = this.pixels;
    for (let k = 0; k < ratio.length; k++) {
      const r = ratio[k];
      const o = 4 * k;
      if (r < 0) {
        p[o + 3] = 0;
        continue;
      }
      const c = mode === 'comfort' ? lawsonClass(r * u10).color : speedColor(r / RATIO_SCALE_MAX);
      p[o] = c[0];
      p[o + 1] = c[1];
      p[o + 2] = c[2];
      p[o + 3] = 235;
    }
    this.texture.needsUpdate = true;
  }

  /** Lattice column index under a scene point, or -1 outside the domain. */
  columnAt(x: number, z: number): number {
    const d = this.domain;
    const rx = x - d.origin[0];
    const rz = z - d.origin[1];
    const i = Math.floor((rx * d.dir[0] + rz * d.dir[1]) / d.dx);
    const k = Math.floor((rx * d.perp[0] + rz * d.perp[1]) / d.dx);
    if (i < 0 || k < 0 || i >= d.nx || k >= d.nz) return -1;
    return i + d.nx * k;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as MeshBasicMaterial).dispose();
    this.texture.dispose();
  }
}
