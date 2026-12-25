/**
 * /api/digen-login — the bookmarklet login endpoint.
 *
 * Verifies CORS headers for the cross-origin digen.ai caller, the token shape
 * check, and that a valid token lands in data/auth.json.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const APP_PORT = 3202
const APP = `http://localhost:${APP_PORT}`

let app: ChildProcess
let dataDir: string
let rootDir: string

async function waitFor(url: string, attempts = 60): Promise<void> {
  for (let i = 0; i < attempts; i++) {
    try {
      await fetch(url)
      return
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250))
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
  return { status: response.status, headers: response.headers, text, json: text ? JSON.parse(text) : null }
}

beforeAll(async () => {
  const root = await mkdtemp(join(tmpdir(), 'digen-login-'))
  rootDir = root
  dataDir = join(root, 'data')
  await mkdir(dataDir, { recursive: true })
  app = spawn(process.execPath, ['.output/server/index.mjs'], {
    env: {
      ...process.env,
      PORT: String(APP_PORT),
      DIGEN_DATA_DIR: dataDir,
      DIGEN_API_BASE: 'http://localhost:8797',
      CATBOX_API_URL: 'http://localhost:8797/catbox/user/api.php',
      DIGEN_TOKEN: '',
      OUTPUT_DIR: '',
    },
    stdio: 'ignore',
  })
  await waitFor(`${APP}/api/state`)
}, 60_000)

afterAll(async () => {
  app?.kill()
  if (rootDir) await rm(rootDir, { recursive: true, force: true }).catch(() => {})
}, 30_000)

describe('POST /api/digen-login', () => {
  it('rejects a token with the wrong shape', async () => {
    const res = await api('/api/digen-login', { token: 'hello world, not a token' })
    expect(res.status).toBe(400)
  })

  it('stores a well-shaped token in auth.json and reports the user', async () => {
    const token = 'abcdef1234567890:1234567:1795867963:extra-part'
    const res = await api('/api/digen-login', { token })

    expect(res.status).toBe(200)
    expect(res.json.ok).toBe(true)
    expect(res.json.userId).toBe('1234567')
    expect(res.json.expiredAt).toBe(1795867963 * 1000)

    const onDisk = JSON.parse(await readFile(join(dataDir, 'auth.json'), 'utf8'))
    expect(onDisk.digenToken).toBe(token)
  })

  it('sends CORS headers so the digen.ai bookmarklet can call it', async () => {
    const res = await api('/api/digen-login', { token: 'abc123:1:123' })
    expect(res.headers.get('access-control-allow-origin')).toBe('*')

    // Preflight from the bookmarklet must pass without touching the token.
    // Nitro answers OPTIONS itself (200); the handler also returns 204.
    const pre = await fetch(`${APP}/api/digen-login`, { method: 'OPTIONS' })
    expect([200, 204]).toContain(pre.status)
    expect(pre.headers.get('access-control-allow-origin')).toBe('*')
  })
})
