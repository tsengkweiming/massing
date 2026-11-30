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
import http.client
import json
import math
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

from meshcode import meshes_covering

CATALOG = "https://api.plateau.reearth.io/datacatalog/citygml/{city}"
USER_AGENT = "massing-preprocess/0.1"

# Codelists each layer needs to label its codes.
LAYER_CODELISTS = {
    "bldg": ["Building_usage.xml"],
    "urf": ["Common_districtsAndZonesType.xml", "FirePreventionDistrict_usage.xml"],
}


def _get(url: str, attempts: int = 3) -> bytes:
    """GET with gzip; retries transient network errors (the CDN sometimes drops connections)."""
    req = urllib.request.Request(url, headers={"Accept-Encoding": "gzip", "User-Agent": USER_AGENT})
    for attempt in range(1, attempts + 1):
        try:
            with urllib.request.urlopen(req, timeout=300) as res:
                data = res.read()
                if res.headers.get("Content-Encoding") == "gzip":
                    data = gzip.decompress(data)
                return data
        except (urllib.error.URLError, http.client.HTTPException, ConnectionError, TimeoutError) as err:
            if isinstance(err, urllib.error.HTTPError) and err.code < 500:
                raise
            if attempt == attempts:
                raise
            wait = 2**attempt
            print(f"  retry {attempt}/{attempts - 1} in {wait}s: {err}", file=sys.stderr)
            time.sleep(wait)
    raise AssertionError("unreachable")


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
    ap.add_argument(
        "--layers",
        nargs="+",
        default=["bldg"],
        choices=sorted(LAYER_CODELISTS),
        help="PLATEAU layers: bldg (3rd-order meshes), urf (都市計画決定情報, 2nd-order meshes)",
    )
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
    wanted3 = set(meshes_covering(*site_bbox(args.center[0], args.center[1], args.radius)))
    wanted = {"bldg": wanted3, "urf": {c[:6] for c in wanted3}}
    files = []
    for layer in args.layers:
        layer_files = [dict(f, layer=layer) for f in city["files"].get(layer, []) if f["code"] in wanted[layer]]
        files.extend(layer_files)
        total = sum(f.get("fileSize", 0) for f in layer_files)
        print(f"{city['cityName']} {city['year']} (spec {city['spec']}): {len(layer_files)} {layer} files, {total / 1e6:.1f} MB uncompressed")
        for f in layer_files:
            extra = f"  {f.get('features', '?')} bldgs  lod2={f.get('lod2', '?')}" if layer == "bldg" else ""
            print(f"  {f['code']}  {f.get('fileSize', 0) / 1e6:6.1f} MB{extra}")
        missing = sorted(wanted[layer] - {f["code"] for f in layer_files})
        if missing:
            print(f"  meshes without {layer} data: {', '.join(missing)}")
    if args.dry_run:
        return 0

    args.out.mkdir(parents=True, exist_ok=True)
    source_path = args.out / "source.json"
    previous = json.loads(source_path.read_text(encoding="utf-8")) if source_path.exists() else {}
    if previous and (previous.get("cityCode"), previous.get("year")) != (city["cityCode"], city["year"]):
        raise SystemExit(f"{args.out} holds {previous.get('cityCode')} {previous.get('year')}; use another --out")
    # One directory is a cache of mesh files for one city/year; several sites share it.
    # Keyed by layer and mesh code (bldg codes have 8 digits, urf 6, but be explicit).
    known = {f"{f.get('layer', 'bldg')}:{f['code']}": f for f in previous.get("files", [])}
    sites = previous.get("sites", [])

    def save() -> None:
        # Written after every file so an interrupted run resumes without re-downloading.
        source = {
            "cityCode": city["cityCode"],
            "cityName": city["cityName"],
            "year": city["year"],
            "spec": city["spec"],
            "catalog": CATALOG.format(city=args.city),
            "sites": sites,
            "files": [known[c] for c in sorted(known)],
        }
        source_path.write_text(json.dumps(source, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")

    base = city["url"].removesuffix(".zip")
    for f in files:
        dest = args.out / f["url"].rsplit("/", 1)[-1]
        # The catalog's fileSize is approximate, so compare with the size we wrote last time.
        key = f"{f['layer']}:{f['code']}"
        prev = known.get(key)
        if dest.exists() and prev and prev.get("bytes") == dest.stat().st_size:
            print(f"skip {dest.name} (already downloaded)")
            continue
        print(f"get  {dest.name}", file=sys.stderr)
        data = _get(f["url"])
        dest.write_bytes(data)
        known[key] = {"layer": f["layer"], "code": f["code"], "url": f["url"], "bytes": len(data)}
        save()
    codelists = args.out / "codelists"
    codelists.mkdir(exist_ok=True)
    for layer in args.layers:
        for name in LAYER_CODELISTS[layer]:
            (codelists / name).write_bytes(_get(f"{base}/codelists/{name}"))

    sites = [s for s in sites if s.get("center") != args.center]
    sites.append({"center": args.center, "radius": args.radius, "meshes": sorted({f["code"] for f in files if f["layer"] == "bldg"}), "layers": args.layers})
    save()
    print(f"wrote {source_path}")
    # Paths for convert.py, so a site converts only its own meshes.
    for layer in args.layers:
        print(f"{layer} files: " + " ".join(str(args.out / f["url"].rsplit("/", 1)[-1]) for f in files if f["layer"] == layer))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
