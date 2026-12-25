import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import {
  clearAuth,
  loadFromDisk,
  patchSettings,
  publicSettings,
  setAuth,
} from '../utils/config'

loadFromDisk()

interface SettingsBody {
  digenToken?: string
  clearAuth?: boolean
  outputDir?: string
  /** Where upscaled source copies go. Blank means `<outputDir>/upscaled`. */
  upscaleDir?: string
  sourceDir?: string
  prompt?: string
  promptId?: string | null
  model?: string
  imageSize?: string
  /** Ratio id from RATIO_OPTIONS, or 'auto'. */
  aspectRatio?: string
  /** When true, render from the prompt alone (no source image). */
  textToImage?: boolean
  /** Upscale pass before rendering: 'normal' (off), '2x', or '4x'. */
  upscale?: string
  loraId?: string
  strength?: string
  /** Which image host uploads go through. */
  uploadProvider?: string
  concurrency?: number
  pollIntervalMs?: number
  timeoutMs?: number
  /** Images Digen generates per submit (text-to-image default). */
  batchSize?: number
}

export default defineEventHandler(async (event) => {
  const body = await readBody<SettingsBody>(event)
  if (!body || typeof body !== 'object') {
    throw createError({ statusCode: 400, statusMessage: 'Expected a JSON body' })
  }

  const patch: Record<string, unknown> = {}

  for (const key of [
    'outputDir',
    'upscaleDir',
    'sourceDir',
    'prompt',
    'model',
    'imageSize',
    'aspectRatio',
    'loraId',
    'strength',
    'uploadProvider',
  ] as const) {
    const value = body[key]
    if (typeof value === 'string') patch[key] = value
  }

  if (body.promptId === null || typeof body.promptId === 'string') {
    patch.promptId = body.promptId
  }

  if (typeof body.textToImage === 'boolean') {
    patch.textToImage = body.textToImage
  }

  if (typeof body.upscale === 'string') {
    patch.upscale = body.upscale
  }

  for (const key of ['concurrency', 'pollIntervalMs', 'timeoutMs', 'batchSize'] as const) {
    if (typeof body[key] === 'number') patch[key] = body[key]
  }

  // Fail loudly on a bad output path rather than at download time.
  if (typeof patch.outputDir === 'string' && patch.outputDir.trim()) {
    const dir = resolve(patch.outputDir.trim())
    const info = await stat(dir).catch(() => null)
    if (info && !info.isDirectory()) {
      throw createError({ statusCode: 400, statusMessage: `Output path is not a folder: ${dir}` })
    }
    patch.outputDir = dir
  }

  // Same treatment for the upscale folder. Blank is valid: it means the
  // automatic `<outputDir>/upscaled` location.
  if (typeof patch.upscaleDir === 'string') {
    const wanted = patch.upscaleDir.trim()
    if (!wanted) {
      patch.upscaleDir = ''
    } else {
      const dir = resolve(wanted)
      const info = await stat(dir).catch(() => null)
      if (info && !info.isDirectory()) {
        throw createError({ statusCode: 400, statusMessage: `Upscale path is not a folder: ${dir}` })
      }
      patch.upscaleDir = dir
    }
  }

  patchSettings(patch as never)

  if (body.clearAuth === true) {
    clearAuth()
  } else {
    const auth: Record<string, string> = {}
    if (typeof body.digenToken === 'string') auth.digenToken = body.digenToken
    if (Object.keys(auth).length) setAuth(auth)
  }

  return { settings: publicSettings() }
})
