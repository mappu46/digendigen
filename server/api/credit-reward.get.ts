import { getAuth } from '../utils/config'
import { readJson } from '../utils/store'
import type { RewardInfo } from '../utils/digen'

/**
 * Current daily check-in state, read purely from disk.
 *
 * This is a read-only view: nothing is claimed by loading the app. The reward
 * state (last-claim and next-unlock times) is persisted by the POST handler
 * after a claim, so the button's green/gray color and countdown survive a
 * server restart. When nothing has been claimed yet, reward is null and the
 * client treats the bonus as claimable.
 */
export default defineEventHandler(() => {
  if (!getAuth().digenToken) {
    return { reward: null, fetchedAt: null, claimed: false, error: 'Digen token is not set' }
  }

  const saved = readJson<RewardInfo & { updatedAt?: number }>('reward.json')
  return {
    reward: saved ? { credits: saved.credits, lastRewardAt: saved.lastRewardAt, nextRewardAt: saved.nextRewardAt } : null,
    fetchedAt: saved?.updatedAt ?? null,
    claimed: false,
    error: null,
  }
})
