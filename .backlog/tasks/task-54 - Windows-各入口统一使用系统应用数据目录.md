---
id: TASK-54
title: Windows 各入口统一使用系统应用数据目录
status: 待验收
assignee:
  - '@Codex'
created_date: '2026-12-02T11:08:00Z'
updated_date: '2026-12-03T14:50:00Z'
labels: []
dependencies: []
documentation:
  - doc-1
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
## 目标

Windows 安装版、项目内开发版、CLI 和本地 Web 默认共用当前用户的应用数据目录。启动时自动找到配置与数据库，日常使用不再选择工作区。

## 数据位置

- 默认根目录为 %LOCALAPPDATA%\ECMWF Downloader。应用设置和凭据分别保存在 config/app.yaml、config/secrets.yaml，请求队列及历史保存在 data/ecmwf.sqlite3。
- 安装向导只选择程序放在哪里。已装程序、开发版和 Web 根据同一套默认规则找到数据。更换程序目录、重装和卸载时均保留应用数据。
- 已通过显式参数指定其他目录的开发或测试命令，按其指定的路径运行。

## 现有数据

- 将现在项目里的配置、凭据和现有 SQLite 作为迁移来源。上线前先确认目标目录中的现状，再通过同一流程导入并校验数据。
- 来源或目标存在多份有效数据时，先确认采用哪一份。保留原始文件供核对和回退。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 安装版、源码开发版、CLI 和 Web 默认读写同一系统目录，桌面启动无需选择工作区。
- [ ] #2 迁移后设置、凭据、队列和历史均可读取。原始数据可核对，重装、升级和卸载保留系统数据。
- [ ] #3 显式指定路径的开发和测试仍可隔离，已有目标数据时不会自动覆盖。
- [ ] #4 Electron 的偏好、缓存和更新下载默认放到同一个 Local 应用数据目录，常规启动不创建 Roaming 资料目录。旧副本核对一致后按授权清理。
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
统一 Windows 各入口的默认目录，并用显式迁移入口在目标为空时导入旧数据。以 SQLite 一致性备份保留 WAL 中的已提交事务。先隔离验证读写及启动，再核对本机迁移条件。
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
## 实施与验证

- Windows 安装版、开发版、CLI 和本地 Web 默认使用 %LOCALAPPDATA%\ECMWF Downloader。桌面启动直接使用该目录，安装目录仍可单独选择。显式工作区覆盖继续可用。
- 本机通过 migrate-data 从原仓库导入应用设置、凭据与 SQLite。数据库通过 quick_check，逻辑内容一致，含 6 条请求和 279 条事件，凭据文件逐字节一致。保留原始文件；现有 D 盘安装版的兼容路径已指向同一位置。
- 最终 Windows x64 安装包与免安装程序构建通过。隔离联测中，打包后端、旧安装版后端、CLI 和本地 Web 打开同一份 SQLite；打包后端修改设置后 CLI 可读取。模拟旧更新器交接真实启动最终打包桌面，主窗口完成加载并使用迁移后的 Local 数据库。重装、原位升级和卸载的数据保留沿用 TASK-53 的隔离实测，核对本次卸载清单仍只操作程序目录。
- 80 项 Python、3 项 Node.js 定向测试通过。迁移回归验证 WAL、目标已有数据、凭据错误、中途退出及重试；显式覆盖保持隔离。Astra 独立复核确认最后的并发反例已修复，未发现剩余代码阻塞；本会话验证最终构建和打包应用启动。

## 桌面资料归并

- Electron 的 userData、sessionData 和更新下载统一写入 Local 应用根目录的 desktop 子目录。新包只在旧版更新交接时读取旧回执目录，常规启动不创建 Roaming 目录。显式 profile 在助手重启时沿用其绝对路径。
- 本机旧库与 Local 库均通过完整性检查，6 条请求、279 条事件及其余持久记录一致。有效设置相同，凭据逐字节一致。按用户授权回收仓库内已验证的旧数据及锁文件，保留示例。
- D 盘旧测试登记切换到正式包使用的安装身份，核对程序清单并只保留一份有效 Windows 登记。原桌面资料已移到 Local，Preferences 校验值一致。清理旧工作区路径记录和旧 Roaming 目录，未留额外旧数据副本。
- 4 项 Python 和 3 项 Node.js 定向测试通过。CLI 与无工作线程 Web 实际读取 Local 数据库。最终打包版隔离验证了旧更新回执及干净启动，D 盘已装程序启动后同样使用 Local profile，未新建 Roaming。Astra 独立复核通过。
<!-- SECTION:NOTES:END -->
