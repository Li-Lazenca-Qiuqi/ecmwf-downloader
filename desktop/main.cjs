const { app, BrowserWindow, dialog, ipcMain, session, shell } = require('electron')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const { statSync } = require('node:fs')
const { mkdir, readFile, writeFile } = require('node:fs/promises')
const path = require('node:path')
const readline = require('node:readline')
const { setTimeout: delay } = require('node:timers/promises')
const { createUpdater, startupUpdate, updateCache } = require('./updater.cjs')

const STARTUP_TIMEOUT_MS = 30_000

let window
let backend
let backendClosed
let stopping = false
let updater

const profile = process.env.ECMWF_DESKTOP_USER_DATA
if (profile) app.setPath('userData', path.resolve(profile))

function findProjectWorkspace(start) {
  for (let directory = start; ; directory = path.dirname(directory)) {
    const entry = path.join(directory, 'desktop', 'backend.py')
    if (statSync(entry, { throwIfNoEntry: false })?.isFile()) return directory
    if (path.dirname(directory) === directory) return undefined
  }
}

async function getWorkspace() {
  const configured = process.env.ECMWF_WORKSPACE_DIR
  if (configured) {
    const directory = path.resolve(configured)
    if (!statSync(directory, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error('ECMWF_WORKSPACE_DIR 指定的工作区不存在。')
    }
    return directory
  }

  const executableDirectory = app.isPackaged ? path.dirname(process.execPath) : __dirname
  const project = findProjectWorkspace(executableDirectory)
  if (project) return project

  const preference = path.join(app.getPath('userData'), 'workspace-path.txt')
  const saved = await readFile(preference, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return ''
    throw error
  })
  const previous = saved.trim()
  if (path.isAbsolute(previous) && statSync(previous, { throwIfNoEntry: false })?.isDirectory()) {
    return previous
  }

  const selection = await dialog.showOpenDialog({
    title: '选择 ECMWF Downloader 工作区',
    properties: ['openDirectory'],
    defaultPath: process.cwd(),
    buttonLabel: '使用这个工作区',
  })
  if (selection.canceled) return undefined

  const workspace = selection.filePaths[0]
  await mkdir(path.dirname(preference), { recursive: true })
  await writeFile(preference, workspace, 'utf8')
  return workspace
}

function startBackend(workspace) {
  const executable = app.isPackaged
    ? path.join(process.resourcesPath, 'backend', 'ecmwf-backend.exe')
    : path.resolve(__dirname, '..', '.venv', 'Scripts', 'python.exe')
  const args = app.isPackaged ? [] : [path.join(__dirname, 'backend.py')]

  return spawn(executable, args, {
    cwd: workspace,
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
  const workspace = await getWorkspace()
  if (!workspace) {
    app.quit()
    return
  }
  if (stopping) return

  const updatesAvailable = app.isPackaged && process.platform === 'win32' && process.arch === 'x64'
  const cache = updatesAvailable ? updateCache(app.getPath('userData'), process.execPath, workspace) : undefined
  const update = cache ? await startupUpdate(cache, app.getVersion()) : {}
  if (update.busy) {
    app.quit()
    return
  }
  backend = startBackend(workspace)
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
    updater = createUpdater({
      version: app.getVersion(), workspace, executable: process.execPath, resources: process.resourcesPath,
      cache, origin, session: session.fromPartition('ecmwf-updates'),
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
      dialog.showErrorBox('ECMWF Downloader', `${detail}\n请检查工作区目录并重新打开应用。`)
    }
    app.quit()
  })
}
