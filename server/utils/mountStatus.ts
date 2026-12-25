import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { existsSync } from 'node:fs'
import { basename, dirname, extname, join, relative, resolve } from 'node:path'
import { DATA_DIR } from './store'

/**
 * Per-folder upload ledger: `status.json`, written into a mounted folder.
 *
 * Rendering an image means uploading it first. Do that blindly and a folder
 * re-rendered ten times puts ten copies of every picture on the host, which is
 * slow and eventually gets the account throttled. This file records the URL an
 * image was already given, so a second render can reuse it instead of uploading
 * again.
 *
 * Shape is deliberately plain, because the point is that a human can read and
 * fix it:
 *
 * ```json
 * [
 *   { "image_name": "cat.png", "status": "uploaded", "url": "https://files.catbox.moe/abc.png" },
 *   { "image_name": "dog.png", "status": "not uploaded", "url": "" }
 * ]
 * ```
 *
 * Like every other file this app keeps, it is re-read on demand rather than
 * cached, so a hand edit takes effect immediately.
 */

export const STATUS_FILE = 'status.json'

export type UploadStatus = 'uploaded' | 'not uploaded'

export interface MountStatusEntry {
  image_name: string
  status: UploadStatus
  url: string
  /** Relative path inside the mounted folder; optional, ignored on read. */
  path?: string
  /** Epoch ms of the upload, so short-lived hosts can expire the link. */
  uploadedAt?: number | null
  /** URL of the upscaled copy of this image, when an upscale pass ran. */
  upscale_url?: string
  /** Epoch ms of the upscaled copy's upload, checked against the same TTL. */
  upscaleUploadedAt?: number | null
  /** Local saved upscaled file, reused to re-upload without upscaling again. */
  upscale_path?: string
  /** Upscale factor the saved copy was made with ('2x' / '4x'). */
  upscale_factor?: string | null
}

/** How many parent directories to search upward for a ledger. */
const MAX_LOOKUP_DEPTH = 6

function statusFileIn(dir: string): string {
  return join(dir, STATUS_FILE)
}

/** True when a ledger already exists in this folder. */
export function hasMountStatus(dir: string): boolean {
  return existsSync(statusFileIn(dir))
}

/**
 * Read a folder's ledger.
 *
 * A missing or unreadable file is an empty ledger, never an error: status.json
 * is metadata, and losing it must not stop a render. Values are normalised on
 * the way in so hand-written spellings still work.
 */
export function readMountStatus(dir: string): MountStatusEntry[] {
  const raw = readRaw(dir)
  if (!raw) return []

  const list = Array.isArray(raw)
    ? raw
    : Array.isArray((raw as { images?: unknown }).images)
      ? (raw as { images: unknown[] }).images
      : []

  const out: MountStatusEntry[] = []
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue
    const row = entry as Record<string, unknown>
    const name = String(row.image_name ?? row.name ?? '').trim()
    if (!name) continue

    const url = typeof row.url === 'string' ? row.url.trim() : ''
    const upscaleUrl = typeof row.upscale_url === 'string' ? row.upscale_url.trim() : ''
    out.push({
      image_name: name,
      // A URL is what actually makes the entry usable, so it decides the status
      // even if someone wrote the two fields inconsistently by hand.
      status: url ? 'uploaded' : 'not uploaded',
      url,
      path: typeof row.path === 'string' && row.path ? row.path : undefined,
      uploadedAt: typeof row.uploadedAt === 'number' && Number.isFinite(row.uploadedAt)
        ? row.uploadedAt
        : null,
      upscale_url: upscaleUrl,
      upscaleUploadedAt:
        typeof row.upscaleUploadedAt === 'number' && Number.isFinite(row.upscaleUploadedAt)
          ? row.upscaleUploadedAt
          : null,
      upscale_path: typeof row.upscale_path === 'string' ? row.upscale_path : '',
      upscale_factor:
        typeof row.upscale_factor === 'string' && row.upscale_factor
          ? row.upscale_factor
          : null,
    })
  }
  return out
}

function readRaw(dir: string): unknown {
  try {
    const text = readFileSync(statusFileIn(dir), 'utf8')
    return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code
    if (code !== 'ENOENT') {
      const reason = error instanceof Error ? error.message : String(error)
      console.warn(`[digen-render] ignoring unreadable ${STATUS_FILE}: ${reason}`)
    }
    return undefined
  }
}

/**
 * Write a ledger, atomically.
 *
 * Temp file plus rename, matching server/utils/store.ts: a crash mid-write must
 * never truncate a ledger that already holds real URLs, because losing it just
 * costs those uploads again.
 */
