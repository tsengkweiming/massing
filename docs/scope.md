# 範圍與呈現方式（todo.md 第 0 章）

## One-liner

> 任選日本／台灣基地，生成法規最大量體，在 GPU 上即時跑風場與日影，直接匯出到 Rhino。

英文版（作品集用）：

> Pick any site in Japan or Taiwan, generate the code-compliant massing envelope, run GPU wind and shadow analysis in real time, and export straight to Rhino.

## 作品集敘事

工具是證據，不是主角。呈現順序：

1. 2～3 個真實基地的案例研究：基地背景 → 法規解讀 → 風與日影發現 → 設計調整 → 前後比較。
2. 每個案例結尾放「判斷」：為什麼這樣調、法規哪裡有彈性、哪裡是硬限制。
3. 技術文章獨立放，給想看實作的人：GPU LBM、PLATEAU 處理、法規演算法化。
4. 給建築事務所的版本：少講技術、多講判斷（todo.md 第 9 章）。

## 第一個 demo 基地（候選，待使用者拍板）

| 候選 | 理由 | 顧慮 |
|---|---|---|
| 東京・神田／日本橋一帶街廓（千代田區、中央區） | PLATEAU LOD2 完整、商業地域容積高、道路斜線與日影規制同時作用，法規層有戲 | 周邊高樓多，風場網格要大 |
| 東京・世田谷區低層住居専用地域一處街廓 | 北側斜線、絶対高さ 10 m、日影規制全部出現，是最「在地」的規則集合 | 量體小，視覺衝擊弱 |
| 台北・大同區或萬華區都更街廓 | 都更題材、騎樓與高度比、冬至日照都用得上 | 建物圖只有樓層數，樓高要推估；都市計畫資料清理成本高 |

建議：日本先選 **世田谷低層住居案**（規則最齊、量體計算最能驗證），第二案再選神田／日本橋（視覺與風場）。台灣案留到階段 G。

## 「不做」清單

urban:SCAN 已有、本專案刻意不做的廣度項目：

- 交通流量、可達性、15 分鐘城市指標
- 噪音
- 房價、人口、商業活力推估
- 綠覆率、熱島、碳排估算
- 任何需要 ML 推估的資料層（樓高只用官方資料，推估的地方在 UI 標示）

這份清單的目的是守住「深度與在地性」的定位，不是永遠不做。

## 技術棧與部署

已定案，詳見 `CLAUDE.md`「技術棧」一節。要點：

- 純前端靜態站，無後端。Vite + TypeScript、three.js、WebGPU compute（WebGL2 fallback）、MapLibre GL + OpenFreeMap。
- 資料在建置前用 Python 腳本（`scripts/`，`uv` 管理）預處理成自訂二進位切片；超過 50 MB 的檔案放 release asset，建置時下載。
- 部署目標：GitHub Pages 或 Cloudflare Pages 任一靜態主機。demo 基地的資料包要能離線跑（PLATEAU 3D Tiles 直接串流的方案因此放棄，見 todo.md 開放問題）。
