---
id: TASK-51
title: Windows Electron 桌面应用与安装包
status: 待验收
assignee:
  - '@Codex'
created_date: '2026-11-22T08:41:00Z'
updated_date: '2026-12-02T08:12:00Z'
labels: []
dependencies: []
documentation:
  - doc-1
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
## 目标
在 Windows 上双击打开现有管理台。桌面版与从同一项目目录运行的 CLI、Web 共用配置、凭据和 SQLite 队列。

## 首版范围
- 直接在当前项目目录实现、构建和测试。Windows x64 提供安装包及可直接运行的应用目录，自带 Electron、Python/FastAPI 后端和页面静态资源。继续支持源码 CLI、Web 和 Linux/WSL 的 SSH 端口转发。
- 启动后端并通过回环健康检查后打开管理台。重复启动聚焦已有窗口，退出时关闭桌面版启动的后台。启动失败显示具体提示。窗口仅加载自身的回环管理台。
- 桌面版从项目目录启动时使用同一工作区的 config/app.yaml、配置所指定的凭据目录及 SQLite。安装在其他位置时可选定同一工作区。共用数据库时复用现有单调度器租约。打包时只纳入程序、依赖和静态资源。
- 测试使用独立临时工作区。任何原有桌面数据留在原处。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 在干净 Windows x64 环境使用安装包或应用目录打开管理台，系统无需预装 Python、Node.js 或 WSL。四个页面可用。
- [ ] #2 桌面版、CLI 和 Web 使用当前项目的同一份配置、凭据和队列。更换启动入口或重开后能读到已保存数据。安装包不带用户文件。
- [ ] #3 重复启动聚焦已有窗口。桌面版和已有 Web 实例可同时运行，共同队列由同一租约持有者处理，关闭桌面版不会停止其他 Web 实例。
- [ ] #4 保留源码 CLI/Web、Linux SSH 转发及真实 NCAR 结果链接流程。
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. 把已验证的桌面和调度恢复源码纳入当前 Git 工作区，并保留已有用户修改。
2. 桌面应用在项目内运行时发现项目根。项目外运行时记住所选的 CLI/Web 工作区。由同一套后端按相同规则读取配置、凭据和数据库。
3. 在当前项目重建安装包和可运行应用目录。核对包内资源不包含工作区数据。
4. 用临时工作区同时启动 CLI Web 和桌面程序，核对两者读取同一队列、账号与设置文件，验证单一调度者、关窗和重开。只读核对当前项目数据路径，验证产物后请 Astra 复核。
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
实施位于独立 Windows Git 工作树 E:\windows_projects\ecmwf-downloader-desktop，分支 codex/windows-desktop。Electron 45.5.0 复用现有 React 管理台。PyInstaller 6.22.3 封装 FastAPI 和 Python 运行时，Electron Builder 26.18.0 生成 Windows x64 当前用户 NSIS 安装包。后台绑定系统分配的 127.0.0.1 端口，窗口在健康检查通过后加载。当前用户应用数据由程序首次启动创建，退出通过控制管道关闭后台并等待原调度器保存状态。

已构建 desktop/dist/ECMWF-Downloader-Setup-1.0.0-x64.exe，145379444 字节，SHA-256 为 8F732ABEBA38C971E194A92516B3BD47B7B16EDFA3816D261ACC76F90EB9678F。本地构建，安装包未签名。核对打包入口与源码一致，包内无 app.yaml、secrets.yaml 或数据库。

验证 1：关闭网络和宿主剪贴板共享的 Windows x64 Sandbox 中，系统 PATH 无 Python 和 Node.js，WSL 功能未启用。安装包静默安装成功。已安装程序使用自身默认应用数据目录，健康检查和四个页面路由均成功，正常关闭窗口后端口释放。首次探针把被验收窗口也按隐藏方式启动，无法确认正常关窗。改用默认窗口启动并分别检查窗口句柄、关闭请求与退出后通过。

验证 2：源码 Electron 和打包应用在临时应用数据目录中通过四入口导航、设置保存及重开。打包应用实际读取 NCAR AWS 目录并对一个网格文件做 HEAD，队列生成一条结果链接。行内复制向隔离的剪贴板替身交付同一 URL，重开后设置、任务和结果状态继续存在。未下载科学数据，也未覆盖宿主剪贴板。

