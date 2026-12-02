const { createHash } = require('node:crypto')
const { createWriteStream } = require('node:fs')
const { rename, rm } = require('node:fs/promises')
const { Readable, Transform } = require('node:stream')
const { pipeline } = require('node:stream/promises')

const PROJECT = 'Li-Lazenca-Qiuqi/ecmwf-downloader'
const RELEASE_API = `https://api.github.com/repos/${PROJECT}/releases/latest`
const RELEASES = `https://github.com/${PROJECT}/releases`
const STABLE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

function newerVersion(version, current) {
  if (!STABLE_VERSION.test(version) || !STABLE_VERSION.test(current)) return false
  const currentParts = current.split('.')
  for (const [index, part] of version.split('.').entries()) {
    if (part !== currentParts[index]) return BigInt(part) > BigInt(currentParts[index])
  }
  return false
}

function assetName(version, mode) {
  return mode === 'portable'
    ? `ECMWF-Downloader-Portable-${version}-x64.zip`
    : `ECMWF-Downloader-Setup-${version}-x64.exe`
}

function releaseAsset(release, current, mode) {
  if (typeof release?.tag_name !== 'string') throw new Error('发布信息格式无效。')
  const version = release.tag_name.replace(/^v/, '')
  if (release.draft || release.prerelease || !STABLE_VERSION.test(version)) return { phase: 'unpublished' }
  if (!newerVersion(version, current)) return { phase: 'latest' }
  const name = assetName(version, mode)
  const asset = release.assets?.find(item => item.name === name && item.state === 'uploaded')
  if (!asset) return { phase: 'error', message: `版本 ${version} 缺少适用于此程序的更新包。` }
  const sha256 = /^sha256:([a-f0-9]{64})$/i.exec(asset.digest)?.[1].toLowerCase()
  if (!sha256 || !Number.isSafeInteger(asset.size) || asset.size <= 0) {
    return { phase: 'error', message: `版本 ${version} 的更新包缺少有效的大小或校验值。` }
  }
  return { phase: 'available', release: { version, tag: release.tag_name, sha256, size: asset.size } }
}

function validPending(pending, current) {
  return typeof pending?.version === 'string' && newerVersion(pending.version, current)
    && [pending.version, `v${pending.version}`].includes(pending.tag)
    && /^[a-f0-9]{64}$/.test(pending.sha256) && Number.isSafeInteger(pending.size) && pending.size > 0
    && typeof pending.automatic === 'boolean'
}

async function checkRelease(fetch, current, mode, signal) {
  const response = await fetch(RELEASE_API, { signal, redirect: 'error', headers: { Accept: 'application/vnd.github+json' } })
  if (response.status === 404) return { phase: 'unpublished' }
  if (!response.ok) throw new Error(`发布服务器返回 HTTP ${response.status}。`)
  return releaseAsset(await response.json(), current, mode)
}

async function downloadRelease(fetch, release, mode, target, signal, progress) {
  const url = `${RELEASES}/download/${release.tag}/${assetName(release.version, mode)}`
  const response = await fetch(url, { signal })
  if (!response.ok || !response.body) throw new Error(`下载服务器返回 HTTP ${response.status}。`)
  const finalUrl = new URL(response.url)
  if (finalUrl.protocol !== 'https:' || !['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(finalUrl.hostname)) {
    await response.body.cancel()
    throw new Error('更新包下载地址无效。')
  }

  const partial = `${target}.part`
  const hash = createHash('sha256')
  let size = 0
  let percentage = 0
  const meter = new Transform({ transform(chunk, _encoding, callback) {
    size += chunk.length
    if (size > release.size) return callback(new Error('更新包大小与发布信息不符。'))
    hash.update(chunk)
    const next = Math.min(99, Math.floor(size / release.size * 100))
    if (next !== percentage) {
      percentage = next
      progress(next)
    }
    callback(null, chunk)
  } })
  try {
    await pipeline(Readable.fromWeb(response.body), meter, createWriteStream(partial), { signal })
    if (size !== release.size || hash.digest('hex') !== release.sha256) {
      throw new Error('更新包校验失败，请重新下载。')
    }
    await rename(partial, target)
  } finally {
    await rm(partial, { force: true })
  }
}

module.exports = { RELEASES, assetName, checkRelease, downloadRelease, validPending }
