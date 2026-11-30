"""Japanese grid square codes (JIS X 0410 地域メッシュ).

PLATEAU splits CityGML files by 3rd-order mesh (3次メッシュ, 30" lat x 45" lon,
about 1 km) and some layers by 2nd-order mesh (2次メッシュ, about 10 km).
"""

from __future__ import annotations

import math

# Sizes in degrees.
LAT1, LON1 = 40 / 60, 1.0  # 1st order: 40' x 1 deg
LAT2, LON2 = LAT1 / 8, LON1 / 8  # 2nd order: 5' x 7.5'
LAT3, LON3 = LAT2 / 10, LON2 / 10  # 3rd order: 30" x 45"


def mesh3(lon: float, lat: float) -> str:
    """3rd-order mesh code (8 digits) containing the point."""
    # Small epsilon so points exactly on a boundary go to the north/east cell
    # consistently despite floating point.
    eps = 1e-12
    p = math.floor(lat / LAT1 + eps)
    u = math.floor(lon - 100 + eps)
    lat_r = lat - p * LAT1
    lon_r = lon - 100 - u
    q = math.floor(lat_r / LAT2 + eps)
    v = math.floor(lon_r / LON2 + eps)
    lat_r -= q * LAT2
    lon_r -= v * LON2
    r = math.floor(lat_r / LAT3 + eps)
    w = math.floor(lon_r / LON3 + eps)
    return f"{p:02d}{u:02d}{q}{v}{r}{w}"


def mesh3_bounds(code: str) -> tuple[float, float, float, float]:
    """(min_lon, min_lat, max_lon, max_lat) of a 3rd-order mesh."""
    if len(code) != 8 or not code.isdigit():
        raise ValueError(f"not a 3rd-order mesh code: {code!r}")
    p, u = int(code[0:2]), int(code[2:4])
    q, v = int(code[4]), int(code[5])
    r, w = int(code[6]), int(code[7])
    lat0 = p * LAT1 + q * LAT2 + r * LAT3
    lon0 = 100 + u + v * LON2 + w * LON3
    return (lon0, lat0, lon0 + LON3, lat0 + LAT3)


def meshes_covering(min_lon: float, min_lat: float, max_lon: float, max_lat: float) -> list[str]:
    """All 3rd-order meshes intersecting a lon/lat box, sorted."""
    codes: set[str] = set()
    lat = min_lat
    while True:
        lon = min_lon
        while True:
            codes.add(mesh3(lon, lat))
            if lon >= max_lon:
                break
            lon = min(lon + LON3, max_lon)
        if lat >= max_lat:
            break
        lat = min(lat + LAT3, max_lat)
    return sorted(codes)
