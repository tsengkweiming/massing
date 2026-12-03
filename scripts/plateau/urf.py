"""PLATEAU 都市計画決定情報 (urf) -> zoning.geojson for a building pack.

    uv run scripts/plateau/urf.py <urf.gml> [...] <pack_dir> [--codelists DIR] [--coverage data/coverage.json]

Keeps UseDistrict (用途地域), HeightControlDistrict (高度地区) and
FirePreventionDistrict (防火・準防火地域) polygons that overlap the pack's
bounding box, with the attributes the zoning engine needs, and registers the
"zoning" layer on the pack's coverage entry.

Observed in 渋谷区 2025 (spec 5.0), docs/plateau.md:
- UseDistrict: function (Common_districtsAndZonesType 1-13), floorAreaRate (%),
  buildingCoverageRate (%), buildingHeightLimits (m, 絶対高さ), minimumSiteArea.
- HeightControlDistrict: function 18, maximumBuildingHeight / minimumBuildingHeight
  for 絶対高さ型 only. The 斜線型 class (第1種/第2種/第3種) is NOT in the data.
- FirePreventionDistrict: function 24 (防火) / 25 (準防火).
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from lxml import etree

from citygml import _local, _parse_polygon, read_usage_codelist

REPO = Path(__file__).resolve().parents[2]

KINDS = {"UseDistrict": "use", "HeightControlDistrict": "height", "FirePreventionDistrict": "fire"}
NUMERIC = {
    "floorAreaRate": "floorAreaRate",
    "buildingCoverageRate": "buildingCoverageRate",
    "buildingHeightLimits": "heightLimit",
    "minimumSiteArea": "minimumSiteArea",
    "maximumBuildingHeight": "maxHeight",
    "minimumBuildingHeight": "minHeight",
}
TEXT = {"location": "location", "notificationNumber": "notification", "finalNotificationNumber": "finalNotification", "custodian": "custodian"}


def _ring_lonlat(pts) -> list[list[float]]:
    ring = [[round(float(p[1]), 9), round(float(p[0]), 9)] for p in pts]
    ring.append(ring[0])
    return ring


def _bbox_of(coords) -> tuple[float, float, float, float]:
    xs = [p[0] for poly in coords for ring in poly for p in ring]
    ys = [p[1] for poly in coords for ring in poly for p in ring]
    return min(xs), min(ys), max(xs), max(ys)


def _overlaps(a, b) -> bool:
    return a[0] <= b[2] and b[0] <= a[2] and a[1] <= b[3] and b[1] <= a[3]


def iter_features(path: Path, labels: dict[str, str], fire_labels: dict[str, str]):
    for _event, el in etree.iterparse(str(path), events=("end",), huge_tree=True):
        name = _local(el.tag)
        kind = KINDS.get(name)
        if not kind:
            continue
        props: dict = {"kind": kind}
        polys = []
        for child in el:
            cname = _local(child.tag)
            text = (child.text or "").strip()
            if cname == "function" and text:
                props["code"] = int(text)
                props["name"] = labels.get(text, text)
            elif cname == "usage" and text and kind == "fire":
                props["fireUsage"] = fire_labels.get(text, text)
            elif cname in NUMERIC and text:
                props[NUMERIC[cname]] = float(text)
            elif cname in TEXT and text and text != "Null":
                props[TEXT[cname]] = text
            elif cname == "lod1MultiSurface":
                for poly in child.iter("{*}Polygon"):
                    p = _parse_polygon(poly)
                    if p is not None:
                        polys.append([_ring_lonlat(p.exterior), *(_ring_lonlat(h) for h in p.interiors)])
        el.clear()
        if polys:
            yield props, polys


def convert(inputs: list[Path], pack_dir: Path, codelists: Path) -> dict:
    meta = json.loads((pack_dir / "pack.json").read_text(encoding="utf-8"))
    bbox = meta["bbox"]
    labels = read_usage_codelist(codelists / "Common_districtsAndZonesType.xml")
    fire_path = codelists / "FirePreventionDistrict_usage.xml"
    fire_labels = read_usage_codelist(fire_path) if fire_path.exists() else {}
    features = []
    counts = {"use": 0, "height": 0, "fire": 0}
    for path in inputs:
        for props, polys in iter_features(path, labels, fire_labels):
            if not _overlaps(_bbox_of(polys), bbox):
                continue
            counts[props["kind"]] += 1
            geom = {"type": "Polygon", "coordinates": polys[0]} if len(polys) == 1 else {"type": "MultiPolygon", "coordinates": polys}
            features.append({"type": "Feature", "properties": props, "geometry": geom})
    fc = {
        "type": "FeatureCollection",
        "name": "zoning",
        "source": "Project PLATEAU city planning data (urf)",
        "license": "Source: MLIT Project PLATEAU (CC BY 4.0)",
        "files": [p.name for p in inputs],
        "features": features,
    }
    (pack_dir / "zoning.geojson").write_text(json.dumps(fc, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    return {"pack": meta["id"], **counts}


def register(coverage: Path, pack_id: str, counts: dict) -> None:
    if not coverage.exists():
        return
    m = json.loads(coverage.read_text(encoding="utf-8"))
    for p in m.get("packs", []):
        if p.get("id") == pack_id:
            p.setdefault("layers", {})["zoning"] = {
                "source": f"PLATEAU city planning data ({counts['use']} use districts, {counts['height']} height control districts, {counts['fire']} fire districts)",
                "license": "Source: MLIT Project PLATEAU (CC BY 4.0)",
                "note": "The class of slant-plane height control districts is not in the data; choose it manually",
            }
            p["zoningFile"] = "zoning.geojson"
    coverage.write_text(json.dumps(m, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("paths", nargs="+", type=Path, help="urf .gml files, then the pack directory")
    ap.add_argument("--codelists", type=Path, help="directory with Common_districtsAndZonesType.xml (default: next to the first input)")
    ap.add_argument("--coverage", type=Path, default=REPO / "data" / "coverage.json")
    ap.add_argument("--no-coverage", action="store_true")
    args = ap.parse_args(argv)
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")
    if len(args.paths) < 2:
        ap.error("need at least one urf file and the pack directory")
    *inputs, pack_dir = args.paths
    codelists = args.codelists or inputs[0].parent / "codelists"
    counts = convert(inputs, pack_dir, codelists)
    if not args.no_coverage:
        register(args.coverage, counts["pack"], counts)
    print(json.dumps(counts, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
