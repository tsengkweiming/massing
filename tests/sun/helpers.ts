/** Shared geometry for the sun tests. */

/** Closed box [x0,x1] x [0,h] x [z0,z1] as 12 triangles (scene frame). */
export function boxTris(x0: number, x1: number, z0: number, z1: number, h: number): Float32Array {
  const v = (x: number, y: number, z: number) => [x, y, z];
  const q = (a: number[], b: number[], c: number[], d: number[]) => [...a, ...b, ...c, ...a, ...c, ...d];
  const p = [
    v(x0, 0, z0), v(x1, 0, z0), v(x1, 0, z1), v(x0, 0, z1),
    v(x0, h, z0), v(x1, h, z0), v(x1, h, z1), v(x0, h, z1),
  ];
  return new Float32Array([
    ...q(p[0], p[1], p[2], p[3]), ...q(p[4], p[7], p[6], p[5]),
    ...q(p[0], p[4], p[5], p[1]), ...q(p[1], p[5], p[6], p[2]),
    ...q(p[2], p[6], p[7], p[3]), ...q(p[3], p[7], p[4], p[0]),
  ]);
}
