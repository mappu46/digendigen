import { readFile, stat } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { DIGEN_MAX_UPLOAD_BYTES, DIGEN_UPLOAD_URL, getAuth } from './config'
import { authHeaders } from './digen'
import { withTimeout } from './abort'

/**
 * Upload one local file through Digen's own reference-image host.
 *
 * This is the same call the Digen image editor's (+) button makes:
 * multipart POST /v1/tools/upload with `format`, `file`, and
 * `location=img_ref`. The response carries several variants; the unsigned
 * `imageUrl` is preferred over the signed `*V1` links because signed links
 * expire after 24 hours, while a status.json entry is meant to outlive a day.
 */

const UPLOAD_TIMEOUT_MS = 300_000

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
}

const FORMAT_BY_EXT: Record<string, string> = {
  '.png': 'png',
  '.jpg': 'jpg',
  '.jpeg': 'jpg',
  '.webp': 'webp',
}

export async function uploadToDigen(filePath: string, signal?: AbortSignal): Promise<string> {
  const extension = extname(filePath).toLowerCase()
  const mime = MIME_BY_EXT[extension]
  const format = FORMAT_BY_EXT[extension]

  if (!mime || !format) {
    throw new Error(
      `Digen hosting accepts JPEG, PNG, or WebP only (got ${extension || 'no extension'})`,
    )
  }

  const info = await stat(filePath)
  if (info.size > DIGEN_MAX_UPLOAD_BYTES) {
    throw new Error(
      `File is ${(info.size / 1024 / 1024).toFixed(1)} MB, over the 20 MB Digen limit`,
    )
  }

  const buffer = await readFile(filePath)
  const fileName = basename(filePath)

  const form = new FormData()
  form.append('format', format)
  form.append('file', new Blob([new Uint8Array(buffer)], { type: mime }), fileName)
  form.append('location', 'img_ref')

  const headers = authHeaders()
  // The replay file may carry a captured JSON Content-Type; fetch must set the
  // multipart boundary itself or the body is unreadable upstream.
  for (const key of Object.keys(headers)) {
    const lower = key.toLowerCase()
    if (lower === 'content-type' || lower === 'content-length') delete headers[key]
  }

  headers['Digen-SessionID'] = sessionId()
  headers['Digen-Platform'] = headers['Digen-Platform'] || 'web'
  headers['Digen-Language'] = headers['Digen-Language'] || 'en'

  const upstream = await fetch(DIGEN_UPLOAD_URL, {
    method: 'POST',
    headers,
    body: form,
    signal: withTimeout(UPLOAD_TIMEOUT_MS, signal),
  })

  const text = await upstream.text()
  if (!upstream.ok) {
    throw new Error(`Digen upload HTTP ${upstream.status}: ${text.slice(0, 300)}`)
  }

  let body: {
    data?: Record<string, unknown>
    errCode?: number
    errMsg?: string
  }
  try {
    body = JSON.parse(text) as typeof body
  } catch {
    throw new Error(`Digen upload returned an unreadable response: ${text.slice(0, 200)}`)
  }

  if (typeof body.errCode === 'number' && body.errCode !== 0) {
    throw new Error(`Digen upload failed (${body.errCode}): ${body.errMsg || 'unknown error'}`)
  }

  const data = body.data ?? {}
  for (const key of ['imageUrl', 'imageUrlV1', 'showImageUrlV1', 'showImageUrl']) {
    const value = data[key]
    if (typeof value === 'string' && /^https?:\/\//i.test(value)) return value
  }

  throw new Error(`Digen upload returned no image URL: ${text.slice(0, 200)}`)
}

/** Session header value shaped like the one the Digen web app sends. */
function sessionId(): string {
  const { digenToken } = getAuth()
  const userId = digenToken.split(':')[1] || 'digen-render'
  return `${userId}_${randomUUID()}`
}
