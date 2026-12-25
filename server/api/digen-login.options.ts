import { defineEventHandler, setHeader, setResponseStatus } from 'h3'

/**
 * Preflight for the digen.ai bookmarklet: Nitro answers OPTIONS itself and
 * never reaches digen-login.post.ts, so the CORS headers live here.
 */
export default defineEventHandler((event) => {
  setHeader(event, 'Access-Control-Allow-Origin', '*')
  setHeader(event, 'Access-Control-Allow-Methods', 'POST, OPTIONS')
  setHeader(event, 'Access-Control-Allow-Headers', 'Content-Type')
  setResponseStatus(event, 204)
  return ''
})
