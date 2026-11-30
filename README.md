# massing

Browser-based site analysis for Japan (Taiwan next): pick a site, generate the code-compliant maximum envelope, check it against winter-solstice shadow rules, simulate pedestrian wind with a GPU lattice Boltzmann solver, iterate on a design massing with live feedback, and export to Rhino.

Everything runs client-side (WebGPU, with WebGL2 fallback for rendering). Data is preprocessed ahead of time and shipped as small static packs.

**Demo:** open the site with `?demo=nishihara` (渋谷区西原, a 第1種低層住居専用地域 lot) to load a preset site, its PLATEAU buildings and zoning, and the envelope in one step.

## What it does

| Tab | What | Method |
|---|---|---|
| 法規量體 | Maximum envelope under 建築基準法: 絶対高さ, 道路・隣地・北側斜線 (with 後退緩和 and 適用距離), 高度地区, 建蔽率, 容積率 incl. the road-width cap | Each rule is an allowed-region solid; manifold-3d intersects them. Per-rule removed volume shown in 3D. Zoning from PLATEAU 都市計画決定情報. |
| 日影 | 日影規制 check (法56条の2, 別表第4): shadow hours on the measurement plane, 5 m / 10 m bands | True-solar-time samples on 冬至日, per-point rays on the GPU, verified against a CPU reference point for point |
| 設計 | Massing of stacked rectangular volumes; live envelope overflow, coverage, FAR, shadow compliance, change in neighbours' shadow; saved schemes compared | manifold unions and slices; GPU shadow in ~0.1 s |
| 行人風 | Time-mean wind speed ratio at 1.5 m, Lawson comfort classes, 16 directions, existing or design massing | D3Q19 LBM on WebGPU (regularized BGK + Smagorinsky LES), AIJ power-law inflow, voxelized PLATEAU LOD1/LOD2 |
| 匯出 | Rhino .3dm (layers, per-building PLATEAU attributes), glTF, DXF R12, CSV | rhino3dm.js, three.js GLTFExporter, own DXF writer |

Every GPU kernel has a CPU reference implementation; `?verify` runs the GPU-vs-CPU comparison (LBM passes are bit-exact or within 1e-7; shadow hours match point for point). Results and benchmarks: `docs/benchmarks.md`, `docs/wind.md`, `docs/zoning-jp.md`, `docs/design-loop.md`, `docs/export.md`.

## Develop

```
pnpm install
pnpm dev          # Vite dev server
pnpm test         # Vitest (numerical regression tests)
pnpm test:py      # pytest for the preprocessing scripts (needs uv)
pnpm lint         # eslint + tsc --noEmit
pnpm build
```

Data packs live in `data/packs/` (a few MB each, tracked in git); raw downloads in `data/raw/` are not. To build a new pack:

```
uv run scripts/plateau/fetch.py --city 13113 --center 139.6793 35.6736 --radius 500 --out data/raw/plateau/13113 --layers bldg urf
uv run scripts/plateau/convert.py <bldg .gml files> data/packs/<id> --center 139.6793 35.6736 --radius 500
uv run scripts/plateau/urf.py data/raw/plateau/13113/533945_urf_6697_08_op.gml data/packs/<id>
```

`.github/workflows/pages.yml` builds and deploys to GitHub Pages on push to `main` once Pages is enabled for the repository (Settings → Pages → Source: GitHub Actions).

## Limits worth knowing

- Legal interpretations have not yet been checked by an architect; the open items are listed in `docs/zoning-jp.md`.
- Wind: single direction, time mean, flat terrain, no wall function; not yet validated against wind-tunnel data.
- 日影規制: the 号 and measurement height come from local ordinances and must be chosen by the user.

## Data and licence notes

Buildings and zoning: 国土交通省 Project PLATEAU (CC BY 4.0 compatible PLATEAU Policy). Base map: OpenFreeMap, © OpenStreetMap contributors. Geocoding: Photon (komoot). Sources and dates: `docs/data-sources.md`.
