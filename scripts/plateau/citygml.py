"""Streaming reader for PLATEAU building CityGML (bldg, CityGML 2.0 + i-UR).

Only what massing needs is extracted: identifiers, a few attributes, LOD0/1/2
geometry. Elements are matched by local name so i-UR version bumps
(uro 2.0 / 3.0 / 3.2 ...) do not break the reader. Coordinates stay in the
file's order (lat, lon, height for EPSG:6697); projection happens later.

Structure observed in 世田谷区 2025 (spec 5.0); see docs/plateau.md.
"""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
from lxml import etree

# Surface types stored in the pack (docs/formats/building-pack.md, TSRF).
SURF_OTHER, SURF_ROOF, SURF_WALL, SURF_GROUND = 0, 1, 2, 3
_SURFACE_TYPES = {
    "RoofSurface": SURF_ROOF,
    "WallSurface": SURF_WALL,
    "GroundSurface": SURF_GROUND,
}

# PLATEAU uses these sentinels for "unknown" (observed in 13112 2025 data).
STOREYS_UNKNOWN = 9999
HEIGHT_UNKNOWN = -9999.0


def _local(tag: object) -> str:
    if not isinstance(tag, str):  # comments, processing instructions
        return ""
    return tag.rsplit("}", 1)[-1]


@dataclass
class Polygon:
    """Exterior and interior rings, each (n, 3) in file axis order, open."""

    exterior: np.ndarray
    interiors: list[np.ndarray] = field(default_factory=list)


@dataclass
class RawBuilding:
    gml_id: str
    parent_id: str | None = None
    usage: str | None = None
    measured_height: float | None = None
    storeys_above: int | None = None
    storeys_below: int | None = None
    year: int | None = None
    lod0: list[Polygon] = field(default_factory=list)
    lod1: list[Polygon] = field(default_factory=list)
    lod2: list[tuple[int, Polygon]] = field(default_factory=list)


def _parse_ring(ring_el: etree._Element) -> np.ndarray:
    pos_list = None
    positions: list[str] = []
    for child in ring_el:
        name = _local(child.tag)
        if name == "posList":
            pos_list = child
        elif name == "pos" and child.text:
            positions.append(child.text)
    if pos_list is not None:
        dim = int(pos_list.get("srsDimension") or ring_el.get("srsDimension") or 3)
        values = np.array((pos_list.text or "").split(), dtype=np.float64)
    else:
        dim = 3
        values = np.array(" ".join(positions).split(), dtype=np.float64)
    if values.size % dim != 0:
        raise ValueError(f"posList length {values.size} is not a multiple of {dim}")
    pts = values.reshape(-1, dim)
    if dim == 2:
        pts = np.column_stack([pts, np.zeros(len(pts))])
    # Drop the closing vertex.
    if len(pts) > 1 and np.allclose(pts[0], pts[-1]):
        pts = pts[:-1]
    return pts


def _parse_polygon(poly_el: etree._Element) -> Polygon | None:
    exterior = None
    interiors = []
    for child in poly_el:
        name = _local(child.tag)
        if name in ("exterior", "interior"):
            ring = next((c for c in child if _local(c.tag) == "LinearRing"), None)
            if ring is None:
                continue
            pts = _parse_ring(ring)
            if len(pts) < 3:
                continue
            if name == "exterior":
                exterior = pts
            else:
                interiors.append(pts)
    if exterior is None:
        return None
    return Polygon(exterior, interiors)


def _polygons_in(el: etree._Element) -> list[Polygon]:
    """All gml:Polygon descendants that carry coordinates (xlink references are skipped)."""
    out = []
    for poly in el.iter("{*}Polygon"):
        p = _parse_polygon(poly)
        if p is not None:
            out.append(p)
    return out


def _text(el: etree._Element | None) -> str | None:
    if el is None or el.text is None:
        return None
    t = el.text.strip()
    return t or None


