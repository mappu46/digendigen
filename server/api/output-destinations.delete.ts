import { loadFromDisk, removeOutputDestination } from '../utils/config'

loadFromDisk()

export default defineEventHandler(async (event) => {
  const body = await readBody<{ path?: string }>(event)
  const raw = String(body?.path || '').trim()
  if (!raw) {
    throw createError({ statusCode: 400, statusMessage: 'A folder path is required' })
  }

  if (!removeOutputDestination(raw)) {
    throw createError({ statusCode: 404, statusMessage: 'Destination not found' })
  }

  return { ok: true }
})
