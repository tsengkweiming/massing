# PLATEAU 資料筆記

調查日期：2026-11-30。對象：世田谷區（13112）2025 年度資料，規格 5.0。

## 取得方式

- 官方資料目錄 API：`https://api.plateau.reearth.io/datacatalog/citygml/<市區町村コード>`。
  回傳每個城市最新年度的 CityGML，**逐個三次網格（約 1 km）列出檔案 URL、大小與 LOD 統計**，不必下載整個區的 zip（世田谷 bldg 合計約 4 GB）。
- 單一 GML 可直接 GET，伺服器以 gzip 傳送。例：`53393572_bldg_6697_op.gml` 解壓 56.5 MB，傳輸約 2.2 MB。
- codelists 也能單獨取：`<base>/codelists/Building_usage.xml`。轉換時從資料集本身讀用途名稱，不寫死在程式裡。
- `scripts/plateau/fetch.py` 依基地中心與半徑算出需要的網格，只下載那幾個檔案。

## 3D Tiles 串流 vs 自己預處理（todo 第 2 章評估項）

決定：**自己預處理**。

- 官方 3D Tiles 是給 Cesium 系渲染器的顯示格式，沒有屬性表以外的建物語意結構，三角面也不分屋頂／牆／地面，拿來做 voxelization 與法規分析要再解析一次。
- demo 必須能離線跑（作品集現場不一定有網路），預處理成小資料包比較可控。
- 預處理也讓我們能修正資料問題（哨兵值、兩種高度不一致），並在 UI 誠實標示。
- 代價：每個基地要先跑轉換。對「2～3 個案例研究」的規模可接受。

## 檔案結構（實際觀察）

- 根元素 `core:CityModel`，CityGML 2.0 命名空間；PLATEAU 擴充為 `uro`（i-UR 3.2）。
- 座標系 EPSG:6697：JGD2011 經緯度 + 標高（TP）。**`gml:posList` 順序是 緯度 經度 標高**。
- 每棟 `bldg:Building` 有：
  - `bldg:usage`（codeSpace `Building_usage.xml`，例：411 住宅、412 共同住宅、401 業務施設）
  - `bldg:measuredHeight`（m）、`bldg:storeysAboveGround`、`bldg:storeysBelowGround`
  - `bldg:lod0RoofEdge`：屋頂外緣投影，**z 一律是 0**，不能當地盤高。
  - `bldg:lod1Solid`：稜柱。底面 z = 地盤標高（世田谷約 TP 36 m），頂面 z = 底面 + LOD1 高度。
  - LOD2 建物另有 `bldg:lod2Solid`（以 xlink 參照）與 `bldg:boundedBy` 底下的 `RoofSurface`／`WallSurface`／`GroundSurface`，各自 `lod2MultiSurface` 內含多邊形。轉換器直接讀 `boundedBy`。
  - 另有大量 `gen:stringAttribute`（地區計畫名稱等）與 `uro:*` 屬性，目前不轉。

## 資料品質（53393572，4,485 棟）

| 項目 | 結果 |
|---|---|
| 有 LOD2 的建物 | 0（隔壁 53393573 有 350 棟） |
| 有 `yearOfConstruction` | 0，**世田谷資料沒有建築年** |
| `storeysAboveGround = 9999` | 436 棟，哨兵值，代表不明 |
| `measuredHeight = -9999` | 13 棟，哨兵值 |
| `BuildingPart` | 0 |
| LOD1 高度 − measuredHeight | 中位數 −0.8 m，5% −2.7 m，95% −0.2 m，最小 −22 m；LOD1 從不比 measuredHeight 高 |

兩種高度都保留在資料包裡。`measuredHeight` 是航測的計測高度，LOD1 是擠出稜柱的高度，定義不同。哪一個該拿來算風場與日影：

- 開放問題（已列 todo）：風場與日影要用 LOD1 幾何，還是用 measuredHeight 重新擠出？目前預設用幾何（LOD1／LOD2），measuredHeight 當屬性顯示。

## 授權

- PLATEAU 資料：CC BY 4.0 相容（「PLATEAU Policy」），出典標示「国土交通省 Project PLATEAU」。資料包的 `pack.json` 帶授權字串，UI 在資料可用性區塊顯示。
- 2025 年度資料標記 `op`（open）。

## 其他可用圖層（同一 API）

| 類型 | 內容 | 與本專案的關係 |
|---|---|---|
| `urf` | 都市計画決定情報：用途地域、高度地区、防火・準防火地域、地区計画 | **可能取代国土数値情報做法規輸入**，精度是都市計畫圖等級。第 2 章「国土数値情報」項目要先比較兩者 |
| `tran` | 道路（LOD1 道路面） | 道路斜線需要的路寬可能從這裡算 |
| `dem` | 地形 TIN，二次網格一檔，約 600 MB | 太大，要另外抽樣成格網 |
| `luse` | 土地利用 | 低優先 |
| `fld` | 洪水浸水想定 | 不做 |