def _extract(el: etree._Element, gml_id: str, parent: RawBuilding | None) -> RawBuilding:
    b = RawBuilding(gml_id=gml_id, parent_id=parent.gml_id if parent else None)
    if parent:
        # Parts inherit attributes they do not override.
        b.usage = parent.usage
        b.measured_height = None  # height is per part; do not inherit the whole-building value
        b.storeys_above = parent.storeys_above
        b.storeys_below = parent.storeys_below
        b.year = parent.year

    for child in el:
        name = _local(child.tag)
        if name == "usage":
            b.usage = _text(child)
        elif name == "measuredHeight":
            v = _text(child)
            if v is not None:
                h = float(v)
                b.measured_height = None if h <= HEIGHT_UNKNOWN or h < 0 else h
        elif name == "storeysAboveGround":
            v = _text(child)
            if v is not None:
                n = int(v)
                b.storeys_above = None if n >= STOREYS_UNKNOWN or n < 0 else n
        elif name == "storeysBelowGround":
            v = _text(child)
            if v is not None:
                n = int(v)
                b.storeys_below = None if n >= STOREYS_UNKNOWN or n < 0 else n
        elif name == "yearOfConstruction":
            v = _text(child)
            if v is not None:
                y = int(v)
                b.year = y if 1000 <= y <= 3000 else None
        elif name in ("lod0RoofEdge", "lod0FootPrint"):
            # Prefer the footprint when both exist; RoofEdge is the roof outline.
            polys = _polygons_in(child)
            if name == "lod0FootPrint" or not b.lod0:
                b.lod0 = polys
        elif name == "lod1Solid":
            b.lod1 = _polygons_in(child)
        elif name == "boundedBy":
            for surface in child:
                stype = _SURFACE_TYPES.get(_local(surface.tag), SURF_OTHER)
                for ms in surface:
                    if _local(ms.tag).startswith("lod2"):
                        b.lod2.extend((stype, p) for p in _polygons_in(ms))
    if not b.lod2:
        # Fallback: inline geometry directly in lod2Solid / lod2MultiSurface.
        for child in el:
            if _local(child.tag) in ("lod2Solid", "lod2MultiSurface"):
                b.lod2.extend((SURF_OTHER, p) for p in _polygons_in(child))
    return b


def _gml_id(el: etree._Element) -> str:
    for k, v in el.attrib.items():
        if _local(k) == "id":
            return v
    return ""


def iter_buildings(path: str | Path) -> Iterator[RawBuilding]:
    """Yield one RawBuilding per bldg:Building, plus one per bldg:BuildingPart.

    A Building with parts but no geometry of its own yields only its parts.
    Memory stays bounded: each cityObjectMember is cleared after use.
    """
    context = etree.iterparse(str(path), events=("end",), huge_tree=True, remove_blank_text=True)
    for _event, el in context:
        if _local(el.tag) != "Building":
            continue
        gml_id = _gml_id(el) or f"anon_{id(el)}"
        building = _extract(el, gml_id, None)
        parts: list[RawBuilding] = []
        for cob in el:
            if _local(cob.tag) != "consistOfBuildingPart":
                continue
            for part_el in cob:
                if _local(part_el.tag) == "BuildingPart":
                    pid = _gml_id(part_el) or f"{gml_id}#part{len(parts)}"
                    parts.append(_extract(part_el, pid, building))
        has_geometry = bool(building.lod0 or building.lod1 or building.lod2)
        if has_geometry or not parts:
            yield building
        yield from parts

        # Free memory: clear this element and already-processed siblings.
        parent = el.getparent()
        el.clear()
        if parent is not None:
            parent.clear()
            grand = parent.getparent()
            if grand is not None:
                while parent.getprevious() is not None:
                    del grand[0]


def read_usage_codelist(path: str | Path) -> dict[str, str]:
    """Parse a PLATEAU codelist (gml:Dictionary) into {code: description}."""
    tree = etree.parse(str(path))
    out: dict[str, str] = {}
    for definition in tree.iter("{*}Definition"):
        name = next((c for c in definition if _local(c.tag) == "name"), None)
        desc = next((c for c in definition if _local(c.tag) == "description"), None)
        if name is not None and desc is not None and name.text and desc.text:
            out[name.text.strip()] = desc.text.strip()
    return out
