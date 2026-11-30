/**
 * D2Q9 solver on WebGPU compute. Same options and semantics as the CPU
 * reference in ./d2q9.ts; the buffer state after step() is post-stream,
 * pre-collide in both, so populations can be compared directly.
 *
 * Each pass (collide, stream, boundary) can be dispatched on its own, which is
 * how gpu-verify.ts checks them individually against the CPU reference.
 */

import shaderSource from '@/wind/shaders/d2q9.wgsl?raw';
import { type D2Q9Options, Q, SOLID, equilibrium } from './d2q9';
import { aosToSoa, soaToAos } from './layout';
import {
  D2Q9_PARAMS_BYTES,
  D2Q9_WORKGROUP_1D,
  D2Q9_WORKGROUP_2D,
  type D2Q9KernelParams,
  kernelParamsFromOptions,
  packD2Q9Params,
} from './params';

export interface MacroFields {
  rho: Float32Array;
  ux: Float32Array;
  uy: Float32Array;
}

export class D2Q9Gpu {
  readonly nx: number;
  readonly ny: number;
  readonly tau: number;
  readonly params: D2Q9KernelParams;
  /** CPU mirror of the cell type grid; uploaded lazily before the next dispatch. */
  readonly cellType: Uint8Array;

  private readonly device: GPUDevice;
  private readonly uniformBuffer: GPUBuffer;
  private readonly fBuffers: [GPUBuffer, GPUBuffer];
  private readonly cellTypeBuffer: GPUBuffer;
  private readonly macroBuffer: GPUBuffer;
  private readonly stagingF: GPUBuffer;
  private readonly stagingMacro: GPUBuffer;
  private readonly bindGroups: [GPUBindGroup, GPUBindGroup];
  private readonly collidePipeline: GPUComputePipeline;
  private readonly streamPipeline: GPUComputePipeline;
  private readonly boundaryPipeline: GPUComputePipeline;

  /** Index of the buffer holding the current populations. */
  private current: 0 | 1 = 0;
  private cellTypeDirty = true;
  private stepCount = 0;
  private destroyed = false;

