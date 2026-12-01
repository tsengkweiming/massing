"""Write and read building packs (docs/formats/building-pack.md).

The reader exists for round-trip tests; the browser reader is
src/data/plateau/pack.ts.
"""

from __future__ import annotations

import math
import struct
from collections.abc import Iterable
from dataclasses import dataclass, field
from pathlib import Path

import mapbox_earcut as earcut
import numpy as np
from pyproj import Transformer

from citygml import SURF_GROUND, Polygon, RawBuilding

MAGIC = b"MSBD"
VERSION = 1
HEADER_BYTES = 64
SECTION_ENTRY_BYTES = 16

# Faces of an LOD1 prism whose height spread is below this are horizontal.
FLAT_TOL = 0.01


def _tag(s: str) -> int:
    assert len(s) == 4
    return struct.unpack("<I", s.encode("ascii"))[0]


@dataclass
class Frame:
    """Local frame: x east, y up, z south (same as src/data/crs.ts)."""

    epsg: int
    transformer: Transformer  # (lon, lat) -> (E, N)
    origin_lon: float
    origin_lat: float
    origin_e: float
    origin_n: float
    origin_elev: float = 0.0

    @classmethod
    def create(cls, epsg: int, transformer: Transformer, lon: float, lat: float, elev: float = 0.0) -> Frame:
        e, n = transformer.transform(lon, lat)
        return cls(epsg, transformer, lon, lat, float(e), float(n), elev)

    def to_local(self, pts_latlonh: np.ndarray) -> np.ndarray:
        """(n, 3) lat, lon, h -> (n, 3) x, y, z."""
        lat = pts_latlonh[:, 0]
        lon = pts_latlonh[:, 1]
        e, n = self.transformer.transform(lon, lat)
        x = np.asarray(e) - self.origin_e
        z = -(np.asarray(n) - self.origin_n)
        y = pts_latlonh[:, 2] - self.origin_elev
        return np.column_stack([x, y, z])


@dataclass
class PackBuilding:
    gml_id: str
    #: Footprint rings in local (x, z): list of (ring, is_hole).
    rings: list[tuple[np.ndarray, bool]]
    base: float = math.nan
    height_lod1: float = math.nan
    measured_height: float = math.nan
    storeys_above: int = -1
    storeys_below: int = -1
    usage: int = 0
    year: int = -1
    #: LOD2 triangles (t, 3, 3) local xyz and their surface types.
    triangles: np.ndarray = field(default_factory=lambda: np.zeros((0, 3, 3)))
    surfaces: np.ndarray = field(default_factory=lambda: np.zeros(0, dtype=np.uint8))
    #: Where height_lod1 came from (HSRC section): 0 geometry or survey,
    #: 1 storeys x storey height, 2 a default guess (no data at all).
    height_source: int = 0


HEIGHT_FROM_GEOMETRY = 0
HEIGHT_FROM_STOREYS = 1
HEIGHT_GUESSED = 2


def signed_area_en(ring_xz: np.ndarray) -> float:
    """Signed area in (east, north); positive means counter-clockwise."""
    x = ring_xz[:, 0]
    n = -ring_xz[:, 1]
    return 0.5 * float(np.sum(x * np.roll(n, -1) - np.roll(x, -1) * n))


def _orient(ring_xz: np.ndarray, hole: bool) -> np.ndarray:
    a = signed_area_en(ring_xz)
    if (a < 0) != hole:
        return ring_xz[::-1].copy()
    return ring_xz


def _newell_normal(pts: np.ndarray) -> np.ndarray:
    nxt = np.roll(pts, -1, axis=0)
    return np.array(
        [
            np.sum((pts[:, 1] - nxt[:, 1]) * (pts[:, 2] + nxt[:, 2])),
            np.sum((pts[:, 2] - nxt[:, 2]) * (pts[:, 0] + nxt[:, 0])),
            np.sum((pts[:, 0] - nxt[:, 0]) * (pts[:, 1] + nxt[:, 1])),
        ]
    )


def triangulate_polygon(exterior: np.ndarray, interiors: list[np.ndarray]) -> np.ndarray:
    """Triangulate a planar 3D polygon with holes. Returns (t, 3, 3), wound like the exterior."""
    normal = _newell_normal(exterior)
    norm = np.linalg.norm(normal)
    if norm < 1e-12:
        return np.zeros((0, 3, 3))
    normal /= norm
    drop = int(np.argmax(np.abs(normal)))
    keep = [a for a in range(3) if a != drop]
    rings = [exterior, *interiors]
    verts3 = np.vstack(rings)
    verts2 = verts3[:, keep].astype(np.float64)
    ends = np.cumsum([len(r) for r in rings]).astype(np.uint32)
    idx = np.asarray(earcut.triangulate_float64(verts2, ends), dtype=np.int64).reshape(-1, 3)
    tris = verts3[idx]
    if len(tris):
        # Make every triangle face the same way as the polygon's Newell normal.
        tn = np.cross(tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0])
        flip = (tn @ normal) < 0
        tris[flip] = tris[flip][:, ::-1]
    return tris


