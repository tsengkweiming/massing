# UI glossary (English-only interface)

Decided 2026-12-03: every string the web page shows is English. This table fixes
the English term for each legal / domain term so the UI stays consistent, and
lets an architect map the UI back to the original statute wording. Source code
comments keep the original-language citations (CLAUDE.md).

Japanese use-district names follow MLIT's official English names.

## Japan — law and zoning

| Original | UI English |
|---|---|
| 建築基準法 | Building Standards Act (BSA) |
| 第56条 / 第56条の2 / 別表第4 | Art. 56 / Art. 56-2 / Appended Table 4 |
| 都市計画決定情報 | city planning data |
| 用途地域 | use district |
| 第1種低層住居専用地域 | Category I exclusively low-rise residential zone |
| 第2種低層住居専用地域 | Category II exclusively low-rise residential zone |
| 第1種中高層住居専用地域 | Category I exclusively medium-high residential zone |
| 第2種中高層住居専用地域 | Category II exclusively medium-high residential zone |
| 第1種住居地域 | Category I residential zone |
| 第2種住居地域 | Category II residential zone |
| 準住居地域 | Quasi-residential zone |
| 田園住居地域 | Rural residential zone |
| 近隣商業地域 | Neighborhood commercial zone |
| 商業地域 | Commercial zone |
| 準工業地域 | Quasi-industrial zone |
| 工業地域 | Industrial zone |
| 工業専用地域 | Exclusively industrial zone |
| 建蔽率 | building coverage ratio (BCR) |
| 容積率 | floor area ratio (FAR) |
| 絶対高さ | absolute height limit |
| 道路斜線（制限） | road setback plane |
| 隣地斜線 | adjacent-lot setback plane |
| 北側斜線 | north-side setback plane |
| 高度地区（絶対高さ型／斜線型） | height control district (absolute / slant-plane type) |
| 適用距離 | application distance |
| 道路幅員 | road width |
| 日影規制 | shadow regulation |
| 日影時間 | shadow hours |
| 測定面 | measurement plane |
| 号 （(一)(二)(三)） | class (1) (2) (3) |
| 冬至 | winter solstice |
| 真太陽時 | true solar time |
| 防火地域 / 準防火地域 | fire prevention district / quasi-fire prevention district |
| 天空率 | sky factor |
| 敷地境界線 | site boundary |
| 軒の高さ | eave height |
| 不算入 | excluded floor area |
| 条例 | local ordinance |

## Taiwan

| Original | UI English |
|---|---|
| 土地使用分區 | land-use zone |
| 建蔽率 / 容積率 | building coverage ratio / floor area ratio |
| 高度比 | height-to-setback ratio |
| 騎樓 | arcade (qilou) |
| 容積獎勵 / 容積移轉 | FAR bonus / transfer of development rights |
| 建築技術規則 | Building Technical Regulations |

## Tool vocabulary

| Original | UI English |
|---|---|
| 基地 | site |
| 法規量體 | zoning envelope |
| 量體 | massing / volume |
| 延床 / 樓地板面積 | gross floor area |
| 日影（分頁） | Shadow |
| 設計 | Design |
| 匯出 | Export |
| 行人風 | Pedestrian wind |
| 風速比 U/U10 | wind speed ratio U/U10 |
| 地表面粗度区分（AIJ） | terrain roughness category (AIJ) |
| 格點 | grid cell |
| 暖機 | warm-up |
| 資料包 | data pack |
| 全球通用層 | global layer |
| 推估高度 | estimated height |
| 周邊建物 | surrounding buildings |
| 基地內現有建物 | existing buildings on site |

## PLATEAU building usage (bldg:usage)

| Code | Original | UI English |
|---|---|---|
| 401 | 業務施設 | Office |
| 402 | 商業施設 | Commercial |
| 403 | 宿泊施設 | Accommodation |
| 404 | 商業系複合施設 | Mixed commercial |
| 411 | 住宅 | Detached house |
| 412 | 共同住宅 | Apartment building |
| 413 | 店舗等併用住宅 | House with shop |
| 414 | 店舗等併用共同住宅 | Apartment with shops |
| 415 | 作業所併用住宅 | House with workshop |
| 421 | 官公庁施設 | Government |
| 422 | 文教厚生施設 | Education, culture and welfare |
| 431 | 運輸倉庫施設 | Transport and warehouse |
| 441 | 工場 | Factory |
| 451 | 農林漁業用施設 | Agriculture, forestry and fishery |
| 452 | 供給処理施設 | Utility |
| 453 | 防衛施設 | Defence |
| 454 | その他 | Other |
| 461 | 不明 | Unknown |

## Place names

Romanised (Hepburn without macrons): 渋谷区 Shibuya City, 西原 Nishihara,
渋谷駅 Shibuya Station, 代々木上原 Yoyogi-Uehara, 幡ヶ谷 Hatagaya, 東京 Tokyo,
大阪 Osaka, 台北 Taipei.

## Third-party names

Names returned at runtime by third-party services are shown in English when the
service provides it, otherwise as they come (decided 2026-12-03):

- Base map labels: `name:en`, else `name:latin` (transliteration), else `name` (`src/map/base-map.ts`).
- Geocoder (Photon): requested with `lang=en`; places without an English name come back in the local language.
- OSM / PLATEAU attribute values that have no code table are shown as they are.

## Style

- ASCII punctuation only: no full-width brackets, commas, colons or 「」.
- Sentence case for labels and buttons ("Generate envelope", not "Generate Envelope").
- Units with a space: `10 m`, `433 m²`, `150%` (no space before %).