  private constructor(
    device: GPUDevice,
    opts: D2Q9Options,
    pipelines: [GPUComputePipeline, GPUComputePipeline, GPUComputePipeline],
    layout: GPUBindGroupLayout,
  ) {
    this.device = device;
    this.params = kernelParamsFromOptions(opts);
    this.nx = opts.nx;
    this.ny = opts.ny;
    this.tau = opts.tau;
    [this.collidePipeline, this.streamPipeline, this.boundaryPipeline] = pipelines;

    const n = this.nx * this.ny;
    const fBytes = n * Q * 4;
    this.cellType = new Uint8Array(n);

    this.uniformBuffer = device.createBuffer({
      label: 'd2q9 params',
      size: D2Q9_PARAMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.uniformBuffer, 0, packD2Q9Params(this.params));

    const fUsage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
    this.fBuffers = [
      device.createBuffer({ label: 'd2q9 f A', size: fBytes, usage: fUsage }),
      device.createBuffer({ label: 'd2q9 f B', size: fBytes, usage: fUsage }),
    ];
    this.cellTypeBuffer = device.createBuffer({
      label: 'd2q9 cell type',
      size: n * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.macroBuffer = device.createBuffer({
      label: 'd2q9 macro',
      size: n * 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    this.stagingF = device.createBuffer({
      label: 'd2q9 staging f',
      size: fBytes,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    this.stagingMacro = device.createBuffer({
      label: 'd2q9 staging macro',
      size: n * 16,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });

    const makeBindGroup = (fin: GPUBuffer, fout: GPUBuffer, label: string) =>
      device.createBindGroup({
        label,
        layout,
        entries: [
          { binding: 0, resource: { buffer: this.uniformBuffer } },
          { binding: 1, resource: { buffer: fin } },
          { binding: 2, resource: { buffer: fout } },
          { binding: 3, resource: { buffer: this.cellTypeBuffer } },
          { binding: 4, resource: { buffer: this.macroBuffer } },
        ],
      });
    this.bindGroups = [
      makeBindGroup(this.fBuffers[0], this.fBuffers[1], 'd2q9 A->B'),
      makeBindGroup(this.fBuffers[1], this.fBuffers[0], 'd2q9 B->A'),
    ];

    this.initialize(1, 0, 0);
  }

  static async create(device: GPUDevice, opts: D2Q9Options): Promise<D2Q9Gpu> {
    const module = device.createShaderModule({ label: 'd2q9.wgsl', code: shaderSource });
    const info = await module.getCompilationInfo();
    const errors = info.messages.filter((m) => m.type === 'error');
    if (errors.length > 0) {
      throw new Error(
        'd2q9.wgsl failed to compile:\n' +
          errors.map((m) => `  ${m.lineNum}:${m.linePos} ${m.message}`).join('\n'),
      );
    }

    const layout = device.createBindGroupLayout({
      label: 'd2q9 bind group layout',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      ],
    });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    const make = (entryPoint: string) =>
      device.createComputePipelineAsync({
        label: `d2q9 ${entryPoint}`,
        layout: pipelineLayout,
        compute: { module, entryPoint },
      });
    const pipelines = await Promise.all([make('collide'), make('stream'), make('boundary')]);
    return new D2Q9Gpu(device, opts, pipelines, layout);
  }

  get steps(): number {
    return this.stepCount;
  }

  idx(x: number, y: number): number {
    return y * this.nx + x;
  }

  setSolid(x: number, y: number, solid = true): void {
    this.cellType[this.idx(x, y)] = solid ? SOLID : 0;
    this.cellTypeDirty = true;
  }

  addCylinder(cx: number, cy: number, radius: number): void {
    const r2 = radius * radius;
    for (let y = 0; y < this.ny; y++) {
      for (let x = 0; x < this.nx; x++) {
        const dx = x - cx;
        const dy = y - cy;
        if (dx * dx + dy * dy <= r2) this.setSolid(x, y);
      }
    }
  }

  clearSolids(): void {
    this.cellType.fill(0);
    this.cellTypeDirty = true;
  }

  /** Replace the cell type grid wholesale (e.g. copied from a CPU solver). */
  setCellTypes(types: Uint8Array): void {
    if (types.length !== this.cellType.length) throw new Error('setCellTypes: size mismatch');
    this.cellType.set(types);
    this.cellTypeDirty = true;
  }

  initialize(rho: number, ux: number, uy: number): void {
    this.initializeField(() => [rho, ux, uy]);
  }

  initializeField(field: (x: number, y: number) => [number, number, number]): void {
    const n = this.nx * this.ny;
    const aos = new Float32Array(n * Q);
    for (let y = 0; y < this.ny; y++) {
      for (let x = 0; x < this.nx; x++) {
        const c = this.idx(x, y);
        const [rho, ux, uy] = field(x, y);
        for (let i = 0; i < Q; i++) aos[c * Q + i] = equilibrium(i, rho, ux, uy);
      }
    }
    this.uploadPopulations(aos);
    this.stepCount = 0;
  }

  /** Upload populations in the CPU (array-of-structs) layout into the current buffer. */
  uploadPopulations(aos: Float32Array): void {
    const n = this.nx * this.ny;
    const soa = aosToSoa(aos, n);
    this.device.queue.writeBuffer(this.fBuffers[this.current], 0, soa);
  }

  private flushCellTypes(): void {
    if (!this.cellTypeDirty) return;
    const u32 = new Uint32Array(this.cellType.length);
    for (let c = 0; c < u32.length; c++) u32[c] = this.cellType[c];
    this.device.queue.writeBuffer(this.cellTypeBuffer, 0, u32);
    this.cellTypeDirty = false;
  }

  private encodeCollide(pass: GPUComputePassEncoder): void {
    pass.setPipeline(this.collidePipeline);
    pass.setBindGroup(0, this.bindGroups[this.current]);
    pass.dispatchWorkgroups(
      Math.ceil(this.nx / D2Q9_WORKGROUP_2D),
      Math.ceil(this.ny / D2Q9_WORKGROUP_2D),
    );
  }

  private encodeStream(pass: GPUComputePassEncoder): void {
    pass.setPipeline(this.streamPipeline);
    pass.setBindGroup(0, this.bindGroups[this.current]);
    pass.dispatchWorkgroups(
      Math.ceil(this.nx / D2Q9_WORKGROUP_2D),
      Math.ceil(this.ny / D2Q9_WORKGROUP_2D),
    );
  }

  /** Boundary pass acts on f_out of the current bind group, i.e. the buffer stream just wrote. */
  private encodeBoundary(pass: GPUComputePassEncoder): void {
    if (!this.params.inletVelocity) return;
    pass.setPipeline(this.boundaryPipeline);
    pass.setBindGroup(0, this.bindGroups[this.current]);
    pass.dispatchWorkgroups(Math.ceil(this.ny / D2Q9_WORKGROUP_1D));
  }

  private swap(): void {
    this.current = this.current === 0 ? 1 : 0;
  }

  /** Encode `steps` full time steps into one command buffer and submit it. */
  run(steps: number): void {
    this.assertAlive();
    if (steps <= 0) return;
    this.flushCellTypes();
    const encoder = this.device.createCommandEncoder({ label: `d2q9 run x${steps}` });
    const pass = encoder.beginComputePass();
    for (let s = 0; s < steps; s++) {
      this.encodeCollide(pass);
      this.encodeStream(pass);
      this.encodeBoundary(pass);
      this.swap();
    }
    pass.end();
    this.device.queue.submit([encoder.finish()]);
    this.stepCount += steps;
  }

  /** Run and resolve once the GPU has finished the work (for timing). */
  async runAndWait(steps: number): Promise<void> {
    this.run(steps);
    await this.device.queue.onSubmittedWorkDone();
  }

  /** Dispatch only the collide pass (in place). Mirrors D2Q9.collide(). */
  collideOnly(): void {
    this.submitSingle((pass) => this.encodeCollide(pass));
  }

  /** Dispatch only the stream pass (current -> other, then swap). Mirrors D2Q9.stream(). */
  streamOnly(): void {
    this.submitSingle((pass) => this.encodeStream(pass));
    this.swap();
  }

  /**
   * Dispatch only the boundary pass on the current buffer. Mirrors
   * D2Q9.applyBoundaries(). The kernel writes f_out of its bind group, so we
   * bind the *other* orientation to target the current buffer.
   */
  boundaryOnly(): void {
    if (!this.params.inletVelocity) return;
    this.swap();
    this.submitSingle((pass) => this.encodeBoundary(pass));
    this.swap();
  }

  private submitSingle(encode: (pass: GPUComputePassEncoder) => void): void {
    this.assertAlive();
    this.flushCellTypes();
    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    encode(pass);
    pass.end();
    this.device.queue.submit([encoder.finish()]);
  }

  /** Read back populations in the CPU (array-of-structs) layout. */
  async readPopulations(): Promise<Float32Array> {
    this.assertAlive();
    const n = this.nx * this.ny;
    const encoder = this.device.createCommandEncoder();
    encoder.copyBufferToBuffer(this.fBuffers[this.current], 0, this.stagingF, 0, n * Q * 4);
    this.device.queue.submit([encoder.finish()]);
    await this.stagingF.mapAsync(GPUMapMode.READ);
    const soa = new Float32Array(this.stagingF.getMappedRange().slice(0));
    this.stagingF.unmap();
    return soaToAos(soa, n);
  }

  /**
   * Read back (rho, ux, uy) as written by the most recent collide pass. Like
   * the CPU reference, these describe the state *before* that collision.
   */
  async readMacro(target?: MacroFields): Promise<MacroFields> {
    this.assertAlive();
    const n = this.nx * this.ny;
    const encoder = this.device.createCommandEncoder();
    encoder.copyBufferToBuffer(this.macroBuffer, 0, this.stagingMacro, 0, n * 16);
    this.device.queue.submit([encoder.finish()]);
    await this.stagingMacro.mapAsync(GPUMapMode.READ);
    const packed = new Float32Array(this.stagingMacro.getMappedRange());
    const out = target ?? {
      rho: new Float32Array(n),
      ux: new Float32Array(n),
      uy: new Float32Array(n),
    };
    for (let c = 0; c < n; c++) {
      out.rho[c] = packed[c * 4];
      out.ux[c] = packed[c * 4 + 1];
      out.uy[c] = packed[c * 4 + 2];
    }
    this.stagingMacro.unmap();
    return out;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const b of [
      this.uniformBuffer,
      ...this.fBuffers,
      this.cellTypeBuffer,
      this.macroBuffer,
      this.stagingF,
      this.stagingMacro,
    ]) {
      b.destroy();
    }
  }

  private assertAlive(): void {
    if (this.destroyed) throw new Error('D2Q9Gpu: used after destroy()');
  }
}

/** Request a WebGPU device, preferring the discrete GPU. Returns null when unavailable. */
export async function requestGpuDevice(): Promise<{ device: GPUDevice; adapter: GPUAdapter } | null> {
  if (typeof navigator === 'undefined' || !navigator.gpu) return null;
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) return null;
  const device = await adapter.requestDevice({ label: 'massing' });
  return { device, adapter };
}
