/**
 * Reader for building packs (docs/formats/building-pack.md), written by
 * scripts/plateau/convert.py. Sections are exposed as zero-copy typed-array
 * views over the file's ArrayBuffer.
 */

export const PACK_MAGIC = 'MSBD';
export const PACK_VERSION = 1;
const HEADER_BYTES = 64;
const SECTION_ENTRY_BYTES = 16;

export const SURF_OTHER = 0;
export const SURF_ROOF = 1;
export const SURF_WALL = 2;
export const SURF_GROUND = 3;

export interface PackOrigin {
  easting: number;
  northing: number;
  lon: number;
  lat: number;
  /** Metres above TP that local y = 0 corresponds to. */
  elevation: number;
}

export interface BuildingPack {
  count: number;
  /** Projected CRS of the origin, e.g. "EPSG:6677". */
  crs: string;
  origin: PackOrigin;
  /** Ring range per building, length count + 1. */
  brng: Uint32Array;
  /** Vertex range per ring, length rings + 1. */
  rvtx: Uint32Array;
  /** 0 exterior, 1 hole. */
  rtyp: Uint8Array;
  /** Footprint vertices (x, z), metres in the local frame. */
  fxz: Float32Array;
  base: Float32Array;
  heightLod1: Float32Array;
  measuredHeight: Float32Array;
  storeysAbove: Int16Array;
  storeysBelow: Int16Array;
  usage: Uint16Array;
  year: Int16Array;
  /** LOD2 triangle range per building, length count + 1. */
  trng: Uint32Array;
  /** LOD2 triangle vertices (x, y, z) x 3 per triangle. */
  tpos: Float32Array;
  tsrf: Uint8Array;
  /** Source of heightLod1: 0 geometry or survey, 1 storeys x storey height, 2 default guess (optional HSRC section, zeros if absent). */
  heightSource: Uint8Array;
  /** gml:id of building i. */
  id(i: number): string;
}

function tagName(tag: number): string {
  return String.fromCharCode(tag & 0xff, (tag >> 8) & 0xff, (tag >> 16) & 0xff, (tag >>> 24) & 0xff);
}

interface Section {
  offset: number;
  byteLength: number;
  count: number;
}

type ArrayCtor<T> = { new (buffer: ArrayBuffer, byteOffset: number, length: number): T; BYTES_PER_ELEMENT: number };

