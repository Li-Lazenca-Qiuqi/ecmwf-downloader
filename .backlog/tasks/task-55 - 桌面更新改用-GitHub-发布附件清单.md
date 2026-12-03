---
id: TASK-55
title: 桌面更新改用 GitHub 发布附件清单
status: 待验收
assignee:
  - '@Codex'
created_date: '2026-12-03T17:13:00Z'
updated_date: '2026-12-03T17:21:00Z'
labels: []
dependencies: []
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
## 背景

桌面版检查更新使用 GitHub 匿名 REST API。共享代理出口耗尽每小时额度时，手动与自动检查均收到 HTTP 403。用户已确认改用固定名称的 GitHub 最新正式发布附件。

## 需求

- Windows 打包自动生成更新清单，包含稳定版本，以及安装版和免安装版各自的下载地址、文件大小和 SHA-256。
- 手动、自动检查通过固定名称的最新发布附件读取清单，继续沿用现有网络代理。只下载本项目对应版本和程序形态的包，保持大小和 SHA-256 校验。
- 保留没有可用发布、发布撤回及短暂断网时的现有更新状态处理。记录发布必须同时上传清单和两个 Windows x64 产物。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 手动和自动更新从固定的 GitHub 发布附件读取清单，不请求 GitHub REST API。
- [ ] #2 清单与构建的安装包、免安装 ZIP 的版本、地址、字节数和 SHA-256 对应。
- [ ] #3 更新器拒绝无效地址或校验数据，保留下载校验、断网和发布撤回处理。
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. 定义清单文件名和版本化的 GitHub 附件地址，由现有打包流程读取两个最终产物并生成清单。
2. 将更新器切换到 latest/download，校验地址、版本和校验值，保留代理、下载验证和更新状态流程。
3. 用 Node 定向测试检查无效地址、缺包、撤回、断网和清单生成，再构建本地 Windows 预览并比对产物摘要。
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
## 定向验证

- 5 项 Node 测试通过，覆盖清单生成、两种程序形态、地址和摘要校验、下载中断、离线保留、附件单独撤回及临时 503 下延后自动应用。
- 首次使用真实 Electron 45.5.0 探测时，session.fetch 能取得 404 或 200，但 Response.url 为空。改由专用更新会话过滤各跳 HTTPS 主机后，复测经代理识别现有 GitHub Latest 无清单的 404、成功跟随已发布附件到 CDN 的跳转，并拦截非发布主机。
- Windows 最终预览构建通过。清单中的安装包（145425804 字节）和免安装 ZIP（190104400 字节）均用独立 PowerShell SHA-256 和文件大小核对一致。打包后的 main.cjs 和 update-release.cjs 与已验证源码逐字节一致。
- Astra 独立复核确认，单个附件撤回时取消待更新，暂时无法访问时保留缓存并跳过自动应用。预览保留在 desktop/dist/update-manifest-preview，GitHub 正式渠道使用清单的端到端更新需随带有该附件的版本发布后核验。
<!-- SECTION:NOTES:END -->
