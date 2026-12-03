"""Tests for the PLATEAU preprocessing (mesh codes, CRS, CityGML reader, pack writer)."""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path

import numpy as np
import pytest
from pyproj import Transformer

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
sys.path.insert(0, str(HERE))

import convert  # noqa: E402
import make_fixture  # noqa: E402
from building_pack import read_pack, signed_area_en, triangulate_polygon  # noqa: E402
from citygml import SURF_GROUND, SURF_ROOF, SURF_WALL, iter_buildings, read_usage_codelist  # noqa: E402
from crs_jp import lonlat_to_zone, zone_epsg, zone_for_city_code, zone_proj_string  # noqa: E402
from meshcode import mesh3, mesh3_bounds, meshes_covering  # noqa: E402

FIXTURE = make_fixture.OUT


# --- mesh codes -------------------------------------------------------------


def test_mesh3_matches_plateau_catalog():
    # 世田谷区役所 lies in 53393572 according to the PLATEAU data catalog.
    assert mesh3(139.6531, 35.6464) == "53393572"
    assert mesh3(139.767125, 35.681236) == "53394611"  # 東京駅


def test_mesh3_bounds_contain_point_and_have_standard_size():
    x0, y0, x1, y1 = mesh3_bounds("53393572")
    assert x0 <= 139.6531 < x1 and y0 <= 35.6464 < y1
    assert x1 - x0 == pytest.approx(45 / 3600)
    assert y1 - y0 == pytest.approx(30 / 3600)
    for code in ["53393572", "53394611", "52350000", "68414297"]:
        b = mesh3_bounds(code)
        assert mesh3((b[0] + b[2]) / 2, (b[1] + b[3]) / 2) == code


def test_meshes_covering_500m_site():
    import fetch

    box = fetch.site_bbox(139.6531, 35.6464, 500)
    assert meshes_covering(*box) == ["53393571", "53393572", "53393581", "53393582"]


# --- CRS --------------------------------------------------------------------


@pytest.mark.parametrize("zone", range(1, 20))
def test_zone_table_matches_official_epsg(zone):
    """jgd-zones.json (shared with crs.ts) must agree with the EPSG database."""
    ours = lonlat_to_zone(zone)
    official = Transformer.from_crs("EPSG:6668", f"EPSG:{zone_epsg(zone)}", always_xy=True)
    lon0 = float(zone_proj_string(zone).split("+lon_0=")[1].split()[0])
    lat0 = float(zone_proj_string(zone).split("+lat_0=")[1].split()[0])
    for dlon, dlat in [(0, 0), (0.3, 0.2), (-0.5, -0.4), (1.0, 0.5)]:
        a = ours.transform(lon0 + dlon, lat0 + dlat)
        b = official.transform(lon0 + dlon, lat0 + dlat)
        assert a[0] == pytest.approx(b[0], abs=1e-3)
        assert a[1] == pytest.approx(b[1], abs=1e-3)


def test_zone_from_city_code():
    assert zone_for_city_code("13112") == 9  # 世田谷区
    assert zone_for_city_code("27100") == 6  # 大阪市
    assert zone_for_city_code("40130") == 2  # 福岡市
    with pytest.raises(ValueError):
        zone_for_city_code("99000")


# --- CityGML reader -----------------------------------------------------------


def test_reader_extracts_attributes_and_sentinels():
    blds = {b.gml_id: b for b in iter_buildings(FIXTURE / "fixture_bldg_6697_op.gml")}
    # bldg_C has no geometry of its own, so only its parts are yielded.
    assert set(blds) == {"bldg_A", "bldg_B", "bldg_C_p1", "bldg_C_p2", "bldg_far"}
    a = blds["bldg_A"]
    assert (a.usage, a.measured_height, a.storeys_above, a.storeys_below, a.year) == ("411", 7.1, 3, 0, None)
    assert len(a.lod0) == 1 and len(a.lod1) == 6 and a.lod2 == []
    b = blds["bldg_B"]
    assert b.measured_height is None  # -9999
    assert b.storeys_above is None  # 9999
    assert b.year == 1998
    kinds = [s for s, _ in b.lod2]
    assert kinds.count(SURF_ROOF) == 2 and kinds.count(SURF_WALL) == 4 and kinds.count(SURF_GROUND) == 1
    p1, p2 = blds["bldg_C_p1"], blds["bldg_C_p2"]
    assert p1.parent_id == "bldg_C"
    assert (p1.usage, p1.storeys_above, p1.measured_height) == ("402", 2, 9.5)
    assert (p2.usage, p2.measured_height) == ("402", None)  # height is not inherited
    assert any(f.interiors for f in p1.lod1)


