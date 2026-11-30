# LBM benchmarks

每次改動 LBM 核心都在這裡記一筆（CLAUDE.md）。MLUPS = 百萬格點更新／秒。

測試機：Intel Core Ultra 9 185H、NVIDIA RTX 4080 Laptop、Windows 11、Node 22.22。

| 日期 | 求解器 | 網格 | 條件 | MLUPS | 備註 |
|---|---|---|---|---|---|
| 2026-11-30 | D2Q9 CPU reference（TypeScript, BGK, Float32） | 160×60 | 圓柱繞流 Re 100, tau 0.53 | 4.9 | 初版，`equilibrium()` 每格每方向呼叫 |
| 2026-11-30 | D2Q9 CPU reference | 160×60 | 同上 | 13 | 展開平衡態、內部格點 streaming 快速路徑 |
| 2026-11-30 | D2Q9 WebGPU（`shaders/d2q9.wgsl`，collide / stream / boundary 三個 pass，SoA f32） | 1024×512 | 圓柱繞流, tau 0.52, 2000 步, 無讀回 | 225 | Intel Arc（xe-lpg）內顯；內建瀏覽器的 `powerPreference: high-performance` 沒切到 RTX 4080，待在獨立 Chrome 實測 |
| 2026-11-30 | D2Q9 WebGPU demo 頁 | 320×120 | 每批讀回 macro 欄位到 canvas | 280（前景）／68（背景分頁） | 小網格，受讀回與分頁節流限制；正式版要直接在 GPU 上畫 |
| 2026-11-30 | D3Q19 CPU reference（TypeScript，SoA，正則化 + LES） | 32×12×12 | 地面方塊 + 開放入出口，700 步 | 約 0.3 | 只當參考實作；內部格點 streaming 快速路徑後測試從 31 s 降到 10 s |
| 2026-11-30 | D3Q19 WebGPU（`shaders/d3q19.wgsl`，collide / stream / boundary 分開，SoA f32） | 256×64×256 | 正則化 + Smagorinsky，都市邊界，200 步，無讀回 | 106 | Intel Arc 內顯，瀏覽器面板隱藏中；RTX 4080 待測 |
| 2026-11-30 | D3Q19 WebGPU 西原基地 | 262×34×242（dx 2 m） | 北風，每 0.5 s 讀回 1.5 m 截面 | 91～93 | 同上 |

## 驗證紀錄

| 日期 | 案例 | 結果 |
|---|---|---|
| 2026-11-30 | Poiseuille（體力驅動、半步 bounce-back、H = 32、tau 0.8） | 相對 L2 誤差 < 1%，剖面對稱、無橫向速度 |
| 2026-11-30 | 圓柱繞流 Re 100（D = 10、阻塞比 1/6） | 渦街持續脫落，Strouhal 數落在 0.13–0.25 區間（阻塞與粗網格會偏高） |

## GPU vs CPU 比對（`?verify` 頁，2026-11-30，Intel Arc）

| 檢查 | 誤差 | 容許 |
|---|---|---|
| collide pass（BGK + Guo forcing，37×23 含圓柱） | 1.2e-7 | 1e-5 |
| collide 巨觀量（rho, ux, uy） | 2.4e-7 | 1e-5 |
| stream pass，週期 X/Y，圓柱 bounce-back | 0（逐位元相同） | 0 |
| stream pass，封閉盒 | 0 | 0 |
| boundary pass（平衡態入口／壓力出口） | 6.0e-8 | 1e-5 |
| 300 步完整模擬，圓柱 Re 100，160×60 | 1.8e-6 | 1e-4 |
| GPU Poiseuille vs 解析解（30720 步，相對 L2） | 8.3e-4 | 1e-2 |

差異全部是 f32（GPU）對 f64 中間運算（CPU，存成 f32）的捨入；streaming 是純搬資料所以完全一致。

## D3Q19 GPU vs CPU 比對（`?verify` 頁，2026-11-30，Intel Arc）

| 檢查 | 誤差 | 容許 |
|---|---|---|
| collide：BGK + Guo force（21×13×11 含方塊） | 1.8e-7 | 1e-6 |
| collide：正則化 + Smagorinsky，τ₀ = 0.50003 | 8.9e-8 | 1e-6 |
| stream：週期 | 0 | 0 |
| stream：無滑移 + 自由滑移 | 0 | 0 |
| stream：開放 x、地面、自由滑移頂與側面 | 0 | 0 |
| boundary：入流剖面／壓力出口 | 8.9e-8 | 1e-6 |
| 200 步完整模擬，都市邊界 + LES | 6.0e-7 | 2e-4 |
| 1.5 m 截面插值速度 | 8.4e-9 | 1e-6 |
| GPU 平面 Poiseuille vs 解析解（正則化 + Guo，9720 步，相對 L2） | 9.4e-4 | 1e-2 |

## 已知限制

- BGK + 半步 bounce-back 的 Poiseuille 有隨 tau 變化的數值滑移；要消掉得換 TRT（magic parameter 3/16）。3D 版若穩定性不夠再一起換。
- WebGPU 驗證跑在瀏覽器（Vitest 在 Node 沒有 WebGPU）。`?verify` 頁是人工／腳本觸發，還沒進 CI；之後可用 Playwright headless Chrome 加 `--enable-unsafe-webgpu` 自動化。
- Zou–He 速度入口在 tau ≈ 0.53 配零梯度出口會在尾流到達出口後發散（壓力波反射）。目前用平衡態速度入口＋平衡態壓力出口，穩定但邊界一階精度。
