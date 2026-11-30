# PLATEAU 資料筆記

調查日期：2026-11-30。對象：世田谷區（13112）2025 年度資料，規格 5.0。

## 取得方式

- 官方資料目錄 API：`https://api.plateau.reearth.io/datacatalog/citygml/<市區町村コード>`。
  回傳每個城市最新年度的 CityGML，**逐個三次網格（約 1 km）列出檔案 URL、大小與 LOD 統計**，不必下載整個區的 zip（世田谷 bldg 合計約 4 GB）。
- 單一 GML 可直接 GET，伺服器以 gzip 傳送。例：`53393572_bldg_6697_op.gml` 解壓 56.5 MB，傳輸約 2.2 MB。
- codelists 也能單獨取：`<base>/codelists/Building_usage.xml`。轉換時從資料集本身讀用途名稱，不寫死在程式裡。
- `scripts/plateau/fetch.py` 依基地中心與半徑算出需要的網格，只下載那幾個檔案。同一區的多個基地共用一個下載目錄，`source.json` 記錄每個基地用到的網格。
- 目錄 API 的 `fileSize` 只是近似值（例：53393585 標示 92.9 MB，實際 93.26 MB），判斷「已下載」要用我們自己記下的位元組數。
- CDN 偶爾會直接斷線（`RemoteDisconnected`），`fetch.py` 會重試 3 次。

### 東京都的網格檔不按區界裁切

東京都 2025 年度資料（檔名含 `pref`）每個三次網格檔都完整收錄該格所有建物，不管屬於哪一區。證據：渋谷区目錄裡的 `53394503` 有 1,592 棟渋谷区、2,763 棟世田谷区建物（以 `xAL:LocalityName` 計），而世田谷区目錄裡同一網格的檔案大小與棟數完全相同。所以跨區基地只要抓一個區的檔案。**其他縣市的 `city` 資料是否按市界裁切還沒查**，跨市基地要先確認。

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

## 實際轉換結果（2026-11-30）

| 資料包 | 中心 | 網格 | 棟數 | LOD2 棟數 | 轉換時間 | `buildings.bin` |
|---|---|---|---|---|---|---|
| `shibuya-station` | 渋谷駅 139.7016, 35.6580，半徑 500 m | 53393585, 86, 95, 96 | 1,488 | 1,427（126,454 三角形） | 82 s | 4.9 MB |
| `nishihara` | 渋谷区西原 139.6793, 35.6736，半徑 500 m | 53394503, 04, 13, 14 | 2,889 | 0 | 16 s | 0.4 MB |

- 西原 500 m 圈內**沒有 LOD2**：53394503 的 113 棟 LOD2 都在圈外。這個基地的風場與日影只能用 LOD1 稜柱。
- 兩個資料包都沒有建築年。西原 391 棟、渋谷駅 255 棟樓層數不明。
- 對位檢查：在地圖 LOD1 預覽上以重心配對 PLATEAU 與底圖 OSM 的大型建物。渋谷駅 33 組，系統偏移東西 −1.2 m、南北 +1.5 m；西原住宅區只配到 3 組，偏移約 1 m。目視街廓尺度建物都落在道路之間。這個量級在 OSM 本身的誤差內，不是座標系錯誤。
