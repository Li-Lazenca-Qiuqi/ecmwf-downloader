---
id: TASK-56
title: 修复切换页面时顶部导航高度跳动
status: Done
assignee:
  - '@Codex'
created_date: '2026-12-04T04:51:00Z'
updated_date: '2026-12-04T06:56:00Z'
labels: []
dependencies: []
references:
  - frontend/src/styles.css
type: bug
ordinal: 50000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
提交请求页面的局部样式覆盖了全局顶部导航，切换到其他页面时菜单栏高度、链接尺寸和图标发生变化。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 同一窗口尺寸下，切换请求队列、提交请求、账号和设置时，顶部导航高度及链接位置一致。
- [ ] #2 窄屏仍可换行，四个导航入口可正常使用，页面不出现由导航造成的横向溢出。
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
保留各页面共用的导航样式，去掉提交请求页面对全局导航的覆盖。用同一个浏览器窗口切换四个页面，核对宽屏、窄屏的导航高度和链接位置。
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
- 仅删除提交请求页覆盖共享顶部导航的 6 条规则，保留原有公共导航及窄屏换行规则。Astra 独立复核确认其余 CSS 与 HEAD 一致。
- 内置浏览器的受信 RPC 服务未配置，改用独立的 Windows Edge Playwright。测试连接隔离的本地 FastAPI（无调度器）和模拟目录，未访问用户数据库。
- 实测切换请求队列、提交请求、账号和设置。修复前 1280px 的高度为 67/50/67/67px，修复后 1280、851、850、390、320px 下四页分别统一为 67、67、110、106、106px，并核对各链接的坐标和尺寸一致、无页面级横向溢出。已查看 1280 和 390px 导航截图。
- TypeScript/Vite 生产构建通过。浏览器只记录了无关的 /favicon.ico 404；修复后四页均可切换，未遇到布局错误或框架错误遮罩。
<!-- SECTION:NOTES:END -->
