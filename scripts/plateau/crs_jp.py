"""JGD2011 plane rectangular zones for the Python side.

Reads src/data/jgd-zones.json, the same table src/data/crs.ts uses, so both
languages project with identical parameters (CLAUDE.md: one source of truth
for coordinate conversion).
"""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path

from pyproj import CRS, Transformer

ZONES_JSON = Path(__file__).resolve().parents[2] / "src" / "data" / "jgd-zones.json"

# JGD2011 geographic 2D. PLATEAU files declare EPSG:6697 (JGD2011 + TP height);
# heights pass through unchanged, so only the horizontal part is transformed.
JGD2011_GEOGRAPHIC = "EPSG:6668"


@lru_cache(maxsize=1)
def _table() -> dict:
    return json.loads(ZONES_JSON.read_text(encoding="utf-8"))


def zone_epsg(zone: int) -> int:
    if not 1 <= zone <= 19:
        raise ValueError(f"JGD2011 zone must be 1-19, got {zone}")
    return 6668 + zone


def zone_proj_string(zone: int) -> str:
    z = _table()["zones"][zone - 1]
    if z["zone"] != zone:
        raise ValueError("jgd-zones.json is not ordered by zone")
    lon0 = z["lonDeg"] + z["lonMin"] / 60
    return (
        f"+proj=tmerc +lat_0={z['lat']} +lon_0={lon0} +k=0.9999 +x_0=0 +y_0=0 "
        "+ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs"
    )


def zone_for_prefecture(pref_code: int) -> int:
    zone = _table()["prefectureZone"].get(str(pref_code))
    if zone is None:
        raise ValueError(f"unknown prefecture code {pref_code}")
    return int(zone)


def is_multi_zone_prefecture(pref_code: int) -> bool:
    return pref_code in _table()["multiZonePrefectures"]


def zone_for_city_code(city_code: str) -> int:
    """全国地方公共団体コード: the first two digits are the prefecture code."""
    if len(city_code) < 2 or not city_code[:2].isdigit():
        raise ValueError(f"bad city code {city_code!r}")
    return zone_for_prefecture(int(city_code[:2]))


@lru_cache(maxsize=32)
def lonlat_to_zone(zone: int) -> Transformer:
    """Transformer (lon, lat) -> (easting, northing) for a zone, always_xy."""
    return Transformer.from_crs(JGD2011_GEOGRAPHIC, CRS.from_proj4(zone_proj_string(zone)), always_xy=True)