def test_usage_codelist():
    labels = read_usage_codelist(FIXTURE / "codelists" / "Building_usage.xml")
    assert labels == {"401": "業務施設", "402": "商業施設", "411": "住宅"}


# --- triangulation ------------------------------------------------------------


def test_triangulate_square_with_hole_keeps_area_and_winding():
    ext = np.array([[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]], float)
    hole = np.array([[4, 4, 0], [4, 6, 0], [6, 6, 0], [6, 4, 0]], float)
    tris = triangulate_polygon(ext, [hole])
    area = 0.5 * np.linalg.norm(np.cross(tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0]), axis=1).sum()
    assert area == pytest.approx(96)
    normals = np.cross(tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0])
    assert np.all(normals[:, 2] > 0)


# --- end to end ---------------------------------------------------------------


@pytest.fixture(scope="module")
def pack(tmp_path_factory):
    out = tmp_path_factory.mktemp("pack")
    assert convert.main(make_fixture.convert_args(out)) == 0
    return out, read_pack(out / "buildings.bin"), json.loads((out / "pack.json").read_text(encoding="utf-8"))


def _ring_area(sec, ring):
    v0, v1 = sec["RVTX"][ring], sec["RVTX"][ring + 1]
    xz = sec["FXZ "][2 * v0 : 2 * v1].reshape(-1, 2).astype(np.float64)
    return signed_area_en(xz)


def test_pack_header_and_filtering(pack):
    _out, p, meta = pack
    assert p["version"] == 1 and p["epsg"] == 6677
    assert p["ids"] == ["bldg_A", "bldg_B", "bldg_C_p1", "bldg_C_p2"]  # far one dropped by --radius
    assert meta["origin"]["elevation"] == pytest.approx(36.0)  # median base
    assert meta["usageLabels"] == {"401": "業務施設", "402": "商業施設", "411": "住宅"}
    assert meta["stats"]["missingYear"] == 3
    assert meta["stats"]["lod2Buildings"] == 1


def test_pack_attributes(pack):
    _out, p, _meta = pack
    s = p["sections"]
    i = {gid: k for k, gid in enumerate(p["ids"])}
    a, b, c1, c2 = i["bldg_A"], i["bldg_B"], i["bldg_C_p1"], i["bldg_C_p2"]
    assert s["HGT1"][a] == pytest.approx(6.5, abs=1e-4)
    assert s["HMEA"][a] == pytest.approx(7.1, abs=1e-5)
    assert s["BASE"][a] == pytest.approx(0.134, abs=1e-4)
    assert s["BASE"][b] == pytest.approx(-0.5, abs=1e-4)
    assert math.isnan(s["HMEA"][b]) and s["STOR"][b] == -1 and s["YEAR"][b] == 1998
    assert s["USAG"][c2] == 402 and s["STOR"][c2] == 2 and math.isnan(s["HMEA"][c2])
    assert s["HGT1"][c1] == pytest.approx(9.0, abs=1e-4)


def test_pack_footprints(pack):
    _out, p, _meta = pack
    s = p["sections"]
    i = {gid: k for k, gid in enumerate(p["ids"])}
    ra = s["BRNG"][i["bldg_A"]]
    assert _ring_area(s, ra) == pytest.approx(200, rel=1e-4)  # 10 x 20, counter-clockwise
    # A starts at the origin: its footprint spans x 0..10 east, z 0..-20 (north is -z).
    v0, v1 = s["RVTX"][ra], s["RVTX"][ra + 1]
    xz = s["FXZ "][2 * v0 : 2 * v1].reshape(-1, 2)
    assert xz[:, 0].min() == pytest.approx(0, abs=2e-3) and xz[:, 0].max() == pytest.approx(10, abs=2e-3)
    assert xz[:, 1].min() == pytest.approx(-20, abs=2e-3) and xz[:, 1].max() == pytest.approx(0, abs=2e-3)
    r0, r1 = s["BRNG"][i["bldg_C_p1"]], s["BRNG"][i["bldg_C_p1"] + 1]
    assert list(s["RTYP"][r0:r1]) == [0, 1]
    areas = [_ring_area(s, r) for r in range(r0, r1)]
    assert areas[0] == pytest.approx(400, rel=1e-4) and areas[1] == pytest.approx(-16, rel=1e-3)


