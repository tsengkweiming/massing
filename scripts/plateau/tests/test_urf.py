"""Tests for the urf (都市計画決定情報) converter."""

from __future__ import annotations

import json
import shutil
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
sys.path.insert(0, str(HERE))

import make_fixture  # noqa: E402
import urf  # noqa: E402

CODELIST = """<?xml version="1.0" encoding="UTF-8"?>
<gml:Dictionary xmlns:gml="http://www.opengis.net/gml" gml:id="cl">
<gml:dictionaryEntry><gml:Definition gml:id="a"><gml:description>第1種低層住居専用地域</gml:description><gml:name>1</gml:name></gml:Definition></gml:dictionaryEntry>
<gml:dictionaryEntry><gml:Definition gml:id="b"><gml:description>近隣商業地域</gml:description><gml:name>9</gml:name></gml:Definition></gml:dictionaryEntry>
<gml:dictionaryEntry><gml:Definition gml:id="c"><gml:description>高度地区</gml:description><gml:name>18</gml:name></gml:Definition></gml:dictionaryEntry>
<gml:dictionaryEntry><gml:Definition gml:id="d"><gml:description>準防火地域</gml:description><gml:name>25</gml:name></gml:Definition></gml:dictionaryEntry>
</gml:Dictionary>
"""


def poly(lon0, lat0, lon1, lat1) -> str:
    pts = [(lat0, lon0), (lat0, lon1), (lat1, lon1), (lat1, lon0), (lat0, lon0)]
    pos = " ".join(f"{a} {b} 0" for a, b in pts)
    return (
        '<urf:lod1MultiSurface><gml:MultiSurface srsDimension="3"><gml:surfaceMember><gml:Polygon><gml:exterior><gml:LinearRing>'
        f"<gml:posList>{pos}</gml:posList></gml:LinearRing></gml:exterior></gml:Polygon></gml:surfaceMember></gml:MultiSurface></urf:lod1MultiSurface>"
    )


def member(kind: str, body: str) -> str:
    return f'<core:cityObjectMember><urf:{kind} gml:id="{kind}_{abs(hash(body)) % 10**8}">{body}</urf:{kind}></core:cityObjectMember>'


def make_urf(path: Path) -> None:
    near = poly(139.652, 35.645, 139.655, 35.648)  # covers the fixture pack
    far = poly(139.90, 35.90, 139.91, 35.91)
    use = (
        '<urf:function codeSpace="../../codelists/Common_districtsAndZonesType.xml">1</urf:function>'
        "<urf:custodian>東京都</urf:custodian><urf:notificationNumber>東京都告示第665号</urf:notificationNumber>"
        + near
        + "<urf:location>渋谷区西原三丁目</urf:location><urf:floorAreaRate>150</urf:floorAreaRate>"
        "<urf:buildingCoverageRate>60</urf:buildingCoverageRate><urf:buildingHeightLimits uom=\"m\">10</urf:buildingHeightLimits>"
    )
    use_far = '<urf:function>9</urf:function>' + far + "<urf:floorAreaRate>300</urf:floorAreaRate><urf:buildingCoverageRate>80</urf:buildingCoverageRate>"
    hcd = '<urf:function>18</urf:function><urf:custodian>Null</urf:custodian>' + near + '<urf:maximumBuildingHeight uom="m">17</urf:maximumBuildingHeight>'
    fire = '<urf:function>25</urf:function><urf:usage>2</urf:usage>' + near
    gml = (
        '<?xml version="1.0" encoding="UTF-8"?>\n<core:CityModel xmlns:core="http://www.opengis.net/citygml/2.0" '
        'xmlns:gml="http://www.opengis.net/gml" xmlns:urf="https://www.geospatial.jp/iur/urf/3.2">'
        + member("UseDistrict", use)
        + member("UseDistrict", use_far)
        + member("HeightControlDistrict", hcd)
        + member("FirePreventionDistrict", fire)
        + "</core:CityModel>\n"
    )
    path.write_text(gml, encoding="utf-8")


def setup(tmp_path: Path) -> tuple[Path, Path, Path]:
    raw = tmp_path / "raw"
    (raw / "codelists").mkdir(parents=True)
    (raw / "codelists" / "Common_districtsAndZonesType.xml").write_text(CODELIST, encoding="utf-8")
    gml = raw / "x_urf_6697_op.gml"
    make_urf(gml)
    pack = tmp_path / "packs" / "fixture"
    pack.mkdir(parents=True)
    shutil.copy(make_fixture.OUT / "pack" / "pack.json", pack / "pack.json")
    return raw, gml, pack


def test_converts_overlapping_districts_with_attributes(tmp_path):
    _raw, gml, pack = setup(tmp_path)
    counts = urf.convert([gml], pack, gml.parent / "codelists")
    assert counts == {"pack": "fixture", "use": 1, "height": 1, "fire": 1}  # far UseDistrict dropped
    fc = json.loads((pack / "zoning.geojson").read_text(encoding="utf-8"))
    by_kind = {f["properties"]["kind"]: f for f in fc["features"]}
    use = by_kind["use"]["properties"]
    assert use["name"] == "第1種低層住居専用地域"
    assert (use["floorAreaRate"], use["buildingCoverageRate"], use["heightLimit"]) == (150, 60, 10)
    assert use["location"] == "渋谷区西原三丁目"
    assert by_kind["height"]["properties"]["maxHeight"] == 17
    assert "custodian" not in by_kind["height"]["properties"]  # "Null" dropped
    assert by_kind["fire"]["properties"]["name"] == "準防火地域"
    ring = by_kind["use"]["geometry"]["coordinates"][0]
    assert ring[0] == [139.652, 35.645]  # lon, lat order
    assert ring[0] == ring[-1]


def test_registers_zoning_layer_on_existing_pack(tmp_path):
    _raw, gml, pack = setup(tmp_path)
    coverage = tmp_path / "coverage.json"
    coverage.write_text(json.dumps({"version": 1, "packs": [{"id": "fixture", "name": "f", "country": "JP", "bbox": [0, 0, 1, 1], "layers": {"buildings": {"source": "x"}}}]}), encoding="utf-8")
    assert urf.main([str(gml), str(pack), "--coverage", str(coverage)]) == 0
    m = json.loads(coverage.read_text(encoding="utf-8"))
    entry = m["packs"][0]
    assert "buildings" in entry["layers"] and "zoning" in entry["layers"]
    assert entry["zoningFile"] == "zoning.geojson"
