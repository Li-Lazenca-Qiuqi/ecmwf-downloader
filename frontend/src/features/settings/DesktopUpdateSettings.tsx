import { useEffect, useState } from 'react'
import { ErrorNotice, formatBytes } from '../../components'

type Phase = 'idle' | 'checking' | 'latest' | 'unpublished' | 'available' | 'downloading' | 'ready' | 'applying' | 'error'

type UpdateState = {
  version: string
  phase: Phase
  automatic: boolean
  saving: boolean
  percentage: number
  canDownload: boolean
  updateVersion?: string
  size?: number
  message?: string
  preferenceError?: string
}

type UpdateBridge = {
  getState: () => Promise<UpdateState>
  subscribe: (callback: (value: UpdateState) => void) => () => void
  check: () => Promise<void>
  download: () => Promise<void>
  apply: () => Promise<void>
  setAutomatic: (enabled: boolean) => Promise<void>
  notes: () => Promise<void>
}

declare global {
  interface Window {
    ecmwfDesktopUpdates?: UpdateBridge
  }
}

const messages: Record<Phase, string> = {
  idle: '',
  checking: '正在检查更新…',
  latest: '当前已是最新版本。',
  unpublished: '暂未发布正式更新。',
  available: '发现新版本。',
  downloading: '正在下载更新…',
  ready: '更新包已校验，可以重启并更新。',
  applying: '正在安全关闭本地服务，随后将应用更新…',
  error: '',
}

export default function DesktopUpdateSettings({ bridge }: { bridge: UpdateBridge }) {
  const [state, setState] = useState<UpdateState>()
  const [error, setError] = useState<unknown>()
  useEffect(() => {
    let active = true
    let received = false
    const unsubscribe = bridge.subscribe(value => {
      received = true
      setState(value)
    })
    bridge.getState().then(value => {
      if (active && !received) setState(value)
    }, () => {
      if (active && !received) setError(new Error('无法读取桌面更新状态。'))
    })
    return () => { active = false; unsubscribe() }
  }, [bridge])

  function run(action: () => Promise<void>) {
    setError(undefined)
    void action().catch(() => setError(new Error('无法执行桌面更新操作，请重试。')))
  }

  const busy = state && ['checking', 'downloading', 'applying'].includes(state.phase)
  const updateError = state?.message || state?.preferenceError
  return <section className="panel desktop-updates" aria-labelledby="desktop-updates-title">
    <h2 id="desktop-updates-title">应用更新</h2>
    <ErrorNotice error={error || (updateError && new Error(updateError))} />
    {state && <>
      <p>当前版本 {state.version}</p>
      <label className="desktop-update-option">
        <input type="checkbox" className="request-checkbox" checked={state.automatic}
          disabled={state.saving || state.phase === 'applying'} aria-describedby="auto-update-help"
          onChange={event => { const checked = event.target.checked; run(() => bridge.setAutomatic(checked)) }} />
        自动更新
      </label>
      <p className="helper" id="auto-update-help">启动时及每天检查并下载更新，下次正常启动时应用。</p>
      <div className="desktop-update-actions">
        <button type="button" className="button" disabled={busy} onClick={() => run(bridge.check)}>检查更新</button>
        {state.canDownload && <button type="button" className="button primary" onClick={() => run(bridge.download)}>更新</button>}
        {state.phase === 'ready' && <button type="button" className="button primary" disabled={state.saving}
          onClick={() => run(bridge.apply)}>重启并更新</button>}
        {state.updateVersion && <button type="button" className="button" onClick={() => run(bridge.notes)}>发布说明</button>}
      </div>
      <p role="status" aria-atomic="true">
        {messages[state.phase]} {state.updateVersion && `版本 ${state.updateVersion}`}
        {state.size ? `（${formatBytes(state.size)}）` : ''}
      </p>
      {state.phase === 'downloading' && <div className="desktop-update-progress">
        <progress aria-label="更新下载进度" value={state.percentage} max={100} />
        <span>{state.percentage}%</span>
      </div>}
    </>}
  </section>
}
