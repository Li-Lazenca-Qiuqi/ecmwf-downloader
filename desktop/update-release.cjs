const { createHash } = require('node:crypto')
const { createWriteStream } = require('node:fs')
const { rename, rm } = require('node:fs/promises')
const { Readable, Transform } = require('node:stream')
const { pipeline } = require('node:stream/promises')

const PROJECT = 'Li-Lazenca-Qiuqi/ecmwf-downloader'
const RELEASES = `https://github.com/${PROJECT}/releases`
const MANIFEST_NAME = 'update-manifest.json'
const MANIFEST_URL = `${RELEASES}/latest/download/${MANIFEST_NAME}`
const ASSET_HOSTS = new Set(['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'])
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

function assetUrl(version, mode, tag = `v${version}`) {
  return `${RELEASES}/download/${tag}/${assetName(version, mode)}`
}

function trustedAssetUrl(value) {
  const url = URL.parse(value)
  return url?.protocol === 'https:' && !url.port && !url.username && !url.password && ASSET_HOSTS.has(url.hostname)
}

function missingAsset(version) {
  return { phase: 'error', message: `版本 ${version} 缺少适用于此程序的更新包。` }
}

function releaseAsset(manifest, current, mode) {
  if (typeof manifest?.version !== 'string') throw new Error('更新清单格式无效。')
  const { version } = manifest
  if (!STABLE_VERSION.test(version)) return { phase: 'unpublished' }
  if (!newerVersion(version, current)) return { phase: 'latest' }
  const asset = manifest.assets?.[mode]
  if (!asset) return missingAsset(version)
  const { sha256, size, url } = asset
  if (url !== assetUrl(version, mode)) {
    return { phase: 'error', message: `版本 ${version} 的更新包下载地址无效。` }
  }
  if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(sha256) || !Number.isSafeInteger(size) || size <= 0) {
    return { phase: 'error', message: `版本 ${version} 的更新包缺少有效的大小或校验值。` }
  }
  return { phase: 'available', release: { version, tag: `v${version}`, sha256: sha256.toLowerCase(), size } }
}

function validPending(pending, current) {
  return typeof pending?.version === 'string' && newerVersion(pending.version, current)
    && [pending.version, `v${pending.version}`].includes(pending.tag)
    && /^[a-f0-9]{64}$/.test(pending.sha256) && Number.isSafeInteger(pending.size) && pending.size > 0
    && typeof pending.automatic === 'boolean'
}

async function checkRelease(fetch, current, mode, signal) {
  const response = await fetch(MANIFEST_URL, { signal, cache: 'no-store' })
  if (response.url && !trustedAssetUrl(response.url)) throw new Error('更新清单下载地址无效。')
  if (response.status === 404) return { phase: 'unpublished' }
  if (!response.ok) throw new Error(`发布服务器返回 HTTP ${response.status}。`)
  const result = releaseAsset(await response.json(), current, mode)
  if (!result.release) return result

  const { version } = result.release
  // 启动时也确认附件仍存在，避免应用已经单独撤回的本地包。
  const asset = await fetch(assetUrl(version, mode), { signal, method: 'HEAD', cache: 'no-store' })
  if (asset.url && !trustedAssetUrl(asset.url)) throw new Error('更新包下载地址无效。')
  if (asset.status === 404 || asset.status === 410) return missingAsset(version)
  if (!asset.ok) throw new Error(`更新包服务器返回 HTTP ${asset.status}。`)
  return result
}

async function downloadRelease(fetch, release, mode, target, signal, progress) {
  const url = assetUrl(release.version, mode, release.tag)
  const response = await fetch(url, { signal })
  if (!response.ok || !response.body) throw new Error(`下载服务器返回 HTTP ${response.status}。`)
  if (response.url && !trustedAssetUrl(response.url)) {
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

module.exports = { RELEASES, MANIFEST_NAME, STABLE_VERSION, assetName, assetUrl, trustedAssetUrl, checkRelease, downloadRelease, validPending }
