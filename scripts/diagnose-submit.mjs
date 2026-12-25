/**
 * One-shot diagnostic for the Digen submit endpoint.
 *
 * Usage: node scripts/diagnose-submit.mjs [variant]
 * Talks to the REAL api.digen.ai using data/auth.json + data/digen_request_header.json.
 * Findings so far (2026-10-07):
 *   - strength must be a string (number => errCode 4000 unmarshal error)
 *   - image_size is required ('' => errCode 4000 validation error)
 *   - a Digen-Sessionid header is required (none => errCode 4004 "session can't be nil")
 *   - a Digen-Token header is required (none => errCode 4005 "token can't be nil")
 *   - the old hardcoded `code` session value is REJECTED with errCode 4002
 *     "sys error"; omitting it (or sending "") succeeds. Fixed in the app.
 * Variants:
 *   A  app-exact payload with full replayed headers (baseline)
 *   B  strength as number
 *   D  minimal headers (no replay file)
 *   F  no reference_images
 *   S  catbox-hosted reference image
 *   T  no `code` field           <- proves the 4002 fix
 *   V  minimal headers + sessionid only
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const variant = process.argv[2] || 'A'
const root = process.cwd()

const auth = JSON.parse(readFileSync(join(root, 'data', 'auth.json'), 'utf8'))
const settings = JSON.parse(readFileSync(join(root, 'data', 'settings.json'), 'utf8'))

let headers = { 'Content-Type': 'application/json' }

try {
  const replay = JSON.parse(
    readFileSync(join(root, 'data', 'digen_request_header.json'), 'utf8'),
  )
  for (const [key, value] of Object.entries(replay)) {
    if (typeof value !== 'string') continue
    if (key.toLowerCase() === 'digen-token') continue
    headers[key] = value
  }
} catch {
  console.log('(no header replay file, using minimal headers)')
}

if (variant === 'D' || variant === 'V') {
  headers = { 'Content-Type': 'application/json' }
}
if (variant === 'V') {
  headers['Digen-Sessionid'] = '00000000-0000-0000-0000-000000000000'
}

for (const name of ['content-length', 'accept-encoding', ':authority', ':method', ':path', ':scheme']) {
  delete headers[name]
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === name) delete headers[key]
  }
}
headers['Digen-Token'] = auth.digenToken.trim()

const IMG = 'https://upload.wikimedia.org/wikipedia/commons/thumb/3/3a/Cat03.jpg/640px-Cat03.jpg'

const payload = {
  image_size: settings.imageSize || '1K',
  width: 1024,
  height: 1024,
  lora_id: settings.loraId || '',
  prompt: 'a red apple on a wooden table',
  batch_size: 1,
  strength: String(settings.strength ?? '0.9'),
  model: settings.model || 'flux2-klein',
  reference_images: [{ image_url: IMG }],
}

if (variant === 'B') payload.strength = Number(payload.strength)
if (variant === 'F') payload.reference_images = []
if (variant === 'S') {
  payload.reference_images = [{ image_url: 'https://files.catbox.moe/0q0q1l.jpg' }]
}

console.log(`--- variant ${variant} ---`)
console.log('model:', payload.model, '| strength:', JSON.stringify(payload.strength))
console.log('headers sent:', Object.keys(headers).join(', '))

const response = await fetch('https://api.digen.ai/v2/tools/text_to_image', {
  method: 'POST',
  headers,
  body: JSON.stringify(payload),
  signal: AbortSignal.timeout(120_000),
})

const text = await response.text()
console.log('HTTP', response.status)
try {
  console.log('body:', JSON.stringify(JSON.parse(text), null, 2))
} catch {
  console.log('body (raw):', text.slice(0, 800))
}
