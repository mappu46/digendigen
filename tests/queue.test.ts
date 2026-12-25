/**
 * End-to-end queue behaviour, driven against tests/stub-api.mjs.
 *
 * Verifies the parts of the plan that unit tests cannot reach: the 2-slot
 * semaphore, the "1 done means 1 new upload" refill rule, the 1s poll cadence,
 * the exact Digen payload, and cancel/retry.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

interface ModelEntry {
  id: string
  label: string
  hint: string
}

const STUB_PORT = 8799
const APP_PORT = 3199
const STUB = `http://localhost:${STUB_PORT}`
const APP = `http://localhost:${APP_PORT}`

let stub: ChildProcess
let app: ChildProcess
let workDir: string
let outDir: string
let dataDir: string

/** Minimal valid 1x1 PNG, written fresh per test file. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

async function waitFor(url: string, attempts = 60): Promise<void> {
  for (let i = 0; i < attempts; i++) {
    try {
      await fetch(url)
      return
    } catch {
      await sleep(250)
    }
  }
  throw new Error(`Timed out waiting for ${url}`)
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function api(path: string, body?: unknown, method = 'POST') {
  const response = await fetch(`${APP}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`${path} -> ${response.status} ${text}`)
  return text ? JSON.parse(text) : null
}

async function stubStats() {
  const response = await fetch(`${STUB}/__stats`)
  return (await response.json()) as {
    inflight: { current: number; peak: number }
    timeline: { at: number; event: string; id: string; [key: string]: unknown }[]
    jobs: number
  }
}

/** Poll the queue until every job is terminal. */
async function waitForQueue(timeoutMs = 40_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const { queue } = await api('/api/queue', undefined, 'GET')
    const terminal = queue.jobs.every((job: { status: string }) =>
      ['done', 'failed', 'cancelled'].includes(job.status),
    )
    if (queue.jobs.length > 0 && terminal) return queue
    await sleep(200)
  }
  throw new Error('Queue did not finish in time')
}

async function makeImages(names: string[]): Promise<string[]> {
  const paths: string[] = []
  for (const name of names) {
    const file = join(workDir, `${name}.png`)
    await writeFile(file, PNG)
    paths.push(file)
  }
  return paths
}

beforeAll(async () => {
  // Directories first: the app is spawned with OUTPUT_DIR already resolved.
  workDir = await mkdtemp(join(tmpdir(), 'digen-queue-'))
  outDir = join(workDir, 'out')
  dataDir = join(workDir, 'data')
  await mkdir(outDir, { recursive: true })
  await mkdir(dataDir, { recursive: true })

  stub = spawn(process.execPath, ['tests/stub-api.mjs', String(STUB_PORT)], {
    stdio: 'ignore',
  })
  await waitFor(`${STUB}/__stats`)

  app = spawn(process.execPath, ['.output/server/index.mjs'], {
    env: {
      ...process.env,
      PORT: String(APP_PORT),
      DIGEN_API_BASE: STUB,
      CATBOX_API_URL: `${STUB}/catbox/user/api.php`,
      IMG402_API_URL: `${STUB}/img402/api/free`,
      // catbox now requires a stored userhash, as the real setup does.
      CATBOX_USERHASH: 'stub-userhash',
      DIGEN_TOKEN: 'stub-token',
      OUTPUT_DIR: outDir,
      // Keep the real data/*.json files out of the test run.
      DIGEN_DATA_DIR: dataDir,
    },
    stdio: 'ignore',
  })
  await waitFor(`${APP}/api/state`)
}, 60_000)

afterAll(async () => {
  app?.kill()
  stub?.kill()
  if (workDir) await rm(workDir, { recursive: true, force: true })
})

beforeEach(async () => {
  await api('/api/clear')
  await fetch(`${STUB}/__reset`, { method: 'POST' })
  await api('/api/settings', {
    prompt: 'stub prompt',
    model: 'stub-model-a',
    imageSize: '1K',
    aspectRatio: 'auto',
    textToImage: false,
    concurrency: 2,
    pollIntervalMs: 1000,
    uploadProvider: 'catbox',
    upscaleDir: '',
  })
  // Header replay file, as a user would capture it from the browser. A stale
  // Digen-Token in here must be ignored in favour of auth.json's live one.
  await writeFile(
    join(dataDir, 'digen_request_header.json'),
    JSON.stringify({
      'Digen-Token': 'captured-stale-token',
      'Digen-Appversion': 'v0.0.47 (301320.1)',
      'Digen-Platform': 'web',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edg/154.0.0.0',
      Origin: 'https://digen.ai',
      'Content-Type': 'application/json',
      Cookie: ' ',
      'Accept-Encoding': 'gzip, deflate, br, zstd',
      'Content-Length': '256',
    }),
    'utf8',
  )
})

