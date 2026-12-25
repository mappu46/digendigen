import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { rename, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

/**
 * Small JSON-file store.
 *
 * Everything the user configures (credentials, prompts, models, settings) lives in
 * `data/*.json` so it survives a server restart. Writes go to a temp file first and
 * are then renamed, so a crash mid-write cannot leave a truncated file behind.
 */

export const DATA_DIR = resolve(process.env.DIGEN_DATA_DIR || join(process.cwd(), 'data'))

export const FILES = {
  auth: 'auth.json',
  prompts: 'prompt.json',
  models: 'models.json',
  settings: 'settings.json',
  headers: 'digen_request_header.json',
  outputDestinations: 'output_destination.json',
  reward: 'reward.json',
} as const

export type StoreFile = (typeof FILES)[keyof typeof FILES]

export function filePath(name: StoreFile): string {
  return join(DATA_DIR, name)
}

/** Read and parse a JSON file, returning undefined when it is missing or unreadable. */
export function readJson<T>(name: StoreFile): T | undefined {
  try {
    const raw = readFileSync(filePath(name), 'utf8')
    // Windows editors and PowerShell's Set-Content -Encoding utf8 write a BOM,
    // which JSON.parse rejects outright. Strip it or the file looks corrupt.
    const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw
    return JSON.parse(text) as T
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code
    if (code !== 'ENOENT') {
      const reason = error instanceof Error ? error.message : String(error)
      console.warn(`[digen-render] ignoring unreadable ${name}: ${reason}`)
    }
    return undefined
  }
}

function serialise(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

interface WriteOptions {
  /** Leave an existing file untouched. Used when seeding defaults. */
  skipIfExists?: boolean
}

/** Write JSON via a temp file and a rename, so readers never see a partial file. */
export async function writeJson(name: StoreFile, value: unknown): Promise<void> {
  mkdirSync(DATA_DIR, { recursive: true })

  const target = filePath(name)
  const temp = `${target}.tmp`

  await writeFile(temp, serialise(value), 'utf8')
  await rename(temp, target)
}

/** Synchronous variant, for start-up paths that seed default files. */
export function writeJsonSync(
  name: StoreFile,
  value: unknown,
  options: WriteOptions = {},
): void {
  mkdirSync(DATA_DIR, { recursive: true })

  const target = filePath(name)
  if (options.skipIfExists && existsSync(target)) return

  const temp = `${target}.tmp`

  writeFileSync(temp, serialise(value), 'utf8')
  renameSync(temp, target)
}
