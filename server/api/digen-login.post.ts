import { setAuth } from '../utils/config'

/**
 * One-click login: the bookmarklet running on digen.ai reads the session
 * cookie (HttpOnly, so only that origin can see it) and POSTs it here.
 *
 * Single-user localhost tool, so any origin may call this; the token it
 * carries is the user's own session anyway.
 */
export default defineEventHandler(async (event) => {
  setHeader(event, 'Access-Control-Allow-Origin', '*')

  const body = await readBody<{ token?: unknown }>(event)
  const token = typeof body?.token === 'string' ? body.token.trim() : ''

  // Shape check: hex:userId:expiry[:extra]. Rejects HTML, headers.json dumps,
  // and other paste mistakes before they clobber a working credential.
  if (!/^[0-9a-fA-F]+:\d+:\d+/.test(token)) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Not a valid Digen-Token (expected hex:userId:expiry:...)',
    })
  }

  const parts = token.split(':')
  const userId = parts[1] || ''
  const expirySeconds = Number(parts[2])

  setAuth({ digenToken: token })

  return {
    ok: true,
    userId,
    expiredAt: Number.isFinite(expirySeconds) && expirySeconds > 0
      ? expirySeconds * 1000
      : null,
  }
})
