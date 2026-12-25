import { loadFromDisk } from '../utils/config'
import { getActiveCount, getQueueState } from '../utils/renderQueue'

loadFromDisk()

export default defineEventHandler(() => ({
  queue: { ...getQueueState(), active: getActiveCount() },
}))