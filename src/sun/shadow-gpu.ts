/** WebGPU shadow hours; same inputs and output as shadowHoursCpu(). */

import shaderSource from './shaders/shadow-hours.wgsl?raw';
import type { PlaneGrid } from './shadow-hours';
import type { SunSample } from './solar';

const WORKGROUP = 64;
const pipelines = new WeakMap<GPUDevice, Promise<GPUComputePipeline>>();

function pipelineFor(device: GPUDevice): Promise<GPUComputePipeline> {
  let p = pipelines.get(device);
  if (!p) {
    p = (async () => {
      const module = device.createShaderModule({ label: 'shadow-hours.wgsl', code: shaderSource });
      const info = await module.getCompilationInfo();
      const errors = info.messages.filter((m) => m.type === 'error');
      if (errors.length) throw new Error('shadow-hours.wgsl: ' + errors.map((m) => `${m.lineNum}:${m.linePos} ${m.message}`).join('; '));
      return device.createComputePipelineAsync({ label: 'shadow hours', layout: 'auto', compute: { module, entryPoint: 'main' } });
    })();
    pipelines.set(device, p);
  }
  return p;
}

export async function shadowHoursGpu(device: GPUDevice, tris: Float32Array, grid: PlaneGrid, suns: SunSample[], hoursPerSample: number): Promise<Float32Array> {
  const pipeline = await pipelineFor(device);
  // Keep only triangles that reach above the plane, packed as 3 x vec4.
  const keep: number[] = [];
  for (let t = 0; t < tris.length / 9; t++) {
    const o = 9 * t;
    if (Math.max(tris[o + 1], tris[o + 4], tris[o + 7]) > grid.height) keep.push(t);
  }
  const triData = new Float32Array(Math.max(1, keep.length) * 12);
  keep.forEach((t, j) => {
    for (let v = 0; v < 3; v++) {
      triData[12 * j + 4 * v] = tris[9 * t + 3 * v];
      triData[12 * j + 4 * v + 1] = tris[9 * t + 3 * v + 1];
      triData[12 * j + 4 * v + 2] = tris[9 * t + 3 * v + 2];
    }
  });
  const sunData = new Float32Array(Math.max(1, suns.length) * 4);
  suns.forEach((s, j) => sunData.set([...s.dir, 0], 4 * j));
  const n = grid.nx * grid.nz;

  const params = new ArrayBuffer(48);
  const u = new Uint32Array(params);
  const f = new Float32Array(params);
  u[0] = grid.nx;
  u[1] = grid.nz;
  u[2] = keep.length;
  u[3] = suns.length;
  f[4] = grid.origin[0];
  f[5] = grid.origin[1];
  f[6] = grid.spacing;
  f[7] = grid.height;
  f[8] = hoursPerSample;

  const mk = (data: ArrayBufferView<ArrayBuffer> | ArrayBuffer, usage: number) => {
    const size = Math.max(16, Math.ceil(data.byteLength / 16) * 16);
    const b = device.createBuffer({ size, usage: usage | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(b, 0, data);
    return b;
  };
  const uni = mk(params, GPUBufferUsage.UNIFORM);
  const tb = mk(triData, GPUBufferUsage.STORAGE);
  const sb = mk(sunData, GPUBufferUsage.STORAGE);
  const out = device.createBuffer({ size: Math.max(16, n * 4), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const stage = device.createBuffer({ size: Math.max(16, n * 4), usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  const bind = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: uni } },
      { binding: 1, resource: { buffer: tb } },
      { binding: 2, resource: { buffer: sb } },
      { binding: 3, resource: { buffer: out } },
    ],
  });
  const enc = device.createCommandEncoder();
  const pass = enc.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, bind);
  pass.dispatchWorkgroups(Math.ceil(n / WORKGROUP));
  pass.end();
  enc.copyBufferToBuffer(out, 0, stage, 0, Math.max(16, n * 4));
  device.queue.submit([enc.finish()]);
  await stage.mapAsync(GPUMapMode.READ);
  const result = new Float32Array(stage.getMappedRange().slice(0, n * 4));
  stage.unmap();
  for (const b of [uni, tb, sb, out, stage]) b.destroy();
  return result;
}
