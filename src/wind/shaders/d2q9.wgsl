// D2Q9 lattice Boltzmann compute kernels (WebGPU / WGSL).
//
// This mirrors src/wind/lbm2d/d2q9.ts pass for pass; see that file for the
// scheme and references. Three entry points, dispatched in order each step:
//
//   collide  : BGK + Guo forcing, in place on f_in; writes macro_out.
//   stream   : pull streaming f_in -> f_out with half-way bounce-back.
//   boundary : equilibrium velocity inlet (west) / pressure outlet (east) on f_out.
//
// Population layout is struct-of-arrays: f[i * n + c], c = y * nx + x.
// Uniform layout is documented in src/wind/lbm2d/params.ts.

struct Params {
  nx: u32,
  ny: u32,
  flags: u32,
  _pad0: u32,
  omega: f32,
  force_x: f32,
  force_y: f32,
  inlet_ux: f32,
  inlet_uy: f32,
  _pad1: f32,
  _pad2: f32,
  _pad3: f32,
};

const FLAG_PERIODIC_X: u32 = 1u;
const FLAG_PERIODIC_Y: u32 = 2u;
const FLAG_INLET: u32 = 4u;
const SOLID: u32 = 1u;

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> f_in: array<f32>;
@group(0) @binding(2) var<storage, read_write> f_out: array<f32>;
@group(0) @binding(3) var<storage, read> cell_type: array<u32>;
// (rho, ux, uy, 0) per cell, written by collide.
@group(0) @binding(4) var<storage, read_write> macro_out: array<vec4<f32>>;

//      6   2   5
//        \ | /
//      3 - 0 - 1
//        / | \
//      7   4   8
var<private> CX: array<i32, 9> = array<i32, 9>(0, 1, 0, -1, 0, 1, -1, -1, 1);
var<private> CY: array<i32, 9> = array<i32, 9>(0, 0, 1, 0, -1, 1, 1, -1, -1);
var<private> W: array<f32, 9> = array<f32, 9>(
  4.0 / 9.0,
  1.0 / 9.0, 1.0 / 9.0, 1.0 / 9.0, 1.0 / 9.0,
  1.0 / 36.0, 1.0 / 36.0, 1.0 / 36.0, 1.0 / 36.0
);
var<private> OPP: array<u32, 9> = array<u32, 9>(0u, 3u, 4u, 1u, 2u, 7u, 8u, 5u, 6u);

// f_i^eq = w_i rho (1 + 3 c.u + 4.5 (c.u)^2 - 1.5 u.u), cs^2 = 1/3.
fn equilibrium(i: u32, rho: f32, ux: f32, uy: f32) -> f32 {
  let cu = f32(CX[i]) * ux + f32(CY[i]) * uy;
  let uu = ux * ux + uy * uy;
  return W[i] * rho * (1.0 + 3.0 * cu + 4.5 * cu * cu - 1.5 * uu);
}

@compute @workgroup_size(8, 8, 1)
fn collide(@builtin(global_invocation_id) gid: vec3<u32>) {
  let x = gid.x;
  let y = gid.y;
  if (x >= params.nx || y >= params.ny) { return; }
  let n = params.nx * params.ny;
  let c = y * params.nx + x;
  if (cell_type[c] == SOLID) { return; }

  var f: array<f32, 9>;
  for (var i = 0u; i < 9u; i++) { f[i] = f_in[i * n + c]; }

  let rho = f[0] + f[1] + f[2] + f[3] + f[4] + f[5] + f[6] + f[7] + f[8];
  let mx = f[1] - f[3] + f[5] - f[6] - f[7] + f[8];
  let my = f[2] - f[4] + f[5] + f[6] - f[7] - f[8];
  // Guo: shift momentum by half the force before computing u.
  let ux = (mx + 0.5 * params.force_x * rho) / rho;
  let uy = (my + 0.5 * params.force_y * rho) / rho;
  macro_out[c] = vec4<f32>(rho, ux, uy, 0.0);

  let omega = params.omega;
  let force_scale = 1.0 - 0.5 * omega;
  let has_force = params.force_x != 0.0 || params.force_y != 0.0;
  for (var i = 0u; i < 9u; i++) {
    let feq = equilibrium(i, rho, ux, uy);
    var fi = f[i] - omega * (f[i] - feq);
    if (has_force) {
      // F_i = w_i [ (c_i - u)/cs^2 + (c_i.u) c_i / cs^4 ] . F, times rho
      // because the force is given per unit density.
      let cx = f32(CX[i]);
      let cy = f32(CY[i]);
      let cu = cx * ux + cy * uy;
      let fx = (cx - ux) * 3.0 + cu * cx * 9.0;
      let fy = (cy - uy) * 3.0 + cu * cy * 9.0;
      fi += force_scale * W[i] * (fx * params.force_x + fy * params.force_y) * rho;
    }
    f_in[i * n + c] = fi;
  }
}