export function writeMountStatus(dir: string, entries: MountStatusEntry[]): boolean {
  const target = statusFileIn(dir)
  const temp = `${target}.tmp`

  try {
    writeFileSync(temp, `${JSON.stringify(entries, null, 2)}\n`, 'utf8')
    renameSync(temp, target)
    return true
  } catch (error) {
    // A read-only folder, or one on a disconnected drive, is not a reason to
    // fail the mount: the render still works, it just loses the dedupe.
    const reason = error instanceof Error ? error.message : String(error)
    console.warn(`[digen-render] could not write ${target}: ${reason}`)
    return false
  }
}

/**
 * Key an image inside its mounted folder.
 *
 * Relative path where possible, so two files called `cover.png` in different
 * subfolders are recorded separately instead of sharing one URL.
 */
function keyOf(root: string, filePath: string): string {
  const rel = relative(root, filePath).replace(/\\/g, '/')
  return rel && !rel.startsWith('..') ? rel : basename(filePath)
}

/**
 * Reconcile a freshly scanned folder against its existing ledger.
 *
 * Every scanned image gets a row, while URLs already recorded are kept: the
 * whole point of the file is to outlive a re-mount. Rows for images that have
 * since been deleted are dropped so a renamed file does not inherit another
 * one's link.
 */
export function syncMountStatus(
  root: string,
  files: { path: string; name: string }[],
): { entries: MountStatusEntry[]; uploaded: Map<string, string> } {
  const base = resolve(root)
  const previous = new Map<string, MountStatusEntry>()
  for (const entry of readMountStatus(base)) {
    previous.set(entry.path || entry.image_name, entry)
  }

  const entries: MountStatusEntry[] = []
  const uploaded = new Map<string, string>()

  for (const file of files) {
    const key = keyOf(base, file.path)
    const known = previous.get(key) ?? previous.get(basename(file.path))
    // A stale link is treated as no link: the next render uploads again and
    // replaces it. (Digen's own hosting expires reference images quickly.)
    const url = known?.url && isLinkFresh(known) ? known.url : ''

    // The upscaled link follows the same rule, independently of the original.
    // The local upscale file and factor are kept even when the link expires, so
    // the queue can re-upload that copy instead of spending an upscale again.
    const upscaleUrl =
      known?.upscale_url && isUpscaleLinkFresh(known) ? known.upscale_url : ''

    if (url) uploaded.set(file.path, url)
    entries.push({
      image_name: file.name || basename(file.path),
      status: url ? 'uploaded' : 'not uploaded',
      url,
      path: key,
      uploadedAt: url ? (known?.uploadedAt ?? null) : null,
      upscale_url: upscaleUrl,
      upscaleUploadedAt: upscaleUrl ? (known?.upscaleUploadedAt ?? null) : null,
      upscale_path: known?.upscale_path ?? '',
      upscale_factor: known?.upscale_factor ?? null,
    })
  }

  return { entries, uploaded }
}

/**
 * Find the ledger row that describes an image, if any.
 *
 * Checks the image's own folder and then walks upward, because the ledger is
 * written at the folder the user mounted while the image may sit deeper.
 * Returns null as soon as nothing claims the file, which is the common case for
 * drag-and-dropped images.
 */
function findMountEntry(filePath: string): MountStatusEntry | null {
  const target = resolve(filePath)
  let dir = dirname(target)
  let name = basename(target)

  for (let depth = 0; depth < MAX_LOOKUP_DEPTH; depth++) {
    const entries = readMountStatus(dir)
    if (entries.length) {
      const rel = relative(dir, target).replace(/\\/g, '/')
      const hit =
        entries.find((entry) => entry.path === rel) ??
        (name ? entries.find((entry) => entry.image_name === name) : undefined) ??
        entries.find((entry) => entry.image_name === rel)
      if (hit) return hit
    }

    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
    // Above the mount point a basename match would be wrong, so only the
    // relative-path form may match from here on.
    name = ''
  }

  return null
}

/** Find the URL an image was already given, if any. */
export function findUploadedUrl(filePath: string): string | null {
  const hit = findMountEntry(filePath)
  if (hit?.url && isLinkFresh(hit)) return hit.url
  return null
}

export interface UpscaleRecord {
  /** Fresh image-host link for the upscaled copy, or '' when expired/missing. */
  url: string
  /** Local saved upscaled file, if the ledger knows one. */
  path: string
  /** Factor the saved copy was made with, or null. */
  factor: string | null
}

/**
 * Find the upscale record for an image.
 *
 * Returns the local path and factor even when the host link has expired: the
 * queue re-uploads that saved file instead of running the upscale model again.
 */
export function findUpscaleRecord(filePath: string): UpscaleRecord | null {
  const hit = findMountEntry(filePath)
  if (!hit?.upscale_url && !hit?.upscale_path && !hit?.upscale_factor) return null

  return {
    url: hit.upscale_url && isUpscaleLinkFresh(hit) ? hit.upscale_url : '',
    path: hit.upscale_path ?? '',
    factor: hit.upscale_factor ?? null,
  }
}

