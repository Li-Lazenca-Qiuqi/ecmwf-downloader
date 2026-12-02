const { readdir, writeFile } = require('node:fs/promises')
const path = require('node:path')
const { UUID } = require('builder-util-runtime')

const NSIS_NAMESPACE = UUID.parse('50e065bc-3134-11e6-9bab-38c9862bdaf3')

async function listFiles(root, prefix = '') {
  const files = []
  for (const entry of await readdir(path.join(root, prefix), { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) files.push(...await listFiles(root, relative))
    else if (entry.isFile()) files.push(relative)
    else throw new Error(`应用产物含有非普通文件：${relative}`)
  }
  return files
}

module.exports = async ({ appOutDir, packager }) => {
  const manifest = 'resources/update-layout.json'
  const files = (await listFiles(appOutDir)).filter(file => file !== manifest)
  const installerGuid = packager.config.nsis?.guid || UUID.v5(packager.appInfo.id, NSIS_NAMESPACE)
  await writeFile(path.join(appOutDir, manifest), JSON.stringify({ version: packager.appInfo.version, installerGuid, files }))
}
