const assert = require('node:assert/strict')
const { execFile } = require('node:child_process')
const { createHash } = require('node:crypto')
const { mkdir, mkdtemp, readFile, rm, writeFile } = require('node:fs/promises')
const { createServer } = require('node:http')
const { once } = require('node:events')
const { tmpdir } = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { promisify } = require('node:util')
const { assetName, checkRelease, downloadRelease, validPending } = require('./update-release.cjs')
const { createUpdater } = require('./updater.cjs')

const bytes = Buffer.from('windows update fixture')
const sha256 = createHash('sha256').update(bytes).digest('hex')
const tag = 'v1.10.0'
const releaseBase = 'https://github.com/Li-Lazenca-Qiuqi/ecmwf-downloader/releases'
const manifestUrl = `${releaseBase}/latest/download/update-manifest.json`
const asset = mode => ({ url: `${releaseBase}/download/${tag}/${assetName('1.10.0', mode)}`, size: bytes.length, sha256 })
const fixture = override => ({ version: '1.10.0', assets: { installed: asset('installed'), portable: asset('portable') }, ...override })
const signal = new AbortController().signal
function manifestResponse(data, status = 200, url = 'https://release-assets.githubusercontent.com/test') {
  return { url, status, ok: status === 200, json: async () => data }
}
const releaseCheck = (data, current, mode) => checkRelease(async (url, options) => {
  assert.equal(options.cache, 'no-store')
  if (options.method === 'HEAD') {
    assert.equal(url, asset(mode).url)
    return manifestResponse(null, 200, '')
  }
  assert.equal(url, manifestUrl)
  return manifestResponse(data)
}, current, mode, signal)

test('正式附件区分无发布、当前版本、安装包缺失、无校验值和网络错误', async () => {
  assert.equal((await checkRelease(async () => manifestResponse(null, 404, manifestUrl), '1.9.9', 'portable', signal)).phase, 'unpublished')
  assert.equal((await releaseCheck(fixture({ version: '1.10.0-rc.1' }), '1.9.9', 'portable')).phase, 'unpublished')
  assert.equal((await releaseCheck(fixture(), '1.10.0', 'portable')).phase, 'latest')
  assert.equal((await releaseCheck(fixture(), '2.0.0', 'portable')).phase, 'latest')
  for (const mode of ['installed', 'portable']) {
    const { release } = await releaseCheck(fixture({ assets: { [mode]: asset(mode) } }), '1.9.9', mode)
    assert.equal(release.sha256, sha256)
    assert.equal(validPending({ ...release, automatic: true }, '1.9.9'), true)
  }
  assert.match((await releaseCheck(fixture({ assets: { portable: asset('portable') } }), '1.9.9', 'installed')).message, /缺少适用/)
  const wrongChecksum = { ...asset('installed'), sha256: '' }
  assert.match((await releaseCheck(fixture({ assets: { installed: wrongChecksum } }), '1.9.9', 'installed')).message, /校验值/)
  await assert.rejects(checkRelease(async () => { throw new Error('offline') }, '1.9.9', 'portable', signal), /offline/)
})

test('更新清单及两个包的地址限定在官方 GitHub 发布渠道', async () => {
  await assert.rejects(checkRelease(async () => manifestResponse(fixture(), 200, 'https://untrusted.invalid/feed'), '1.9.9', 'portable', signal), /清单下载地址无效/)
  for (const url of ['https://untrusted.invalid/setup.exe', asset('portable').url, asset('installed').url.replace(tag, 'v1.9.9')]) {
    const { phase, message } = await releaseCheck(fixture({ assets: { installed: { ...asset('installed'), url } } }), '1.9.9', 'installed')
    assert.equal(phase, 'error')
    assert.match(message, /更新包下载地址无效/)
  }
  await assert.rejects(releaseCheck({}, '1.9.9', 'portable'), /清单格式无效/)
})

test('发布清单由两个最终产物生成并可供客户端读取', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'ecmwf-manifest-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const version = '1.10.0'
  const installer = Buffer.from('windows installer fixture')
  const script = path.join(__dirname, 'write-update-manifest.cjs')
  const run = () => promisify(execFile)(process.execPath, [script, root, version])
  const target = path.join(root, 'update-manifest.json')
  await writeFile(path.join(root, assetName(version, 'installed')), installer)
  await assert.rejects(run(), /ENOENT/)
  await assert.rejects(readFile(target), { code: 'ENOENT' })
  await writeFile(path.join(root, assetName(version, 'portable')), bytes)
  await run()
  const manifest = JSON.parse(await readFile(target, 'utf8'))
  assert.deepEqual(manifest, fixture({ assets: {
    installed: { ...asset('installed'), sha256: createHash('sha256').update(installer).digest('hex'), size: installer.length },
    portable: asset('portable'),
  } }))
  for (const mode of ['installed', 'portable']) assert.equal((await releaseCheck(manifest, '1.9.9', mode)).phase, 'available')
})

