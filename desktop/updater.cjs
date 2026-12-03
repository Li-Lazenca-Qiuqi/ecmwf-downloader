const { spawn } = require('node:child_process')
const { createHash, randomUUID } = require('node:crypto')
const { once } = require('node:events')
const { copyFile, mkdir, open, readFile, realpath, rename, rm, stat, writeFile } = require('node:fs/promises')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { RELEASES, checkRelease, downloadRelease, validPending } = require('./update-release.cjs')

const DAY = 24 * 60 * 60 * 1000

function inside(parent, child) {
  const relative = path.relative(parent, child)
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
}

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return null
  }
}

async function writeJson(file, value) {
  await writeFile(`${file}.tmp`, JSON.stringify(value), 'utf8')
  await rename(`${file}.tmp`, file)
}

const INSTALL_ERRORS = {
  shutdown: '等待应用安全退出超时，请关闭后重试。',
  layout: '应用目录含有额外文件、用户数据或缺少程序文件，请检查应用目录后重试。',
  registration: '当前程序与 Windows 登记的安装位置不一致，请从已登记的位置启动应用后重试。',
  package: '更新包校验或解压失败，请重新下载。',
  swap: '替换应用目录失败，旧版已保留。',
  installer: '安装更新失败，旧版程序文件已保留。',
  startup: '新版启动检查失败，已恢复并打开旧版。',
  restore: '更新中断，旧版程序备份位于应用目录旁的更新临时目录。',
}

function updateCache(userData, executable, workspace) {
  const runtime = path.dirname(executable)
  const key = createHash('sha256').update(JSON.stringify([runtime.toLowerCase(), workspace.toLowerCase()])).digest('hex')
  return path.join(userData, 'updates', key)
}

async function startupUpdate(cache, version) {
  const job = await readJson(path.join(cache, 'job.json'))
  const helper = await readJson(path.join(cache, 'helper.json'))
  if (!job || !helper || job.token !== helper.token || !Number.isSafeInteger(helper.pid) || helper.pid <= 0) return {}
  try {
    process.kill(helper.pid, 0)
  } catch (error) {
    if (error.code === 'ESRCH') return {}
    throw error
  }
  const token = process.env.ECMWF_DESKTOP_UPDATE_ATTEMPT
  if (token !== job.token || version !== job.version) return { busy: true }
  return {
    workspaceOverride: job.workspaceOverride,
    recordBackend: backendPid => writeJson(path.join(cache, 'boot.json'), { token, backendPid }),
    ready: () => writeJson(path.join(cache, 'ready.json'), { token, pid: process.pid }),
  }
}

