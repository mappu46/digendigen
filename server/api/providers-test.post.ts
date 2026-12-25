import { UPLOAD_PROVIDERS, type UploadProviderId } from '../utils/config'
import { probeProvider } from '../utils/providers'

/**
 * Probe one upload host for liveness, behind the panel's Test button.
 *
 * POST body: { "provider": "img402" | "digen" }. Without a body every
 * configured provider is probed, which is what the panel uses to draw its
 * status dots on load.
 */
export default defineEventHandler(async (event) => {
  const body = await readBody<{ provider?: string }>(event).catch(() => null)

  let wanted = UPLOAD_PROVIDERS.map((provider) => provider.id)
  if (body && typeof body.provider === 'string') {
    const id = body.provider.trim() as UploadProviderId
    if (!UPLOAD_PROVIDERS.some((provider) => provider.id === id)) {
      throw createError({ statusCode: 400, statusMessage: `Unknown provider: ${id}` })
    }
    wanted = [id]
  }

  const results = await Promise.all(wanted.map((id) => probeProvider(id)))
  return { results }
})