export function parseBuildingPack(buffer: ArrayBuffer): BuildingPack {
  if (buffer.byteLength < HEADER_BYTES) throw new Error('building pack: file too short');
  const view = new DataView(buffer);
  const magic = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
  if (magic !== PACK_MAGIC) throw new Error(`building pack: bad magic ${JSON.stringify(magic)}`);
  const version = view.getUint32(4, true);
  if (version !== PACK_VERSION) throw new Error(`building pack: unsupported version ${version}`);
  const count = view.getUint32(8, true);
  const sectionCount = view.getUint32(12, true);
  const epsg = view.getUint32(16, true);
  const origin: PackOrigin = {
    easting: view.getFloat64(24, true),
    northing: view.getFloat64(32, true),
    lon: view.getFloat64(40, true),
    lat: view.getFloat64(48, true),
    elevation: view.getFloat32(56, true),
  };

  const sections = new Map<string, Section>();
  for (let k = 0; k < sectionCount; k++) {
    const o = HEADER_BYTES + k * SECTION_ENTRY_BYTES;
    if (o + SECTION_ENTRY_BYTES > buffer.byteLength) throw new Error('building pack: truncated section table');
    sections.set(tagName(view.getUint32(o, true)), {
      offset: view.getUint32(o + 4, true),
      byteLength: view.getUint32(o + 8, true),
      count: view.getUint32(o + 12, true),
    });
  }

  function get<T>(tag: string, ctor: ArrayCtor<T>, expectedCount?: number): T {
    const s = sections.get(tag);
    if (!s) throw new Error(`building pack: missing section ${tag}`);
    if (s.count * ctor.BYTES_PER_ELEMENT !== s.byteLength) {
      throw new Error(`building pack: section ${tag} has ${s.byteLength} bytes for ${s.count} elements`);
    }
    if (expectedCount !== undefined && s.count !== expectedCount) {
      throw new Error(`building pack: section ${tag} has ${s.count} elements, expected ${expectedCount}`);
    }
    if (s.offset + s.byteLength > buffer.byteLength || s.offset % ctor.BYTES_PER_ELEMENT !== 0) {
      throw new Error(`building pack: section ${tag} out of bounds or misaligned`);
    }
    return new ctor(buffer, s.offset, s.count);
  }

  const brng = get('BRNG', Uint32Array, count + 1);
  const rings = brng[count];
  const rvtx = get('RVTX', Uint32Array, rings + 1);
  const vertices = rvtx[rings];
  const trng = get('TRNG', Uint32Array, count + 1);
  const triangles = trng[count];
  const gido = get('GIDO', Uint32Array, count + 1);
  const gidb = get('GIDB', Uint8Array);
  const decoder = new TextDecoder();
  const idCache: (string | undefined)[] = new Array(count);

  return {
    count,
    crs: `EPSG:${epsg}`,
    origin,
    brng,
    rvtx,
    rtyp: get('RTYP', Uint8Array, rings),
    fxz: get('FXZ ', Float32Array, 2 * vertices),
    base: get('BASE', Float32Array, count),
    heightLod1: get('HGT1', Float32Array, count),
    measuredHeight: get('HMEA', Float32Array, count),
    storeysAbove: get('STOR', Int16Array, count),
    storeysBelow: get('STBG', Int16Array, count),
    usage: get('USAG', Uint16Array, count),
    year: get('YEAR', Int16Array, count),
    trng,
    tpos: get('TPOS', Float32Array, 9 * triangles),
    tsrf: get('TSRF', Uint8Array, triangles),
    heightSource: sections.has('HSRC') ? get('HSRC', Uint8Array, count) : new Uint8Array(count),
    id(i: number): string {
      let s = idCache[i];
      if (s === undefined) {
        s = decoder.decode(gidb.subarray(gido[i], gido[i + 1]));
        idCache[i] = s;
      }
      return s;
    },
  };
}

export interface FootprintRing {
  /** Flat (x, z) pairs, a view into the pack. */
  xz: Float32Array;
  hole: boolean;
}

export function buildingRings(pack: BuildingPack, i: number): FootprintRing[] {
  const out: FootprintRing[] = [];
  for (let r = pack.brng[i]; r < pack.brng[i + 1]; r++) {
    out.push({ xz: pack.fxz.subarray(2 * pack.rvtx[r], 2 * pack.rvtx[r + 1]), hole: pack.rtyp[r] === 1 });
  }
  return out;
}

/**
 * Height used for display: the LOD1 prism height (what the geometry is),
 * falling back to measuredHeight when a building has no LOD1. NaN if neither.
 * docs/plateau.md explains why the two differ.
 */
export function displayHeight(pack: BuildingPack, i: number): number {
  const h = pack.heightLod1[i];
  return Number.isNaN(h) ? pack.measuredHeight[i] : h;
}

/** Signed area of an (x, z) ring in (east, north); positive is counter-clockwise. */
export function signedAreaEN(xz: ArrayLike<number>): number {
  let s = 0;
  const n = xz.length / 2;
  for (let k = 0, j = n - 1; k < n; j = k++) {
    // north = -z
    s += xz[2 * j] * -xz[2 * k + 1] - xz[2 * k] * -xz[2 * j + 1];
  }
  return s / 2;
}

export async function loadBuildingPack(url: string, signal?: AbortSignal): Promise<BuildingPack> {
  const res = await fetch(url, signal ? { signal } : {});
  if (!res.ok) throw new Error(`building pack ${url}: HTTP ${res.status}`);
  return parseBuildingPack(await res.arrayBuffer());
}
