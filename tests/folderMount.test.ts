/**
 * Folder mounting and upload reuse, driven against tests/stub-api.mjs.
 *
 * Mounting a folder has to drop a status.json inside it, and a second render of
 * that folder has to reuse the recorded URLs instead of uploading again — the
 * whole point being that the image host does not fill up with duplicates.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const STUB_PORT = 8795
const APP_PORT = 3200
const STUB = `http://localhost:${STUB_PORT}`
const APP = `http://localhost:${APP_PORT}`

let stub: ChildProcess
let app: ChildProcess
let workDir: string
let outDir: string
let dataDir: string

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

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
    uploads: number
    timeline: { at: number; event: string; [key: string]: unknown }[]
    jobs: number
  }
}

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

/** A fresh folder of tiny images, mounted through /api/scan. */
async function makeFolder(name: string, count: number): Promise<{ root: string; paths: string[] }> {
  const root = join(workDir, name)
  await mkdir(root, { recursive: true })

  const paths: string[] = []
  for (let i = 0; i < count; i++) {
    const file = join(root, `img_${i + 1}.png`)
    await writeFile(file, PNG)
    paths.push(file)
  }
  return { root, paths }
}

beforeAll(async () => {
  workDir = await mkdtemp(join(tmpdir(), 'digen-mount-'))
  outDir = join(workDir, 'out')
  dataDir = join(workDir, 'data')
  await mkdir(outDir, { recursive: true })
  await mkdir(dataDir, { recursive: true })

  stub = spawn(process.execPath, ['tests/stub-api.mjs', String(STUB_PORT)], { stdio: 'ignore' })
  await waitFor(`${STUB}/__stats`)

  app = spawn(process.execPath, ['.output/server/index.mjs'], {
    env: {
      ...process.env,
      PORT: String(APP_PORT),
      DIGEN_API_BASE: STUB,
      CATBOX_API_URL: `${STUB}/catbox/user/api.php`,
      IMG402_API_URL: `${STUB}/img402/api/free`,
      DIGEN_TOKEN: 'stub-token',
      OUTPUT_DIR: outDir,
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
    model: 'flux2-klein',
    imageSize: '1K',
    concurrency: 2,
    pollIntervalMs: 250,
    uploadProvider: 'img402',
  })
})

describe('mounting a folder', () => {
  it('writes status.json into the mounted folder', async () => {
    const { root } = await makeFolder('mount_write', 3)

    const scanned = await api('/api/scan', { path: root })

    expect(scanned.files).toHaveLength(3)
    expect(scanned.status.written).toBe(true)
    expect(scanned.status.uploaded).toBe(0)
    expect(scanned.status.images).toBe(3)

    const onDisk = JSON.parse(await readFile(join(root, 'status.json'), 'utf8'))
    expect(onDisk).toHaveLength(3)
    expect(onDisk.map((entry: { image_name: string }) => entry.image_name).sort()).toEqual([
      'img_1.png',
      'img_2.png',
      'img_3.png',
    ])
  })

  it('records exactly the image_name / status / url fields', async () => {
    const { root } = await makeFolder('mount_fields', 1)
    await api('/api/scan', { path: root })

    const onDisk = JSON.parse(await readFile(join(root, 'status.json'), 'utf8'))
    const entry = onDisk[0]!

    expect(entry.image_name).toBe('img_1.png')
    expect(entry.status).toBe('not uploaded')
    expect(entry.url).toBe('')
  })

  it('marks images uploaded after a render', async () => {
    const { root, paths } = await makeFolder('mount_render', 2)
    await api('/api/scan', { path: root })
    await api('/api/render', { mode: 'multi', paths })
    await waitForQueue()

    const onDisk = JSON.parse(await readFile(join(root, 'status.json'), 'utf8'))
    expect(onDisk).toHaveLength(2)
    for (const entry of onDisk) {
      expect(entry.status).toBe('uploaded')
      expect(entry.url).toMatch(/^https?:\/\//)
    }
  })

  it('keeps recorded URLs when the folder is mounted again', async () => {
    const { root, paths } = await makeFolder('mount_again', 2)
    await api('/api/scan', { path: root })
    await api('/api/render', { mode: 'multi', paths })
    await waitForQueue()

    const first = JSON.parse(await readFile(join(root, 'status.json'), 'utf8'))
    const urls = first.map((entry: { url: string }) => entry.url)

    const remounted = await api('/api/scan', { path: root })
    expect(remounted.status.uploaded).toBe(2)

    const second = JSON.parse(await readFile(join(root, 'status.json'), 'utf8'))
    expect(second.map((entry: { url: string }) => entry.url).sort()).toEqual(urls.sort())
    expect(second.every((entry: { status: string }) => entry.status === 'uploaded')).toBe(true)
  })
})

describe('upload reuse', () => {
  it('does not re-upload an image that status.json already has a URL for', async () => {
    const { root, paths } = await makeFolder('reuse_basic', 2)
    await api('/api/scan', { path: root })

    await api('/api/render', { mode: 'multi', paths })
    await waitForQueue()

    const afterFirst = await stubStats()
    expect(afterFirst.uploads).toBe(2)

    await api('/api/clear')
    await fetch(`${STUB}/__reset`, { method: 'POST' })

    // Same folder, same images: the ledger says they are already uploaded.
    await api('/api/render', { mode: 'multi', paths })
    const second = await waitForQueue()

    const afterSecond = await stubStats()
    expect(afterSecond.uploads).toBe(0)

    expect(second.jobs.every((job: { status: string }) => job.status === 'done')).toBe(true)

    // The render still really happened: Digen was called for each image.
    const submits = afterSecond.timeline.filter((entry) => entry.event === 'submit')
    expect(submits).toHaveLength(2)
  }, 60_000)

  it('still uploads an image the ledger has no URL for', async () => {
    const { root, paths } = await makeFolder('reuse_new', 2)
    await api('/api/scan', { path: root })

    const added = join(root, 'brand_new.png')
    await writeFile(added, PNG)
    // Deliberately not re-scanning: the ledger has no row for the new file.

    await api('/api/render', { mode: 'multi', paths: [...paths, added] })
    const queue = await waitForQueue()

    expect(queue.jobs.every((job: { status: string }) => job.status === 'done')).toBe(true)
    expect((await stubStats()).uploads).toBe(3)
  }, 60_000)

  it('uploads a fresh image added after the mount, and records it', async () => {
    const { root, paths } = await makeFolder('reuse_added', 1)
    await api('/api/scan', { path: root })
    await api('/api/render', { mode: 'multi', paths })
    await waitForQueue()

    const added = join(root, 'later.png')
    await writeFile(added, PNG)
    await api('/api/scan', { path: root })

    await api('/api/render', { mode: 'multi', paths: [added] })
    await waitForQueue()

    const onDisk = JSON.parse(await readFile(join(root, 'status.json'), 'utf8'))
    const row = onDisk.find((entry: { image_name: string }) => entry.image_name === 'later.png')
    expect(row.status).toBe('uploaded')
    expect(row.url).toMatch(/^https?:\/\//)
  }, 60_000)

  it('renders fine in a folder whose status.json was hand-written', async () => {
    const { root, paths } = await makeFolder('reuse_hand', 1)
    await api('/api/scan', { path: root })

    await writeFile(
      join(root, 'status.json'),
      JSON.stringify([
        { image_name: 'img_1.png', status: 'uploaded', url: 'https://files.catbox.moe/hand.png' },
      ]),
      'utf8',
    )

    await api('/api/render', { mode: 'multi', paths })
    const queue = await waitForQueue()

    expect((await stubStats()).uploads).toBe(0)

    const submit = (await stubStats()).timeline.find((entry) => entry.event === 'submit')
    expect(submit!.imageUrl).toBe('https://files.catbox.moe/hand.png')
    expect(queue.jobs[0].status).toBe('done')
  }, 60_000)

  it('leaves drag-and-dropped uploads unaffected', async () => {
    // Staged files live in .data/staging, with no ledger anywhere above them.
    const staged = join(workDir, 'loose.png')
    await writeFile(staged, PNG)

    await api('/api/render', { mode: 'multi', paths: [staged] })
    const queue = await waitForQueue()

    expect(queue.jobs[0].status).toBe('done')
    expect((await stubStats()).uploads).toBe(1)
  }, 60_000)

  it('re-uploads when the recorded link is older than the TTL and replaces it', async () => {
    const { root, paths } = await makeFolder('reuse_expired', 1)
    await api('/api/scan', { path: root })

    // Hand-write a row as if uploaded 10 minutes ago (default TTL: 5).
    await writeFile(
      join(root, 'status.json'),
      JSON.stringify([
        {
          image_name: 'img_1.png',
          status: 'uploaded',
          url: 'https://i.img402.dev/expired.png',
          uploadedAt: Date.now() - 10 * 60 * 1000,
        },
      ]),
      'utf8',
    )

    await api('/api/render', { mode: 'multi', paths })
    const queue = await waitForQueue()

    // The stale URL must not be handed to Digen: a fresh upload happened.
    expect((await stubStats()).uploads).toBe(1)
    expect(queue.jobs[0].status).toBe('done')

    // The ledger now carries the new link with a fresh stamp.
    const onDisk = JSON.parse(await readFile(join(root, 'status.json'), 'utf8'))
    expect(onDisk[0].url).not.toBe('https://i.img402.dev/expired.png')
    expect(onDisk[0].uploadedAt).toBeGreaterThan(Date.now() - 60_000)
  }, 60_000)

  it('reuses a link recorded inside the TTL window', async () => {
    const { root, paths } = await makeFolder('reuse_fresh', 1)
    await api('/api/scan', { path: root })

    await writeFile(
      join(root, 'status.json'),
      JSON.stringify([
        {
          image_name: 'img_1.png',
          status: 'uploaded',
          url: 'https://i.img402.dev/fresh.png',
          uploadedAt: Date.now() - 30_000,
        },
      ]),
      'utf8',
    )

    await api('/api/render', { mode: 'multi', paths })
    const queue = await waitForQueue()

    expect((await stubStats()).uploads).toBe(0)
    expect(queue.jobs[0].status).toBe('done')
  }, 60_000)

  it('records the upscale link in status.json and reuses it on the next render', async () => {
    await api('/api/settings', { upscale: '2x', uploadProvider: 'img402' })
    const { root, paths } = await makeFolder('upscale_reuse', 1)
    await api('/api/scan', { path: root })

    await api('/api/render', { mode: 'multi', paths })
    await waitForQueue()

    const first = JSON.parse(await readFile(join(root, 'status.json'), 'utf8'))
    const row = first[0]
    expect(row.upscale_url).toMatch(/^https?:\/\//)
    expect(row.upscale_path).toContain('upscale2x')
    expect(row.upscale_factor).toBe('2x')
    expect(row.upscaleUploadedAt).toBeGreaterThan(0)

    await api('/api/clear')
    await fetch(`${STUB}/__reset`, { method: 'POST' })

    // Fresh link: no upload, and only the render submit (no upscale submit).
    await api('/api/render', { mode: 'multi', paths })
    const second = await waitForQueue()
    const stats = await stubStats()

    expect(second.jobs[0].status).toBe('done')
    expect(stats.uploads).toBe(0)
    const submits = stats.timeline.filter((entry) => entry.event === 'submit')
    expect(submits).toHaveLength(1)
    expect(submits[0]!.model).not.toBe('image-upscale')
    expect(submits[0]!.imageUrl).toBe(row.upscale_url)
  }, 60_000)

  it('re-uploads the saved upscale file when the upscale link expired', async () => {
    await api('/api/settings', { upscale: '2x', uploadProvider: 'img402' })
    const { root, paths } = await makeFolder('upscale_expired', 1)
    await api('/api/scan', { path: root })

    await api('/api/render', { mode: 'multi', paths })
    await waitForQueue()

    // Keep the local upscale copy but age its host link past the TTL.
    const ledgerPath = join(root, 'status.json')
    const ledger = JSON.parse(await readFile(ledgerPath, 'utf8'))
    ledger[0].upscaleUploadedAt = Date.now() - 10 * 60 * 1000
    await writeFile(ledgerPath, JSON.stringify(ledger), 'utf8')

    await api('/api/clear')
    await fetch(`${STUB}/__reset`, { method: 'POST' })

    await api('/api/render', { mode: 'multi', paths })
    const queue = await waitForQueue()
    const stats = await stubStats()

    expect(queue.jobs[0].status).toBe('done')
    // One upload (the saved upscale copy) and one render submit: no second
    // upscale submission, which is the expensive part.
    expect(stats.uploads).toBe(1)
    const submits = stats.timeline.filter((entry) => entry.event === 'submit')
    expect(submits).toHaveLength(1)
    expect(submits[0]!.model).not.toBe('image-upscale')

    const refreshed = JSON.parse(await readFile(ledgerPath, 'utf8'))
    expect(refreshed[0].upscaleUploadedAt).toBeGreaterThan(Date.now() - 60_000)
  }, 60_000)
})
