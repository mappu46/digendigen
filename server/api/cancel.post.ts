import { cancelJobs, cancelQueue, getQueueState } from '../utils/renderQueue'

interface CancelBody {
  ids?: string[]
  id?: string | null
}

export default defineEventHandler(async (event) => {
  let body: CancelBody = {}
  try {
    body = await readBody(event)
  } catch {}

  const ids = Array.isArray(body?.ids) ? body.ids : body?.id ? [body.id] : []

  if (ids.length) {
    const count = cancelJobs(ids)
    return { queue: getQueueState(), cancelled: count }
  }
  cancelQueue()
  return { queue: getQueueState(), cancelled: undefined }
})
