"""Convert PLATEAU building CityGML into a massing building pack.

    uv run scripts/plateau/convert.py <input.gml|dir> [...] <out_dir>
        [--center LON LAT --radius M] [--city-code 13112] [--id ID] [--name NAME]
        [--codelists DIR] [--coverage data/coverage.json]

Writes <out_dir>/buildings.bin and <out_dir>/pack.json, and registers the pack
in the coverage manifest the app reads (default data/coverage.json, only when
out_dir is inside data/packs/).

Inputs may be .gml files or directories holding them. If a directory contains
source.json (written by fetch.py), the city code, dataset year and codelists
come from there.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import math
import sys
from pathlib import Path

import numpy as np

from building_pack import Frame, PackBuilding, bbox_within_radius, footprint_bbox, to_pack_building, write_pack
from citygml import iter_buildings, read_usage_codelist
from crs_jp import is_multi_zone_prefecture, lonlat_to_zone, zone_epsg, zone_for_city_code

REPO = Path(__file__).resolve().parents[2]
LICENSE = "Source: MLIT Project PLATEAU (CC BY 4.0 compatible, PLATEAU Policy)"  # 出典：国土交通省 Project PLATEAU


def _collect_inputs(paths: list[Path]) -> tuple[list[Path], dict]:
    files: list[Path] = []
    source: dict = {}
    for p in paths:
        if p.is_dir():
            files.extend(sorted(p.glob("*.gml")))
            meta = p / "source.json"
            if meta.exists():
                source = json.loads(meta.read_text(encoding="utf-8"))
                source["_dir"] = str(p)
        elif p.suffix.lower() == ".gml":
            files.append(p)
            meta = p.parent / "source.json"
            if meta.exists() and not source:
                source = json.loads(meta.read_text(encoding="utf-8"))
                source["_dir"] = str(p.parent)
        else:
            raise SystemExit(f"not a .gml file or directory: {p}")
    if not files:
        raise SystemExit("no .gml inputs")
    return files, source


def _first_lonlat(files: list[Path]) -> tuple[float, float]:
    """Centre of the first building found, used when no --center is given."""
    for f in files:
        for raw in iter_buildings(f):
            polys = raw.lod1 or raw.lod0 or [p for _, p in raw.lod2]
            if polys:
                lat, lon = polys[0].exterior[:, 0].mean(), polys[0].exterior[:, 1].mean()
                return float(lon), float(lat)
    raise SystemExit("inputs contain no building geometry")


def _relpath(p: Path) -> str:
    try:
        return p.resolve().relative_to(REPO).as_posix()
    except ValueError:
        return p.name


def update_coverage(coverage_path: Path, entry: dict) -> None:
    manifest = {"version": 1, "packs": []}
    if coverage_path.exists():
        manifest = json.loads(coverage_path.read_text(encoding="utf-8"))
    manifest["packs"] = [p for p in manifest.get("packs", []) if p.get("id") != entry["id"]] + [entry]
    manifest["packs"].sort(key=lambda p: p["id"])
    coverage_path.parent.mkdir(parents=True, exist_ok=True)
    coverage_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("paths", nargs="+", type=Path, help="input .gml files or directories, then out_dir")
    ap.add_argument("--center", nargs=2, type=float, metavar=("LON", "LAT"))
    ap.add_argument("--radius", type=float, help="keep buildings within this many metres of --center")
    ap.add_argument("--city-code", help="全国地方公共団体コード, e.g. 13112; selects the JGD2011 zone")
    ap.add_argument("--id", help="pack id (default: out_dir name)")
    ap.add_argument("--name", help="human-readable pack name")
    ap.add_argument("--codelists", type=Path, help="directory with Building_usage.xml")
    ap.add_argument("--coverage", type=Path, default=REPO / "data" / "coverage.json")
    ap.add_argument("--no-coverage", action="store_true", help="do not touch the coverage manifest")
    ap.add_argument("--created", help="override createdAt (for reproducible fixtures)")
    args = ap.parse_args(argv)
    # Windows consoles default to a legacy code page; city names are Japanese.
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")

    if len(args.paths) < 2:
        ap.error("need at least one input and an out_dir")
    *inputs, out_dir = args.paths
    if args.radius is not None and args.center is None:
        ap.error("--radius needs --center")

    files, source = _collect_inputs(inputs)
    city_code = args.city_code or source.get("cityCode")
    if not city_code:
        raise SystemExit("city code unknown: pass --city-code (the first two digits select the JGD2011 zone)")
    zone = zone_for_city_code(city_code)
    if is_multi_zone_prefecture(int(city_code[:2])):
        print(f"warning: prefecture {city_code[:2]} spans several JGD2011 zones; using zone {zone}", file=sys.stderr)
    epsg = zone_epsg(zone)
    transformer = lonlat_to_zone(zone)

    lon0, lat0 = args.center if args.center else _first_lonlat(files)
    frame = Frame.create(epsg, transformer, lon0, lat0)

    # Pass 1: project everything with elevation 0, then pick the origin elevation
    # as the median base so y = 0 sits at local ground level.
    seen: set[str] = set()
    buildings: list[PackBuilding] = []
    skipped_no_geom = 0
    duplicates = 0
    for f in files:
        for raw in iter_buildings(f):
            if raw.gml_id in seen:
                duplicates += 1
                continue
            seen.add(raw.gml_id)
            b = to_pack_building(raw, frame)
            if b is None:
                skipped_no_geom += 1
                continue
            if args.radius is not None and not bbox_within_radius(footprint_bbox(b), args.radius):
                continue
            buildings.append(b)
        print(f"read {f.name}: {len(buildings)} buildings so far", file=sys.stderr)

    bases = np.array([b.base for b in buildings if not math.isnan(b.base)])
    elev0 = float(np.round(np.median(bases), 2)) if len(bases) else 0.0
    frame.origin_elev = elev0
    for b in buildings:
        if not math.isnan(b.base):
            b.base -= elev0
        if len(b.triangles):
            b.triangles[:, :, 1] -= elev0

    # Stable order: by gml:id, so reruns produce identical files.
    buildings.sort(key=lambda b: b.gml_id)

    out_dir.mkdir(parents=True, exist_ok=True)
    stats = write_pack(out_dir / "buildings.bin", buildings, frame)

    # Lon/lat bbox of the kept footprints.
    if buildings:
        from pyproj import Transformer as _T

        inv = _T.from_crs(transformer.target_crs, transformer.source_crs, always_xy=True)
        pts = np.vstack([r for b in buildings for r, _ in b.rings])
        lon, lat = inv.transform(pts[:, 0] + frame.origin_e, -pts[:, 1] + frame.origin_n)
        bbox = [round(float(np.min(lon)), 7), round(float(np.min(lat)), 7), round(float(np.max(lon)), 7), round(float(np.max(lat)), 7)]
    else:
        bbox = [lon0, lat0, lon0, lat0]

    codelist_dir = args.codelists or (Path(source["_dir"]) / "codelists" if source.get("_dir") else None)
    usage_labels: dict[str, str] = {}
    if codelist_dir and (codelist_dir / "Building_usage.xml").exists():
        usage_labels = read_usage_codelist(codelist_dir / "Building_usage.xml")
    else:
        print("warning: Building_usage.xml not found; usage codes will have no labels", file=sys.stderr)

    used_codes = sorted({str(b.usage) for b in buildings if b.usage})
    pack_id = args.id or out_dir.name
    year = source.get("year")
    name = args.name or f"PLATEAU {source.get('cityName', city_code)} {year or ''}".strip()
    meta = {
        "format": "massing-building-pack",
        "formatVersion": 1,
        "id": pack_id,
        "name": name,
        "country": "JP",
        "createdAt": args.created or dt.datetime.now(dt.UTC).replace(microsecond=0).isoformat(),
        "crs": f"EPSG:{epsg}",
        "jgdZone": zone,
        "origin": {"lon": lon0, "lat": lat0, "easting": frame.origin_e, "northing": frame.origin_n, "elevation": elev0},
        "bbox": bbox,
        "radius": args.radius,
        "source": {
            "name": "Project PLATEAU",
            "cityCode": city_code,
            "cityName": source.get("cityName"),
            "year": year,
            "spec": source.get("spec"),
            "files": [f.name for f in files],
        },
        "license": LICENSE,
        "usageLabels": {c: usage_labels.get(c, "") for c in used_codes},
        "stats": {
            **stats,
            "missingMeasuredHeight": sum(1 for b in buildings if math.isnan(b.measured_height)),
            "missingStoreys": sum(1 for b in buildings if b.storeys_above < 0),
            "missingYear": sum(1 for b in buildings if b.year < 0),
            "missingBase": sum(1 for b in buildings if math.isnan(b.base)),
            "skippedNoGeometry": skipped_no_geom,
            "duplicateIds": duplicates,
        },
    }
    (out_dir / "pack.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")

    packs_root = (args.coverage.parent / "packs").resolve()
    if not args.no_coverage and out_dir.resolve().is_relative_to(packs_root):
        lod = "LOD1+LOD2" if stats["lod2Buildings"] else "LOD1"
        notes = []
        if meta["stats"]["missingYear"] == stats["buildings"]:
            notes.append("No construction years")
        if meta["stats"]["missingStoreys"]:
            notes.append(f"{meta['stats']['missingStoreys']} buildings without storey count")
        update_coverage(
            args.coverage,
            {
                "id": pack_id,
                "name": name,
                "country": "JP",
                "bbox": bbox,
                "path": out_dir.resolve().relative_to(args.coverage.parent.resolve()).as_posix() + "/",
                "layers": {
                    "buildings": {
                        "source": f"PLATEAU {year or ''} {lod} ({stats['buildings']} buildings)".replace("  ", " "),
                        "license": "Source: MLIT Project PLATEAU (CC BY 4.0)",
                        **({"note": "; ".join(notes)} if notes else {}),
                    }
                },
            },
        )
        print(f"registered {pack_id} in {_relpath(args.coverage)}", file=sys.stderr)

    print(json.dumps({"out": _relpath(out_dir), **meta["stats"]}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
