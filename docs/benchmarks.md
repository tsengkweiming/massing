# LBM benchmarks

每次改動 LBM 核心都在這裡記一筆（CLAUDE.md）。MLUPS = 百萬格點更新／秒。

測試機：Intel Core Ultra 9 185H、NVIDIA RTX 4080 Laptop、Windows 11、Node 22.22。

| 日期 | 求解器 | 網格 | 條件 | MLUPS | 備註 |
|---|---|---|---|---|---|
| 2026-11-30 | D2Q9 CPU reference（TypeScript, BGK, Float32） | 160×60 | 圓柱繞流 Re 100, tau 0.53 | 4.9 | 初版，`equilibrium()` 每格每方向呼叫 |
| 2026-11-30 | D2Q9 CPU reference | 160×60 | 同上 | 13 | 展開平衡態、內部格點 streaming 快速路徑 |

## 驗證紀錄

| 日期 | 案例 | 結果 |
|---|---|---|
| 2026-11-30 | Poiseuille（體力驅動、半步 bounce-back、H = 32、tau 0.8） | 相對 L2 誤差 < 1%，剖面對稱、無橫向速度 |
| 2026-11-30 | 圓柱繞流 Re 100（D = 10、阻塞比 1/6） | 渦街持續脫落，Strouhal 數落在 0.13–0.25 區間（阻塞與粗網格會偏高） |

## 已知限制

- BGK + 半步 bounce-back 的 Poiseuille 有隨 tau 變化的數值滑移；要消掉得換 TRT（magic parameter 3/16）。3D 版若穩定性不夠再一起換。
- Zou–He 速度入口在 tau ≈ 0.53 配零梯度出口會在尾流到達出口後發散（壓力波反射）。目前用平衡態速度入口＋平衡態壓力出口，穩定但邊界一階精度。
