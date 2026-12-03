const { app, BrowserWindow, dialog, ipcMain, session, shell } = require('electron')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const { mkdirSync, statSync } = require('node:fs')
const { mkdir, readFile } = require('node:fs/promises')
const path = require('node:path')
const readline = require('node:readline')
const { setTimeout: delay } = require('node:timers/promises')
const { createUpdater, startupUpdate, updateCache } = require('./updater.cjs')
const { trustedAssetUrl } = require('./update-release.cjs')

const STARTUP_TIMEOUT_MS = 30_000

let window
let backend
let backendClosed
let stopping = false
let updater

const localAppData = process.env.LOCALAPPDATA || path.join(app.getPath('home'), 'AppData', 'Local')
const defaultWorkspace = path.resolve(localAppData, 'ECMWF Downloader')
const profileOverride = process.env.ECMWF_DESKTOP_USER_DATA
const profile = profileOverride ? path.resolve(profileOverride) : path.join(defaultWorkspace, 'desktop')
// 更新助手从不同的目录重新启动应用，沿用本次解析出的绝对路径。
if (profileOverride) process.env.ECMWF_DESKTOP_USER_DATA = profile
mkdirSync(profile, { recursive: true })
app.setPath('userData', profile)
app.setPath('sessionData', profile)

async function getWorkspace(configured) {
  if (configured) {
    const directory = path.resolve(configured)
    if (!statSync(directory, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error('ECMWF_WORKSPACE_DIR 指定的工作区不存在。')
    }
    return directory
  }

  await mkdir(defaultWorkspace, { recursive: true })
  return defaultWorkspace
}

async function verifyLegacyUpdateData(previous, workspace) {
  if (!path.relative(previous, workspace) || !statSync(path.join(previous, 'config', 'app.yaml'), { throwIfNoEntry: false })) return
  const config = path.join(workspace, 'config')
  const record = await readFile(path.join(config, 'migration.json'), 'utf8').then(JSON.parse).catch(() => null)
  if (typeof record?.source !== 'string' || path.relative(previous, record.source) ||
      !statSync(path.join(config, 'app.yaml'), { throwIfNoEntry: false })) {
    throw new Error('请先将旧工作区导入应用数据目录，再更新桌面版。')
  }
}

function startBackend(workspace, explicitWorkspace) {
  const executable = app.isPackaged
    ? path.join(process.resourcesPath, 'backend', 'ecmwf-backend.exe')
    : path.resolve(__dirname, '..', '.venv', 'Scripts', 'python.exe')
  const args = app.isPackaged ? [] : [path.join(__dirname, 'backend.py')]
  const launchDirectory = app.isPackaged ? path.dirname(process.execPath) : path.resolve(__dirname, '..')
  const env = { ...process.env }
  if (explicitWorkspace) env.ECMWF_WORKSPACE_DIR = workspace
  else delete env.ECMWF_WORKSPACE_DIR

  return spawn(executable, args, {
    cwd: explicitWorkspace ? workspace : launchDirectory,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })
}

async function waitForOrigin(child, closed) {
  const timeout = AbortSignal.timeout(STARTUP_TIMEOUT_MS)
  const lines = readline.createInterface({ input: child.stdout })
  try {
    const [line] = await Promise.race([
      once(lines, 'line', { signal: timeout }),
      closed.then(() => { throw new Error('本地服务在启动时退出。') }),
    ])
    if (line.startsWith('ECMWF_BACKEND_ERROR ')) throw new Error(line.slice('ECMWF_BACKEND_ERROR '.length))
    const port = Number(/^ECMWF_BACKEND_PORT (\d+)$/.exec(line)?.[1])
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('本地服务未返回有效端口。')
    }
    const origin = `http://127.0.0.1:${port}`
    while (!timeout.aborted && child.exitCode === null && child.signalCode === null && !stopping) {
      const health = await fetch(`${origin}/api/v1/health`, {
        signal: AbortSignal.any([timeout, AbortSignal.timeout(1000)]),
        redirect: 'error',
      }).then(response => response.ok ? response.json() : null).catch(() => null)
      if (health?.status === 'ok') return origin
      await delay(150)
    }
    throw new Error('本地服务未能通过启动检查。')
  } finally {
    lines.close()
    child.stdout.resume()
  }
}

