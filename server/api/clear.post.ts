import { clearFinished, getQueueState } from '../utils/renderQueue'

export default defineEventHandler(() => {
  clearFinished()
  return { queue: getQueueState() }
})