验证 3：重复启动保留一个 Electron 窗口和同一后端。程序与独立的本地监听服务同时可用。测试关闭并重开后，原端口均被释放。外部页面导航和弹窗被阻止，窗口无 Node require。

验证 4：Windows 源码 CLI 版本检查和 7 项定向回归通过。WSL 使用隔离配置和默认源码 CLI 启动 Web，并经临时本机 OpenSSH -L 隧道访问健康检查和首页。未访问用户实际部署的远程服务器。

原 Windows 工作区未用于桌面运行数据。0.5.0 的历史草稿已清理，原有任务和验收文档保留。审查前验收项保持未勾选。

Astra 独立复核复现异常退出遗留租约的 P2。桌面后端等待旧租约时继续提供管理台 API，租约到期后自动接管。原 CLI 和 Web 默认启动行为保持。Windows 8 项、WSL 6 项定向回归通过。源码 Electron 和重建的打包应用分别在 SQLite 预置仍有效的旧租约，均一次打开窗口，等租约到期后同一进程接管并正常退出。Astra 复核修复，通过等待中提前关闭及接管后关闭两种情况。

最终安装包已经重建，文件大小 145380951 字节，SHA-256 为 BC2859FB2410E51D57DBBC5127F2E3739E70CCCF79BB7215A9A986ED06D6F735。该值对应当前文件，替代上面的首次构建值。最终安装包在新的离线 Windows Sandbox 中完成安装、启动、四个页面 HTTP 验证和关窗。打包应用重测真实 NCAR 目录与 HEAD、链接复制替身、设置与队列重开保留。另通过真实 Windows 源码 Web 与打包客户端并行，重复启动恢复最小化窗口，关闭客户端后源码 Web 继续响应。

Windows 原生剪贴板的实际粘贴和用户远程 Linux 部署留作人工验收。本机 OpenSSH 隧道及隔离剪贴板替身已有证据。验收项由用户勾选。

用户明确调整首版范围。桌面客户端在当前项目目录实现，并与 CLI/Web 共用项目配置、凭据和 SQLite。此前独立工作树及独立运行数据的验收说明只对应旧构建。

当前实现及构建均位于 E:\windows_projects\ecmwf-downloader。项目内双击 desktop/dist/win-unpacked/ECMWF Downloader.exe 自动定位项目根。在其他位置启动时选定共享工作区，后台读取工作区的现有 app.yaml、凭据目录及 SQLite。没有为桌面端另建后台数据目录。安装包与免安装目录均未打包配置、凭据或数据库。

实际项目以只读方式核对 config/app.yaml、config/secrets.yaml 和 data/ecmwf.sqlite3 的内容指纹。变更前后均一致，原有 6 条请求仍在。测试全部使用共同的临时工作区。

实际的 Windows ecmwf web 与打包 Electron 同时运行时从自动定位的项目目录打开同一 SQLite。桌面设置保存后 CLI 读到相同值。Web 新增的虚构账号立即出现在桌面端，密钥未出现在账号列表。从桌面发起真实 NCAR 请求，由 Web 的调度器执行，桌面、Web、CLI 均读到同一条已完成记录及链接。重开后设置和队列保留，关闭桌面窗不停止 Web。另实测桌面版先持有租约、CLI Web 后启动，桌面退出后 Web 自动接管。Windows 8 项定向测试通过。

干净的 Windows Sandbox 完成新版安装，按预先保存的工作区路径启动，验证四个页面路由、正常关闭和后台释放端口。窗口首次选择目录的原生交互未由自动化点击。新版安装包 SHA-256 为 8A022BFA14C4A7DA6B6FAF29C8843C33349402E403A9D9FAC94663DF5B0D3CBB，145381063 字节。此前独立数据和构建记录仅对应被取代的旧版。

Astra 独立复核通过。免安装产物与当前代码一致，从其他当前目录启动也能定位到本项目根。复核验证单调度器及接管、--no-worker 保持禁用、以及设置从共用文件读取的时机。项目外首次选择工作区的原生对话框留待人工验收。
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Windows 桌面版在当前项目构建，与 CLI、Web 共用配置、凭据、SQLite 和调度租约。Windows Sandbox 的安装和关窗、免安装版的工作区定位、实际双进程共同队列和设置保存均已验证。原项目 6 条请求及配置、凭据内容核对一致。
<!-- SECTION:FINAL_SUMMARY:END -->
