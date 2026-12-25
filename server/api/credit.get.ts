import { getAuth } from '../utils/config'
import { fetchCredit, getCachedCredit } from '../utils/digen'

export default defineEventHandler(async () => {
  if (!getAuth().digenToken) {
    return { credit: null, fetchedAt: null, error: 'Digen token is not set' }
  }

  try {
    const info = await fetchCredit()
    return { credit: info, fetchedAt: Date.now(), error: null }
  } catch (error) {
    // Fall back to the last known numbers so the badge still shows something.
    const cached = getCachedCredit()
    const message = error instanceof Error ? error.message : String(error)
    if (cached) return { credit: cached.info, fetchedAt: cached.fetchedAt, error: message }
    return { credit: null, fetchedAt: null, error: message }
  }
})
