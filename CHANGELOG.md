# Changelog

本项目的版本变更记录。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [1.1.0] - 2026-12-25

### 新增

- 抽离核心模块 `lib/subset.js`，新增全宿主通用 stdio MCP 服务（`bin/mcp-server.mjs` + `server.json` + `llms.txt`），支持 NDJSON 与 `Content-Length` 双帧格式：`font_coverage` 零依赖直读 `cmap`，`font_subset` 按需加载 `subset-font`。
- 仓库更名为 `font-subset`（npm 包名 `dsh-font-subset` 保持兼容，旧 GitHub 地址自动 301 跳转）。

## [1.0.1] - 2026-12-13

### 修复

- `formats: ['ttf']` 现在可用：把对外格式名 `ttf` 映射为底层 `fontverter` 认的 `truetype`，真正写出 `.ttf` 文件；此前格式名被直接透传，报 `Unsupported target format: ttf`，最终落成「所有格式都失败」。写出的文件名与报告里仍是用户传入的 `ttf`。
- `formats` 传非数组时返回可读的 `ERROR:` 报告，不再抛 `TypeError: .map is not a function`；`formats: []` 明确提示「没有指定格式」，不再报成「所有格式都失败」。
