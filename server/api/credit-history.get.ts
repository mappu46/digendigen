import { getAuth } from '../utils/config'
import { fetchCreditHistory } from '../utils/digen'

/**
 * Credit usage history from Digen, matching the /en/credits page.
 *
 * Returns the most recent bills. The client shows them in a scrollable list
 * and can load older pages by passing `page`. The Digen endpoint is 0-based
 * and newest-first.
 */
export default defineEventHandler(async (event) => {
  if (!getAuth().digenToken) {
    return { list: [], total: 0, page: 0, pageSize: 20, error: 'Digen token is not set' }
  }

  const query = getQuery(event)
  const page = Math.max(0, Number(query.page) || 0)
  const pageSize = Math.min(50, Math.max(1, Number(query.pageSize) || 20))

  try {
    const data = await fetchCreditHistory(page, pageSize)
    return { ...data, page, pageSize, error: null }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { list: [], total: 0, page, pageSize, error: message }
  }
})