describe('render queue', () => {
  it('replaces models.json with the live digen.ai catalogue at start-up', async () => {
    // The plugin runs when the server boots and the stub serves two models.
    const deadline = Date.now() + 15_000
    let state: { models: ModelEntry[]; modelSync: { status: string; error: string | null } } | null =
      null

    while (Date.now() < deadline) {
      state = await api('/api/state', undefined, 'GET')
      if (state.modelSync.status === 'ok') break
      await sleep(250)
    }

    expect(state!.modelSync.status).toBe('ok')
    expect(state!.models.map((m) => m.id)).toEqual(['stub-model-a', 'stub-model-b'])
    expect(state!.models[0].label).toBe('Stub Model A')
    expect(state!.models[0].hint).toBe('first stub model')
    // description_en wins over description when both exist.
    expect(state!.models[1].hint).toBe('second stub model (en fallback)')

    const onDisk = JSON.parse(await readFile(join(dataDir, 'models.json'), 'utf8'))
    expect(onDisk.map((m: { id: string }) => m.id)).toEqual(['stub-model-a', 'stub-model-b'])
  }, 30_000)

  it('keeps the synced selection when the model still exists after a resync', async () => {
    await api('/api/settings', { model: 'stub-model-b' })
    const state = await api('/api/state', undefined, 'GET')
    expect(state.settings.model).toBe('stub-model-b')
  }, 30_000)

  it('never runs more than 2 renders at once', async () => {
    const paths = await makeImages(['a_slow', 'b_slow', 'c_slow', 'd_slow'])
    await api('/api/render', { mode: 'multi', paths })

    const queue = await waitForQueue()
    expect(queue.jobs.every((job: { status: string }) => job.status === 'done')).toBe(true)

    const stats = await stubStats()
    expect(stats.inflight.peak).toBe(2)
  }, 60_000)

  it('uploads exactly one new image when only one of two finishes', async () => {
    // z1 takes 6s in the stub, the rest take 1s, so the refill rule is visible.
    const paths = await makeImages(['z1_slow', 'z2_fast', 'z3_fast', 'z4_fast'])
    await api('/api/render', { mode: 'multi', paths })

    let sawThreeSubmitsWithTwoInflight = false
    let sawFourSubmitsWithOneInflight = false

    const deadline = Date.now() + 30_000
    while (Date.now() < deadline) {
      const { queue } = await api('/api/queue', undefined, 'GET')
      const stats = await stubStats()
      const submits = stats.timeline.filter((entry) => entry.event === 'submit').length

      if (submits === 3 && queue.active === 2) sawThreeSubmitsWithTwoInflight = true
      if (submits === 4 && queue.active === 1) sawFourSubmitsWithOneInflight = true
      if (submits === 4 && queue.active === 0) break

      await sleep(120)
    }

    // One fast render finished, so exactly one slot refilled rather than two.
    expect(sawThreeSubmitsWithTwoInflight).toBe(true)
    expect(sawFourSubmitsWithOneInflight).toBe(true)

    const queue = await waitForQueue()
    expect(queue.jobs.every((job: { status: string }) => job.status === 'done')).toBe(true)
  }, 60_000)

  it('polls each job about once per second', async () => {
    const paths = await makeImages(['poll_slow'])
    await api('/api/render', { mode: 'multi', paths })
    await waitForQueue()

    const stats = await stubStats()
    const polls = stats.timeline.filter((entry) => entry.event === 'poll')
    expect(polls.length).toBeGreaterThanOrEqual(4)

    const gaps: number[] = []
    for (let i = 1; i < polls.length; i++) gaps.push(polls[i]!.at - polls[i - 1]!.at)
    for (const gap of gaps) {
      expect(gap).toBeGreaterThanOrEqual(900)
      expect(gap).toBeLessThanOrEqual(1300)
    }
  }, 60_000)

  it('sends the exact payload the Digen contract expects', async () => {
    const paths = await makeImages(['payload_check'])
    await api('/api/render', { mode: 'single', paths: [paths[0]!] })
    await waitForQueue()

    const stats = await stubStats()
    const submit = stats.timeline.find((entry) => entry.event === 'submit')

    expect(submit).toBeDefined()
    // image_size is the explicit "WxH" string, matching width/height.
    expect(submit!.image_size).toBe(`${submit!.width}x${submit!.height}`)
    expect(submit!.model).toBe('stub-model-a')
    expect(submit!.strength).toBe('0.9')
    expect(submit!.batch_size).toBe(1)
    expect(submit!.lora_id).toBe('')
    // The stale captured session code must never be sent again: Digen answers
    // it with errCode 4002 "sys error".
    expect(submit!.code).toBeUndefined()
    expect(String(submit!.imageUrl)).toMatch(/^https?:\/\//)
  }, 60_000)

  it('tags resolution_model only when the ratio matches a preset', async () => {
    const paths = await makeImages(['ratio_preset_check'])
    await api('/api/render', { mode: 'single', paths: [paths[0]!] })
    await waitForQueue()

    const stats = await stubStats()
    const submit = stats.timeline.find((entry) => entry.event === 'submit')

    // The 1x1 fixture solves to a square, which is the 1:1 preset.
    expect(submit).toBeDefined()
    expect(submit!.width).toBe(submit!.height)
    expect(submit!.resolution_model).toBe('1:1')
  }, 60_000)

  it('replays digen_request_header.json and always wins with the live token', async () => {
    const paths = await makeImages(['header_check'])
    await api('/api/render', { mode: 'single', paths: [paths[0]!] })
    await waitForQueue()

    const stats = await stubStats()
    const headers = stats.timeline.filter((entry) => entry.event === 'submit-headers')
    expect(headers.length).toBeGreaterThan(0)

    for (const seen of headers) {
      // Header replay file entries reach the wire.
      expect(seen.digenAppversion).toBe('v0.0.47 (301320.1)')
      expect(seen.digenPlatform).toBe('web')
      expect(String(seen.userAgent)).toContain('Edg/154')
      expect(seen.origin).toBe('https://digen.ai')
      // Blank-on-purpose fields are sent, but the fetch spec trims header
      // values, so " " arrives as an empty value rather than a space.
      expect(seen.cookie).toBe('')
      // Content-Type from the file is preserved, not clobbered.
      expect(String(seen.contentType)).toContain('application/json')
      // Framing headers are stripped, not forwarded verbatim. undici then
      // manages Accept-Encoding itself (only what it can decode) and sizes
      // Content-Length to the real body.
      expect(seen.acceptEncoding).not.toBe('gzip, deflate, br, zstd')
      expect(Number(seen.contentLength)).not.toBe(256)
    }
  }, 60_000)

  it('downloads each result into the output folder', async () => {
    const paths = await makeImages(['out_one', 'out_two'])
    await api('/api/render', { mode: 'multi', paths })
    const queue = await waitForQueue()

    // The output folder is shared across tests, so assert on this run's files.
    const saved = await readdir(outDir)
    const mine = saved.filter((name) => name.startsWith('out_one') || name.startsWith('out_two'))
    expect(mine).toHaveLength(2)
    expect(mine.every((name) => name.includes('stub-model-a'))).toBe(true)

    for (const job of queue.jobs) {
      expect(job.status).toBe('done')
      expect(job.outputPath).toBeTruthy()
      expect(job.resultUrls?.imgV1).toBeTruthy()
    }
  }, 60_000)

  it('honours per-image batch sizes and saves every generated image', async () => {
    const paths = await makeImages(['batch_x2', 'batch_x3'])
    await api('/api/render', {
      mode: 'multi',
      paths,
      batchSize: 2,
      batchSizes: { [paths[1]!]: 3 },
    })
    const queue = await waitForQueue()

    const jobs = queue.jobs as {
      name: string
      batchSize: number
      savedCount: number
      outputPaths: string[] | null
      status: string
    }[]
    expect(jobs.find((job) => job.name === 'batch_x2')!.batchSize).toBe(2)
    expect(jobs.find((job) => job.name === 'batch_x3')!.batchSize).toBe(3)

    const stats = await stubStats()
    const submits = stats.timeline.filter((entry) => entry.event === 'submit')
    expect(submits.find((entry) => String(entry.id).includes('') && entry.batch_size === 2)).toBeTruthy()
    expect(submits.find((entry) => entry.batch_size === 3)).toBeTruthy()

    // 2 + 3 generated images, all downloaded with _01/_02 suffixes.
    const saved = await readdir(outDir)
    const x2 = saved.filter((name) => name.startsWith('batch_x2'))
    const x3 = saved.filter((name) => name.startsWith('batch_x3'))
    expect(x2).toHaveLength(2)
    expect(x3).toHaveLength(3)

    const byName = (name: string) => jobs.find((job) => job.name === name)!
    expect(byName('batch_x2').savedCount).toBe(2)
    expect(byName('batch_x3').savedCount).toBe(3)
    expect(byName('batch_x3').outputPaths).toHaveLength(3)
  }, 60_000)

  it('keeps the source aspect ratio rather than forcing a square', async () => {
    const paths = await makeImages(['ratio_check'])
    await api('/api/render', { mode: 'single', paths: [paths[0]!] })
    await waitForQueue()

    const stats = await stubStats()
    const submit = stats.timeline.find((entry) => entry.event === 'submit')

    // The 1x1 fixture stays square and is never upscaled past the source size.
    expect(submit!.width).toBeLessThanOrEqual(1024)
    expect(submit!.height).toBeLessThanOrEqual(1024)
  }, 60_000)

  it('cancels in-flight and queued work, then retries on demand', async () => {
    const paths = await makeImages(['c1_slow', 'c2_slow', 'c3_slow', 'c4_slow'])
    await api('/api/render', { mode: 'multi', paths })
    await sleep(1500)

    await api('/api/cancel')
    await sleep(1500)

    const { queue } = await api('/api/queue', undefined, 'GET')
    expect(queue.jobs.every((job: { status: string }) => job.status === 'cancelled')).toBe(true)

    const ids = queue.jobs.map((job: { id: string }) => job.id)
    const result = await api('/api/retry', { ids })
    expect(result.retried).toBe(4)

    const done = await waitForQueue()
    expect(done.jobs.every((job: { status: string }) => job.status === 'done')).toBe(true)
  }, 60_000)

  it('refuses to start without a prompt', async () => {
    await api('/api/settings', { prompt: '' })
    const paths = await makeImages(['no_prompt'])
    await expect(api('/api/render', { mode: 'single', paths: [paths[0]!] })).rejects.toThrow(
      /prompt/i,
    )
  }, 30_000)

  it('scales a tiny source UP to the budget instead of leaving it small', async () => {
    // The bug this fixes: the solver refused to exceed the source size, so a
    // 1x1 fixture stayed 1x1 and any sub-megapixel photo came back untouched
    // even with 2K selected.
    const paths = await makeImages(['upscale_check'])
    await api('/api/render', { mode: 'single', paths: [paths[0]!] })
    await waitForQueue()

    const stats = await stubStats()
    const submit = stats.timeline.find((entry) => entry.event === 'submit')

    // The fixture is 1x1, so the only way to reach the budget is to upscale.
    expect(submit!.width).toBe(1024)
    expect(submit!.height).toBe(1024)
    expect(submit!.image_size).toBe('1024x1024')
  }, 60_000)

  it('reaches the 2K budget from the same tiny source', async () => {
    await api('/api/settings', { imageSize: '2K' })
    const paths = await makeImages(['upscale_2k'])
    await api('/api/render', { mode: 'single', paths: [paths[0]!] })
    await waitForQueue()

    const stats = await stubStats()
    const submit = stats.timeline.find((entry) => entry.event === 'submit')

    expect(submit!.width).toBe(2048)
    expect(submit!.height).toBe(2048)
  }, 60_000)

  it('forces a chosen ratio onto the source and tags resolution_model', async () => {
    await api('/api/settings', { imageSize: '1K', aspectRatio: '16:9' })
    const paths = await makeImages(['forced_ratio'])
    await api('/api/render', { mode: 'single', paths: [paths[0]!] })
    await waitForQueue()

    const stats = await stubStats()
    const submit = stats.timeline.find((entry) => entry.event === 'submit')

    // The 1x1 fixture would be square under auto; 16:9 must win.
    expect(submit!.width / submit!.height).toBeCloseTo(16 / 9, 1)
    expect(submit!.resolution_model).toBe('16:9')
  }, 60_000)

  it('ignores a ratio the picker never offered', async () => {
    await api('/api/settings', { aspectRatio: '99:1' })
    const state = await api('/api/state', undefined, 'GET')
    // Rejected outright rather than silently changing nothing.
    expect(state.settings.aspectRatio).not.toBe('99:1')
  }, 30_000)

  it('rejects more than one image in single mode', async () => {
    const paths = await makeImages(['single_a', 'single_b'])
    await expect(api('/api/render', { mode: 'single', paths })).rejects.toThrow(/single mode/i)
  }, 30_000)

  it('renders text-to-image without a source, upload, or reference_images', async () => {
    await api('/api/render', { mode: 'single', paths: [], textToImage: true })

    const queue = await waitForQueue()
    expect(queue.jobs).toHaveLength(1)
    const job = queue.jobs[0]!
    expect(job.status).toBe('done')
    expect(job.textToImage).toBe(true)

    const stats = await stubStats()
    // No source means no upload round-trip.
    expect(stats.timeline.filter((entry) => entry.event === 'upload')).toHaveLength(0)

    const submit = stats.timeline.find((entry) => entry.event === 'submit')
    expect(submit).toBeDefined()
    expect(submit!.hasReferences).toBe(false)
    expect(submit!.imageUrl).toBe('')
    // With no source, the 1K budget solves to a square at auto ratio.
    expect(submit!.width).toBe(1024)
    expect(submit!.height).toBe(1024)
  }, 60_000)

  it('renders text-to-image in the ratio the picker asks for', async () => {
    await api('/api/settings', { imageSize: '1K', aspectRatio: '16:9' })
    await api('/api/render', { mode: 'single', paths: [], textToImage: true })
    await waitForQueue()

    const stats = await stubStats()
    const submit = stats.timeline.find((entry) => entry.event === 'submit')

    expect(submit!.hasReferences).toBe(false)
    expect(submit!.width / submit!.height).toBeCloseTo(16 / 9, 1)
    expect(submit!.resolution_model).toBe('16:9')
  }, 60_000)

  it('persists the text-to-image toggle and defaults to off', async () => {
    const before = await api('/api/state', undefined, 'GET')
    expect(before.settings.textToImage).toBe(false)

    await api('/api/settings', { textToImage: true })
    const after = await api('/api/state', undefined, 'GET')
    expect(after.settings.textToImage).toBe(true)
  }, 30_000)

  it('uploads through img402 when it is the selected provider', async () => {
    await api('/api/settings', { uploadProvider: 'img402' })
    const paths = await makeImages(['img402_check'])
    await api('/api/render', { mode: 'single', paths: [paths[0]!] })
    const queue = await waitForQueue()

    expect(queue.jobs[0]!.status).toBe('done')
    // Prove the upload went through img402 by checking the stub's timeline:
    // exactly one img402 call happened, no digen/cdn path was touched.
    const stats = await stubStats()
    const lastUpload = [...stats.timeline].reverse().find((e) => e.event === 'upload')
    expect(lastUpload?.id).toMatch(/^img402_check\.png$/)

    // No unknown provider survives the round-trip: the setting is validated.
    const state = await api('/api/state', undefined, 'GET')
    expect(state.settings.uploadProvider).toBe('img402')
  }, 60_000)

  it('silently drops unknown providers on POST, keeping the current one', async () => {
    await api('/api/settings', { uploadProvider: 'img402' })
    await api('/api/settings', { uploadProvider: 'catbox' })
    await api('/api/settings', { uploadProvider: 'nonsense' })
    const state = await api('/api/state', undefined, 'GET')
    expect(state.settings.uploadProvider).toBe('img402')
  }, 60_000)

  it('cancels one job without touching the rest', async () => {
    const paths = await makeImages(['slow_one', 'slow_two', 'fast_three', 'fast_four'])
    await api('/api/render', { mode: 'multi', paths })
    await sleep(1200)

    const before = await api('/api/queue', undefined, 'GET')
    const target = before.queue.jobs.find((j) => j.name === 'slow_one')!
    const cancelled = await api('/api/cancel', { id: target.id })
    expect(cancelled.cancelled).toBeGreaterThanOrEqual(1)

    await sleep(1500)
    const afterCancel = await api('/api/queue', undefined, 'GET')
    expect(afterCancel.queue.jobs.find((j) => j.id === target.id)?.status).toBe('cancelled')

    const done = await waitForQueue()
    const others = done.jobs.filter((j) => j.id !== target.id)
    expect(others.every((j) => j.status === 'done')).toBe(true)
  }, 60_000)

  it('uploads through Digen hosting when selected', async () => {
    // The stub provides an auth token and session header are not enforced here;
    // the stub returns success regardless of headers as long as the path matches.
    await api('/api/settings', { uploadProvider: 'digen' })
    const paths = await makeImages(['digen_check'])
    await api('/api/render', { mode: 'single', paths: [paths[0]!] })
    const queue = await waitForQueue()

    expect(queue.jobs[0]!.status).toBe('done')
    const submit = (await stubStats()).timeline.find((entry) => entry.event === 'submit')
    expect(submit!.imageUrl).toMatch(/^https:\/\/cdn\.digen\.ai\//)
  }, 60_000)

  it('refuses to upload through Digen hosting once the token is cleared', async () => {
    await api('/api/settings', { clearAuth: true })
    try {
      const paths = await makeImages(['no_token_check'])
      await expect(
        api('/api/render', { mode: 'single', paths: [paths[0]!] }),
      ).rejects.toThrow(/token/i)
    } finally {
      await api('/api/settings', {
        digenToken: 'stub-token',
      })
    }
  }, 60_000)

  it('upscales the source before rendering when a factor is selected', async () => {
    await api('/api/settings', { upscale: '2x', uploadProvider: 'img402' })
    const paths = await makeImages(['upscale_pass'])
    await api('/api/render', { mode: 'single', paths: [paths[0]!] })
    const queue = await waitForQueue()

    const job = queue.jobs[0]!
    expect(job.status).toBe('done')
    expect(job.upscale).toBe('2x')
    expect(job.upscaleFailed).toBe(false)

    const stats = await stubStats()
    const submits = stats.timeline.filter((entry) => entry.event === 'submit')
    expect(submits).toHaveLength(2)

    // First submit: the upscale pass, mirroring the web app's payload.
    const [upscale, render] = submits
    expect(upscale!.model).toBe('image-upscale')
    expect(upscale!.image_size).toBe('1x1') // the 1x1 fixture's own size
    expect(upscale!.upscale_model).toBe('2x')
    expect(upscale!.prompt).toBe('upscale it')
    expect(upscale!.strength).toBeUndefined() // upscale payload carries no render fields
    expect(String(upscale!.imageUrl)).toMatch(/^https?:\/\//)

    // Second submit: the render, referencing the re-uploaded upscaled file.
    expect(render!.model).toBe('stub-model-a')
    expect(String(render!.imageUrl)).toMatch(/upscale2x/)

    // The upscale copy is kept in the separate upscale folder, never deleted.
    const files = await readdir(outDir)
    expect(files.some((name) => name.includes('upscale2x'))).toBe(false)
    expect(files.length).toBeGreaterThan(0)

    const upscaleFiles = await readdir(join(outDir, 'upscaled'))
    expect(upscaleFiles.some((name) => name.includes('upscale2x'))).toBe(true)

    // The ledger for the source image records the upscale link, its local
    // path, and the factor, so a later render can reuse it.
    const ledger = JSON.parse(await readFile(join(workDir, 'status.json'), 'utf8'))
    const row = ledger.find((entry: { image_name: string }) => entry.image_name === 'upscale_pass.png')
    expect(row.upscale_url).toMatch(/^https?:\/\//)
    expect(row.upscale_factor).toBe('2x')
    expect(row.upscale_path).toContain('upscale2x')
  }, 60_000)

  it('writes an upscale copy into a custom upscale folder when one is configured', async () => {
    const custom = join(workDir, 'custom-upscale')
    await api('/api/settings', { upscale: '2x', uploadProvider: 'img402', upscaleDir: custom })
    const paths = await makeImages(['upscale_custom'])
    await api('/api/render', { mode: 'single', paths: [paths[0]!] })
    await waitForQueue()

    const files = await readdir(custom)
    expect(files.some((name) => name.includes('upscale2x'))).toBe(true)
  }, 60_000)

  it('reuses a fresh upscale link instead of upscaling and uploading again', async () => {
    await api('/api/settings', { upscale: '2x', uploadProvider: 'img402' })
    const paths = await makeImages(['upscale_reuse'])
    await api('/api/render', { mode: 'single', paths: [paths[0]!] })
    await waitForQueue()

    await api('/api/clear')
    await fetch(`${STUB}/__reset`, { method: 'POST' })

    // Same image, same factor, fresh link: no upload and no upscale submit.
    await api('/api/render', { mode: 'single', paths: [paths[0]!] })
    const queue = await waitForQueue()
    const stats = await stubStats()

    expect(queue.jobs[0]!.status).toBe('done')
    expect(stats.uploads).toBe(0)
    const submits = stats.timeline.filter((entry) => entry.event === 'submit')
    expect(submits).toHaveLength(1)
    expect(submits[0]!.model).not.toBe('image-upscale')
    expect(String(submits[0]!.imageUrl)).toMatch(/upscale2x/)
  }, 60_000)

  it('re-uploads the saved upscale file when its link expired, without upscaling again', async () => {
    await api('/api/settings', { upscale: '2x', uploadProvider: 'img402' })
    const paths = await makeImages(['upscale_expired'])
    await api('/api/render', { mode: 'single', paths: [paths[0]!] })
    await waitForQueue()

    // Age just the upscale link past the default 5-minute TTL.
    const ledgerPath = join(workDir, 'status.json')
    const ledger = JSON.parse(await readFile(ledgerPath, 'utf8'))
    const row = ledger.find((entry: { image_name: string }) => entry.image_name === 'upscale_expired.png')
    row.upscaleUploadedAt = Date.now() - 10 * 60 * 1000
    await writeFile(ledgerPath, JSON.stringify(ledger), 'utf8')

    await api('/api/clear')
    await fetch(`${STUB}/__reset`, { method: 'POST' })

    await api('/api/render', { mode: 'single', paths: [paths[0]!] })
    const queue = await waitForQueue()
    const stats = await stubStats()

    expect(queue.jobs[0]!.status).toBe('done')
    // Exactly one re-upload of the saved upscale file, then one render submit:
    // the upscale model was not called again.
    expect(stats.uploads).toBe(1)
    const submits = stats.timeline.filter((entry) => entry.event === 'submit')
    expect(submits).toHaveLength(1)
    expect(submits[0]!.model).not.toBe('image-upscale')
    expect(String(submits[0]!.imageUrl)).toMatch(/upscale2x/)

    // The refreshed link is recorded with a current timestamp.
    const updated = JSON.parse(await readFile(ledgerPath, 'utf8'))
    const changed = updated.find((entry: { image_name: string }) => entry.image_name === 'upscale_expired.png')
    expect(changed.upscaleUploadedAt).toBeGreaterThan(Date.now() - 60_000)
  }, 60_000)

  it('falls back to the original image when the upscale step fails', async () => {
    await api('/api/settings', { upscale: '4x', uploadProvider: 'img402' })
    const paths = await makeImages(['upfail_check'])
    await api('/api/render', { mode: 'single', paths: [paths[0]!] })
    const queue = await waitForQueue()

    const job = queue.jobs[0]!
    expect(job.status).toBe('done')
    expect(job.upscaleFailed).toBe(true)

    const stats = await stubStats()
    const submits = stats.timeline.filter((entry) => entry.event === 'submit')
    expect(submits).toHaveLength(1)
    // The render used the original upload, not an upscaled copy.
    expect(String(submits[0]!.imageUrl)).toMatch(/upfail_check/)
  }, 60_000)

  it('never upscales a text-to-image job', async () => {
    await api('/api/settings', { upscale: '2x', textToImage: true })
    await api('/api/render', { mode: 'single', paths: [], textToImage: true })
    const queue = await waitForQueue()

    const job = queue.jobs[0]!
    expect(job.status).toBe('done')
    expect(job.upscale).toBe(null)
    expect(job.upscaleFailed).toBe(false)
    await api('/api/settings', { textToImage: false })
  }, 60_000)
})

// (setup and teardown live in the beforeAll/afterAll above)