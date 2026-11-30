// D3Q19 lattice Boltzmann kernels (WebGPU / WGSL).
//
// Pass-for-pass mirror of src/wind/lbm3d/d3q19.ts; see that file for the
// scheme and references. Per time step: collide (in place on f_in), stream
// (f_in -> f_out), boundary (open x faces on f_out). `slice` extracts the
// pedestrian-level velocity and accumulates its time mean; `init` fills
// fluid cells with the inlet profile at equilibrium.
//
// Layout: struct-of-arrays f[i * n + c], c = x + nx * (y + ny * z).
// Uniform layout: src/wind/lbm3d/params.ts.

struct Params {
  nx: u32, ny: u32, nz: u32, n: u32,
  face0: u32, face1: u32, face2: u32, face3: u32,
  face4: u32, face5: u32, flags: u32, rowThreads: u32,
  tau0: f32, csSq: f32, forceX: f32, forceY: f32,
  forceZ: f32, sliceY0: u32, sliceW: f32, accumulate: u32,
};

const SOLID: u32 = 1u;
const BC_PERIODIC: u32 = 0u;
const BC_NOSLIP: u32 = 1u;
const BC_FREESLIP: u32 = 2u;
const BC_OPEN: u32 = 3u;
const FLAG_REGULARIZED: u32 = 1u;
const FLAG_FORCE: u32 = 2u;
const CS2: f32 = 1.0 / 3.0;

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> f_in: array<f32>;
@group(0) @binding(2) var<storage, read_write> f_out: array<f32>;
@group(0) @binding(3) var<storage, read> cell_type: array<u32>;
@group(0) @binding(4) var<storage, read> inlet: array<f32>;
@group(0) @binding(5) var<storage, read_write> slice_cur: array<vec4<f32>>;
@group(0) @binding(6) var<storage, read_write> slice_mean: array<vec4<f32>>;

var<private> CX: array<i32, 19> = array<i32, 19>(0, 1, -1, 0, 0, 0, 0, 1, -1, 1, -1, 0, 0, 1, -1, 1, -1, 0, 0);
var<private> CY: array<i32, 19> = array<i32, 19>(0, 0, 0, 1, -1, 0, 0, 1, -1, 0, 0, 1, -1, -1, 1, 0, 0, 1, -1);
var<private> CZ: array<i32, 19> = array<i32, 19>(0, 0, 0, 0, 0, 1, -1, 0, 0, 1, -1, 1, -1, 0, 0, -1, 1, -1, 1);
var<private> W: array<f32, 19> = array<f32, 19>(
  1.0 / 3.0,
  1.0 / 18.0, 1.0 / 18.0, 1.0 / 18.0, 1.0 / 18.0, 1.0 / 18.0, 1.0 / 18.0,
  1.0 / 36.0, 1.0 / 36.0, 1.0 / 36.0, 1.0 / 36.0, 1.0 / 36.0, 1.0 / 36.0,
  1.0 / 36.0, 1.0 / 36.0, 1.0 / 36.0, 1.0 / 36.0, 1.0 / 36.0, 1.0 / 36.0
);
var<private> OPP: array<u32, 19> = array<u32, 19>(0u, 2u, 1u, 4u, 3u, 6u, 5u, 8u, 7u, 10u, 9u, 12u, 11u, 14u, 13u, 16u, 15u, 18u, 17u);
var<private> MIR_X: array<u32, 19> = array<u32, 19>(0u, 2u, 1u, 3u, 4u, 5u, 6u, 14u, 13u, 16u, 15u, 11u, 12u, 8u, 7u, 10u, 9u, 17u, 18u);
var<private> MIR_Y: array<u32, 19> = array<u32, 19>(0u, 1u, 2u, 4u, 3u, 5u, 6u, 13u, 14u, 9u, 10u, 18u, 17u, 7u, 8u, 15u, 16u, 12u, 11u);
var<private> MIR_Z: array<u32, 19> = array<u32, 19>(0u, 1u, 2u, 3u, 4u, 6u, 5u, 7u, 8u, 15u, 16u, 17u, 18u, 13u, 14u, 9u, 10u, 11u, 12u);

fn equilibrium(i: u32, rho: f32, u: vec3<f32>) -> f32 {
  let c = vec3<f32>(f32(CX[i]), f32(CY[i]), f32(CZ[i]));
  let cu = dot(c, u);
  return W[i] * rho * (1.0 + 3.0 * cu + 4.5 * cu * cu - 1.5 * dot(u, u));
}

fn cell_index(gid: vec3<u32>) -> u32 {
  return gid.x + gid.y * params.rowThreads;
}

fn idx3(p: vec3<i32>) -> u32 {
  return u32(p.x) + params.nx * (u32(p.y) + params.ny * u32(p.z));
}

