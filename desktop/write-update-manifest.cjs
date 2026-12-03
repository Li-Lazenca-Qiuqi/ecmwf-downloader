const { createHash } = require('node:crypto')
const { createReadStream } = require('node:fs')
const { rename, rm, writeFile } = require('node:fs/promises')
const path = require('node:path')
const { MANIFEST_NAME, STABLE_VERSION, assetName, assetUrl } = require('./update-release.cjs')

async function describeAsset(directory, version, mode) {
  const file = path.join(directory, assetName(version, mode))
  const hash = createHash('sha256')
  let size = 0
  for await (const chunk of createReadStream(file)) {
    size += chunk.length
    hash.update(chunk)
  }
  if (size === 0) throw new Error(`更新包文件为空：${file}`)
  return { url: assetUrl(version, mode), size, sha256: hash.digest('hex') }
}

async function writeManifest(directory, version) {
  if (!directory || !STABLE_VERSION.test(version)) throw new Error('请提供产物目录和正式版本号。')
  const [installed, portable] = await Promise.all([
    describeAsset(directory, version, 'installed'),
    describeAsset(directory, version, 'portable'),
  ])
  const manifest = { version, assets: { installed, portable } }
  const target = path.join(directory, MANIFEST_NAME)
  const temporary = `${target}.part`
  try {
    await writeFile(temporary, `${JSON.stringify(manifest, null, 2)}\n`)
    await rename(temporary, target)
  } finally {
    await rm(temporary, { force: true })
  }
}

writeManifest(process.argv[2], process.argv[3]).catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
