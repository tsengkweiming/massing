/**
 * D3Q19 on WebGPU. Same options and state convention as the CPU reference
 * (./d3q19.ts): after step() the buffer holds post-stream, post-boundary
 * populations, struct-of-arrays in both, so readPopulations() can be compared
 * element by element with D3Q19.f.
 */

import shaderSource from '@/wind/shaders/d3q19.wgsl?raw';
import { type D3Q19Options, Q, SOLID } from './d3q19';
import {
  D3Q19_PARAMS_BYTES,
  D3Q19_WORKGROUP,
  type D3Q19KernelParams,
  type SliceParams,
  dispatchGrid,
  kernelParams3d,
  packParams3d,
} from './params';

type Entry = 'collide' | 'stream' | 'boundary' | 'slice' | 'init';
const ENTRIES: Entry[] = ['collide', 'stream', 'boundary', 'slice', 'init'];

export interface SliceData {
  nx: number;
  nz: number;
  /** (ux, uy, uz, |u|) per column, index x + nx * z; |u| = -1 for solid. */
  data: Float32Array;
}

export class D3Q19Gpu {
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  readonly n: number;
  readonly params: D3Q19KernelParams;
  readonly cellType: Uint8Array;

  private readonly device: GPUDevice;
  private readonly pipelines: Record<Entry, GPUComputePipeline>;
  private readonly uniforms: GPUBuffer[];
  private readonly fBuffers: [GPUBuffer, GPUBuffer];
  private readonly cellTypeBuffer: GPUBuffer;
  private readonly inletBuffer: GPUBuffer;
  private readonly sliceCur: GPUBuffer;
  private readonly sliceMean: GPUBuffer;
  private readonly staging: Map<number, GPUBuffer> = new Map();
  /** bindGroups[uniformSlot][orientation]; orientation 0 = A->B. */
  private readonly bindGroups: GPUBindGroup[][];
  private readonly cellsGrid: ReturnType<typeof dispatchGrid>;
  private readonly columnsGrid: ReturnType<typeof dispatchGrid>;
  private current: 0 | 1 = 0;
  private cellTypeDirty = true;
  private stepCount = 0;
  private meanSamples = 0;
  private slice: SliceParams = { y0: 0, w: 0, accumulate: false };
  private destroyed = false;

  /** Uniform slot 0: plain steps; slot 1: slice pass without accumulation; slot 2: slice with accumulation. */
  private static readonly SLOTS = 3;