fn face_bc(axis: u32, low: bool) -> u32 {
  let k = axis * 2u + select(1u, 0u, low);
  switch k {
    case 0u: { return params.face0; }
    case 1u: { return params.face1; }
    case 2u: { return params.face2; }
    case 3u: { return params.face3; }
    case 4u: { return params.face4; }
    default: { return params.face5; }
  }
}

@compute @workgroup_size(128)
fn collide(@builtin(global_invocation_id) gid: vec3<u32>) {
  let c = cell_index(gid);
  if (c >= params.n || cell_type[c] == SOLID) { return; }
  let n = params.n;
  var f: array<f32, 19>;
  var rho = 0.0;
  var m = vec3<f32>(0.0);
  for (var i = 0u; i < 19u; i++) {
    let v = f_in[i * n + c];
    f[i] = v;
    rho += v;
    m += v * vec3<f32>(f32(CX[i]), f32(CY[i]), f32(CZ[i]));
  }
  let force = vec3<f32>(params.forceX, params.forceY, params.forceZ);
  let u = (m + 0.5 * force * rho) / rho;
  let j = m - rho * u; // first-order non-equilibrium moment (Guo half-force shift)

  var feq: array<f32, 19>;
  var pxx = 0.0; var pyy = 0.0; var pzz = 0.0;
  var pxy = 0.0; var pxz = 0.0; var pyz = 0.0;
  for (var i = 0u; i < 19u; i++) {
    let e = equilibrium(i, rho, u);
    feq[i] = e;
    let d = f[i] - e;
    let cx = f32(CX[i]); let cy = f32(CY[i]); let cz = f32(CZ[i]);
    pxx += cx * cx * d; pyy += cy * cy * d; pzz += cz * cz * d;
    pxy += cx * cy * d; pxz += cx * cz * d; pyz += cy * cz * d;
  }
  let pi_norm = sqrt(pxx * pxx + pyy * pyy + pzz * pzz + 2.0 * (pxy * pxy + pxz * pxz + pyz * pyz));
  var tau = params.tau0;
  if (params.csSq > 0.0) {
    // Smagorinsky (Hou et al. 1996), closed form; see smagorinskyTau() in d3q19.ts.
    tau = 0.5 * (params.tau0 + sqrt(params.tau0 * params.tau0 + 18.0 * sqrt(2.0) * params.csSq * pi_norm / rho));
  }
  let omega = 1.0 / tau;
  let regularized = (params.flags & FLAG_REGULARIZED) != 0u;
  let has_force = (params.flags & FLAG_FORCE) != 0u;
  let force_scale = 1.0 - 0.5 * omega;

  for (var i = 0u; i < 19u; i++) {
    let cx = f32(CX[i]); let cy = f32(CY[i]); let cz = f32(CZ[i]);
    var post: f32;
    if (regularized) {
      let q_pi = (cx * cx - CS2) * pxx + (cy * cy - CS2) * pyy + (cz * cz - CS2) * pzz
        + 2.0 * (cx * cy * pxy + cx * cz * pxz + cy * cz * pyz);
      let cj = cx * j.x + cy * j.y + cz * j.z;
      post = feq[i] + (1.0 - omega) * W[i] * (3.0 * cj + 4.5 * q_pi);
    } else {
      post = f[i] - omega * (f[i] - feq[i]);
    }
    if (has_force) {
      let cu = cx * u.x + cy * u.y + cz * u.z;
      let g = vec3<f32>(cx - u.x, cy - u.y, cz - u.z) * 3.0 + vec3<f32>(cx, cy, cz) * cu * 9.0;
      post += force_scale * W[i] * dot(g, force) * rho;
    }
    f_in[i * n + c] = post;
  }
}

@compute @workgroup_size(128)
fn stream(@builtin(global_invocation_id) gid: vec3<u32>) {
  let c = cell_index(gid);
  if (c >= params.n) { return; }
  let n = params.n;
  if (cell_type[c] == SOLID) {
    for (var i = 0u; i < 19u; i++) { f_out[i * n + c] = f_in[i * n + c]; }
    return;
  }
  let nx = params.nx;
  let ny = params.ny;
  let p = vec3<i32>(i32(c % nx), i32((c / nx) % ny), i32(c / (nx * ny)));
  let dims = vec3<i32>(i32(nx), i32(ny), i32(params.nz));

  for (var i = 0u; i < 19u; i++) {
    var s = p - vec3<i32>(CX[i], CY[i], CZ[i]);
    var noslip = false;
    var open = false;
    var refl = vec3<bool>(false, false, false);
    for (var a = 0u; a < 3u; a++) {
      if (s[a] >= 0 && s[a] < dims[a]) { continue; }
      let bc = face_bc(a, s[a] < 0);
      if (bc == BC_PERIODIC) {
        s[a] = (s[a] + dims[a]) % dims[a];
      } else if (bc == BC_NOSLIP) {
        noslip = true;
      } else if (bc == BC_OPEN) {
        open = true;
      } else {
        refl[a] = true;
      }
    }
    if (noslip) {
      f_out[i * n + c] = f_in[OPP[i] * n + c];
      continue;
    }
    if (open) {
      f_out[i * n + c] = f_in[i * n + c]; // replaced by the boundary pass
      continue;
    }
    if (any(refl)) {
      var jdir = i;
      if (refl.x) { jdir = MIR_X[jdir]; }
      if (refl.y) { jdir = MIR_Y[jdir]; }
      if (refl.z) { jdir = MIR_Z[jdir]; }
      for (var a = 0u; a < 3u; a++) { if (refl[a]) { s[a] = p[a]; } }
      let ok = all(s >= vec3<i32>(0)) && all(s < dims);
      if (!ok) {
        f_out[i * n + c] = f_in[jdir * n + c];
      } else {
        let sc = idx3(s);
        if (cell_type[sc] == SOLID) {
          f_out[i * n + c] = f_in[jdir * n + c];
        } else {
          f_out[i * n + c] = f_in[jdir * n + sc];
        }
      }
      continue;
    }
    let sc = idx3(s);
    if (cell_type[sc] == SOLID) {
      f_out[i * n + c] = f_in[OPP[i] * n + c];
    } else {
      f_out[i * n + c] = f_in[i * n + sc];
    }
  }
}