def _footprint_from_lod1(polys: list[Polygon], frame: Frame) -> tuple[list[tuple[np.ndarray, bool]], float, float]:
    zmin = min(float(p.exterior[:, 2].min()) for p in polys)
    zmax = max(float(p.exterior[:, 2].max()) for p in polys)
    rings: list[tuple[np.ndarray, bool]] = []
    for p in polys:
        z = p.exterior[:, 2]
        if z.max() - z.min() < FLAT_TOL and abs(z.min() - zmin) < FLAT_TOL:
            rings.append((frame.to_local(p.exterior)[:, [0, 2]], False))
            rings.extend((frame.to_local(h)[:, [0, 2]], True) for h in p.interiors)
    return rings, zmin, zmax


def to_pack_building(raw: RawBuilding, frame: Frame) -> PackBuilding | None:
    """Project one RawBuilding into the local frame. None when it has no usable geometry."""
    rings: list[tuple[np.ndarray, bool]] = []
    base = math.nan
    h1 = math.nan
    if raw.lod1:
        rings, zmin, zmax = _footprint_from_lod1(raw.lod1, frame)
        base = zmin - frame.origin_elev
        h1 = zmax - zmin
    if not rings:
        ground = [p for s, p in raw.lod2 if s == SURF_GROUND]
        if ground:
            zmin = min(float(p.exterior[:, 2].min()) for p in ground)
            base = zmin - frame.origin_elev
            for p in ground:
                rings.append((frame.to_local(p.exterior)[:, [0, 2]], False))
                rings.extend((frame.to_local(h)[:, [0, 2]], True) for h in p.interiors)
    if not rings and raw.lod0:
        # LOD0 z is 0 in PLATEAU, so it gives no base elevation.
        for p in raw.lod0:
            rings.append((frame.to_local(p.exterior)[:, [0, 2]], False))
            rings.extend((frame.to_local(h)[:, [0, 2]], True) for h in p.interiors)
    if not rings:
        return None
    rings = [(_orient(r, hole), hole) for r, hole in rings]

    tri_list = []
    surf_list = []
    for stype, poly in raw.lod2:
        tris = triangulate_polygon(frame.to_local(poly.exterior), [frame.to_local(h) for h in poly.interiors])
        if len(tris):
            tri_list.append(tris)
            surf_list.append(np.full(len(tris), stype, dtype=np.uint8))

    usage = 0
    if raw.usage and raw.usage.isdigit():
        usage = int(raw.usage)
    return PackBuilding(
        gml_id=raw.gml_id,
        rings=rings,
        base=base,
        height_lod1=h1,
        measured_height=raw.measured_height if raw.measured_height is not None else math.nan,
        storeys_above=raw.storeys_above if raw.storeys_above is not None else -1,
        storeys_below=raw.storeys_below if raw.storeys_below is not None else -1,
        usage=usage,
        year=raw.year if raw.year is not None else -1,
        triangles=np.concatenate(tri_list) if tri_list else np.zeros((0, 3, 3)),
        surfaces=np.concatenate(surf_list) if surf_list else np.zeros(0, dtype=np.uint8),
    )


def footprint_bbox(b: PackBuilding) -> tuple[float, float, float, float]:
    allpts = np.vstack([r for r, _ in b.rings])
    return (float(allpts[:, 0].min()), float(allpts[:, 1].min()), float(allpts[:, 0].max()), float(allpts[:, 1].max()))


def bbox_within_radius(bbox: tuple[float, float, float, float], radius: float) -> bool:
    """True if the box intersects the disc of `radius` around the local origin."""
    x0, z0, x1, z1 = bbox
    cx = min(max(0.0, x0), x1)
    cz = min(max(0.0, z0), z1)
    return cx * cx + cz * cz <= radius * radius


def _pad4(b: bytes) -> bytes:
    return b + b"\0" * ((-len(b)) % 4)


