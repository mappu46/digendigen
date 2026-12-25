/**
 * Prompt collection behaviour over HTTP: duplicate titles must be auto-renamed
 * rather than overwritten, and an edit must update the entry it was opened from.
 *
 * The rename rule is what stops "save with the same title" from silently
 * replacing a prompt the user still wanted, so it is asserted end to end
 * against the built server.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const APP_PORT = 3201
const APP = `http://localhost:${APP_PORT}`

interface PromptEntry {
  id: string
  name: string
  prompt: string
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

const prompts = () => api('/api/state', undefined, 'GET').then((state) => state.prompts as PromptEntry[])

beforeAll(async () => {
  const root = await mkdtemp(join(tmpdir(), 'digen-prompts-'))
  dataDir = join(root, 'data')
  await mkdir(dataDir, { recursive: true })

  app = spawn(process.execPath, ['.output/server/index.mjs'], {
    env: {
      ...process.env,
      PORT: String(APP_PORT),
      DIGEN_DATA_DIR: dataDir,
      DIGEN_API_BASE: 'http://localhost:8791',
      CATBOX_API_URL: 'http://localhost:8791/catbox/user/api.php',
      DIGEN_TOKEN: '',
      OUTPUT_DIR: '',
    },
    stdio: 'ignore',
  })
  await waitFor(`${APP}/api/state`)
}, 60_000)

afterAll(async () => {
  app?.kill()
  await rm(dataDir, { recursive: true, force: true }).catch(() => {})
}, 30_000)

describe('prompt naming', () => {
  it('renames a duplicate title to "name (1)" instead of overwriting it', async () => {
    const first = await api('/api/prompts', { name: 'test', prompt: 'first body' })
    const second = await api('/api/prompts', { name: 'test', prompt: 'second body' })

    expect(second.prompts).toHaveLength(2)
    expect(second.prompt.name).toBe('test (1)')

    // Both survive, and each keeps its own text.
    const names = (await prompts()).map((entry) => entry.name)
    expect(names).toContain('test')
    expect(names).toContain('test (1)')

    const bodies = new Map((await prompts()).map((entry) => [entry.name, entry.prompt]))
    expect(bodies.get('test')).toBe('first body')
    expect(bodies.get('test (1)')).toBe('second body')
  })

  it('keeps counting up for further duplicates', async () => {
    await api('/api/prompts', { name: 'test', prompt: 'third body' })
    const names = (await prompts()).map((entry) => entry.name)

    expect(names).toContain('test (1)')
    expect(names).toContain('test (2)')
    expect(names.filter((name) => name === 'test')).toHaveLength(1)
  })

  it('matches titles case-insensitively', async () => {
    await api('/api/prompts', { name: 'Case Test', prompt: 'original' })
    const dupe = await api('/api/prompts', { name: 'case test', prompt: 'duplicate' })

    expect(dupe.prompt.name).toBe('case test (1)')

    const names = (await prompts()).map((entry) => entry.name)
    expect(names).toContain('Case Test')
    expect(names).toContain('case test (1)')
  })

  it('does not stack suffixes on an already-numbered name', async () => {
    await api('/api/prompts', { name: 'numbered (1)', prompt: 'original' })
    const dupe = await api('/api/prompts', { name: 'numbered (1)', prompt: 'duplicate' })

    // "numbered (1) (1)" would be silly; the next free number is (2).
    expect(dupe.prompt.name).toBe('numbered (2)')
  })

  it('returns the saved prompt so the client can select exactly it', async () => {
    const created = await api('/api/prompts', { name: 'selectable', prompt: 'find me' })

    expect(created.prompt.id).toBeTruthy()
    expect(created.prompt.name).toBe('selectable')

    const found = (await prompts()).find((entry) => entry.id === created.prompt.id)
    expect(found?.prompt).toBe('find me')
  })

  it('falls back to a numbered default name when none is given', async () => {
    await api('/api/prompts', { name: '', prompt: 'unnamed one' })
    const created = await api('/api/prompts', { name: '', prompt: 'unnamed two' })

    expect(created.prompt.name).toMatch(/^Prompt \d+$/)

    // Two blank saves must still land on two different names.
    const names = (await prompts()).map((entry) => entry.name)
    const defaults = names.filter((name) => /^Prompt \d+$/.test(name))
    expect(new Set(defaults).size).toBe(defaults.length)
  })
})

describe('prompt editing', () => {
  it('updates the entry it was opened from, keeping its id', async () => {
    const created = await api('/api/prompts', { name: 'Editable', prompt: 'before edit' })
    const id = created.prompt.id as string
    const countBefore = (await prompts()).length

    const updated = await api('/api/prompts', { id, name: 'Editable', prompt: 'after edit' })

    expect(updated.prompt.id).toBe(id)
    expect(updated.prompts).toHaveLength(countBefore)

    const found = (await prompts()).find((entry) => entry.id === id)
    expect(found?.prompt).toBe('after edit')
    expect(found?.name).toBe('Editable')
  })

  it('leaves the title alone when the edit box is left blank', async () => {
    const created = await api('/api/prompts', { name: 'Keep My Title', prompt: 'body one' })
    const id = created.prompt.id as string

    const updated = await api('/api/prompts', { id, name: '', prompt: 'body two' })

    // The Save box doubles as a "new prompt" box, so a blank must not rename.
    expect(updated.prompt.name).toBe('Keep My Title')

    const found = (await prompts()).find((entry) => entry.id === id)
    expect(found?.prompt).toBe('body two')
  })

  it('renames a duplicate on edit too, and never collides with itself', async () => {
    const first = await api('/api/prompts', { name: 'Shared', prompt: 'first' })
    const second = await api('/api/prompts', { name: 'other', prompt: 'second' })
    const secondId = second.prompt.id as string

    // Saving an entry under a title someone else already has renames the edit.
    const renamed = await api('/api/prompts', { id: secondId, name: 'Shared', prompt: 'second' })
    expect(renamed.prompt.name).toBe('Shared (1)')

    // Re-saving the SAME entry under its own title must not add another suffix.
    const again = await api('/api/prompts', { id: secondId, name: 'Shared (1)', prompt: 'second again' })
    expect(again.prompt.name).toBe('Shared (1)')

    const names = (await prompts()).map((entry) => entry.name)
    expect(names).toContain('Shared')
    expect(names.filter((name) => name === 'Shared (1)')).toHaveLength(1)
  })

  it('persists edits and renames through a restart', async () => {
    const before = (await prompts()).map((entry) => entry.name)

    app.kill()
    for (let i = 0; i < 40; i++) {
      try {
        await fetch(`${APP}/api/state`)
        await new Promise((resolve) => setTimeout(resolve, 250))
      } catch {
        break
      }
    }

    app = spawn(process.execPath, ['.output/server/index.mjs'], {
      env: {
        ...process.env,
        PORT: String(APP_PORT),
        DIGEN_DATA_DIR: dataDir,
        DIGEN_API_BASE: 'http://localhost:8791',
        CATBOX_API_URL: 'http://localhost:8791/catbox/user/api.php',
        DIGEN_TOKEN: '',
        OUTPUT_DIR: '',
      },
      stdio: 'ignore',
    })
    await waitFor(`${APP}/api/state`)

    const after = (await prompts()).map((entry) => entry.name)
    expect(after.sort()).toEqual(before.sort())

    const onDisk = JSON.parse(await readFile(join(dataDir, 'prompt.json'), 'utf8'))
    expect(onDisk).toHaveLength(before.length)
  }, 60_000)
})
