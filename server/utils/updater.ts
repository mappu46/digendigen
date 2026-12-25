/**
 * Self-update from GitHub Releases.
 *
 * Only the packaged app can update itself: its launcher sets DIGEN_APP_ROOT and
 * swaps in the staged files after this process exits (packaging/launch.ps1).
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { hasWork } from './renderQueue'

const RELEASES_URL = (
  process.env.DIGEN_UPDATE_URL || 'https://github.com/mappu46/digendigen/releases'
).replace(/\/+$/, '')

const APP_ROOT = process.env.DIGEN_APP_ROOT || ''
const CHECK_CACHE_MS = 5 * 60 * 1000
/** An update may only replace the program and its texts, never data/ or output/. */
const ALLOWED_FILE = /^(app\/[^\\:]+|lang_[^/\\:]+\.txt|README\.txt)$/

/** Changes on every start, so the browser can tell that a restart happened. */
const BOOT_ID = randomUUID()

interface Manifest {
  version: string
  file: string
  sha256: string
}

let cached: { at: number; manifest: Manifest | null } | null = null
let installing = false

export function isInstallingUpdate(): boolean {
  return installing
}

export function isNewer(candidate: string, current: string): boolean {
  const a = candidate.split('.').map(Number)
  const b = current.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0)
  }
  return false
}

function currentVersion(): string {
  return String(useRuntimeConfig().appVersion)
}

async function fetchManifest(): Promise<Manifest | null> {
  const response = await fetch(`${RELEASES_URL}/latest/download/update.json`, {
    signal: AbortSignal.timeout(10_000),
  })
  // No release has been published yet.
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`GitHub answered HTTP ${response.status}`)

  const data = (await response.json()) as Partial<Manifest>
  if (
    !/^\d+\.\d+\.\d+$/.test(data.version ?? '') ||
    !/^[\w.-]+$/.test(data.file ?? '') ||
    !/^[0-9a-f]{64}$/.test(data.sha256 ?? '')
  ) {
    throw new Error('The update information on GitHub is not valid')
  }
  return data as Manifest
}

export async function getUpdateStatus() {
  const current = currentVersion()
  const status = {
    supported: Boolean(APP_ROOT),
    current,
    latest: null as string | null,
    available: false,
    bootId: BOOT_ID,
  }
  if (!APP_ROOT) return status

  if (!cached || Date.now() - cached.at > CHECK_CACHE_MS) {
    try {
      cached = { at: Date.now(), manifest: await fetchManifest() }
    } catch (error) {
      // Offline is normal: offer nothing now and ask again next time.
      console.warn(`[digen-render] update check failed: ${(error as Error).message}`)
      return status
    }
  }

  status.latest = cached.manifest?.version ?? null
  status.available = status.latest !== null && isNewer(status.latest, current)
  return status
}

/** Rename, retrying while antivirus still has the freshly written files open. */
async function publish(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await rename(from, to)
    } catch (error) {
      if (attempt >= 10) throw error
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
  }
}

/** Download, verify and unpack a release into <root>/update. */
async function stage(manifest: Manifest): Promise<void> {
  const response = await fetch(`${RELEASES_URL}/download/v${manifest.version}/${manifest.file}`, {
    signal: AbortSignal.timeout(300_000),
  })
  if (!response.ok) throw new Error(`Download failed (HTTP ${response.status})`)

  const bytes = Buffer.from(await response.arrayBuffer())
  if (createHash('sha256').update(bytes).digest('hex') !== manifest.sha256) {
    throw new Error('The download is damaged. Please try again.')
  }

  const { files } = JSON.parse(gunzipSync(bytes).toString('utf8')) as {
    files?: Record<string, string>
  }
  const names = Object.keys(files ?? {})
  const unsafe = names.some(
    (name) =>
      !ALLOWED_FILE.test(name) ||
      name.split('/').some((part) => !part || part === '.' || part === '..'),
  )
  if (!files?.['app/server/index.mjs'] || unsafe) throw new Error('The update package is not valid')

  const temp = join(APP_ROOT, 'update.tmp')
  const ready = join(APP_ROOT, 'update')
  await rm(temp, { recursive: true, force: true })
  await rm(ready, { recursive: true, force: true })

  for (const name of names) {
    const target = join(temp, name)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, Buffer.from(files[name]!, 'base64'))
  }

  // One rename, so the launcher never sees a half-written update.
  await publish(temp, ready)
}

/** Stage the newest release. The caller then exits so the launcher can apply it. */
export async function installUpdate(): Promise<string> {
  const refuse = (statusCode: number, statusMessage: string) =>
    createError({ statusCode, statusMessage })

  if (!APP_ROOT) throw refuse(400, 'This copy cannot update itself')
  if (installing) throw refuse(409, 'An update is already being installed')
  if (hasWork()) throw refuse(409, 'Finish or cancel the renders before updating')

  installing = true
  try {
    const manifest = await fetchManifest()
    if (!manifest || !isNewer(manifest.version, currentVersion())) {
      throw refuse(409, 'Already up to date')
    }
    await stage(manifest)

    // A render may have been queued while the download was running.
    if (hasWork()) {
      await rm(join(APP_ROOT, 'update'), { recursive: true, force: true })
      throw refuse(409, 'Finish or cancel the renders before updating')
    }
    return manifest.version
  } catch (error) {
    installing = false
    if ((error as { statusCode?: number }).statusCode) throw error
    throw refuse(502, `Update failed: ${(error as Error).message}`)
  }
}
