# 匯出

3D 檢視的「匯出」分頁，把其他分頁算好的結果帶進建築工作流。

| 格式 | 內容 | 用途 |
|---|---|---|
| Rhino .3dm（rhino3dm.js） | 每類一個圖層：基地、道路、周邊建物、基地內現有建物、法規量體、各規則削減、設計量體、日影時數、行人風 1.5 m | 每棟周邊建物是獨立網格，使用者屬性帶 `gml:id`、用途、LOD1 高さ、計測高さ、地上階数、LOD。日影與風場是帶頂點顏色的網格。文件字串記錄座標系、偏移、原點、出典。 |
| glTF .glb（three.js GLTFExporter） | 同上，圖層成為具名節點 | 簡報、其他 3D 軟體 |
| DXF R12 | 3DFACE 與 LINE，圖層用 ASCII 代碼（SITE、ROAD、CONTEXT、ENVELOPE、ENVELOPE_CUT_n、DESIGN、SHADOW、WIND） | AutoCAD、Jw_cad、Vectorworks。座標系寫在檔頭註解 |
| CSV（UTF-8 BOM） | 建物屬性；日影時數（東、北、經緯度、時數、範圍、是否超出）；行人風（東、北、經緯度、風速比、指定 U10 下的風速） | Excel、Grasshopper |

## 座標

- 單位公尺，Z 軸朝上（glTF 依規範轉為 Y 軸朝上）。
- 預設是資料包原點的局部座標，精度最好。勾選後改輸出平面直角座標的絕對值（例：JGD2011 IX 系）。
- 局部座標加上文件字串 `massing:offset` 即為絕對座標。

## 實測（西原 18.1×24 m 基地，周邊 200 m）

| 檔案 | 大小 | 物件 |
|---|---|---|
| .3dm | 1.20 MB（351 ms） | 10 圖層、586 物件；瀏覽器內以 rhino3dm 讀回驗證 |
| .glb | 2.14 MB | |
| .dxf | 3.30 MB | |
| 建物 CSV | 578 列 | |
| 日影 CSV | 3,527 列 | |

## 未做

- GeoTIFF。
- Grasshopper 元件。
- PDF 基地報告。
- 3dm 的 NURBS：目前全部是網格；量體可在 Rhino 用 MeshToNurb 轉換。