def test_pack_lod2_triangles(pack):
    _out, p, _meta = pack
    s = p["sections"]
    b = p["ids"].index("bldg_B")
    t0, t1 = s["TRNG"][b], s["TRNG"][b + 1]
    assert t1 - t0 == 16
    tris = s["TPOS"][9 * t0 : 9 * t1].reshape(-1, 3, 3).astype(np.float64)
    kinds = s["TSRF"][t0:t1]
    cross = np.cross(tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0])
    area = 0.5 * np.linalg.norm(cross, axis=1)
    assert area[kinds == SURF_ROOF].sum() == pytest.approx(2 * 12 * math.sqrt(20), rel=1e-4)
    assert area[kinds == SURF_GROUND].sum() == pytest.approx(96, rel=1e-4)
    assert (kinds == SURF_WALL).sum() == 10
    # Outward orientation survives triangulation: roofs face up, ground faces down.
    assert np.all(cross[kinds == SURF_ROOF][:, 1] > 0)
    assert np.all(cross[kinds == SURF_GROUND][:, 1] < 0)
    # Ridge height above the local origin elevation (36.0): 41.5 - 36.0
    assert tris[:, :, 1].max() == pytest.approx(5.5, abs=1e-4)


def test_duplicates_are_counted_once(tmp_path):
    args = make_fixture.convert_args(tmp_path / "dup")
    gml = args[0]
    assert convert.main([gml, *args]) == 0  # same file twice
    meta = json.loads((tmp_path / "dup" / "pack.json").read_text(encoding="utf-8"))
    assert meta["stats"]["buildings"] == 4
    assert meta["stats"]["duplicateIds"] == 5


def test_committed_fixture_pack_is_current(pack):
    """tests/fixtures/plateau/pack is read by the TypeScript tests; it must match the writer."""
    out, _p, _meta = pack
    committed = FIXTURE / "pack" / "buildings.bin"
    assert committed.exists(), "run: uv run python scripts/plateau/tests/make_fixture.py"
    # Not byte-exact: PROJ / numpy builds differ across platforms in the last
    # float bits (CI on Linux gave 3.25e-8 m where Windows gives 3.18e-8 m).
    # Structure and integer sections must match exactly, floats to 0.01 mm.
    want, got = read_pack(committed), read_pack(out / "buildings.bin")
    assert (want["version"], want["count"], want["epsg"], want["ids"]) == (got["version"], got["count"], got["epsg"], got["ids"])
    np.testing.assert_allclose(want["origin"], got["origin"], rtol=0, atol=1e-6)
    assert want["sections"].keys() == got["sections"].keys()
    for name, a in want["sections"].items():
        b = got["sections"][name]
        assert a.shape == b.shape, name
        if a.dtype.kind == "f":
            np.testing.assert_allclose(a, b, rtol=0, atol=1e-5, equal_nan=True, err_msg=name)
        else:
            assert np.array_equal(a, b), name


def test_coverage_registration(tmp_path):
    coverage = tmp_path / "coverage.json"
    out = tmp_path / "packs" / "setagaya-test"
    args = make_fixture.convert_args(out)
    args = [a for a in args if a != "--no-coverage"] + ["--coverage", str(coverage)]
    assert convert.main(args) == 0
    m = json.loads(coverage.read_text(encoding="utf-8"))
    assert m["version"] == 1 and m["packs"][0]["id"] == "fixture"
    assert m["packs"][0]["path"] == "packs/setagaya-test/"
    assert "LOD1+LOD2" in m["packs"][0]["layers"]["buildings"]["source"]
    # Re-running replaces the entry instead of duplicating it.
    assert convert.main(args) == 0
    assert len(json.loads(coverage.read_text(encoding="utf-8"))["packs"]) == 1
