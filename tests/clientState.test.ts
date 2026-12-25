/**
 * Verifies the state the browser actually receives.
 *
 * The UI showed empty panels while /api/state looked correct, so this asserts the
 * raw HTTP payload, not just the parsed values, and checks the reload path.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const APP_PORT = 3197
const APP = `http://localhost:${APP_PORT}`

let app: ChildProcess
let dataDir: string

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

async function startServer(): Promise<void> {
  app = spawn(process.execPath, ['.output/server/index.mjs'], {
    env: {
      ...process.env,
      PORT: String(APP_PORT),
      DIGEN_DATA_DIR: dataDir,
      DIGEN_API_BASE: 'http://localhost:8796',
      CATBOX_API_URL: 'http://localhost:8796/catbox/user/api.php',
      DIGEN_TOKEN: '',
      OUTPUT_DIR: '',
    },
    stdio: 'ignore',
  })
  await waitFor(`${APP}/api/state`)
}

beforeAll(async () => {
  const root = await mkdtemp(join(tmpdir(), 'digen-ui-'))
  dataDir = join(root, 'data')
  await mkdir(dataDir, { recursive: true })

  // Write the files directly, the way a user editing JSON by hand would.
  await writeFile(
    join(dataDir, 'auth.json'),
    JSON.stringify({ digenToken: 'hand-written-token', catboxUserhash: 'hand-written-hash' }),
    'utf8',
  )
  await writeFile(
    join(dataDir, 'prompt.json'),
    JSON.stringify([
      { id: 'p1', name: 'Sushi', prompt: 'food porn of sushi', createdAt: Date.now() },
      { id: 'p2', name: 'Portrait', prompt: 'cinematic portrait', createdAt: Date.now() },
    ]),
    'utf8',
  )
  await writeFile(
    join(dataDir, 'models.json'),
    JSON.stringify([
      { id: 'alpha-model', label: 'alpha-model', hint: 'first' },
      { id: 'beta-model', label: 'beta-model', hint: 'second' },
      { id: 'gamma-model', label: 'gamma-model', hint: 'third' },
    ]),
    'utf8',
  )

  await startServer()
}, 60_000)

afterAll(async () => {
  app?.kill()
  await rm(dataDir, { recursive: true, force: true }).catch(() => {})
}, 30_000)

describe('state the browser receives', () => {
  it('serves prompts, models, and credentials from hand-written files', async () => {
    const state = await (await fetch(`${APP}/api/state`)).json()

    expect(state.prompts).toHaveLength(2)
    expect(state.prompts.map((p: { name: string }) => p.name)).toEqual(['Sushi', 'Portrait'])

    expect(state.models).toHaveLength(3)
    expect(state.models.map((m: { id: string }) => m.id)).toEqual([
      'alpha-model',
      'beta-model',
      'gamma-model',
    ])

    expect(state.settings.hasDigenToken).toBe(true)
  })

  it('returns the token itself so the panel can show what is stored', async () => {
    const raw = await (await fetch(`${APP}/api/state`)).text()
    expect(raw).toContain('hand-written-token')

    const state = JSON.parse(raw)
    expect(state.settings.digenToken).toBe('hand-written-token')
  })

  it('reflects a hand-edited prompt.json on the next request', async () => {
    await writeFile(
      join(dataDir, 'prompt.json'),
      JSON.stringify([{ id: 'p3', name: 'Added By Hand', prompt: 'new prompt', createdAt: 1 }]),
      'utf8',
    )

    const state = await (await fetch(`${APP}/api/state`)).json()
    expect(state.prompts).toHaveLength(1)
    expect(state.prompts[0].name).toBe('Added By Hand')
  })

  it('reflects a hand-edited models.json on the next request', async () => {
    await writeFile(
      join(dataDir, 'models.json'),
      JSON.stringify([{ id: 'only-model', label: 'only-model', hint: 'replaced' }]),
      'utf8',
    )

    const state = await (await fetch(`${APP}/api/state`)).json()
    expect(state.models).toHaveLength(1)
    expect(state.models[0].id).toBe('only-model')
    expect(state.settings.model).toBe('only-model')
  })

  it('reflects a hand-edited auth.json on the next request', async () => {
    await writeFile(
      join(dataDir, 'auth.json'),
      JSON.stringify({ digenToken: 'rotated-token', catboxUserhash: '' }),
      'utf8',
    )

    const state = await (await fetch(`${APP}/api/state`)).json()
    expect(state.settings.digenToken).toBe('rotated-token')
    expect(state.settings.hasDigenToken).toBe(true)
  })

  it('reads a UTF-8 BOM file written by PowerShell', async () => {
    const body = JSON.stringify({ digenToken: 'bom-token', catboxUserhash: 'bom-hash' })
    await writeFile(join(dataDir, 'auth.json'), `\uFEFF${body}`, 'utf8')

    const state = await (await fetch(`${APP}/api/state`)).json()
    expect(state.settings.digenToken).toBe('bom-token')
  })

  it('never blanks a stored token when an unreadable file is present', async () => {
    const garbage = 'not json at all'
    await writeFile(join(dataDir, 'auth.json'), garbage, 'utf8')

    await fetch(`${APP}/api/state`)
    await fetch(`${APP}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'unrelated change' }),
    })

    expect(await readFile(join(dataDir, 'auth.json'), 'utf8')).toBe(garbage)
  })

  it('recovers once the file is valid again', async () => {
    await writeFile(
      join(dataDir, 'auth.json'),
      JSON.stringify({ digenToken: 'recovered-token', catboxUserhash: '' }),
      'utf8',
    )

    const state = await (await fetch(`${APP}/api/state`)).json()
    expect(state.settings.digenToken).toBe('recovered-token')
  })

  it('falls back to the built-in models when the file is emptied', async () => {
    await writeFile(join(dataDir, 'models.json'), JSON.stringify([]), 'utf8')

    const state = await (await fetch(`${APP}/api/state`)).json()
    // An empty list must never leave the app with nothing to render, so the
    // four known models come back rather than an empty picker.
    expect(state.models.map((m: { id: string }) => m.id)).toEqual([
      'image_motion',
      'flux2-klein',
      'krea2-turbo',
      'gpt-image25',
    ])
    expect(Array.isArray(state.prompts)).toBe(true)
  })

  it('falls back to the built-in models when the file is deleted', async () => {
    await rm(join(dataDir, 'models.json'), { force: true })

    const state = await (await fetch(`${APP}/api/state`)).json()
    expect(state.models).toHaveLength(4)
    expect(state.models.map((m: { id: string }) => m.id)).toContain('flux2-klein')
  })
})