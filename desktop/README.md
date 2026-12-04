# Windows 桌面应用

在项目目录用 Windows x64 原生 PowerShell 7、Node.js 和 uv 构建。

```powershell
cd desktop
npm ci
npm run package
```

`npm run package` 调用 `frontend` 的 `npm run build`，先更新 `src/ecmwf_downloader/web/static`，再将同一份静态文件打进桌面应用。`ecmwf web` 和 Python wheel 也使用这个目录。只构建 Web 时，可在 `frontend` 中直接运行同一个构建命令。

安装包、免安装 ZIP 和解压后的免安装应用目录位于 `desktop/dist/`。双击应用目录中的 **ECMWF Downloader.exe** 可以直接打开。也可使用安装向导为当前用户选定程序目录，再从开始菜单启动。选择父目录时，向导在其下创建 `ECMWF Downloader`。选中的目录已经叫 `ECMWF Downloader` 时，向导直接使用该目录。可以在 Windows「设置 → 应用 → 已安装的应用」中卸载安装版。

在桌面版的「设置 → 应用更新」可以检查正式版本、下载并重启更新。自动更新默认关闭，开启后下载在后台完成，下次启动确认发布仍然有效后应用。暂时断网时会保留已校验的包，可在设置中手动应用。免安装应用目录只存放随包提供的文件，工作区和配置、数据库应放在目录外。

发布正式版本时，把同一次构建生成的 `ECMWF-Downloader-Setup-<version>-x64.exe`、`ECMWF-Downloader-Portable-<version>-x64.zip` 和 `update-manifest.json` 一起附加到 GitHub Release。先上传三份文件，再将 Release 公开为最新正式版本。客户端从 `releases/latest/download/update-manifest.json` 获取版本和下载信息，按清单校验文件大小和 SHA-256。旧客户端升级到包含此功能的版本后，才会从发布附件检查更新。

Windows 桌面版、CLI 和 Web 默认使用当前用户的 `%LOCALAPPDATA%\ECMWF Downloader`。应用设置和凭据位于 `config`，请求 SQLite 位于 `data`，Electron 的界面偏好、缓存和更新下载位于 `desktop`。安装向导中的程序目录可以独立选择。可用 `ECMWF_WORKSPACE_DIR` 指定已存在的数据根目录，用于隔离测试。

首次使用新版前，先关闭旧桌面版、CLI 工作进程和 Web 服务。如果旧数据保存在项目里，从该项目目录运行 `ecmwf migrate-data --from .`，之后再启动新版。命令通过 SQLite 备份导入已提交的记录，源文件可以用于核对和回退。已有的目标设置、凭据或数据库需要先核对，迁移不会覆盖它们。

桌面版和 Web 同时运行时，数据库和配置文件共同保存，队列租约保证只有一个后台负责调度。当前调度者退出后，仍运行的后台会接管队列。在一个入口保存设置后，另一个已启动的进程重启时会读取最新配置。

从源码运行桌面窗口时，先在仓库根目录执行 `uv sync --locked --python 3.12 --extra ai`，再进入 `desktop` 执行 `npm ci` 和 `npm start`。需要验证前端源码改动时，可先在 `frontend` 执行 `npm ci` 和 `npm run build`。