/**
 * True when a recorded link is still young enough to trust.
 *
 * Digen's own hosting keeps a reference image for a short while, so a ledger
 * row recorded by this app (which always stamps uploadedAt) older than the
 * TTL — data/settings.json `uploadReuseTtlMs`, default 5 minutes — must not
 * be reused: handing Digen a dead link just fails the render.
 *
 * A row without uploadedAt (hand-written ledger, or one from an older
 * version) is treated as fresh: its age is unknown, and hand-written rows
 * usually point at a permanent host like catbox.
 */
function isLinkFresh(entry: MountStatusEntry): boolean {
  return isUploadFresh(entry.uploadedAt)
}

/** Same TTL check for the upscaled copy's own upload stamp. */
function isUpscaleLinkFresh(entry: MountStatusEntry): boolean {
  return isUploadFresh(entry.upscaleUploadedAt)
}

function isUploadFresh(uploadedAt: number | null | undefined): boolean {
  if (!uploadedAt) return true
  const ttl = uploadReuseTtlMs()
  if (ttl <= 0) return true
  return Date.now() - uploadedAt < ttl
}

/** Default link lifetime for reused uploads: 5 minutes. */
export const DEFAULT_UPLOAD_TTL_MS = 5 * 60 * 1000

/**
 * The reuse TTL in ms, read live from data/settings.json (`uploadReuseTtlMs`).
 *
 * 0 or a negative value disables expiry entirely (links are reused forever).
 * The file is re-read on every check, so a hand edit takes effect at once.
 */
export function uploadReuseTtlMs(): number {
  try {
    const raw = readFileSync(join(DATA_DIR, 'settings.json'), 'utf8')
    const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw
    const parsed = JSON.parse(text) as { uploadReuseTtlMs?: unknown }
    const value = Number(parsed.uploadReuseTtlMs)
    if (Number.isFinite(value) && value >= 0) return value
  } catch {
    // Missing or unreadable settings file: fall through to the default.
  }
  return DEFAULT_UPLOAD_TTL_MS
}

/**
 * Record that an image has been uploaded.
 *
 * Rewrites the ledger in the image's own folder when one is there, so the entry
 * sits next to the file it describes; otherwise the nearest parent that already
 * has a ledger is updated.
 */
export function recordUpload(filePath: string, url: string): boolean {
  if (!url) return false

  const target = resolve(filePath)
  const name = basename(target)
  const ownDir = dirname(target)

  const dir = nearestLedgerDir(ownDir) ?? ownDir

  const entries = readMountStatus(dir)
  const rel = relative(dir, target).replace(/\\/g, '/')
  const existing = entries.find((entry) => entry.path === rel || entry.image_name === name)

  if (existing) {
    existing.url = url
    existing.status = 'uploaded'
    existing.uploadedAt = Date.now()
  } else {
    entries.push({
      image_name: name,
      status: 'uploaded',
      url,
      path: rel,
      uploadedAt: Date.now(),
      upscale_url: '',
      upscaleUploadedAt: null,
      upscale_path: '',
      upscale_factor: null,
    })
  }

  return writeMountStatus(dir, entries)
}

/**
 * Record the uploaded link of an image's upscaled copy.
 *
 * The local file path and factor ride along so a later render whose link has
 * expired can re-upload the saved copy without paying for the upscale model
 * again. The link itself is checked against the same `uploadReuseTtlMs` as a
 * normal upload.
 */
export function recordUpscaleUpload(
  filePath: string,
  input: { url: string; path: string; factor: string },
): boolean {
  if (!input.url) return false

  const target = resolve(filePath)
  const name = basename(target)
  const ownDir = dirname(target)
  const dir = nearestLedgerDir(ownDir) ?? ownDir

  const entries = readMountStatus(dir)
  const rel = relative(dir, target).replace(/\\/g, '/')
  const existing = entries.find((entry) => entry.path === rel || entry.image_name === name)

  if (existing) {
    existing.upscale_url = input.url
    existing.upscaleUploadedAt = Date.now()
    existing.upscale_path = input.path
    existing.upscale_factor = input.factor
  } else {
    entries.push({
      image_name: name,
      status: 'not uploaded',
      url: '',
      path: rel,
      uploadedAt: null,
      upscale_url: input.url,
      upscaleUploadedAt: Date.now(),
      upscale_path: input.path,
      upscale_factor: input.factor,
    })
  }

  return writeMountStatus(dir, entries)
}

/**
 * The nearest folder at or above `dir` that already has a ledger, or null.
 *
 * Used so an upload is appended to the ledger the user can actually find,
 * rather than starting a second one in some deep subfolder.
 */
function nearestLedgerDir(dir: string): string | null {
  let current = resolve(dir)

  for (let depth = 0; depth < MAX_LOOKUP_DEPTH; depth++) {
    if (hasMountStatus(current)) return current
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }

  return null
}

/** Sort key helper: name without extension, for stable ledger ordering. */
export function baseName(name: string): string {
  return extname(name) ? name.slice(0, -extname(name).length) : name
}
