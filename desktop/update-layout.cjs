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

function uninstallCommands(files) {
  const root = { files: [], children: new Map() }
  for (const file of files) {
    const parts = file.split('/')
    const name = parts.pop()
    let directory = root
    for (const part of parts) {
      if (!directory.children.has(part)) directory.children.set(part, { files: [], children: new Map() })
      directory = directory.children.get(part)
    }
    directory.files.push(name)
  }

  function remove(directory, location) {
    return [
      `System::Call 'kernel32::GetFileAttributesW(w "${location}") i.r0'`,
      '${If} $0 != -1',
      'IntOp $0 $0 & 0x400',
      '${If} $0 != 0',
      'Call un.RemovePayloadFailed',
      '${EndIf}',
      ...directory.files.map(file => `!insertmacro RemovePayloadFile "${location}\\${file.replaceAll('$', '$$')}"`),
      ...[...directory.children].flatMap(([name, child]) => remove(child, `${location}\\${name.replaceAll('$', '$$')}`)),
      `RMDir "${location}"`,
      '${EndIf}',
    ]
  }
  return `${remove(root, '$INSTDIR').join('\n')}\n`
}

module.exports = async ({ appOutDir, packager }) => {
  const manifest = 'resources/update-layout.json'
  const files = (await listFiles(appOutDir)).filter(file => file !== manifest)
  const installerGuid = packager.config.nsis?.guid || UUID.v5(packager.appInfo.id, NSIS_NAMESPACE)
  await writeFile(path.join(appOutDir, manifest), JSON.stringify({ version: packager.appInfo.version, installerGuid, files }))
  await writeFile(path.join(packager.info.buildResourcesDir, 'uninstall-payload.nsh'), uninstallCommands(files))
}
