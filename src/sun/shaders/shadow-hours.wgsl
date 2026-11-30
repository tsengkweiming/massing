// Shadow hours on a horizontal plane (WebGPU). One thread per grid point;
// mirrors shadowHoursCpu() in src/sun/shadow-hours.ts.

struct Params {
  nx: u32,
  nz: u32,
  n_tris: u32,
  n_suns: u32,
  origin_x: f32,
  origin_z: f32,
  spacing: f32,
  height: f32,
  hours_per_sample: f32,
  _pad0: f32,
  _pad1: f32,
  _pad2: f32,
};

@group(0) @binding(0) var<uniform> params: Params;
// 3 x vec4 per triangle (xyz, unused w), already filtered to those reaching above the plane.
@group(0) @binding(1) var<storage, read> tris: array<vec4<f32>>;
// Unit vectors toward the sun.
@group(0) @binding(2) var<storage, read> suns: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> hours: array<f32>;

const EPS: f32 = 1e-7;

fn hits(t: u32, o: vec3<f32>, d: vec3<f32>) -> bool {
  let a = tris[3u * t].xyz;
  let e1 = tris[3u * t + 1u].xyz - a;
  let e2 = tris[3u * t + 2u].xyz - a;
  let p = cross(d, e2);
  let det = dot(e1, p);
  if (abs(det) < EPS) { return false; }
  let inv = 1.0 / det;
  let s = o - a;
  let u = dot(s, p) * inv;
  if (u < 0.0 || u > 1.0) { return false; }
  let q = cross(s, e1);
  let v = dot(d, q) * inv;
  if (v < 0.0 || u + v > 1.0) { return false; }
  return dot(e2, q) * inv > 1e-4;
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (idx >= params.nx * params.nz) { return; }
  let i = idx % params.nx;
  let k = idx / params.nx;
  let o = vec3<f32>(params.origin_x + f32(i) * params.spacing, params.height, params.origin_z + f32(k) * params.spacing);
  var shaded = 0u;
  for (var s = 0u; s < params.n_suns; s++) {
    let d = suns[s].xyz;
    for (var t = 0u; t < params.n_tris; t++) {
      if (hits(t, o, d)) {
        shaded++;
        break;
      }
    }
  }
  hours[idx] = f32(shaded) * params.hours_per_sample;
}
