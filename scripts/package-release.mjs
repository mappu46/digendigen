/**
 * Package the production build into release/:
 *
 *   update.json                      what installed apps check for a new version
 *   digen-render-<version>.json.gz   the program, downloaded by the in-app updater
 *   Digen-Render-<version>/          the full app with Node, zipped for a first install
 *
 * Usage: npm run release (Windows, since the current node.exe is bundled).
 */
import { createHash } from 'node:crypto'
import { copyFile, cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

const root = join(import.meta.dirname, '..')
const release = join(root, 'release')
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const bundle = join(release, `Digen-Render-${version}`)

// Installed apps only understand plain numbers such as 1.2.3.
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  throw new Error(`package.json version "${version}" must be three numbers, such as 0.1.2`)
}

await rm(release, { recursive: true, force: true })
await mkdir(join(bundle, 'runtime'), { recursive: true })

await cp(join(root, '.output', 'server'), join(bundle, 'app', 'server'), { recursive: true })
await cp(join(root, '.output', 'public'), join(bundle, 'app', 'public'), { recursive: true })

const extras = (await readdir(root)).filter((name) => /^lang_.*\.txt$/.test(name))
for (const name of extras) await copyFile(join(root, name), join(bundle, name))
await copyFile(join(root, 'packaging', 'README.txt'), join(bundle, 'README.txt'))

// Everything collected so far is what an update replaces.
const files = {}
for (const entry of await readdir(bundle, { recursive: true })) {
  const path = join(bundle, entry)
  if ((await stat(path)).isFile()) {
    files[entry.replaceAll('\\', '/')] = (await readFile(path)).toString('base64')
  }
}

const packed = gzipSync(JSON.stringify({ files }), { level: 9 })
const file = `digen-render-${version}.json.gz`
await writeFile(join(release, file), packed)
await writeFile(
  join(release, 'update.json'),
  JSON.stringify({ version, file, sha256: createHash('sha256').update(packed).digest('hex') }),
)

// The launcher and runtime are only part of a first install.
for (const name of ['Start Digen Render.bat', 'launch.ps1', 'THIRD-PARTY-NOTICES.txt']) {
  await copyFile(join(root, 'packaging', name), join(bundle, name))
}
await copyFile(process.execPath, join(bundle, 'runtime', 'node.exe'))

console.log(`release ${version}: ${file} (${(packed.length / 1024).toFixed(0)} KB)`)
