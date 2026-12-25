import {
  getAuth,
  getPromptCollection,
  getSettings,
  loadFromDisk,
  patchSettings,
} from '../utils/config'
import { enqueueJobs, getQueueState, startQueue } from '../utils/renderQueue'
import { isInstallingUpdate } from '../utils/updater'

loadFromDisk()

interface StartBody {
  mode?: 'single' | 'multi' | 'folder'
  paths?: string[]
  selected?: string[]
  /** Overrides the stored text-to-image toggle for this request. */
  textToImage?: boolean
  /** Batch size for the text-to-image job, or the default for img2img. */
  batchSize?: number
  /** Per-image batch sizes, keyed by path: img2img can differ per image. */
  batchSizes?: Record<string, number>
}

export default defineEventHandler(async (event) => {
  const body = await readBody<StartBody>(event)
  const settings = getSettings()

  if (isInstallingUpdate()) {
    throw createError({ statusCode: 409, statusMessage: 'An update is being installed' })
  }

  if (!getAuth().digenToken) {
    throw createError({ statusCode: 400, statusMessage: 'Set your Digen token first' })
  }

  // Resolve the prompt the same way the UI does: a selected prompt id wins,
  // falling back to the raw prompt text. A hand-edited settings.json can leave
  // prompt empty while promptId still points at a saved entry.
  let prompt = settings.prompt
  if (settings.promptId) {
    const saved = getPromptCollection().find((item) => item.id === settings.promptId)
    if (saved) prompt = saved.prompt
  }

  if (!prompt.trim()) {
    throw createError({ statusCode: 400, statusMessage: 'Set a prompt first' })
  }
  if (prompt !== settings.prompt) patchSettings({ prompt })

  // The checkbox is authoritative when it is sent, so a stale settings.json
  // cannot flip the mode out from under the button the user just pressed.
  if (typeof body?.textToImage === 'boolean' && body.textToImage !== settings.textToImage) {
    patchSettings({ textToImage: body.textToImage })
  }

  const mode = body?.mode || 'single'
  const selected = Array.isArray(body?.selected) ? body.selected : []
  const paths = Array.isArray(body?.paths) ? body.paths : []

  // Text-to-image renders from the prompt alone: no images, no upload. Its
  // batch size comes from the input next to the checkbox. Img2img takes the
  // per-image column value when the UI sent one, else the setting.
  const defaultBatch = Math.max(1, Math.floor(Number(body?.batchSize)) || settings.batchSize)
  const perPath = body?.batchSizes && typeof body.batchSizes === 'object' ? body.batchSizes : {}

  // The resolved prompt travels with each input so the queue never re-reads
  // settings.prompt and picks the wrong version.
  const inputs = settings.textToImage
    ? [{ textToImage: true, batchSize: defaultBatch, prompt }]
    : (selected.length ? selected : paths).map((path) => ({
        sourcePath: path,
        batchSize: Math.max(1, Math.floor(Number(perPath[path])) || defaultBatch),
        prompt,
      }))

  if (inputs.length === 0) {
    throw createError({ statusCode: 400, statusMessage: 'No images selected' })
  }

  if (!settings.textToImage && mode === 'single' && inputs.length > 1) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Single mode renders one image. Use batch mode for several.',
    })
  }

  const jobs = await enqueueJobs(inputs)
  startQueue()

  return { started: jobs.length, queue: getQueueState() }
})
