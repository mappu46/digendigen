import { mkdir, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { DIGEN_MAX_UPLOAD_BYTES, getSettings, loadFromDisk } from '../utils/config'
import { stagingDir } from '../utils/renderQueue'
import { hasImageExtension } from '../utils/imageSize'

/**
 * Stage browser-selected files on the server so folder picks and drag-dropped
 * files follow the same path through the queue.
 */
export default defineEventHandler(async (event) => {
  loadFromDisk()

  const query = getQuery(event)
  const rawName = String(query.name || '')
  const fileName = safeName(rawName)
  const extension = extname(fileName).toLowerCase()

  if (!hasImageExtension(fileName)) {
    throw createError({ statusCode: 400, statusMessage: `Unsupported file type: ${fileName}` })
  }

  const body = await readRawBody(event, false)
  if (!body || body.length === 0) {
    throw createError({ statusCode: 400, statusMessage: 'Empty upload' })
  }
  // Generous staging cap: the largest host the queue might use (Digen at 20 MB).
  if (body.length > DIGEN_MAX_UPLOAD_BYTES) {
    throw createError({ statusCode: 413, statusMessage: 'File is over the 20 MB limit' })
  }

  const dir = stagingDir()
  await mkdir(dir, { recursive: true })

  const target = join(dir, `${randomUUID()}_${fileName}`)
  await writeFile(target, body)

  return {
    path: target,
    name: basename(fileName, extension),
    sizeBytes: body.length,
    outputDir: getSettings().outputDir,
  }
})

function safeName(name: string): string {
  const base = basename(name || 'upload.png').replace(/[^a-zA-Z0-9._-]/g, '_')
  return base && !base.startsWith('.') ? base.slice(0, 120) : 'upload.png'
}