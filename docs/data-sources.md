# 資料來源

新增外部資料來源時在這裡登記（CLAUDE.md）。UI 需標註的授權也以這份為準。

| 名稱 | 來源 URL | 授權 | 下載日期 | 處理腳本 | 備註 |
|---|---|---|---|---|---|
| OpenFreeMap 瓦片（positron 樣式） | https://openfreemap.org ，樣式 https://tiles.openfreemap.org/styles/positron | 地圖資料 ODbL（© OpenStreetMap contributors）；OpenMapTiles schema；服務免金鑰 | 執行時串流（2026-11-30 接入） | — | 底圖。attribution 由樣式自動帶入地圖右下角 |
| Photon 地理編碼 | https://photon.komoot.io | 資料 ODbL（OpenStreetMap）；公開 API 僅限合理使用 | 執行時呼叫（2026-11-30 接入） | `src/map/search.ts` | 地名／地址搜尋。座標輸入在本機解析不送出。公開版上線前要自架或換有使用協議的服務。使用者輸入的查詢字串與地圖中心（取到小數 3 位）會送到 komoot |
| Project PLATEAU 建築物（bldg）CityGML | 資料目錄 API https://api.plateau.reearth.io/datacatalog/citygml/<市區町村コード>；檔案在 https://assets.cms.plateau.reearth.io/ | CC BY 4.0 相容（PLATEAU Policy），出典「国土交通省 Project PLATEAU」，UI 地圖 attribution 與資料可用性區塊都會標示 | 渋谷区 2025 年度（規格 5.0），2026-11-30 下載：53393585、53393586、53393595、53393596（渋谷駅）、53394503、53394504、53394513、53394514（西原） | `scripts/plateau/fetch.py` → `scripts/plateau/convert.py` | 原始檔存 `data/raw/plateau/<市區町村コード>/`（不進 git，也不會被網站提供）；轉出的資料包在 `data/packs/<id>/` |
| Project PLATEAU 都市計画決定情報（urf） | 同上資料目錄 API，`files.urf`（二次網格） | 同 PLATEAU | 渋谷区 2025 年度 533945，2026-11-30 下載 | `scripts/plateau/fetch.py --layers urf` → `scripts/plateau/urf.py` | 用途地域、高度地区、防火・準防火地域；輸出 `data/packs/<id>/zoning.geojson` |
| OpenFreeMap 向量切片 `building` 層（全球通用層） | TileJSON https://tiles.openfreemap.org/planet （切片路徑隨每次 planet 建置改變，執行時從 TileJSON 取） | ODbL（© OpenStreetMap contributors），切片 OpenFreeMap；3D 檢視與匯出的出處行會標示 | 執行時抓 z14 切片（2026-12-03 接入，當時 planet 20261122） | `src/data/global/omt-buildings.ts` | 沒有預處理資料包的基地改用這層。同屬性建物在切片裡被合併成一個 MultiPolygon，逐一拆成建物；跨切片的建物裁到切片邊界。高度 `render_height` 為整數公尺（OSM `height`，否則樓層 × 3.66 m，否則 5 m）；5 m 視為推估。樣本：西原 500 m 內 1,183 棟（PLATEAU 2,889 棟），臺北 1,498 棟、巴黎 842 棟 |
