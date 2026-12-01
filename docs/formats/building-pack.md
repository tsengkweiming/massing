# Building pack format v1

One data pack = one directory `data/packs/<id>/` with:

- `pack.json`: metadata (origin, CRS, source, licence, usage labels, statistics).
- `buildings.bin`: geometry and per-building attributes, described here.

Writer: `scripts/plateau/building_pack.py`. Reader: `src/data/plateau/pack.ts`.
Both are tested against the same fixture in `tests/fixtures/plateau/`.

## Conventions

- Little-endian. All section offsets are multiples of 4 so typed-array views work without copying.
- Coordinates are in the pack's local frame (same convention as `src/data/crs.ts`):
  `x` east, `y` up, `z` south, metres, relative to the origin in the header.
- The origin is a point in the pack's projected CRS (JGD2011 zone for Japan).
  `y = 0` is `originElevation` metres above TP (Tokyo Peil).
- Footprint rings are stored open (first vertex not repeated). Exterior rings are
  counter-clockwise in (east, north), holes clockwise.
- Missing values: `NaN` for floats, `-1` for signed integers, `0` for usage codes.

## Header (64 bytes)

| offset | type | field |
|---|---|---|
| 0 | char[4] | magic `MSBD` |
| 4 | u32 | version = 1 |
| 8 | u32 | building count `N` |
| 12 | u32 | section count `S` |
| 16 | u32 | CRS EPSG code (e.g. 6677) |
| 20 | u32 | reserved (0) |
| 24 | f64 | origin easting |
| 32 | f64 | origin northing |
| 40 | f64 | origin longitude |
| 48 | f64 | origin latitude |
| 56 | f32 | origin elevation (m TP) |
| 60 | u32 | reserved (0) |

## Section table

`S` entries of 16 bytes right after the header: `u32 tag` (four ASCII chars,
little-endian), `u32 byteOffset` (from file start), `u32 byteLength`, `u32 count`
(elements, not bytes). Unknown tags must be ignored by readers.

## Sections

| tag | type | count | meaning |
|---|---|---|---|
| `BRNG` | u32 | N+1 | ring index range per building: rings `[BRNG[i], BRNG[i+1])` |
| `RVTX` | u32 | R+1 | vertex index range per ring |
| `RTYP` | u8 | R | 0 exterior, 1 hole |
| `FXZ ` | f32 | 2V | footprint vertices `(x, z)` |
| `BASE` | f32 | N | ground elevation `y` of the building base (from LOD1 bottom), NaN if no LOD1 |
| `HGT1` | f32 | N | LOD1 extrusion height (m) |
| `HMEA` | f32 | N | `bldg:measuredHeight` (m) |
| `STOR` | i16 | N | storeys above ground |
| `STBG` | i16 | N | storeys below ground |
| `USAG` | u16 | N | `bldg:usage` code; labels in `pack.json` |
| `YEAR` | i16 | N | year of construction |
| `TRNG` | u32 | N+1 | LOD2 triangle range per building (empty range = no LOD2) |
| `TPOS` | f32 | 9T | LOD2 triangle vertices `(x, y, z)` ×3 |
| `TSRF` | u8 | T | surface type: 0 other, 1 roof, 2 wall, 3 ground |
| `GIDO` | u32 | N+1 | byte range of each `gml:id` in `GIDB` |
| `GIDB` | u8 | bytes | UTF-8 concatenated `gml:id` strings |
| `HSRC` | u8 | N | optional: source of `HGT1` — 0 geometry or survey, 1 storeys × storey height, 2 default guess. Absent means all 0 |

PLATEAU sentinels (`storeysAboveGround = 9999`, `measuredHeight = -9999`) are
converted to missing values by the writer.
