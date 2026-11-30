# 資料來源

新增外部資料來源時在這裡登記（CLAUDE.md）。UI 需標註的授權也以這份為準。

| 名稱 | 來源 URL | 授權 | 下載日期 | 處理腳本 | 備註 |
|---|---|---|---|---|---|
| OpenFreeMap 瓦片（positron 樣式） | https://openfreemap.org ，樣式 https://tiles.openfreemap.org/styles/positron | 地圖資料 ODbL（© OpenStreetMap contributors）；OpenMapTiles schema；服務免金鑰 | 執行時串流（2026-11-30 接入） | — | 底圖。attribution 由樣式自動帶入地圖右下角 |
| Photon 地理編碼 | https://photon.komoot.io | 資料 ODbL（OpenStreetMap）；公開 API 僅限合理使用 | 執行時呼叫（2026-11-30 接入） | `src/map/search.ts` | 地名／地址搜尋。座標輸入在本機解析不送出。公開版上線前要自架或換有使用協議的服務。使用者輸入的查詢字串與地圖中心（取到小數 3 位）會送到 komoot |