  private constructor(device: GPUDevice, opts: D3Q19Options, pipelines: Record<Entry, GPUComputePipeline>, layout: GPUBindGroupLayout) {
    this.device = device;
    this.params = kernelParams3d(opts);
    this.nx = opts.nx;
    this.ny = opts.ny;
    this.nz = opts.nz;
    this.n = opts.nx * opts.ny * opts.nz;
    this.pipelines = pipelines;
    this.cellType = new Uint8Array(this.n);
    // One row-thread width for every dispatch so the uniform's rowThreads fits all grids.
    this.cellsGrid = dispatchGrid(this.n);
    this.columnsGrid = dispatchGrid(this.nx * this.nz);

    const fBytes = this.n * Q * 4;
    const maxBinding = Math.min(device.limits.maxStorageBufferBindingSize, device.limits.maxBufferSize);
    if (fBytes > maxBinding) {
      throw new Error(`D3Q19Gpu: ${(fBytes / 1e6).toFixed(0)} MB per population buffer exceeds this GPU's limit of ${(maxBinding / 1e6).toFixed(0)} MB`);
    }
    const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
    this.fBuffers = [
      device.createBuffer({ label: 'd3q19 f A', size: fBytes, usage }),
      device.createBuffer({ label: 'd3q19 f B', size: fBytes, usage }),
    ];
    this.cellTypeBuffer = device.createBuffer({ label: 'd3q19 cell type', size: this.n * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.inletBuffer = device.createBuffer({ label: 'd3q19 inlet', size: Math.max(16, this.ny * 4), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    const sliceBytes = this.nx * this.nz * 16;
    this.sliceCur = device.createBuffer({ label: 'd3q19 slice', size: sliceBytes, usage });
    this.sliceMean = device.createBuffer({ label: 'd3q19 slice mean', size: sliceBytes, usage });
    if (opts.inletProfile) device.queue.writeBuffer(this.inletBuffer, 0, Float32Array.from(opts.inletProfile));

    this.uniforms = [];
    for (let s = 0; s < D3Q19Gpu.SLOTS; s++) {
      this.uniforms.push(device.createBuffer({ label: `d3q19 params ${s}`, size: D3Q19_PARAMS_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));
    }
    this.writeUniforms();

    this.bindGroups = this.uniforms.map((u) =>
      [0, 1].map((o) =>
        device.createBindGroup({
          layout,
          entries: [
            { binding: 0, resource: { buffer: u } },
            { binding: 1, resource: { buffer: this.fBuffers[o] } },
            { binding: 2, resource: { buffer: this.fBuffers[1 - o] } },
            { binding: 3, resource: { buffer: this.cellTypeBuffer } },
            { binding: 4, resource: { buffer: this.inletBuffer } },
            { binding: 5, resource: { buffer: this.sliceCur } },
            { binding: 6, resource: { buffer: this.sliceMean } },
          ],
        }),
      ),
    );
  }

  static async create(device: GPUDevice, opts: D3Q19Options): Promise<D3Q19Gpu> {
    const module = device.createShaderModule({ label: 'd3q19.wgsl', code: shaderSource });
    const info = await module.getCompilationInfo();
    const errors = info.messages.filter((m) => m.type === 'error');
    if (errors.length) throw new Error('d3q19.wgsl failed to compile:\n' + errors.map((m) => `  ${m.lineNum}:${m.linePos} ${m.message}`).join('\n'));
    const storage = (type: GPUBufferBindingType): GPUBufferBindingLayout => ({ type });
    const layout = device.createBindGroupLayout({
      label: 'd3q19 layout',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: storage('uniform') },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: storage('storage') },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: storage('storage') },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: storage('read-only-storage') },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: storage('read-only-storage') },
        { binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: storage('storage') },
        { binding: 6, visibility: GPUShaderStage.COMPUTE, buffer: storage('storage') },
      ],
    });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    const built = await Promise.all(
      ENTRIES.map((entryPoint) => device.createComputePipelineAsync({ label: `d3q19 ${entryPoint}`, layout: pipelineLayout, compute: { module, entryPoint } })),
    );
    const pipelines = Object.fromEntries(ENTRIES.map((e, k) => [e, built[k]])) as Record<Entry, GPUComputePipeline>;
    return new D3Q19Gpu(device, opts, pipelines, layout);
  }

  get steps(): number {
    return this.stepCount;
  }

  get meanSampleCount(): number {
    return this.meanSamples;
  }

  idx(x: number, y: number, z: number): number {
    return x + this.nx * (y + this.ny * z);
  }

  private writeUniforms(): void {
    // rowThreads differs per dispatch shape, but every kernel recomputes its
    // index the same way, so each grid uses its own uniform copy. The three
    // grids share slot layout: cells grid for steps; columns grid for slices.
    const q = this.device.queue;
    q.writeBuffer(this.uniforms[0], 0, packParams3d(this.params, this.cellsGrid.rowThreads, this.slice));
    q.writeBuffer(this.uniforms[1], 0, packParams3d(this.params, this.columnsGrid.rowThreads, { ...this.slice, accumulate: false }));
    q.writeBuffer(this.uniforms[2], 0, packParams3d(this.params, this.columnsGrid.rowThreads, { ...this.slice, accumulate: true }));
  }

  setCellTypes(types: Uint8Array): void {
    if (types.length !== this.n) throw new Error('setCellTypes: size mismatch');
    this.cellType.set(types);
    this.cellTypeDirty = true;
  }

  setInletProfile(profile: Float32Array): void {
    if (profile.length !== this.ny) throw new Error('setInletProfile: length must be ny');
    this.device.queue.writeBuffer(this.inletBuffer, 0, Float32Array.from(profile));
  }

  /** Pedestrian slice (layer and interpolation weight); resets the running mean. */
  setSlice(y0: number, w: number): void {
    this.slice = { y0, w, accumulate: false };
    this.writeUniforms();
    this.resetMean();
  }

  resetMean(): void {
    const enc = this.device.createCommandEncoder();
    enc.clearBuffer(this.sliceMean);
    this.device.queue.submit([enc.finish()]);
    this.meanSamples = 0;
  }

  private flushCellTypes(): void {
    if (!this.cellTypeDirty) return;
    const u32 = new Uint32Array(this.n);
    for (let c = 0; c < this.n; c++) u32[c] = this.cellType[c] === SOLID ? 1 : 0;
    this.device.queue.writeBuffer(this.cellTypeBuffer, 0, u32);
    this.cellTypeDirty = false;
  }

  /** Upload populations (struct-of-arrays, same layout as D3Q19.f) into the current buffer. */
  uploadPopulations(f: Float32Array): void {
    if (f.length !== this.n * Q) throw new Error('uploadPopulations: size mismatch');
    this.device.queue.writeBuffer(this.fBuffers[this.current], 0, Float32Array.from(f));
    this.stepCount = 0;
  }

  /** All cells to equilibrium with the inlet profile (on the GPU). */
  initializeFromInlet(): void {
    this.submit((pass) => this.dispatch(pass, 'init', 0, this.cellsGrid));
    this.stepCount = 0;
  }

  private dispatch(pass: GPUComputePassEncoder, entry: Entry, slot: number, grid: { x: number; y: number }, orientation = this.current): void {
    pass.setPipeline(this.pipelines[entry]);
    pass.setBindGroup(0, this.bindGroups[slot][orientation]);
    pass.dispatchWorkgroups(grid.x, grid.y);
  }

  private hasOpenFaces(): boolean {
    return this.params.faces[0] === 3 || this.params.faces[1] === 3;
  }

  private submit(encode: (pass: GPUComputePassEncoder) => void): void {
    if (this.destroyed) throw new Error('D3Q19Gpu: used after destroy()');
    this.flushCellTypes();
    const enc = this.device.createCommandEncoder();
    const pass = enc.beginComputePass();
    encode(pass);
    pass.end();
    this.device.queue.submit([enc.finish()]);
  }

  /**
   * Run `steps` time steps in one submission. With `sampleEvery > 0` the
   * slice pass runs every that many steps and accumulates into the mean.
   */
  run(steps: number, sampleEvery = 0): void {
    if (steps <= 0) return;
    this.submit((pass) => {
      for (let s = 0; s < steps; s++) {
        this.dispatch(pass, 'collide', 0, this.cellsGrid);
        this.dispatch(pass, 'stream', 0, this.cellsGrid);
        if (this.hasOpenFaces()) this.dispatch(pass, 'boundary', 0, this.rowGridFor());
        this.current = this.current === 0 ? 1 : 0;
        this.stepCount++;
        if (sampleEvery > 0 && this.stepCount % sampleEvery === 0) {
          this.dispatch(pass, 'slice', 2, this.columnsGrid);
          this.meanSamples++;
        }
      }
    });
  }

  /**
   * Boundary rows (ny * nz, at most tens of thousands) always fit one dispatch
   * row, so gid.y is 0 and the cells-grid rowThreads in uniform slot 0 is unused.
   */
  private rowGridFor(): { x: number; y: number } {
    return { x: Math.ceil((this.ny * this.nz) / D3Q19_WORKGROUP), y: 1 };
  }

  async runAndWait(steps: number, sampleEvery = 0): Promise<void> {
    this.run(steps, sampleEvery);
    await this.device.queue.onSubmittedWorkDone();
  }

  // --- single passes, for comparison with the CPU reference -------------------

  collideOnly(): void {
    this.submit((pass) => this.dispatch(pass, 'collide', 0, this.cellsGrid));
  }

  streamOnly(): void {
    this.submit((pass) => this.dispatch(pass, 'stream', 0, this.cellsGrid));
    this.current = this.current === 0 ? 1 : 0;
  }

  /** Boundary pass on the current buffer (it writes f_out of the opposite orientation). */
  boundaryOnly(): void {
    const other = this.current === 0 ? 1 : 0;
    this.submit((pass) => this.dispatch(pass, 'boundary', 0, this.rowGridFor(), other));
  }

  // --- readback -----------------------------------------------------------------

  private stagingBuffer(size: number): GPUBuffer {
    let b = this.staging.get(size);
    if (!b) {
      b = this.device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      this.staging.set(size, b);
    }
    return b;
  }

  private async read(src: GPUBuffer, size: number): Promise<Float32Array> {
    const stage = this.stagingBuffer(size);
    const enc = this.device.createCommandEncoder();
    enc.copyBufferToBuffer(src, 0, stage, 0, size);
    this.device.queue.submit([enc.finish()]);
    await stage.mapAsync(GPUMapMode.READ);
    const out = new Float32Array(stage.getMappedRange().slice(0));
    stage.unmap();
    return out;
  }

  readPopulations(): Promise<Float32Array> {
    return this.read(this.fBuffers[this.current], this.n * Q * 4);
  }

  /** Run the slice pass now (no accumulation) and read it. */
  async readSlice(): Promise<SliceData> {
    this.submit((pass) => this.dispatch(pass, 'slice', 1, this.columnsGrid));
    return { nx: this.nx, nz: this.nz, data: await this.read(this.sliceCur, this.nx * this.nz * 16) };
  }

  /** Time mean of the slice since the last reset (sums divided by sample count). */
  async readSliceMean(): Promise<SliceData & { samples: number }> {
    const sums = await this.read(this.sliceMean, this.nx * this.nz * 16);
    const k = Math.max(1, this.meanSamples);
    for (let q = 0; q < sums.length; q++) sums[q] /= k;
    // The slice kernel never accumulates solid columns, so their sums stay 0.
    // Mark them -1 like readSlice() does, or they read as calm fluid.
    const y0 = this.slice.y0;
    for (let z = 0; z < this.nz; z++) {
      for (let x = 0; x < this.nx; x++) {
        if (this.cellType[this.idx(x, y0, z)] === SOLID) sums[4 * (x + this.nx * z) + 3] = -1;
      }
    }
    return { nx: this.nx, nz: this.nz, data: sums, samples: this.meanSamples };
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const b of [...this.fBuffers, this.cellTypeBuffer, this.inletBuffer, this.sliceCur, this.sliceMean, ...this.uniforms, ...this.staging.values()]) b.destroy();
  }
}
