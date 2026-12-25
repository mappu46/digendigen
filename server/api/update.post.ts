import { installUpdate } from '../utils/updater'

export default defineEventHandler(async (event) => {
  // Another website cannot send a custom header without a CORS preflight,
  // which this route never allows.
  if (getRequestHeader(event, 'x-digen-update') !== '1') {
    throw createError({ statusCode: 403, statusMessage: 'Forbidden' })
  }

  const version = await installUpdate()

  // Let the reply reach the browser, then exit so the launcher can swap files.
  setTimeout(() => process.exit(0), 500)
  return { version }
})
