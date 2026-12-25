/**
 * Manual verification run against the stub API.
 * Usage: set DIGEN_API_BASE / CATBOX_API_URL, then node scripts/verify.mjs
 */
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const APP = process.env.APP_URL || 'http://localhost:3000'
const STUB = process.env.STUB_URL || 'http://localhost:8787'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function api(path, body, method = 'POST') {
  const res = await fetch(`${APP}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`${path} -> ${res.status} ${text}`)
  return text ? JSON.parse(text) : null
}

const workDir = join(tmpdir(), 'digen-verify')
const outDir = join(workDir, 'out')
await rm(workDir, { recursive: true, force: true })
await mkdir(outDir, { recursive: true })

const images = []
for (const name of ['v1_slow', 'v2_fast', 'v3_fast', 'v4_fast']) {
  const file = join(workDir, `${name}.png`)
  await writeFile(file, PNG)
  images.push(file)
}

await fetch(`${STUB}/__reset`, { method: 'POST' })
await api('/api/clear')
await api('/api/settings', {
  prompt: 'verify prompt',
  model: 'flux2-klein',
  imageSize: '1K',
  concurrency: 2,
  pollIntervalMs: 1000,
})

console.log('scan:', (await api('/api/scan', { path: workDir })).count, 'images found')
console.log('starting', images.length, 'renders')
await api('/api/render', { mode: 'multi', paths: images })

const deadline = Date.now() + 40_000
while (Date.now() < deadline) {
  const { queue } = await api('/api/queue', undefined, 'GET')
  const active = queue.jobs
    .filter((j) => !['pending', 'done', 'failed', 'cancelled'].includes(j.status))
    .map((j) => j.name)
  console.log(
    `slots=${queue.active} active=[${active.join(',')}] done=${queue.jobs.filter((j) => j.status === 'done').length}`,
  )
  if (queue.jobs.length && queue.jobs.every((j) => ['done', 'failed'].includes(j.status))) break
  await sleep(1000)
}

const { queue } = await api('/api/queue', undefined, 'GET')
const stats = await (await fetch(`${STUB}/__stats`)).json()

console.log('\njobs:')
for (const job of queue.jobs) {
  console.log(`  ${job.name.padEnd(10)} ${job.status.padEnd(6)} ${job.width}x${job.height} -> ${job.outputPath ?? job.error}`)
}
console.log('\npeak concurrent renders on server:', stats.inflight.peak)
console.log('submits:', stats.timeline.filter((e) => e.event === 'submit').length)
console.log('output files:', await readdir(outDir))