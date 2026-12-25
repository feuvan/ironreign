# Iron Reign（鐵血之治 / 铁血之治）

[![CI](https://github.com/feuvan/ironreign/actions/workflows/ci.yml/badge.svg)](https://github.com/feuvan/ironreign/actions/workflows/ci.yml)
[![Deploy Pages](https://github.com/feuvan/ironreign/actions/workflows/deploy-pages.yml/badge.svg)](https://github.com/feuvan/ironreign/actions/workflows/deploy-pages.yml)
[![Release](https://github.com/feuvan/ironreign/actions/workflows/release.yml/badge.svg)](https://github.com/feuvan/ironreign/actions/workflows/release.yml)

**在线试玩 / Live Demo**：https://feuvan.github.io/ironreign · **更新日志**：[CHANGELOG.md](./CHANGELOG.md) · **桌面版下载**：[GitHub Releases](https://github.com/feuvan/ironreign/releases)

**《Iron Reign（铁血之治）》** 是一款以宋代水墨与矿物颜料画风为基调的 2D 开放世界 SLG × RPG 桌面/网页单机游戏，受《太阁立志传5》《三国志10/13》《信长之野望》启发，基于纯 Go **MyGo (`v1.0.0-beta.12`)** 原生桌面宿主与 **TypeScript + React 19 + Vite + Canvas 2D + Web Audio** 前端构建，采用零硬编码的 **IronScript** 剧本解释器引擎，并内置 **简体中文 / 繁體中文 / 日本語 / English** 四语国际化支持。

An offline-first, 2D Song-dynasty ink-wash open-world SLG × RPG powered by pure-Go **MyGo (`v1.0.0-beta.12`)**, **React 19 + TypeScript + Vite**, the schema-validated zero-hardcode **IronScript** engine, and full 4-locale **i18next** localization (`zh-CN`, `zh-TW`, `ja`, `en`).

## 核心特性 / Key Features

- **四轨交错生涯**：庙堂官军、武林门派、天下商帮、绿林暗影四条可兼职跨越的成长路线，含月朔评定、跨省套利行商、地方内政、三合舌战、恩怨图谱、败战奇遇与薪火衣钵传承。
- **双层水墨交锋**：《三国志9》式横版水墨一骑讨（对称四方针克制、气势拉锯与战前气机预判、门派绝学与内功心法、护卫与潜行夜袭）与 14×10 攻城野战沙盘（六类地域战场模板、兵种克制与多兵种募兵、控制区 ZoC、顺风火攻、冲车云梯、林中伏兵、阵前单挑切入与交互式守城战）。
- **零硬编码剧本引擎 (`IronScript`)**：官方架空剧本包 `packs/dayin-core/`（「大胤末年·九州割据」：5 大州域、34 座据点、132 名同构角色、「苍天既裂」与「乱世变局」双剧本），支持外部 `mods/` 导入与自建豪杰工坊。
- **完整四语国际化 (`i18next`)**：支持 **简体中文 / 繁體中文 / 日本語 / English** 自动浏览器检测与持久化切换，采用无版权争议的 SIL OFL 1.1 开源宋刻/明朝/衬线字族（`Noto Serif SC/TC/JP`、`Cinzel`、`Noto Serif`），并由 CI 自动化架构测试严格禁止代码内硬编码文案。

## 技术架构 / Architecture

- **原生宿主 (`main.go`, `services.go`)**: 纯 Go (`CGO_ENABLED=0`) + `github.com/egoist/mygo v1.0.0-beta.12` (`WKWebView` via `purego`)，通过 `mygo.Bind` 提供原子存档 (`SaveService`)、内置包与外部 `mods/` 扫描 (`PackService`) 与运行环境服务 (`AppService`)。
- **前端桥接 (`src/platform/bridge.ts`)**: 自动识别 `isMyGo()`，桌面端走 `src/mygo.ts` 原生 IPC，浏览器端回退至静态 `/packs/`、`/mods/` 与 `localStorage`。
- **纯确定性模拟层 (`src/sim/`)**: 零 React/DOM/Canvas/WebGL/Audio/MyGo 依赖，支持 Vitest 无头仿真与 120 个月长程压力测试。
- **国际化框架 (`src/i18n/`)**: 纯净核心 `src/i18n/core.ts` 供 `src/sim/` 与 Canvas 2D 层直接调用，`src/i18n/index.ts` 提供 React 响应式绑定、自动检测与持久化；6 大命名空间词典与零硬编码守卫测试（`tests/sim/i18n_no_hardcode.test.ts`）确保四语 100% 键位对齐。

## 版本化与发版流程 / Versioning & Release

本项目遵循语义化版本（SemVer），由 `scripts/version.mjs` 统一校验与同步 `package.json`、`package-lock.json`、`mygo.config.ts`、`main.go` 与 `CHANGELOG.md`：

```sh
# 校验各端版本号与 CHANGELOG.md 一致性
npm run version:check

# 升级版本并自动在 CHANGELOG.md 生成新版本模板
npm run release:patch    # x.y.z -> x.y.(z+1)
npm run release:minor    # x.y.z -> x.(y+1).0
npm run release:major    # x.y.z -> (x+1).0.0

# 推送标签触发自动构建 Web + macOS arm64 (.app) 并发布 GitHub Release
git tag -a v0.6.0 -m "Iron Reign v0.6.0" && git push origin v0.6.0
```

## CI/CD 流水线

- **[CI (`.github/workflows/ci.yml`)](.github/workflows/ci.yml)**：`main` 推送及 PR 自动运行版本校验、TypeScript 类型检查、Vitest（含零硬编码与四语一致性守卫）、无头数值平衡报告与 22 项门禁（`npm run balance:report` 并归档 4 张离线 SVG 曲线构件）、Go 宿主 `go vet` / `go test` 与 Playwright 全流程及四语 UI 布局 E2E 测试。
- **[Deploy Pages (`.github/workflows/deploy-pages.yml`)](.github/workflows/deploy-pages.yml)**：`main` 推送通过质量门禁后自动构建并部署在线试玩版。
- **[Release (`.github/workflows/release.yml`)](.github/workflows/release.yml)**：推送 `v*.*.*` 标签自动校对版本号、运行 `npm run balance:check` 数值硬门禁、提取 `CHANGELOG.md` 说明、构建 Web 静态包与 macOS arm64 原生 `IronReign.app` 并发布 GitHub Release。

## 常用命令 / Build & Test Commands

```sh
# 1. 初始化依赖与生成 MyGo TypeScript 绑定 (src/mygo.ts)
npm install
go tool mygo generate

# 2. 版本校验、类型检查、仿真与零硬编码测试、数值平衡门禁与报告、前端构建
npm run version:check
npm run typecheck                  # tsc --noEmit
npm test                           # vitest run
npm run balance:check              # 22 项无头数值平衡门禁 (<2s)
npm run balance:report             # 生成 4 张离线 SVG 曲线与诊断报告 -> test-results/balance/
npm run build:web                  # tsc --noEmit && vite build -> dist/

# 3. Go 宿主静态检查与单元测试
CGO_ENABLED=0 go vet ./...
CGO_ENABLED=0 go test ./...

# 4. 浏览器 E2E（含四语自动检测与布局审计）与桌面端打包
npx playwright test
go tool mygo build -skip-dmg       # 输出 build/darwin-arm64/IronReign.app
IRONREIGN_SMOKE_TEST=1 ./build/darwin-arm64/IronReign.app/Contents/MacOS/IronReign
```
