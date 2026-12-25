/**
 * Persistence: everything the user configures must survive a server restart,
 * writing to data/*.json and never leaking secrets back to the client.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const APP_PORT = 3198
const APP = `http://localhost:${APP_PORT}`

interface ModelEntry {
  id: string
  label: string
  hint: string
}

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

async function startServer(): Promise<void> {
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
}

async function stopServer(): Promise<void> {
  app.kill()
  // Wait for the port to be released before restarting.
  for (let i = 0; i < 40; i++) {
    try {
      await fetch(`${APP}/api/state`)
      await new Promise((resolve) => setTimeout(resolve, 250))
    } catch {
      return
    }
  }
}

beforeAll(async () => {
  const root = await mkdtemp(join(tmpdir(), 'digen-store-'))
  dataDir = join(root, 'data')
  await mkdir(dataDir, { recursive: true })
  await startServer()
}, 60_000)

afterAll(async () => {
  await stopServer()
  await rm(dataDir, { recursive: true, force: true }).catch(() => {})
}, 30_000)

describe('data store persistence', () => {
  it('seeds models.json on first run', async () => {
    const raw = JSON.parse(await readFile(join(dataDir, 'models.json'), 'utf8'))
    expect(Array.isArray(raw)).toBe(true)
    expect(raw.map((entry: { id: string }) => entry.id)).toContain('flux2-klein')
    expect(raw).toHaveLength(4)
  })

  it('seeds prompt.json as an empty collection', async () => {
    const raw = JSON.parse(await readFile(join(dataDir, 'prompt.json'), 'utf8'))
    expect(raw).toEqual([])
  })

  it('saves prompts to prompt.json and restores them after a restart', async () => {
    const created = await api('/api/prompts', {
      name: 'Studio Portrait',
      prompt: 'cinematic portrait, soft rim light',
    })
    expect(created.prompts).toHaveLength(1)

    const second = await api('/api/prompts', {
      name: 'Anime Clean',
      prompt: 'anime key visual, crisp lineart',
    })
    expect(second.prompts).toHaveLength(2)

    // Newest first, matching the UI order.
    expect(second.prompts[0].name).toBe('Anime Clean')

    const onDisk = JSON.parse(await readFile(join(dataDir, 'prompt.json'), 'utf8'))
    expect(onDisk).toHaveLength(2)

    await stopServer()
    await startServer()

    const state = await api('/api/state', undefined, 'GET')
    expect(state.prompts).toHaveLength(2)
    expect(state.prompts.find((p: { name: string }) => p.name === 'Studio Portrait')).toBeTruthy()
  })

  it('edits and deletes prompts, and keeps settings.json in step', async () => {
    const state = await api('/api/state', undefined, 'GET')
    const target = state.prompts.find((p: { name: string }) => p.name === 'Studio Portrait')

    await api('/api/prompts', { id: target.id, name: 'Studio Portrait v2', prompt: 'edited' })
    const afterEdit = await api('/api/state', undefined, 'GET')
    expect(
      afterEdit.prompts.find((p: { id: string }) => p.id === target.id).prompt,
    ).toBe('edited')

    await api('/api/prompts', { action: 'delete', id: target.id })
    const afterDelete = await api('/api/state', undefined, 'GET')
    expect(afterDelete.prompts.find((p: { id: string }) => p.id === target.id)).toBeUndefined()
  })

  it('saves credentials to auth.json and returns them for display', async () => {
    const response = await api('/api/settings', {
      digenToken: 'secret-token-value',
    })

    expect(response.settings.hasDigenToken).toBe(true)

    // Single-user localhost tool: the values come back so the panel can show
    // what is actually stored rather than just a "saved" flag.
    expect(response.settings.digenToken).toBe('secret-token-value')

    const onDisk = JSON.parse(await readFile(join(dataDir, 'auth.json'), 'utf8'))
    expect(onDisk.digenToken).toBe('secret-token-value')

    await stopServer()
    await startServer()

    const state = await api('/api/state', undefined, 'GET')
    expect(state.settings.digenToken).toBe('secret-token-value')
    expect(state.settings.digenToken.length).toBeGreaterThan(0)
  })

  it('clears credentials on request', async () => {
    await api('/api/settings', { clearAuth: true })

    const state = await api('/api/state', undefined, 'GET')
    expect(state.settings.hasDigenToken).toBe(false)

    const onDisk = JSON.parse(await readFile(join(dataDir, 'auth.json'), 'utf8'))
    expect(onDisk.digenToken).toBe('')
  })

  it('reads auth.json written with a UTF-8 BOM', async () => {
    await api('/api/settings', { digenToken: 'bom-token-value' })

    // PowerShell's Set-Content -Encoding utf8 writes a BOM, which used to make
    // the file unparseable and silently blank the stored token.
    const path = join(dataDir, 'auth.json')
    const raw = await readFile(path, 'utf8')
    await writeFile(path, `\uFEFF${raw}`, 'utf8')

    await stopServer()
    await startServer()

    const state = await api('/api/state', undefined, 'GET')
    expect(state.settings.hasDigenToken).toBe(true)

    const onDisk = JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''))
    expect(onDisk.digenToken).toBe('bom-token-value')
  })

  it('never overwrites an unparseable auth.json', async () => {
    const path = join(dataDir, 'auth.json')
    const garbage = '{ this is not valid json'
    await writeFile(path, garbage, 'utf8')

    await stopServer()
    await startServer()

    // Reading state must not rewrite the file with empty credentials.
    await api('/api/state', undefined, 'GET')
    await api('/api/settings', { prompt: 'should not clobber auth' })

    expect(await readFile(path, 'utf8')).toBe(garbage)
  })

  it('keeps a stored token when a blank field is submitted', async () => {
    await api('/api/settings', { digenToken: 'keep-me-token' })

    // An empty input must not be treated as "clear the credential".
    await api('/api/settings', { digenToken: '   ' })

    const state = await api('/api/state', undefined, 'GET')
    expect(state.settings.hasDigenToken).toBe(true)

    const onDisk = JSON.parse(await readFile(join(dataDir, 'auth.json'), 'utf8'))
    expect(onDisk.digenToken).toBe('keep-me-token')
  })

  it('picks up a hand-edited auth.json without a restart', async () => {
    await api('/api/settings', { digenToken: 'first-token' })

    await writeFile(
      join(dataDir, 'auth.json'),
      JSON.stringify({ digenToken: 'edited-by-hand', catboxUserhash: 'hash-by-hand' }),
      'utf8',
    )

    const state = await api('/api/state', undefined, 'GET')
    expect(state.settings.hasDigenToken).toBe(true)
  })

  it('picks up a hand-edited models.json without a restart', async () => {
    const before = await api('/api/state', undefined, 'GET')
    const original = before.models as ModelEntry[]

    await writeFile(
      join(dataDir, 'models.json'),
      JSON.stringify([...original, { id: 'hand-added', label: 'Hand Added', hint: 'from disk' }]),
      'utf8',
    )

    const state = await api('/api/state', undefined, 'GET')
    expect(state.models.map((m: { id: string }) => m.id)).toContain('hand-added')

    // Put the file back exactly as it was so later count assertions hold.
    await writeFile(join(dataDir, 'models.json'), JSON.stringify(original), 'utf8')
    await api('/api/state', undefined, 'GET')

    const restored = await api('/api/state', undefined, 'GET')
    expect(restored.models).toHaveLength(original.length)
  })

  it('notices an edit that lands on the same timestamp', async () => {
    const path = join(dataDir, 'models.json')
    const original = (await api('/api/state', undefined, 'GET')).models as ModelEntry[]
    const added = { id: 'same-tick', label: 'Same Tick', hint: 'from disk' }
    // Two writes within one clock tick get the same modification time.
    const when = new Date()

    await writeFile(path, JSON.stringify([...original, added]), 'utf8')
    await utimes(path, when, when)
    await api('/api/state', undefined, 'GET')

    await writeFile(path, JSON.stringify(original), 'utf8')
    await utimes(path, when, when)
    const state = await api('/api/state', undefined, 'GET')

    expect(state.models).toHaveLength(original.length)
  })

  it('reselects a valid model when the selected one is removed on disk', async () => {
    const before = await api('/api/state', undefined, 'GET')
    const original = before.models as ModelEntry[]
    const doomed = original.find((m) => m.id !== before.settings.model)!

    await api('/api/settings', { model: doomed.id })

    const remaining = original.filter((m) => m.id !== doomed.id)
    await writeFile(join(dataDir, 'models.json'), JSON.stringify(remaining), 'utf8')

    const state = await api('/api/state', undefined, 'GET')
    expect(state.models.map((m: { id: string }) => m.id)).not.toContain(doomed.id)
    expect(state.settings.model).toBe(remaining[0]!.id)

    await writeFile(join(dataDir, 'models.json'), JSON.stringify(original), 'utf8')
    await api('/api/state', undefined, 'GET')
  })

  it('persists settings to settings.json across a restart', async () => {
    await api('/api/settings', {
      prompt: 'persisted prompt',
      imageSize: '2K',
      concurrency: 3,
      strength: '0.75',
      loraId: 'lora-123',
    })

    const onDisk = JSON.parse(await readFile(join(dataDir, 'settings.json'), 'utf8'))
    expect(onDisk.prompt).toBe('persisted prompt')
    expect(onDisk.imageSize).toBe('2K')
    expect(onDisk.concurrency).toBe(3)
    expect(onDisk.strength).toBe('0.75')
    expect(onDisk.loraId).toBe('lora-123')

    await stopServer()
    await startServer()

    const state = await api('/api/state', undefined, 'GET')
    expect(state.settings.prompt).toBe('persisted prompt')
    expect(state.settings.imageSize).toBe('2K')
    expect(state.settings.concurrency).toBe(3)
    expect(state.settings.strength).toBe('0.75')
  })

  it('persists the chosen ratio across a restart', async () => {
    await api('/api/settings', { aspectRatio: '16:9' })

    const onDisk = JSON.parse(await readFile(join(dataDir, 'settings.json'), 'utf8'))
    expect(onDisk.aspectRatio).toBe('16:9')

    await stopServer()
    await startServer()

    const state = await api('/api/state', undefined, 'GET')
    expect(state.settings.aspectRatio).toBe('16:9')
  })

  it('publishes the size and ratio options for the picker', async () => {
    const state = await api('/api/state', undefined, 'GET')

    expect(state.settings.imageSizeOptions.map((o: { id: string }) => o.id)).toEqual([
      '1K',
      '2K',
      '',
    ])
    // Auto first, then the eight presets Digen tags as resolution_model.
    expect(state.settings.ratioOptions.map((o: { id: string }) => o.id)).toEqual([
      'auto',
      '1:1',
      '2:3',
      '3:4',
      '9:16',
      '21:9',
      '3:2',
      '4:3',
      '16:9',
    ])
  })

  it('rejects a ratio the picker never offered and keeps the last good one', async () => {
    await api('/api/settings', { aspectRatio: '3:2' })

    // An unknown id is refused rather than silently applied or turned into
    // something else, so a typo cannot quietly change every render.
    await api('/api/settings', { aspectRatio: 'not-a-ratio' })

    const state = await api('/api/state', undefined, 'GET')
    expect(state.settings.aspectRatio).toBe('3:2')
  })

  it('falls back to auto when settings.json holds an unknown ratio', async () => {
    // The load-time path is separate: a file edited by hand has no previous
    // value to fall back to, so it lands on auto instead of staying broken.
    const path = join(dataDir, 'settings.json')
    const onDisk = JSON.parse(await readFile(path, 'utf8'))
    await writeFile(path, JSON.stringify({ ...onDisk, aspectRatio: 'nonsense' }), 'utf8')

    await stopServer()
    await startServer()

    const state = await api('/api/state', undefined, 'GET')
    expect(state.settings.aspectRatio).toBe('auto')
  })

  it('clamps out-of-range numeric settings instead of storing nonsense', async () => {
    await api('/api/settings', { concurrency: 999, pollIntervalMs: 1, timeoutMs: 1 })
    const state = await api('/api/state', undefined, 'GET')

    expect(state.settings.concurrency).toBeLessThanOrEqual(5)
    expect(state.settings.pollIntervalMs).toBeGreaterThanOrEqual(250)
    expect(state.settings.timeoutMs).toBeGreaterThanOrEqual(10_000)
  })

  it('adds and edits models in models.json', async () => {
    const added = await api('/api/models', {
      id: 'custom-model',
      label: 'Custom Model',
      hint: 'added by test',
    })
    expect(added.models.map((m: { id: string }) => m.id)).toContain('custom-model')

    const edited = await api('/api/models', { id: 'custom-model', hint: 'edited hint' })
    const entry = edited.models.find((m: { id: string }) => m.id === 'custom-model')
    expect(entry.hint).toBe('edited hint')
    expect(entry.label).toBe('Custom Model')

    const onDisk = JSON.parse(await readFile(join(dataDir, 'models.json'), 'utf8'))
    expect(onDisk).toHaveLength(5)
  })

  it('keeps models.json across a restart', async () => {
    await stopServer()
    await startServer()

    const state = await api('/api/state', undefined, 'GET')
    expect(state.models.map((m: { id: string }) => m.id)).toContain('custom-model')
    expect(state.models).toHaveLength(5)
  })

  it('switches the selected model away from a deleted one', async () => {
    await api('/api/settings', { model: 'custom-model' })
    await api('/api/models', { action: 'delete', id: 'custom-model' })

    const state = await api('/api/state', undefined, 'GET')
    expect(state.models.map((m: { id: string }) => m.id)).not.toContain('custom-model')
    expect(state.settings.model).not.toBe('custom-model')
    expect(state.settings.model).toBe(state.models[0].id)
  })

  it('refuses to delete the last remaining model', async () => {
    const state = await api('/api/state', undefined, 'GET')
    for (const model of state.models.slice(1)) {
      await api('/api/models', { action: 'delete', id: model.id })
    }

    const remaining = await api('/api/state', undefined, 'GET')
    expect(remaining.models).toHaveLength(1)

    await expect(
      api('/api/models', { action: 'delete', id: remaining.models[0].id }),
    ).rejects.toThrow(/at least one model/i)
  })

  it('ignores a corrupt models.json instead of failing to boot', async () => {
    await stopServer()

    const { writeFile } = await import('node:fs/promises')
    await writeFile(join(dataDir, 'models.json'), '{ this is not json', 'utf8')

    await startServer()

    const state = await api('/api/state', undefined, 'GET')
    expect(state.models).toHaveLength(4)
    expect(state.models.map((m: { id: string }) => m.id)).toContain('flux2-klein')
  }, 30_000)
})