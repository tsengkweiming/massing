"""Generate the PLATEAU-shaped fixture used by the Python and TypeScript tests.

    uv run python scripts/plateau/tests/make_fixture.py

Geometry is defined in metres east/north of ORIGIN in JGD2011 zone IX and
converted to EPSG:6697 lat/lon so the expected areas and heights are exact.
Element layout copies 世田谷区 2025 (spec 5.0) files: lod0RoofEdge with z = 0,
lod1Solid prisms, LOD2 boundedBy surfaces, PLATEAU sentinels.

Writes:
  tests/fixtures/plateau/fixture_bldg_6697_op.gml
  tests/fixtures/plateau/codelists/Building_usage.xml
  tests/fixtures/plateau/pack/{buildings.bin,pack.json}  (via convert.py)
"""

from __future__ import annotations

import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from crs_jp import lonlat_to_zone  # noqa: E402
from pyproj import Transformer  # noqa: E402

REPO = HERE.parents[2]
OUT = REPO / "tests" / "fixtures" / "plateau"
ORIGIN = (139.6531, 35.6464)  # lon, lat near 世田谷区役所
CITY_CODE = "13112"
CREATED = "2026-11-30T00:00:00+00:00"

_fwd = lonlat_to_zone(9)
_inv = Transformer.from_crs(_fwd.target_crs, _fwd.source_crs, always_xy=True)
E0, N0 = _fwd.transform(*ORIGIN)


def ll(east: float, north: float, h: float) -> str:
    lon, lat = _inv.transform(E0 + east, N0 + north)
    return f"{lat:.12f} {lon:.12f} {h:g}"


def ring(pts: list[tuple[float, float, float]]) -> str:
    closed = [*pts, pts[0]]
    return " ".join(ll(*p) for p in closed)


def polygon(ext: list[tuple[float, float, float]], holes: list[list[tuple[float, float, float]]] = (), gid: str = "") -> str:
    id_attr = f' gml:id="{gid}"' if gid else ""
    s = f"<gml:Polygon{id_attr}><gml:exterior><gml:LinearRing><gml:posList>{ring(ext)}</gml:posList></gml:LinearRing></gml:exterior>"
    for h in holes:
        s += f"<gml:interior><gml:LinearRing><gml:posList>{ring(h)}</gml:posList></gml:LinearRing></gml:interior>"
    return s + "</gml:Polygon>"


def members(polys: list[str]) -> str:
    return "".join(f"<gml:surfaceMember>{p}</gml:surfaceMember>" for p in polys)


def box_faces(x0, n0, x1, n1, z0, z1, hole=None) -> list[str]:
    """Outward-oriented faces of a prism (CCW seen from outside)."""
    # Bottom seen from below: clockwise in (E, N); top: CCW.
    bottom = [(x0, n0, z0), (x0, n1, z0), (x1, n1, z0), (x1, n0, z0)]
    top = [(x0, n0, z1), (x1, n0, z1), (x1, n1, z1), (x0, n1, z1)]
    faces_holes_b, faces_holes_t = [], []
    walls = []
    corners = [(x0, n0), (x1, n0), (x1, n1), (x0, n1)]
    for (ax, an), (bx, bn) in zip(corners, corners[1:] + corners[:1]):
        walls.append(polygon([(ax, an, z0), (bx, bn, z0), (bx, bn, z1), (ax, an, z1)]))
    if hole:
        hx0, hn0, hx1, hn1 = hole
        faces_holes_b = [[(hx0, hn0, z0), (hx1, hn0, z0), (hx1, hn1, z0), (hx0, hn1, z0)]]
        faces_holes_t = [[(hx0, hn0, z1), (hx0, hn1, z1), (hx1, hn1, z1), (hx1, hn0, z1)]]
        hc = [(hx0, hn0), (hx0, hn1), (hx1, hn1), (hx1, hn0)]
        for (ax, an), (bx, bn) in zip(hc, hc[1:] + hc[:1]):
            walls.append(polygon([(ax, an, z0), (bx, bn, z0), (bx, bn, z1), (ax, an, z1)]))
    return [polygon(bottom, faces_holes_b), polygon(top, faces_holes_t), *walls]


