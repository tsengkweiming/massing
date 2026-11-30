# 資料來源

新增外部資料來源時在這裡登記（CLAUDE.md）。UI 需標註的授權也以這份為準。

| 名稱 | 來源 URL | 授權 | 下載日期 | 處理腳本 | 備註 |
|---|---|---|---|---|---|
| OpenFreeMap 瓦片（positron 樣式） | https://openfreemap.org ，樣式 https://tiles.openfreemap.org/styles/positron | 地圖資料 ODbL（© OpenStreetMap contributors）；OpenMapTiles schema；服務免金鑰 | 執行時串流（2026-11-30 接入） | — | 底圖。attribution 由樣式自動帶入地圖右下角 |
| Photon 地理編碼 | https://photon.komoot.io | 資料 ODbL（OpenStreetMap）；公開 API 僅限合理使用 | 執行時呼叫（2026-11-30 接入） | `src/map/search.ts` | 地名／地址搜尋。座標輸入在本機解析不送出。公開版上線前要自架或換有使用協議的服務。使用者輸入的查詢字串與地圖中心（取到小數 3 位）會送到 komoot |
| Project PLATEAU 建築物（bldg）CityGML | 資料目錄 API https://api.plateau.reearth.io/datacatalog/citygml/<市區町村コード>；檔案在 https://assets.cms.plateau.reearth.io/ | CC BY 4.0 相容（PLATEAU Policy），出典「国土交通省 Project PLATEAU」，UI 地圖 attribution 與資料可用性區塊都會標示 | 渋谷区 2025 年度（規格 5.0），2026-11-30 下載：53393585、53393586、53393595、53393596（渋谷駅）、53394503、53394504、53394513、53394514（西原） | `scripts/plateau/fetch.py` → `scripts/plateau/convert.py` | 原始檔存 `data/raw/plateau/<市區町村コード>/`（不進 git，也不會被網站提供）；轉出的資料包在 `data/packs/<id>/` |
| Project PLATEAU 都市計画決定情報（urf） | 同上資料目錄 API，`files.urf`（二次網格） | 同 PLATEAU | 渋谷区 2025 年度 533945，2026-11-30 下載 | `scripts/plateau/fetch.py --layers urf` → `scripts/plateau/urf.py` | 用途地域、高度地区、防火・準防火地域；輸出 `data/packs/<id>/zoning.geojson` |
