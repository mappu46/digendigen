import { getAuth, loadFromDisk, replaceModels, setModelSyncState } from '../utils/config'
import { fetchImageModels } from '../utils/digen'

/**
 * Mirror the digen.ai model catalogue at server start-up.
 *
 * The list comes from the same endpoint the website uses, so data/models.json
 * matches what digen.ai offers right now without manual edits. Failure keeps
 * whatever models.json already holds (or the seeded defaults) and the failure
 * is reported through /api/state instead of blocking the boot.
 */
async function syncModels(): Promise<void> {
  setModelSyncState({ status: 'syncing', error: null })
  try {
    const remote = await fetchImageModels()
    const entries = remote.map((model) => ({
      id: model.value,
      label: model.label,
      hint: model.description_en || model.description || '',
    }))
    const count = replaceModels(entries).length
    setModelSyncState({ status: 'ok', syncedAt: Date.now(), error: null })
    console.log(`[digen-render] synced ${count} image models from digen.ai`)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    setModelSyncState({ status: 'failed', error: message })
    console.warn(`[digen-render] model sync failed, keeping local list: ${message}`)
  }
}

export default defineNitroPlugin(() => {
  loadFromDisk()

  // This endpoint needs no auth, but the token gates whether we are set up at
  // all; without one the UI keeps the fallback list and shows why.
  if (!getAuth().digenToken) {
    setModelSyncState({ status: 'failed', error: 'Digen token is not set' })
    return
  }
  void syncModels()
})