// One thread per (y, z) row; operates on f_out (what stream just wrote).
@compute @workgroup_size(128)
fn boundary(@builtin(global_invocation_id) gid: vec3<u32>) {
  let t = cell_index(gid);
  let ny = params.ny;
  if (t >= ny * params.nz) { return; }
  let y = t % ny;
  let z = t / ny;
  let n = params.n;
  let nx = params.nx;
  if (params.face0 == BC_OPEN) {
    let c = nx * (y + ny * z);
    let cn = c + 1u;
    if (cell_type[c] != SOLID && cell_type[cn] != SOLID) {
      var rho = 0.0;
      for (var i = 0u; i < 19u; i++) { rho += f_out[i * n + cn]; }
      let u = vec3<f32>(inlet[y], 0.0, 0.0);
      for (var i = 0u; i < 19u; i++) { f_out[i * n + c] = equilibrium(i, rho, u); }
    }
  }
  if (params.face1 == BC_OPEN) {
    let c = nx - 1u + nx * (y + ny * z);
    let cn = c - 1u;
    if (cell_type[c] != SOLID && cell_type[cn] != SOLID) {
      var rho = 0.0;
      var m = vec3<f32>(0.0);
      for (var i = 0u; i < 19u; i++) {
        let v = f_out[i * n + cn];
        rho += v;
        m += v * vec3<f32>(f32(CX[i]), f32(CY[i]), f32(CZ[i]));
      }
      let u = m / rho;
      for (var i = 0u; i < 19u; i++) { f_out[i * n + c] = equilibrium(i, 1.0, u); }
    }
  }
}

fn velocity_at(c: u32) -> vec3<f32> {
  let n = params.n;
  var rho = 0.0;
  var m = vec3<f32>(0.0);
  for (var i = 0u; i < 19u; i++) {
    let v = f_in[i * n + c];
    rho += v;
    m += v * vec3<f32>(f32(CX[i]), f32(CY[i]), f32(CZ[i]));
  }
  return m / rho;
}

// One thread per (x, z) column: velocity interpolated between layers y0 and
// y0 + 1, written as (ux, uy, uz, |u|); |u| = -1 marks a solid column.
@compute @workgroup_size(128)
fn slice(@builtin(global_invocation_id) gid: vec3<u32>) {
  let t = cell_index(gid);
  let nx = params.nx;
  if (t >= nx * params.nz) { return; }
  let x = t % nx;
  let z = t / nx;
  let y0 = params.sliceY0;
  let y1 = min(y0 + 1u, params.ny - 1u);
  let c0 = x + nx * (y0 + params.ny * z);
  let c1 = x + nx * (y1 + params.ny * z);
  if (cell_type[c0] == SOLID) {
    slice_cur[t] = vec4<f32>(0.0, 0.0, 0.0, -1.0);
    return;
  }
  var u = velocity_at(c0);
  if (cell_type[c1] != SOLID && y1 != y0) {
    u = mix(u, velocity_at(c1), params.sliceW);
  }
  let v = vec4<f32>(u, length(u));
  slice_cur[t] = v;
  if (params.accumulate != 0u) {
    slice_mean[t] = slice_mean[t] + v;
  }
}

// Fluid cells to equilibrium at rho = 1 with the inlet profile u(y).
@compute @workgroup_size(128)
fn init(@builtin(global_invocation_id) gid: vec3<u32>) {
  let c = cell_index(gid);
  if (c >= params.n) { return; }
  let n = params.n;
  let y = (c / params.nx) % params.ny;
  let u = vec3<f32>(inlet[y], 0.0, 0.0);
  for (var i = 0u; i < 19u; i++) { f_in[i * n + c] = equilibrium(i, 1.0, u); }
}