function createUpdater({ version, workspace, workspaceOverride, executable, resources, cache, origin, session, onChange, quit, backendPid }) {
  const runtime = path.dirname(executable)
  const pendingPath = path.join(cache, 'pending.json')
  const resultPath = path.join(cache, 'result.json')
  const jobPath = path.join(cache, 'job.json')
  const state = { version, phase: 'idle', automatic: false, saving: false, percentage: 0, canDownload: false }
  let mode
  let release
  let pending
  let failedVersion
  let operation
  let timer
  let stopped = false

  function snapshot() {
    return { ...state, updateVersion: release?.version, size: release?.size }
  }

  function set(fields) {
    Object.assign(state, fields)
    if (!stopped) onChange(snapshot())
  }

  async function settings(automatic) {
    const options = automatic === undefined ? {} : {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ values: { desktop: { auto_update: automatic } } }),
    }
    const response = await fetch(`${origin}/api/v1/settings`, {
      ...options, redirect: 'error', signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) throw new Error('无法读取或保存桌面更新设置。')
    return response.json()
  }

  async function configureProxy() {
    const { network_proxy: proxy } = await settings()
    const config = proxy.mode === 'manual'
      ? { mode: 'fixed_servers', proxyRules: proxy.url }
      : { mode: proxy.mode }
    await session.setProxy(config)
    await session.closeAllConnections()
  }

  function packagePath(candidate) {
    return path.join(cache, `${candidate.sha256}.${mode === 'portable' ? 'zip' : 'exe'}`)
  }

  async function initialize() {
    try {
      const marker = path.join(resources, 'portable-update')
      mode = await stat(marker).then(() => 'portable', error => {
        if (error.code !== 'ENOENT') throw error
        return 'installed'
      })
      const saved = await settings()
      set({ automatic: saved.desktop.auto_update })
      await mkdir(cache, { recursive: true })
      if (inside(await realpath(runtime), await realpath(cache))) throw new Error('更新缓存位于程序目录内。')
      const result = await readJson(resultPath)
      failedVersion = result?.version
      if (INSTALL_ERRORS[result?.phase]) set({ phase: 'error', message: INSTALL_ERRORS[result.phase] })
      const cached = await readJson(pendingPath)
      if (validPending(cached, version) && (await stat(packagePath(cached)).catch(() => null))?.size === cached.size) {
        pending = cached
        release = cached
        set({ phase: 'ready' })
      } else if (cached) {
        await rm(pendingPath, { force: true })
      }
      if (pending?.automatic && state.automatic && pending.version !== failedVersion) {
        if (await check(true, false)) return apply()
      }
    } catch (error) {
      set({ phase: 'error', message: error.message })
    }
    return false
  }

  async function check(automatic = false, downloadNew = true) {
    if (stopped || operation || state.phase === 'applying' || (automatic && !state.automatic)) return
    const controller = new AbortController()
    operation = { controller, automatic }
    set({ phase: 'checking', message: undefined, canDownload: false })
    try {
      await configureProxy()
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)])
      const result = await checkRelease(session.fetch.bind(session), version, mode, signal)
      controller.signal.throwIfAborted()
      if (pending && pending.sha256 === result.release?.sha256 && pending.size === result.release.size &&
          pending.version === result.release.version && pending.tag === result.release.tag) {
        release = pending
        set({ phase: 'ready' })
        return true
      }
      const stale = pending
      pending = undefined
      release = result.release
      let message = result.message
      if (stale) {
        const cleanup = await Promise.allSettled([rm(pendingPath, { force: true }), rm(packagePath(stale), { force: true })])
        if (cleanup.some(item => item.status === 'rejected')) {
          message = `${message ?? ''}已取消待更新，本地缓存文件暂时无法清理。`
        }
      }
      set({ phase: result.phase, message, canDownload: Boolean(release) })
    } catch (error) {
      set(controller.signal.aborted
        ? { phase: pending ? 'ready' : 'idle' }
        : { phase: pending ? 'ready' : 'error', message: `检查更新失败。${error.message}` })
      if (pending) release = pending
    } finally {
      operation = undefined
      if (pending && state.phase === 'ready') set({})
    }
    if (automatic && downloadNew && state.phase === 'available' && state.automatic && release.version !== failedVersion) await download(true)
    return false
  }

  async function download(automatic = false) {
    if (stopped || operation || !state.canDownload || !release) return
    const candidate = { ...release, automatic }
    const controller = new AbortController()
    operation = { controller, automatic }
    set({ phase: 'downloading', percentage: 0, canDownload: false, message: undefined })
    try {
      await configureProxy()
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30 * 60 * 1000)])
      const target = packagePath(candidate)
      await downloadRelease(session.fetch.bind(session), candidate, mode, target, signal, percentage => set({ percentage }))
      controller.signal.throwIfAborted()
      await writeJson(pendingPath, candidate)
      const previous = pending
      pending = candidate
      set({ phase: 'ready', percentage: 100 })
      if (previous && packagePath(previous) !== target) await rm(packagePath(previous), { force: true }).catch(() => {})
    } catch (error) {
      set({ phase: controller.signal.aborted ? 'available' : 'error', canDownload: true,
        message: controller.signal.aborted ? undefined : `下载更新失败。${error.message}` })
    } finally {
      operation = undefined
    }
  }

  async function apply() {
    if (stopped || operation || !pending || state.phase !== 'ready' || state.saving) return false
    set({ phase: 'applying', message: undefined })
    let token
    try {
      const saved = await settings()
      const runtimePath = await realpath(runtime)
      const protectedPaths = await Promise.all([workspace, saved.config_dir, saved.database_path].map(item => realpath(item)))
      if (protectedPaths.some(item => inside(runtimePath, item))) throw new Error('应用目录内有工作区、配置或数据库，请移出应用目录后重试。')
      if (inside(runtimePath, await realpath(cache))) throw new Error('更新缓存位于程序目录内。')
      const helper = path.join(cache, 'update-install.ps1')
      await copyFile(path.join(resources, 'update-install.ps1'), helper)
      await copyFile(path.join(resources, 'install-layout.ps1'), path.join(cache, 'install-layout.ps1'))
      token = randomUUID()
      await writeJson(jobPath, {
        mode, executable, runtime, workspace, workspaceOverride, protectedPaths, currentVersion: version, token,
        version: pending.version, sha256: pending.sha256, size: pending.size, package: packagePath(pending),
        pid: process.pid, backendPid,
      })
      const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      const log = await open(path.join(cache, 'helper.log'), 'w')
      const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper], {
        cwd: cache, windowsHide: true, stdio: ['ignore', log.fd, log.fd],
      })
      try {
        await once(child, 'spawn')
        const deadline = Date.now() + 10_000
        while ((await readJson(path.join(cache, 'helper.json')))?.token !== token) {
          if ((child.exitCode !== null && child.exitCode !== 0) || Date.now() >= deadline) throw new Error('更新助手未能启动。')
          await delay(100)
        }
        child.unref()
      } finally {
        await log.close()
      }
      quit()
      return true
    } catch (error) {
      if (token) await rm(jobPath, { force: true }).catch(() => {})
      set({ phase: 'ready', message: `无法开始更新。${error.message}` })
      return false
    }
  }

  async function setAutomatic(automatic) {
    if (typeof automatic !== 'boolean' || state.saving || state.phase === 'applying' || stopped) return
    set({ saving: true })
    try {
      const saved = await settings(automatic)
      set({ automatic: saved.desktop.auto_update, preferenceError: undefined })
      if (!state.automatic && operation?.automatic) operation.controller.abort()
      start()
    } catch (error) {
      set({ preferenceError: error.message })
    } finally {
      set({ saving: false })
    }
  }

  function start() {
    clearInterval(timer)
    if (!state.automatic || stopped) return
    timer = setInterval(() => void check(true), DAY)
    void check(true)
  }

  function stop() {
    stopped = true
    clearInterval(timer)
    operation?.controller.abort()
  }

  return { initialize, snapshot, start, stop, check, download, apply, setAutomatic,
    notes: () => release && `${RELEASES}/tag/${release.tag}` }
}

module.exports = { createUpdater, startupUpdate, updateCache }