async function openWindow() {
  const configured = process.env.ECMWF_WORKSPACE_DIR
  const previousWorkspace = await getWorkspace(configured)
  if (stopping) return

  const updatesAvailable = app.isPackaged && process.platform === 'win32' && process.arch === 'x64'
  let update = {}
  if (updatesAvailable) {
    const version = app.getVersion()
    update = await startupUpdate(updateCache(profile, process.execPath, previousWorkspace), version)
    // 从旧版升级时，旧更新器仍在原位置等待启动回执。
    if (!update.busy && !update.ready && !profileOverride && process.env.ECMWF_DESKTOP_UPDATE_ATTEMPT) {
      const legacyProfile = path.join(app.getPath('appData'), app.getName())
      update = await startupUpdate(updateCache(legacyProfile, process.execPath, previousWorkspace), version)
    }
  }
  if (update.busy) {
    app.quit()
    return
  }
  const explicitWorkspace = update.ready ? update.workspaceOverride : configured ? previousWorkspace : undefined
  const workspace = update.ready ? await getWorkspace(explicitWorkspace) : previousWorkspace
  if (update.ready && !explicitWorkspace) await verifyLegacyUpdateData(previousWorkspace, workspace)
  backend = startBackend(workspace, explicitWorkspace)
  backendClosed = new Promise(resolve => backend.once('close', resolve))
  backend.on('error', () => {})
  backend.stdin.on('error', () => {})
  backend.stderr.resume()
  await update.recordBackend?.(backend.pid)

  const origin = await waitForOrigin(backend, backendClosed)
  if (stopping) return
  await session.defaultSession.setProxy({ mode: 'direct' })
  if (stopping) return

  if (updatesAvailable) {
    const updateSession = session.fromPartition('ecmwf-updates')
    // Electron 的 fetch 响应可能没有最终 URL。在专用会话中逐次检查请求及重定向地址。
    updateSession.webRequest.onBeforeRequest(({ url }, callback) => callback({ cancel: !trustedAssetUrl(url) }))
    updater = createUpdater({
      version: app.getVersion(), workspace, executable: process.execPath, resources: process.resourcesPath,
      workspaceOverride: explicitWorkspace, cache: updateCache(profile, process.execPath, workspace),
      origin, session: updateSession,
      backendPid: backend.pid, quit: () => app.quit(),
      onChange: value => {
        if (window && !window.isDestroyed()) window.webContents.send('update:changed', value)
      },
    })
    if (await updater.initialize() || stopping) return
    const commands = {
      state: updater.snapshot,
      check: () => updater.check(),
      download: () => updater.download(),
      apply: updater.apply,
      automatic: updater.setAutomatic,
      notes: () => {
        const url = updater.notes()
        if (url) return shell.openExternal(url)
      },
    }
    for (const [command, handler] of Object.entries(commands)) {
      ipcMain.handle(`update:${command}`, (event, value) => {
        if (event.sender !== window?.webContents || event.senderFrame !== event.sender.mainFrame ||
            new URL(event.senderFrame.url).origin !== origin) throw new Error('更新命令只能从本地桌面窗口使用。')
        return handler(value)
      })
    }
  }

  window = new BrowserWindow({
    width: 1280,
    height: 850,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      ...(updater ? { preload: path.join(__dirname, 'update-preload.cjs') } : {}),
    },
  })
  const restrictNavigation = event => {
    if (new URL(event.url).origin !== origin) event.preventDefault()
  }
  window.webContents.on('will-frame-navigate', restrictNavigation)
  window.webContents.on('will-redirect', restrictNavigation)
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  await window.loadURL(origin)
  if (update.ready) {
    const deadline = Date.now() + 10_000
    while (!stopping && !window.isDestroyed()) {
      const mounted = await window.webContents.executeJavaScript(
        "Boolean(document.querySelector('#root .app-header nav a'))",
      )
      if (mounted) {
        await update.ready()
        break
      }
      if (Date.now() >= deadline) throw new Error('新版管理台未能完成加载。')
      await delay(100)
    }
  }
  if (stopping || window.isDestroyed()) return
  window.show()
  updater?.start()

  backendClosed.then(() => {
    if (stopping) return
    dialog.showErrorBox('ECMWF Downloader', '本地服务已停止。请重新打开应用。')
    app.quit()
  })
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!window || window.isDestroyed()) return
    if (window.isMinimized()) window.restore()
    window.focus()
  })
  app.on('window-all-closed', () => app.quit())
  app.on('before-quit', event => {
    if (!backend) {
      stopping = true
      return
    }
    event.preventDefault()
    if (stopping) return
    stopping = true
    updater?.stop()
    if (window && !window.isDestroyed()) window.destroy()
    backend.stdin.end()
    backendClosed.then(() => {
      backend = undefined
      app.quit()
    })
  })
  app.whenReady().then(openWindow).catch(error => {
    if (stopping) return
    const detail = error.name === 'AbortError' ? '等待本地服务启动超时。' : error.message
    if (!process.env.ECMWF_DESKTOP_UPDATE_ATTEMPT) {
      dialog.showErrorBox('ECMWF Downloader', `${detail}\n请检查应用数据目录并重新打开应用。`)
    }
    app.quit()
  })
}
