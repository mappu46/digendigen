import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { addOutputDestination, loadFromDisk } from '../utils/config'

loadFromDisk()

export default defineEventHandler(async (event) => {
  const body = await readBody<{ path?: string; name?: string }>(event)
  const raw = String(body?.path || '').trim()
  if (!raw) {
    throw createError({ statusCode: 400, statusMessage: 'A folder path is required' })
  }

  const dir = resolve(raw)
  const info = await stat(dir).catch(() => null)
  if (!info) {
    throw createError({ statusCode: 400, statusMessage: `Folder does not exist: ${dir}` })
  }
  if (!info.isDirectory()) {
    throw createError({ statusCode: 400, statusMessage: `Path is not a folder: ${dir}` })
  }

  return { destination: addOutputDestination(dir, body?.name) }
})
