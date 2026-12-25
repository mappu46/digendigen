import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { IMG402_MAX_UPLOAD_BYTES, IMG402_UPLOAD_URL } from './config'
import { withTimeout } from './abort'

/**
 * Upload one local file to img402.dev and return the direct link.
 *
 * A plain multipart/form-data POST with the file in the "file" field, no
 * credentials: the free endpoint needs no account and no API key.
 *
 * Free-tier retention, per img402's docs: images of 1 MB or less are permanent,
 * 1-10 MB are kept 30 days. Reference images only have to outlive the render
 * that is about to use them, so the free tier is enough here.
 */
export async function uploadToImg402(filePath: string, signal?: AbortSignal): Promise<string> {
  const info = await stat(filePath)
  if (info.size > IMG402_MAX_UPLOAD_BYTES) {
    throw new Error(
      `File is ${(info.size / 1024 / 1024).toFixed(1)} MB, over the 10 MB img402 limit`,
    )
  }

  const buffer = await readFile(filePath)
  const fileName = sanitiseFileName(basename(filePath))
  const mime = MIME_BY_EXT[extOf(fileName)] ?? 'application/octet-stream'

  // img402 documents 500 upload_failed as safe to retry, and a transient blip
  // there is worth one more try rather than failing the whole job.
  for (let attempt = 1; ; attempt += 1) {
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(buffer)], { type: mime }), fileName)

    const upstream = await fetch(IMG402_UPLOAD_URL, {
      method: 'POST',
      body: form,
      headers: { 'User-Agent': 'digen-render/1.0' },
      signal: withTimeout(300_000, signal),
    })

    const text = (await upstream.text()).trim()

    if (upstream.status >= 500 && attempt < 2) {
      await new Promise((done) => setTimeout(done, 1500))
      continue
    }

    if (!upstream.ok) {
      throw new Error(`img402.dev HTTP ${upstream.status}: ${describeError(text)}`)
    }

    return pickImageUrl(text)
  }
}

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

function extOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot === -1 ? '' : name.slice(dot).toLowerCase()
}

/**
 * Turn an error body into something readable.
 *
 * img402 replies with `{ "error": "file_too_large", "message": "..." }`; the
 * code matters more than the prose, so both are shown.
 */
function describeError(text: string): string {
  try {
    const data = JSON.parse(text) as { error?: unknown; message?: unknown }
    const code = typeof data.error === 'string' ? data.error : ''
    const message = typeof data.message === 'string' ? data.message : ''
    if (code && message) return `${code} (${message})`
    if (code || message) return code || message
  } catch {
    // Not JSON: fall through to the raw text.
  }
  return text.slice(0, 200)
}

/** Pull the hosted link out of the JSON response, tolerating a plain-text reply. */
function pickImageUrl(text: string): string {
  try {
    const data = JSON.parse(text) as Record<string, unknown>
    for (const key of ['url', 'image_url', 'link']) {
      const value = data[key]
      if (typeof value === 'string' && /^https?:\/\//i.test(value.trim())) {
        return value.trim()
      }
    }
  } catch {
    // Not JSON: fall through to the line scan.
  }

  for (const line of text.split(/\r?\n/)) {
    const candidate = line.trim()
    if (/^https?:\/\//i.test(candidate)) return candidate
  }

  throw new Error(`img402.dev returned no image link: ${text.slice(0, 200)}`)
}

function sanitiseFileName(name: string): string {
  const base = basename(name).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80)
  return base && !base.startsWith('.') ? base : `upload-${Date.now()}.png`
}
