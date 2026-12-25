import { getAuth } from '../utils/config'
import { claimDailyReward } from '../utils/digen'
import { writeJsonSync } from '../utils/store'

/**
 * Claim the daily check-in bonus.
 *
 * The client only calls this when the button is green (the 24h window has
 * elapsed). The claim is persisted to data/reward.json so the read-only GET
 * handler can report the new cooldown (gray) state after a restart.
 */
export default defineEventHandler(async () => {
  if (!getAuth().digenToken) {
    throw createError({ statusCode: 400, statusMessage: 'Digen token is not set' })
  }

  const { info, claimed } = await claimDailyReward()
  writeJsonSync('reward.json', { ...info, updatedAt: Date.now() })
  return { reward: info, fetchedAt: Date.now(), claimed, error: null }
})
