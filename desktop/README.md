# Windows 桌面应用

在项目目录用 Windows x64 原生 PowerShell 7、Node.js 和 uv 构建。

```powershell
cd desktop
npm ci
npm run package
```

安装包、免安装 ZIP 和解压后的免安装应用目录位于 `desktop/dist/`。双击应用目录中的 **ECMWF Downloader.exe** 可以直接打开。也可使用安装向导为当前用户选定程序目录，再从开始菜单启动。选择父目录时，向导在其下创建 `ECMWF Downloader`。选中的目录已经叫 `ECMWF Downloader` 时，向导直接使用该目录。可以在 Windows「设置 → 应用 → 已安装的应用」中卸载安装版。

在桌面版的「设置 → 应用更新」可以检查正式版本、下载并重启更新。自动更新默认关闭，开启后下载在后台完成，下次启动确认发布仍然有效后应用。暂时断网时会保留已校验的包，可在设置中手动应用。免安装应用目录只存放随包提供的文件，工作区和配置、数据库应放在目录外。

发布正式版本时，把同版本的 `ECMWF-Downloader-Setup-<version>-x64.exe` 和 `ECMWF-Downloader-Portable-<version>-x64.zip` 附加到 GitHub Release。客户端会校验 GitHub 提供的 SHA-256 和文件大小。当前已使用的旧程序需要先替换为带有「应用更新」的构建。

项目内的桌面应用自动使用项目根目录，和从该目录启动的 CLI、Web 一样读取 `config/app.yaml`、所配置的凭据目录和 SQLite。应用放在其他位置时，首次启动选择工作区，之后会记住所选目录。可用 `ECMWF_WORKSPACE_DIR` 指定已经存在的工作区目录。

桌面版和 Web 同时运行时，数据库和配置文件共同保存，队列租约保证只有一个后台负责调度。当前调度者退出后，仍运行的后台会接管队列。在一个入口保存设置后，另一个已启动的进程重启时会读取最新配置。

从源码运行桌面窗口时，先在仓库根目录执行 `uv sync --locked --python 3.12 --extra ai`，再进入 `desktop` 执行 `npm ci` 和 `npm start`。需要验证前端源码改动时，可先在 `frontend` 执行 `npm ci` 和 `npm run build`。
