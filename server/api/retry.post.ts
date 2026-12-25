import { getQueueState, retryFailed, startQueue } from '../utils/renderQueue'
import { isInstallingUpdate } from '../utils/updater'

export default defineEventHandler(async (event) => {
  if (isInstallingUpdate()) {
    throw createError({ statusCode: 409, statusMessage: 'An update is being installed' })
  }
  const body = await readBody<{ ids?: string[] }>(event).catch(() => ({ ids: [] as string[] }))
  const retried = retryFailed(Array.isArray(body?.ids) ? body.ids : undefined)
  if (retried.length) startQueue()
  return { retried: retried.length, queue: getQueueState() }
})