def lod1(x0, n0, x1, n1, z0, z1, hole=None) -> str:
    return (
        "<bldg:lod1Solid><gml:Solid><gml:exterior><gml:CompositeSurface>"
        + members(box_faces(x0, n0, x1, n1, z0, z1, hole))
        + "</gml:CompositeSurface></gml:exterior></gml:Solid></bldg:lod1Solid>"
    )


def lod0(x0, n0, x1, n1) -> str:
    return (
        "<bldg:lod0RoofEdge><gml:MultiSurface>"
        + members([polygon([(x0, n0, 0), (x1, n0, 0), (x1, n1, 0), (x0, n1, 0)])])
        + "</gml:MultiSurface></bldg:lod0RoofEdge>"
    )


def bounded(kind: str, polys: list[str]) -> str:
    return (
        f"<bldg:boundedBy><bldg:{kind}><bldg:lod2MultiSurface><gml:MultiSurface>"
        + members(polys)
        + f"</gml:MultiSurface></bldg:lod2MultiSurface></bldg:{kind}></bldg:boundedBy>"
    )


def gable_lod2(x0, n0, x1, n1, z0, eave, ridge) -> str:
    nm = (n0 + n1) / 2
    ground = polygon([(x0, n0, z0), (x0, n1, z0), (x1, n1, z0), (x1, n0, z0)], gid="g")
    south = polygon([(x0, n0, z0), (x1, n0, z0), (x1, n0, eave), (x0, n0, eave)])
    north = polygon([(x1, n1, z0), (x0, n1, z0), (x0, n1, eave), (x1, n1, eave)])
    west = polygon([(x0, n1, z0), (x0, n0, z0), (x0, n0, eave), (x0, nm, ridge), (x0, n1, eave)])
    east = polygon([(x1, n0, z0), (x1, n1, z0), (x1, n1, eave), (x1, nm, ridge), (x1, n0, eave)])
    roof_s = polygon([(x0, n0, eave), (x1, n0, eave), (x1, nm, ridge), (x0, nm, ridge)])
    roof_n = polygon([(x1, n1, eave), (x0, n1, eave), (x0, nm, ridge), (x1, nm, ridge)])
    return (
        '<bldg:lod2Solid><gml:Solid><gml:exterior><gml:CompositeSurface><gml:surfaceMember xlink:href="#g"/>'
        "</gml:CompositeSurface></gml:exterior></gml:Solid></bldg:lod2Solid>"
        + bounded("GroundSurface", [ground])
        + bounded("WallSurface", [south, north, west, east])
        + bounded("RoofSurface", [roof_s, roof_n])
    )


def attrs(usage=None, mh=None, st=None, sb=None, year=None) -> str:
    s = ""
    if usage is not None:
        s += f'<bldg:usage codeSpace="../../codelists/Building_usage.xml">{usage}</bldg:usage>'
    if year is not None:
        s += f"<bldg:yearOfConstruction>{year}</bldg:yearOfConstruction>"
    if mh is not None:
        s += f'<bldg:measuredHeight uom="m">{mh}</bldg:measuredHeight>'
    if st is not None:
        s += f"<bldg:storeysAboveGround>{st}</bldg:storeysAboveGround>"
    if sb is not None:
        s += f"<bldg:storeysBelowGround>{sb}</bldg:storeysBelowGround>"
    return s


def building(gid: str, body: str) -> str:
    return f'<core:cityObjectMember><bldg:Building gml:id="{gid}"><core:creationDate>2024-03-15</core:creationDate>{body}</bldg:Building></core:cityObjectMember>'