test('下载中断、内容损坏和错误地址都不会生成可应用包', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'ecmwf-update-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const target = path.join(root, 'update.zip')
  const release = { version: '1.10.0', tag, size: bytes.length, sha256 }
  const fetch = (body, url = 'https://release-assets.githubusercontent.com/test') => async requested => {
    assert.equal(requested, 'https://github.com/Li-Lazenca-Qiuqi/ecmwf-downloader/releases/download/v1.10.0/ECMWF-Downloader-Portable-1.10.0-x64.zip')
    return { body, url, ok: true, status: 200 }
  }
  const truncated = new ReadableStream({ start(controller) { controller.error(new Error('interrupted')) } })
  for (const [response, failure] of [
    [fetch(truncated), /interrupted/],
    [fetch(new Response(Buffer.alloc(bytes.length)).body), /校验失败/],
    [fetch(new Response(bytes).body, 'https://untrusted.invalid/asset'), /地址无效/],
  ]) {
    await assert.rejects(downloadRelease(response, release, 'portable', target, signal, () => {}), failure)
    await assert.rejects(readFile(target), { code: 'ENOENT' })
    await assert.rejects(readFile(`${target}.part`), { code: 'ENOENT' })
  }
  const progress = []
  await downloadRelease(fetch(new Response(bytes).body), release, 'portable', target, signal, value => progress.push(value))
  assert.deepEqual(await readFile(target), bytes)
  assert.deepEqual(progress, [99])
})

test('定时检查保留断网时的待安装包，正式发布撤回后清除待安装状态', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'ecmwf-update-'))
  const runtime = path.join(root, 'app')
  const resources = path.join(runtime, 'resources')
  const cache = path.join(root, 'cache')
  let feed = 'available'
  const backend = createServer((_request, response) => response.end(JSON.stringify({
    desktop: { auto_update: true }, network_proxy: { mode: 'direct' },
  })))
  backend.listen(0, '127.0.0.1')
  await once(backend, 'listening')
  t.after(async () => {
    backend.closeAllConnections()
    backend.close()
    await rm(root, { recursive: true, force: true })
  })
  await mkdir(resources, { recursive: true })
  await writeFile(path.join(resources, 'portable-update'), '')
  const makeUpdater = () => createUpdater({ version: '1.9.9', executable: path.join(runtime, 'app.exe'), resources, cache,
    origin: `http://127.0.0.1:${backend.address().port}`, onChange() {}, session: {
      setProxy() {}, closeAllConnections() {}, async fetch(url, options) {
        if (url !== manifestUrl) {
          assert.equal(url, asset('portable').url)
          if (options.method === 'HEAD') {
            const status = feed === 'asset-withdrawn' ? 404 : feed === 'temporary-unavailable' ? 503 : 200
            return manifestResponse(null, status, '')
          }
          return { ok: true, url, body: new Response(bytes).body }
        }
        if (feed === 'offline') throw new Error('offline')
        if (feed === 'uncleanable') {
          await rm(path.join(cache, 'pending.json'))
          await mkdir(path.join(cache, 'pending.json'))
        }
        if (['withdrawn', 'uncleanable'].includes(feed)) return manifestResponse(null, 404, manifestUrl)
        return manifestResponse(fixture())
      },
    },
  })
  const updater = makeUpdater()
  await updater.initialize()
  await updater.check(true)
  assert.equal(updater.snapshot().phase, 'ready')
  const pendingPath = path.join(cache, 'pending.json')
  assert.equal(JSON.parse(await readFile(pendingPath, 'utf8')).version, '1.10.0')
  feed = 'offline'
  await updater.check(true)
  assert.equal(updater.snapshot().phase, 'ready')
  assert.equal(JSON.parse(await readFile(pendingPath, 'utf8')).version, '1.10.0')
  const reopenedOffline = makeUpdater()
  assert.equal(await reopenedOffline.initialize(), false)
  assert.equal(reopenedOffline.snapshot().phase, 'ready')
  feed = 'temporary-unavailable'
  const reopenedWithTemporaryError = makeUpdater()
  assert.equal(await reopenedWithTemporaryError.initialize(), false)
  assert.equal(reopenedWithTemporaryError.snapshot().phase, 'ready')
  assert.match(reopenedWithTemporaryError.snapshot().message, /503/)
  feed = 'asset-withdrawn'
  const reopenedWithWithdrawnAsset = makeUpdater()
  assert.equal(await reopenedWithWithdrawnAsset.initialize(), false)
  assert.equal(reopenedWithWithdrawnAsset.snapshot().phase, 'error')
  assert.match(reopenedWithWithdrawnAsset.snapshot().message, /缺少适用/)
  await assert.rejects(readFile(pendingPath), { code: 'ENOENT' })

  feed = 'available'
  await reopenedWithWithdrawnAsset.check(true)
  assert.equal(reopenedWithWithdrawnAsset.snapshot().phase, 'ready')
  feed = 'withdrawn'
  await reopenedWithWithdrawnAsset.check(true)
  assert.equal(reopenedWithWithdrawnAsset.snapshot().phase, 'unpublished')
  await assert.rejects(readFile(pendingPath), { code: 'ENOENT' })
  await assert.rejects(readFile(path.join(cache, `${sha256}.zip`)), { code: 'ENOENT' })

  feed = 'available'
  await reopenedWithWithdrawnAsset.check(true)
  assert.equal(reopenedWithWithdrawnAsset.snapshot().phase, 'ready')
  feed = 'withdrawn'
  const reopened = makeUpdater()
  assert.equal(await reopened.initialize(), false)
  assert.equal(reopened.snapshot().phase, 'unpublished')
  await assert.rejects(readFile(pendingPath), { code: 'ENOENT' })

  feed = 'available'
  await reopened.check(true)
  feed = 'uncleanable'
  const reopenedWithLockedCache = makeUpdater()
  assert.equal(await reopenedWithLockedCache.initialize(), false)
  assert.equal(reopenedWithLockedCache.snapshot().phase, 'unpublished')
  assert.match(reopenedWithLockedCache.snapshot().message, /已取消待更新/)
})
