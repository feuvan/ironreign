# Iron Reign（铁血之治）

[![CI](https://github.com/feuvan/ironreign/actions/workflows/ci.yml/badge.svg)](https://github.com/feuvan/ironreign/actions/workflows/ci.yml)
[![Deploy Pages](https://github.com/feuvan/ironreign/actions/workflows/deploy-pages.yml/badge.svg)](https://github.com/feuvan/ironreign/actions/workflows/deploy-pages.yml)
[![Release](https://github.com/feuvan/ironreign/actions/workflows/release.yml/badge.svg)](https://github.com/feuvan/ironreign/actions/workflows/release.yml)

**在线试玩 / Live Demo**：https://blog.feuvan.net/ironreign/ · **更新日志**：[CHANGELOG.md](./CHANGELOG.md)

**《Iron Reign（铁血之治）》** 是一款以宋代水墨与矿物颜料画风为基调的 2D 开放世界 SLG × RPG 桌面单机游戏，受《太阁立志传5》《三国志10/13》《信长之野望》启发，基于 **Go + MyGo (`v1.0.0-beta.12`)** 原生桌面宿主与 **TypeScript + React + Vite + Canvas 2D + Web Audio** 前端构建，并采用零硬编码的 **IronScript** 数据驱动引擎。

An offline-first, 2D Song-dynasty ink-wash open-world SLG × RPG desktop game powered by **MyGo (`v1.0.0-beta.12`)**, **React + TypeScript + Vite**, and the schema-validated, zero-hardcode **IronScript** engine.

## 技术架构 / Architecture

- **原生宿主 / Native Host (`main.go`, `services.go`)**: 纯 Go (`CGO_ENABLED=0`) + `github.com/egoist/mygo v1.0.0-beta.12` (`WKWebView` via `purego`)，通过 `mygo.Bind` 提供原子存档 (`SaveService`)、内置包与外部 `mods/` 扫描 (`PackService`) 与运行环境服务 (`AppService`)。
- **前端桥接 / Platform Bridge (`src/platform/bridge.ts`)**: 自动识别 `isMyGo()`，在桌面端走 `src/mygo.ts` 原生 IPC，在浏览器与 Playwright 测试中回退至 `/packs/`、`/mods/` 与按 Pack 隔离的 `localStorage`。
- **纯确定性模拟层 / Pure Simulation (`src/sim/`)**: 零 React/DOM/Canvas/WebGL/Audio/MyGo 依赖，支持 Vitest 无头仿真与 120 个月压力测试。
- **数据剧本包 / Official Scenario Pack (`packs/dayin-core/`)**: 「大胤末年·九州割据」官方剧本包（5 大州域、34 座据点、132 名同构角色、「苍天既裂」与「乱世变局」双剧本），与外部 `mods/` 使用完全一致的 Schema 与 `IronScript` VM。

## 版本化与发版流程 / Versioning & Release

本项目使用语义化版本（SemVer），由 `scripts/version.mjs` 统一校验与同步 `package.json`、`package-lock.json`、`mygo.config.ts`、`main.go` 与 `CHANGELOG.md`：

```sh
# 校验各端版本号与 CHANGELOG.md 一致性
npm run version:check

# 升级版本并自动在 CHANGELOG.md 生成新版本模板
npm run release:patch    # 0.4.0 -> 0.4.1
npm run release:minor    # 0.4.0 -> 0.5.0
npm run release:major    # 0.4.0 -> 1.0.0

# 推送标签触发自动构建 Web + macOS arm64 (.app) 并发布 GitHub Release
git tag v0.4.0 && git push origin v0.4.0
```

## CI/CD 流水线

- **[CI (`.github/workflows/ci.yml`)](.github/workflows/ci.yml)**：`main` 推送及 PR 自动运行版本校验、TypeScript 类型检查、Vitest 模拟测试、Go 宿主 `go vet` / `go test` 与 Playwright 全流程 E2E 测试。
- **[Deploy Pages (`.github/workflows/deploy-pages.yml`)](.github/workflows/deploy-pages.yml)**：`main` 推送及标签触发门禁校验后自动构建并发布至 GitHub Pages。
- **[Release (`.github/workflows/release.yml`)](.github/workflows/release.yml)**：推送 `v*.*.*` 标签自动校对版本号、从 `CHANGELOG.md` 提取发版说明、构建 Web 静态包与 macOS arm64 原生 `IronReign.app` 压缩包并发布 GitHub Release。

## 常用命令 / Build & Test Commands

```sh
# 1. 初始化依赖与生成 MyGo TypeScript 绑定 (src/mygo.ts)
npm install
go tool mygo generate

# 2. 版本校验、类型检查、仿真测试与前端构建
npm run version:check
npm run typecheck                  # tsc --noEmit
npm test                           # vitest run
npm run build:web                  # tsc --noEmit && vite build -> dist/

# 3. Go 宿主静态检查与单元测试
CGO_ENABLED=0 go vet ./...
CGO_ENABLED=0 go test ./...

# 4. 浏览器 E2E 与桌面端打包
npx playwright test
go tool mygo build -skip-dmg       # 输出 build/darwin-arm64/IronReign.app
IRONREIGN_SMOKE_TEST=1 ./build/darwin-arm64/IronReign.app/Contents/MacOS/IronReign
```