def make_gml() -> str:
    a = building("bldg_A", attrs(411, 7.1, 3, 0) + lod0(0, 0, 10, 20) + lod1(0, 0, 10, 20, 36.134, 42.634))
    b = building(
        "bldg_B",
        attrs(401, -9999, 9999, 0, 1998) + lod0(30, 0, 42, 8) + lod1(30, 0, 42, 8, 35.5, 41.5) + gable_lod2(30, 0, 42, 8, 35.5, 39.5, 41.5),
    )
    c_parts = (
        '<bldg:consistOfBuildingPart><bldg:BuildingPart gml:id="bldg_C_p1">'
        + attrs(mh=9.5)
        + lod1(0, 40, 20, 60, 36.0, 45.0, hole=(8, 48, 12, 52))
        + "</bldg:BuildingPart></bldg:consistOfBuildingPart>"
        + '<bldg:consistOfBuildingPart><bldg:BuildingPart gml:id="bldg_C_p2">'
        + lod1(25, 40, 30, 45, 36.0, 39.0)
        + "</bldg:BuildingPart></bldg:consistOfBuildingPart>"
    )
    c = building("bldg_C", attrs(402, 9.5, 2, 1) + c_parts)
    far = building("bldg_far", attrs(411, 5.0, 1, 0) + lod1(2000, 0, 2010, 10, 30.0, 35.0))
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<core:CityModel xmlns:bldg="http://www.opengis.net/citygml/building/2.0" '
        'xmlns:core="http://www.opengis.net/citygml/2.0" xmlns:gml="http://www.opengis.net/gml" '
        'xmlns:uro="https://www.geospatial.jp/iur/uro/3.2" xmlns:xlink="http://www.w3.org/1999/xlink">\n'
        '<gml:boundedBy><gml:Envelope srsName="http://www.opengis.net/def/crs/EPSG/0/6697" srsDimension="3">'
        f"<gml:lowerCorner>{ll(0, 0, 0)}</gml:lowerCorner><gml:upperCorner>{ll(2010, 60, 45)}</gml:upperCorner>"
        "</gml:Envelope></gml:boundedBy>\n"
        + "\n".join([a, b, c, far])
        + "\n</core:CityModel>\n"
    )


CODELIST = """<?xml version="1.0" encoding="UTF-8"?>
<gml:Dictionary xmlns:gml="http://www.opengis.net/gml" gml:id="cl_fixture">
  <gml:name>Building_usage</gml:name>
  <gml:dictionaryEntry><gml:Definition gml:id="Building_usage_1"><gml:description>業務施設</gml:description><gml:name>401</gml:name></gml:Definition></gml:dictionaryEntry>
  <gml:dictionaryEntry><gml:Definition gml:id="Building_usage_2"><gml:description>商業施設</gml:description><gml:name>402</gml:name></gml:Definition></gml:dictionaryEntry>
  <gml:dictionaryEntry><gml:Definition gml:id="Building_usage_5"><gml:description>住宅</gml:description><gml:name>411</gml:name></gml:Definition></gml:dictionaryEntry>
</gml:Dictionary>
"""


def convert_args(out_dir: Path) -> list[str]:
    return [
        str(OUT / "fixture_bldg_6697_op.gml"),
        str(out_dir),
        "--center", str(ORIGIN[0]), str(ORIGIN[1]),
        "--radius", "500",
        "--city-code", CITY_CODE,
        "--id", "fixture",
        "--name", "PLATEAU fixture",
        "--codelists", str(OUT / "codelists"),
        "--no-coverage",
        "--created", CREATED,
    ]  # fmt: skip


def main() -> None:
    (OUT / "codelists").mkdir(parents=True, exist_ok=True)
    (OUT / "fixture_bldg_6697_op.gml").write_text(make_gml(), encoding="utf-8", newline="\n")
    (OUT / "codelists" / "Building_usage.xml").write_text(CODELIST, encoding="utf-8", newline="\n")
    import convert

    convert.main(convert_args(OUT / "pack"))
    print(f"wrote fixture to {OUT.relative_to(REPO)}")


if __name__ == "__main__":
    main()
