import {
  getModelCollection,
  getModelSyncState,
  getPromptCollection,
  getSettings,
  loadFromDisk,
  publicSettings,
} from '../utils/config'
import { getActiveCount, getQueueState } from '../utils/renderQueue'

export default defineEventHandler(() => {
  loadFromDisk()

  return {
    settings: publicSettings(),
    prompts: getPromptCollection(),
    models: getModelCollection(),
    modelSync: getModelSyncState(),
    queue: { ...getQueueState(), active: getActiveCount() },
  }
})
