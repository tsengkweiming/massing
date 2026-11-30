"""Download only the PLATEAU building CityGML files around a site.

    uv run scripts/plateau/fetch.py --city 13112 --center 139.6531 35.6464 --radius 500 \
        --out data/raw/plateau/13112 [--dry-run]

Uses the PLATEAU data catalog API, which lists every 3rd-order mesh file with
its size, so a 500 m site needs a handful of ~50 MB files instead of the
whole ward archive. Also fetches Building_usage.xml and writes source.json
(city code, year, spec, file list) for convert.py.
"""

from __future__ import annotations

import argparse
import gzip
import json
import math
import sys
import urllib.request
from pathlib import Path

from meshcode import meshes_covering

CATALOG = "https://api.plateau.reearth.io/datacatalog/citygml/{city}"
USER_AGENT = "massing-preprocess/0.1"


def _get(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"Accept-Encoding": "gzip", "User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=300) as res:
        data = res.read()
        if res.headers.get("Content-Encoding") == "gzip":
            data = gzip.decompress(data)
        return data


def site_bbox(lon: float, lat: float, radius_m: float) -> tuple[float, float, float, float]:
    """Lon/lat box around a circle; spherical approximation is fine for picking meshes."""
    dlat = radius_m / 111_320
    dlon = radius_m / (111_320 * math.cos(math.radians(lat)))
    return (lon - dlon, lat - dlat, lon + dlon, lat + dlat)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--city", required=True, help="全国地方公共団体コード, e.g. 13112 (世田谷区)")
    ap.add_argument("--center", nargs=2, type=float, required=True, metavar=("LON", "LAT"))
    ap.add_argument("--radius", type=float, default=500)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--dry-run", action="store_true", help="list files and sizes, download nothing")
    args = ap.parse_args(argv)
    # Windows consoles default to a legacy code page; city names are Japanese.
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")

    catalog = json.loads(_get(CATALOG.format(city=args.city)))
    cities = catalog.get("cities") or []
    if not cities:
        raise SystemExit(f"no CityGML in the catalog for {args.city}")
    city = max(cities, key=lambda c: c.get("year", 0))
    wanted = set(meshes_covering(*site_bbox(args.center[0], args.center[1], args.radius)))
    files = [f for f in city["files"].get("bldg", []) if f["code"] in wanted]
    missing = sorted(wanted - {f["code"] for f in files})

    total = sum(f.get("fileSize", 0) for f in files)
    print(f"{city['cityName']} {city['year']} (spec {city['spec']}): {len(files)} bldg files, {total / 1e6:.1f} MB uncompressed")
    for f in files:
        print(f"  {f['code']}  {f.get('fileSize', 0) / 1e6:6.1f} MB  {f.get('features', '?')} bldgs  lod2={f.get('lod2', '?')}")
    if missing:
        print(f"  meshes without building data: {', '.join(missing)}")
    if args.dry_run:
        return 0

    args.out.mkdir(parents=True, exist_ok=True)
    base = city["url"].removesuffix(".zip")
    for f in files:
        dest = args.out / f["url"].rsplit("/", 1)[-1]
        if dest.exists() and dest.stat().st_size == f.get("fileSize"):
            print(f"skip {dest.name} (already downloaded)")
            continue
        print(f"get  {dest.name}", file=sys.stderr)
        dest.write_bytes(_get(f["url"]))
    codelists = args.out / "codelists"
    codelists.mkdir(exist_ok=True)
    (codelists / "Building_usage.xml").write_bytes(_get(f"{base}/codelists/Building_usage.xml"))

    source = {
        "cityCode": city["cityCode"],
        "cityName": city["cityName"],
        "year": city["year"],
        "spec": city["spec"],
        "catalog": CATALOG.format(city=args.city),
        "center": args.center,
        "radius": args.radius,
        "files": [{"code": f["code"], "url": f["url"], "fileSize": f.get("fileSize")} for f in files],
    }
    (args.out / "source.json").write_text(json.dumps(source, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    print(f"wrote {args.out / 'source.json'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
