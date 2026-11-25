---
id: DRAFT-8
title: Windows Electron 桌面应用与安装包
status: Draft
assignee: []
created_date: '2026-11-22T08:41:00Z'
updated_date: '2026-11-25T14:21:00Z'
labels: []
dependencies: []
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
## 目标
在 Windows 上提供可安装的 ECMWF Downloader 桌面应用。双击快捷方式后，在独立窗口使用现有的请求队列、提交请求、账号和设置页面。

## 首版范围
- Windows x64 提供单个 .exe 安装包，按当前用户安装。Electron 内嵌现有 React 管理台，随包分发 Python/FastAPI 后端和页面静态资源。用户使用时无需另装 Python、Node.js 或 WSL。
- 在 Windows 本机的独立 Git 检出目录构建和测试。沿用现有仓库，Linux/WSL 继续提供现有 CLI、Web 和 SSH 端口转发用法。
- 启动后端后等待健康检查通过，再展示管理台。后端仅绑定回环地址。重复启动聚焦已有窗口，退出时正常停止本应用启动的后端。启动失败时给出可理解的错误信息。应用窗口仅加载自己的本地管理台。
- Windows 版的配置、凭据与 SQLite 放在当前用户独立的应用数据目录。打包只带程序和静态资源，不包含任何账号、API Key、数据库或用户文件。首次验收使用独立数据，现有 Windows 工作区的配置、凭据和 SQLite 数据库保留原处。

## 验收条件
1. 在没有 Python、Node.js 或 WSL 的 Windows x64 环境安装并启动，管理台四个入口正常显示，基础导航和本地 API 正常工作。
2. 用隔离数据保存设置，并通过 NCAR 流程生成、查看和复制一条结果链接。退出重开后设置和队列仍在，安装包中没有测试数据或凭据。
3. 重复启动只保留一个应用窗口。退出后其后端进程和监听端口释放。系统上已有 Web 实例时，桌面应用也能打开自己的后端。
4. 从源码启动的 CLI 和本地 Web 继续工作，Linux 服务器仍可用 SSH 端口转发访问。
<!-- SECTION:DESCRIPTION:END -->
