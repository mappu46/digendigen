import { createReadStream, existsSync } from 'node:fs'
import { extname, resolve } from 'node:path'
import { getQuery } from 'h3'

const MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
}

/**
 * Serve a local image for the preview grid. Any path the server can read is
 * allowed, matching the folder-mount feature the app is built around.
 */
export default defineEventHandler((event) => {
  const query = getQuery(event)
  const target = String(query.path || '')

  if (!target) {
    throw createError({ statusCode: 400, statusMessage: 'Missing path' })
  }

  const resolved = resolve(target)
  if (!existsSync(resolved)) {
    throw createError({ statusCode: 404, statusMessage: 'File not found' })
  }

  setHeader(event, 'Content-Type', MIME[extname(resolved).toLowerCase()] || 'application/octet-stream')
  setHeader(event, 'Cache-Control', 'no-store')
  return sendStream(event, createReadStream(resolved))
})