@compute @workgroup_size(8, 8, 1)
fn stream(@builtin(global_invocation_id) gid: vec3<u32>) {
  let x = gid.x;
  let y = gid.y;
  if (x >= params.nx || y >= params.ny) { return; }
  let n = params.nx * params.ny;
  let c = y * params.nx + x;

  if (cell_type[c] == SOLID) {
    // Solid populations are never read; keep them stable like the CPU reference.
    for (var i = 0u; i < 9u; i++) { f_out[i * n + c] = f_in[i * n + c]; }
    return;
  }

  let nx_i = i32(params.nx);
  let ny_i = i32(params.ny);
  let periodic_x = (params.flags & FLAG_PERIODIC_X) != 0u;
  let periodic_y = (params.flags & FLAG_PERIODIC_Y) != 0u;

  for (var i = 0u; i < 9u; i++) {
    var sx = i32(x) - CX[i];
    var sy = i32(y) - CY[i];
    var outside = false;
    if (sx < 0 || sx >= nx_i) {
      if (periodic_x) { sx = (sx + nx_i) % nx_i; } else { outside = true; }
    }
    if (sy < 0 || sy >= ny_i) {
      if (periodic_y) { sy = (sy + ny_i) % ny_i; } else { outside = true; }
    }
    if (outside) {
      f_out[i * n + c] = f_in[OPP[i] * n + c];
      continue;
    }
    let s = u32(sy) * params.nx + u32(sx);
    if (cell_type[s] == SOLID) {
      // Half-way bounce-back.
      f_out[i * n + c] = f_in[OPP[i] * n + c];
    } else {
      f_out[i * n + c] = f_in[i * n + s];
    }
  }
}

// One thread per row. Inlet: f_eq(rho of x=1, u_in) at x=0.
// Outlet: f_eq(rho=1, u of x=nx-2) at x=nx-1.
@compute @workgroup_size(64, 1, 1)
fn boundary(@builtin(global_invocation_id) gid: vec3<u32>) {
  let y = gid.x;
  if (y >= params.ny) { return; }
  if ((params.flags & FLAG_INLET) == 0u) { return; }
  let nx = params.nx;
  let n = nx * params.ny;
  let c = y * nx;

  if (cell_type[c] != SOLID && cell_type[c + 1u] != SOLID) {
    var rho = 0.0;
    for (var i = 0u; i < 9u; i++) { rho += f_out[i * n + c + 1u]; }
    for (var i = 0u; i < 9u; i++) {
      f_out[i * n + c] = equilibrium(i, rho, params.inlet_ux, params.inlet_uy);
    }
  }

  let ce = c + nx - 1u;
  if (cell_type[ce] != SOLID && cell_type[ce - 1u] != SOLID) {
    var rho = 0.0;
    var mx = 0.0;
    var my = 0.0;
    for (var i = 0u; i < 9u; i++) {
      let v = f_out[i * n + ce - 1u];
      rho += v;
      mx += v * f32(CX[i]);
      my += v * f32(CY[i]);
    }
    let ux = mx / rho;
    let uy = my / rho;
    for (var i = 0u; i < 9u; i++) {
      f_out[i * n + ce] = equilibrium(i, 1.0, ux, uy);
    }
  }
}
