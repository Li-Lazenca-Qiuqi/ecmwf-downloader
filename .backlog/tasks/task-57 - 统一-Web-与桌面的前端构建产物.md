---
id: TASK-57
title: 统一 Web 与桌面的前端构建产物
status: Done
assignee:
  - '@Codex'
created_date: '2026-12-04T06:44:00Z'
updated_date: '2026-12-04T06:56:00Z'
labels: []
dependencies: []
ordinal: 55000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
## 背景

Web 默认服务直接读取 Python 包中的静态资源，而 Windows 桌面打包曾从前端另行生成一套文件。源码相同却可能包含不同时间构建的界面，导致桌面测试版与默认 Web 入口显示不同的菜单栏。

## 需求

- 用既有的前端构建命令生成同一份生产静态资源，Web 正常入口与桌面打包都使用这一输出。
- 更新仓库内随 Python 包分发的生产前端，包含已完成的导航高度修复。
- 保留 Web、桌面现有启动入口及桌面应用更新能力。在隔离数据目录运行两端，核对实际返回的页面与静态文件。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 生产 Web 与 Windows 桌面包使用同一次前端构建产物，包含导航高度修复。
- [ ] #2 两端通过正常入口提供逐字节一致的 HTML、JS、CSS 和静态图片。
- [ ] #3 两端仍能启动并读取同一应用数据目录，桌面专用更新入口可用。
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. 保留 Vite 的现有静态资源输出目录，将桌面打包接到同一构建命令和目录。
2. 使用更新后的 Windows 构建入口生成试验产物，并刷新 Web 随包静态文件。
3. 启动 Web 和打包后的桌面入口，比较两者提供的页面、前端文件和数据库路径，核对发布文档。
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
## 构建与验证

- Windows 打包调用 frontend 的原有 npm run build，由 Vite 更新 src/ecmwf_downloader/web/static。FastAPI、Python wheel 和 PyInstaller 都消费这个目录。完整 Windows 打包通过，Web 资产已刷新并包含 TASK-56 导航修复。
- Windows 实测从正常 ecmwf web CLI 和打包的 Electron 启动，二者连接同一隔离 SQLite。逐项比较两端 HTTP 返回与磁盘中的 HTML、JS、CSS、PNG，4 个文件字节相同，四个页面路由也返回相同入口。独立构建并解包 Python wheel，确认包含相同 4 个静态文件。
- Playwright 实测两个入口分别切换四页，导航在同一端同宽下保持稳定，桌面更新按钮可用。首次跨渲染器对高度做整数严格比较时，1280px 下 Edge 为 67px、Electron 为 66px；复测得到相同 CSS 字号和正常行高设置，导航行盒分别为 38 和约 37.33px。390px 下两端整栏均为 106px。此差异来自渲染测量，未出现切页跳动。
- Astra 独立复核通过，并独立比对 Web 目录、桌面目录与免安装 ZIP 的 SHA-256。新测试版保留在 desktop/dist/shared-frontend-preview。
<!-- SECTION:NOTES:END -->
