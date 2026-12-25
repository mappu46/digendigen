/**
 * In-app update, driven against a local stand-in for GitHub Releases: version
 * comparison, package checks, what gets staged, and the render guard.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { version as current } from '../package.json'

const STUB_PORT = 8791
const APP_PORT = 3203
const RENDER_PORT = 8790
const APP = `http://localhost:${APP_PORT}`

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

let releases: Server
let renderStub: ChildProcess
let app: ChildProcess
let root: string

/** What the stand-in release currently offers. */
let latest = { version: '999.0.0', packed: Buffer.alloc(0), sha256: '' }

function publish(files: Record<string, string>, sha256?: string) {
  const encoded = Object.fromEntries(
    Object.entries(files).map(([name, text]) => [name, Buffer.from(text).toString('base64')]),
  )
  const packed = gzipSync(JSON.stringify({ files: encoded }))
  latest = {
    version: '999.0.0',
    packed,
    sha256: sha256 ?? createHash('sha256').update(packed).digest('hex'),
  }
}

const GOOD = {
  'app/server/index.mjs': '// new server',
  'app/public/favicon.ico': 'icon',
  'lang_日本語.txt': 'app.title = Digen Render',
}

async function api(path: string, body?: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(`${APP}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  return { status: response.status, json: text ? JSON.parse(text) : null }
}

const update = () => api('/api/update', {}, { 'x-digen-update': '1' })

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'digen-update-'))

  releases = createServer((req, res) => {
    if (req.url?.endsWith('/latest/download/update.json')) {
      res.end(
        JSON.stringify({
          version: latest.version,
          file: 'package.json.gz',
          sha256: latest.sha256,
        }),
      )
    } else if (req.url?.endsWith(`/download/v${latest.version}/package.json.gz`)) {
      res.end(latest.packed)
    } else {
      res.statusCode = 404
      res.end()
    }
  })
  await new Promise<void>((resolve) => releases.listen(STUB_PORT, resolve))

  renderStub = spawn(process.execPath, ['tests/stub-api.mjs', String(RENDER_PORT)], {
    stdio: 'ignore',
  })

  app = spawn(process.execPath, ['.output/server/index.mjs'], {
    env: {
      ...process.env,
      PORT: String(APP_PORT),
      DIGEN_APP_ROOT: root,
      DIGEN_UPDATE_URL: `http://localhost:${STUB_PORT}`,
      DIGEN_DATA_DIR: join(root, 'data'),
      DIGEN_API_BASE: `http://localhost:${RENDER_PORT}`,
      DIGEN_TOKEN: 'stub-token',
      OUTPUT_DIR: join(root, 'output'),
    },
    stdio: 'ignore',
  })

  for (let i = 0; i < 60; i++) {
    try {
      await fetch(`${APP}/api/state`)
      return
    } catch {
      await sleep(250)
    }
  }
  throw new Error('The app did not start')
}, 60_000)

afterAll(async () => {
  app?.kill()
  renderStub?.kill()
  releases?.close()
  if (root) await rm(root, { recursive: true, force: true })
})

describe('in-app update', () => {
  it('reports a newer release', async () => {
    publish(GOOD)
    const { json } = await api('/api/update')
    expect(json).toMatchObject({
      supported: true,
      current,
      latest: '999.0.0',
      available: true,
    })
  })

  it('ignores requests another website could send', async () => {
    const { status } = await api('/api/update', {})
    expect(status).toBe(403)
  })

  it('refuses while a render is queued', async () => {
    await api('/api/settings', { prompt: 'p', textToImage: true })
    const started = await api('/api/render', { textToImage: true })
    expect(started.status).toBe(200)

    const { status } = await update()
    expect(status).toBe(409)
    expect(existsSync(join(root, 'update'))).toBe(false)

    await api('/api/cancel', {})
    for (let i = 0; i < 50; i++) {
      const { json } = await api('/api/queue')
      if (!json.queue.running) break
      await sleep(200)
    }
  })

  it('rejects a damaged download', async () => {
    publish(GOOD, '0'.repeat(64))
    const { status } = await update()
    expect(status).toBe(502)
    expect(existsSync(join(root, 'update'))).toBe(false)
  })

  it.each([
    'data/auth.json',
    'launch.ps1',
    'app/../data/auth.json',
    '../outside.txt',
    'app\\..\\outside.txt',
  ])('rejects a package that writes %s', async (name) => {
    publish({ ...GOOD, [name]: 'x' })
    const { status } = await update()
    expect(status).toBe(502)
    expect(existsSync(join(root, 'update'))).toBe(false)
  })

  // Last: a successful update makes the app exit.
  it('stages the new version and stops the app', async () => {
    publish(GOOD)
    const exited = new Promise((resolve) => app.once('exit', resolve))

    const { status, json } = await update()
    expect(status).toBe(200)
    expect(json.version).toBe('999.0.0')

    expect(await exited).toBe(0)
    for (const [name, text] of Object.entries(GOOD)) {
      expect(await readFile(join(root, 'update', name), 'utf8')).toBe(text)
    }
    expect(existsSync(join(root, 'update.tmp'))).toBe(false)
  })
})
