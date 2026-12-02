const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { mkdir, mkdtemp, readFile, rm, writeFile } = require('node:fs/promises')
const { createServer } = require('node:http')
const { once } = require('node:events')
const { tmpdir } = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { assetName, checkRelease, downloadRelease, validPending } = require('./update-release.cjs')
const { createUpdater } = require('./updater.cjs')

const bytes = Buffer.from('windows update fixture')
const sha256 = createHash('sha256').update(bytes).digest('hex')
const tag = 'v1.10.0'
const asset = mode => ({ name: assetName('1.10.0', mode), size: bytes.length, digest: `sha256:${sha256}`, state: 'uploaded' })
const fixture = override => ({ tag_name: tag, assets: [asset('installed'), asset('portable')], ...override })
const signal = new AbortController().signal
const releaseCheck = (data, current, mode) => checkRelease(async () => Response.json(data), current, mode, signal)

test('正式渠道区分无发布、当前版本、安装包缺失、无校验值和网络错误', async () => {
  assert.equal((await checkRelease(async () => new Response(null, { status: 404 }), '1.9.9', 'portable', signal)).phase, 'unpublished')
  assert.equal((await releaseCheck(fixture({ prerelease: true }), '1.9.9', 'portable')).phase, 'unpublished')
  assert.equal((await releaseCheck(fixture(), '1.10.0', 'portable')).phase, 'latest')
  assert.equal((await releaseCheck(fixture(), '2.0.0', 'portable')).phase, 'latest')
  for (const mode of ['installed', 'portable']) {
    const { release } = await releaseCheck(fixture({ assets: [asset(mode)] }), '1.9.9', mode)
    assert.equal(release.sha256, sha256)
    assert.equal(validPending({ ...release, automatic: true }, '1.9.9'), true)
  }
  assert.match((await releaseCheck(fixture({ assets: [asset('portable')] }), '1.9.9', 'installed')).message, /缺少适用/)
  assert.match((await releaseCheck(fixture({ assets: [{ ...asset('installed'), digest: '' }] }), '1.9.9', 'installed')).message, /校验值/)
  await assert.rejects(checkRelease(async () => { throw new Error('offline') }, '1.9.9', 'portable', signal), /offline/)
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
      setProxy() {}, closeAllConnections() {}, async fetch(url) {
        if (!url.includes('/latest')) return { ok: true, url, body: new Response(bytes).body }
        if (feed === 'offline') throw new Error('offline')
        if (feed === 'uncleanable') {
          await rm(path.join(cache, 'pending.json'))
          await mkdir(path.join(cache, 'pending.json'))
        }
        return feed === 'available' ? Response.json(fixture()) : new Response(null, { status: 404 })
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
  feed = 'withdrawn'
  await updater.check(true)
  assert.equal(updater.snapshot().phase, 'unpublished')
  await assert.rejects(readFile(pendingPath), { code: 'ENOENT' })
  await assert.rejects(readFile(path.join(cache, `${sha256}.zip`)), { code: 'ENOENT' })

  feed = 'available'
  await updater.check(true)
  assert.equal(updater.snapshot().phase, 'ready')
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
