import { readdir, stat } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { hasImageExtension, probeImage, solveRenderSize } from './imageSize'
import { getSettings } from './config'

const MAX_SCAN_ENTRIES = 5000

/** Parallel header probes during a folder scan. */
const CONCURRENCY = 24

export interface ScannedFile {
  path: string
  name: string
  sizeBytes: number
  width: number | null
  height: number | null
}

/** List the immediate subdirectories of a directory, for the browse dialog. */
export async function listDirectories(dir: string): Promise<{
  current: string
  parent: string | null
  directories: { name: string; path: string }[]
  drives: { name: string; path: string }[]
}> {
  const current = resolve(dir)
  const info = await stat(current).catch(() => null)
  if (!info?.isDirectory()) {
    throw new Error(`Not a directory: ${current}`)
  }

  const entries = await readdir(current, { withFileTypes: true })
  const directories = entries
    .filter((entry) => entry.isDirectory() && !isHidden(entry.name))
    .map((entry) => ({ name: entry.name, path: join(current, entry.name) }))
    .sort((a, b) => a.name.localeCompare(b.name))

  const parent = basename(current) ? resolve(current, '..') : null

  return {
    current,
    parent: parent && parent !== current ? parent : null,
    directories,
    drives: await listDrives(),
  }
}

/**
 * Collect image files directly inside a folder.
 *
 * Only the top level is scanned: images inside subfolders are standalone, so
 * mounting D://Folder1 picks up its own images but never reaches into
 * MoreImageFolder. Probing image headers means two file reads per image, which
 * is slow when done one at a time across a few thousand files, so the per-file
 * probes run through a small worker pool and a large folder finishes in seconds.
 */
export async function scanFolder(root: string): Promise<ScannedFile[]> {
  const base = resolve(root)
  const found: ScannedFile[] = []

  const entries = await readdir(base, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (found.length >= MAX_SCAN_ENTRIES) break
    if (isHidden(entry.name)) continue
    if (!entry.isFile() || !hasImageExtension(entry.name)) continue

    found.push({ path: join(base, entry.name), name: entry.name, sizeBytes: 0, width: null, height: null })
  }

  await pool(CONCURRENCY, found, async (file) => {
    const [info, dims] = await Promise.all([
      stat(file.path).catch(() => null),
      probeImage(file.path).catch(() => null),
    ])
    file.sizeBytes = info?.size ?? 0
    file.width = dims?.width ?? null
    file.height = dims?.height ?? null
  })

  return found
}

/** Run an async mapper over items with a bounded number of concurrent workers. */
async function pool<T>(
  limit: number,
  items: T[],
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let cursor = 0

  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++
      await worker(items[index]!)
    }
  })

  await Promise.all(runners)
}

/** Preview of the size the solver will request for each detected image. */
export function previewSizes(files: ScannedFile[]): { width: number; height: number }[] {
  const { imageSize, aspectRatio } = getSettings()
  return files.map((file) => {
    const source = { width: file.width ?? 1024, height: file.height ?? 1024 }
    return solveRenderSize(source, imageSize, { aspectRatio })
  })
}

/**
 * Re-solve the render size for arbitrary paths against current settings.
 *
 * Used when the size tier or ratio changes while a folder stays mounted: the
 * caller already knows the paths, so it asks for fresh numbers rather than
 * re-walking the tree. A path that cannot be probed solves as a square, the
 * same fallback the scan uses.
 */
export async function previewSizesFor(
  paths: string[],
): Promise<{ width: number; height: number }[]> {
  const { imageSize, aspectRatio } = getSettings()
  const results: { width: number; height: number }[] = new Array(paths.length)

  // Same bounded workers as the scan: a few thousand probes at once would
  // saturate the disk and trip over itself on a spinning drive.
  let cursor = 0
  const worker = async (): Promise<void> => {
    while (cursor < paths.length) {
      const index = cursor++
      const dims = await probeImage(paths[index]!).catch(() => null)
      results[index] = solveRenderSize(
        { width: dims?.width ?? 1024, height: dims?.height ?? 1024 },
        imageSize,
        { aspectRatio },
      )
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, paths.length) }, () => worker()),
  )

  return results
}

function isHidden(name: string): boolean {
  return name.startsWith('.') || name === 'node_modules'
}

async function listDrives(): Promise<{ name: string; path: string }[]> {
  const { readdir: read } = await import('node:fs/promises')
  const roots = await read('C:\\', { withFileTypes: true })
    .then((entries) => entries.filter((e) => e.isDirectory()).map((e) => `${e.name}:\\`))
    .catch(() => ['C:\\'])
  const home = homedir()
  const known = new Set(roots)
  for (const drive of ['C:\\', 'D:\\', 'E:\\', 'F:\\']) {
    const exists = await stat(drive).then(
      (s) => s.isDirectory(),
      () => false,
    )
    if (exists) known.add(drive)
  }
  if (!known.has(home)) known.add(home)
  return [...known].sort().map((path) => ({ name: path, path }))
}