def write_pack(path: str | Path, buildings: Iterable[PackBuilding], frame: Frame) -> dict:
    """Write buildings.bin. Returns simple statistics for pack.json."""
    blist = list(buildings)
    n = len(blist)

    brng = [0]
    rvtx = [0]
    rtyp: list[int] = []
    fxz: list[np.ndarray] = []
    trng = [0]
    tpos: list[np.ndarray] = []
    tsrf: list[np.ndarray] = []
    gido = [0]
    gidb = bytearray()
    for b in blist:
        for ring, hole in b.rings:
            fxz.append(ring.astype(np.float32))
            rvtx.append(rvtx[-1] + len(ring))
            rtyp.append(1 if hole else 0)
        brng.append(brng[-1] + len(b.rings))
        tpos.append(b.triangles.astype(np.float32).reshape(-1, 9))
        tsrf.append(b.surfaces.astype(np.uint8))
        trng.append(trng[-1] + len(b.triangles))
        gidb += b.gml_id.encode("utf-8")
        gido.append(len(gidb))

    def f32(values) -> bytes:
        return np.asarray(values, dtype="<f4").tobytes()

    sections: list[tuple[str, bytes, int]] = [
        ("BRNG", np.asarray(brng, dtype="<u4").tobytes(), n + 1),
        ("RVTX", np.asarray(rvtx, dtype="<u4").tobytes(), len(rvtx)),
        ("RTYP", np.asarray(rtyp, dtype=np.uint8).tobytes(), len(rtyp)),
        ("FXZ ", (np.vstack(fxz).astype("<f4") if fxz else np.zeros((0, 2), "<f4")).tobytes(), 2 * (rvtx[-1])),
        ("BASE", f32([b.base for b in blist]), n),
        ("HGT1", f32([b.height_lod1 for b in blist]), n),
        ("HMEA", f32([b.measured_height for b in blist]), n),
        ("STOR", np.asarray([b.storeys_above for b in blist], dtype="<i2").tobytes(), n),
        ("STBG", np.asarray([b.storeys_below for b in blist], dtype="<i2").tobytes(), n),
        ("USAG", np.asarray([b.usage for b in blist], dtype="<u2").tobytes(), n),
        ("YEAR", np.asarray([b.year for b in blist], dtype="<i2").tobytes(), n),
        ("TRNG", np.asarray(trng, dtype="<u4").tobytes(), n + 1),
        ("TPOS", (np.vstack(tpos).astype("<f4") if tpos else np.zeros((0, 9), "<f4")).tobytes(), 9 * trng[-1]),
        ("TSRF", (np.concatenate(tsrf) if tsrf else np.zeros(0, np.uint8)).tobytes(), trng[-1]),
        ("GIDO", np.asarray(gido, dtype="<u4").tobytes(), n + 1),
        ("GIDB", bytes(gidb), len(gidb)),
    ]
    # Optional section, written only when some height is not from geometry,
    # so packs without estimates (PLATEAU) stay byte-identical.
    if any(b.height_source for b in blist):
        sections.append(("HSRC", np.asarray([b.height_source for b in blist], dtype=np.uint8).tobytes(), n))

    table_bytes = SECTION_ENTRY_BYTES * len(sections)
    offset = HEADER_BYTES + table_bytes
    entries = []
    payload = bytearray()
    for tag, data, count in sections:
        entries.append(struct.pack("<IIII", _tag(tag), offset + len(payload), len(data), count))
        payload += _pad4(data)

    header = struct.pack(
        "<4sIIIII dddd fI",
        MAGIC,
        VERSION,
        n,
        len(sections),
        frame.epsg,
        0,
        frame.origin_e,
        frame.origin_n,
        frame.origin_lon,
        frame.origin_lat,
        frame.origin_elev,
        0,
    )
    assert len(header) == HEADER_BYTES, len(header)
    Path(path).write_bytes(header + b"".join(entries) + bytes(payload))
    return {
        "buildings": n,
        "rings": len(rtyp),
        "vertices": rvtx[-1],
        "lod2Buildings": sum(1 for b in blist if len(b.triangles)),
        "triangles": trng[-1],
    }


def read_pack(path: str | Path) -> dict:
    """Minimal reader for tests: returns header fields and numpy section views."""
    data = Path(path).read_bytes()
    magic, version, n, s, epsg, _r, e0, n0, lon0, lat0, elev0, _r2 = struct.unpack_from("<4sIIIII dddd fI", data, 0)
    if magic != MAGIC:
        raise ValueError("not a building pack")
    dtypes = {
        "BRNG": "<u4", "RVTX": "<u4", "RTYP": "u1", "FXZ ": "<f4", "BASE": "<f4", "HGT1": "<f4",
        "HMEA": "<f4", "STOR": "<i2", "STBG": "<i2", "USAG": "<u2", "YEAR": "<i2", "TRNG": "<u4",
        "TPOS": "<f4", "TSRF": "u1", "GIDO": "<u4", "GIDB": "u1", "HSRC": "u1",
    }  # fmt: skip
    sections = {}
    for k in range(s):
        tag, off, length, count = struct.unpack_from("<IIII", data, HEADER_BYTES + k * SECTION_ENTRY_BYTES)
        name = struct.pack("<I", tag).decode("ascii")
        arr = np.frombuffer(data, dtype=dtypes.get(name, "u1"), count=count, offset=off)
        assert arr.nbytes == length, (name, arr.nbytes, length)
        sections[name] = arr
    ids = [bytes(sections["GIDB"][sections["GIDO"][i] : sections["GIDO"][i + 1]]).decode() for i in range(n)]
    return {
        "version": version, "count": n, "epsg": epsg, "origin": (e0, n0, lon0, lat0, elev0),
        "sections": sections, "ids": ids,
    }  # fmt: skip
