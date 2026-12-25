/**
 * The mount ledger: status.json written into a mounted folder.
 *
 * Rendering uploads every image first, so a folder re-rendered repeatedly would
 * keep pushing the same bytes to the image host. This module is what stops that,
 * and these tests cover both halves: the file that gets written on mount, and
 * the lookup that lets a later render reuse the link.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  findUploadedUrl,
  findUpscaleRecord,
  hasMountStatus,
  readMountStatus,
  recordUpload,
  recordUpscaleUpload,
  syncMountStatus,
  writeMountStatus,
  type MountStatusEntry,
} from '../server/utils/mountStatus'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

let root: string

/** Write a tiny image so scanner-style paths point at real files. */
async function image(dir: string, name: string): Promise<string> {
  await mkdir(dir, { recursive: true })
  const path = join(dir, name)
  await writeFile(path, PNG)
  return path
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'digen-status-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('status.json ledger', () => {
  it('writes one row per image with the fields the brief asks for', async () => {
    const dir = join(root, 'shoot')
    const files = [
      { path: await image(dir, 'cat.png'), name: 'cat.png' },
      { path: await image(dir, 'dog.png'), name: 'dog.png' },
    ]

    const { entries } = syncMountStatus(dir, files)
    expect(writeMountStatus(dir, entries)).toBe(true)
    expect(hasMountStatus(dir)).toBe(true)

    const onDisk = JSON.parse(await readFile(join(dir, 'status.json'), 'utf8'))
    expect(onDisk.map((entry: { image_name: string }) => entry.image_name)).toEqual([
      'cat.png',
      'dog.png',
    ])
    expect(onDisk.map((entry: { status: string }) => entry.status)).toEqual([
      'not uploaded',
      'not uploaded',
    ])
    expect(onDisk.map((entry: { url: string }) => entry.url)).toEqual(['', ''])
  })

  it('marks an image uploaded once it has a URL', async () => {
    const dir = join(root, 'shoot')
    const path = await image(dir, 'cat.png')

    expect(recordUpload(path, 'https://files.catbox.moe/abc.png')).toBe(true)

    const entries = readMountStatus(dir)
    expect(entries).toHaveLength(1)
    expect(entries[0]!.image_name).toBe('cat.png')
    expect(entries[0]!.status).toBe('uploaded')
    expect(entries[0]!.url).toBe('https://files.catbox.moe/abc.png')
  })

  it('finds the URL an image was already given', async () => {
    const dir = join(root, 'shoot')
    const path = await image(dir, 'cat.png')

    expect(findUploadedUrl(path)).toBeNull()
    recordUpload(path, 'https://files.catbox.moe/reuse-me.png')
    expect(findUploadedUrl(path)).toBe('https://files.catbox.moe/reuse-me.png')
  })

  it('keeps recorded URLs when the same folder is mounted again', async () => {
    const dir = join(root, 'shoot')
    const files = [
      { path: await image(dir, 'cat.png'), name: 'cat.png' },
      { path: await image(dir, 'dog.png'), name: 'dog.png' },
    ]

    const first = syncMountStatus(dir, files)
    writeMountStatus(dir, first.entries)
    recordUpload(files[0]!.path, 'https://files.catbox.moe/keep-me.png')

    // A second mount must not reset the ledger: that would defeat its purpose.
    const second = syncMountStatus(dir, files)
    expect(second.uploaded.get(files[0]!.path)).toBe('https://files.catbox.moe/keep-me.png')
    expect(second.entries[0]!.status).toBe('uploaded')
    expect(second.entries[1]!.status).toBe('not uploaded')

    writeMountStatus(dir, second.entries)
    expect(findUploadedUrl(files[0]!.path)).toBe('https://files.catbox.moe/keep-me.png')
  })

  it('drops rows for images that no longer exist', async () => {
    const dir = join(root, 'shoot')
    const kept = await image(dir, 'cat.png')
    const gone = await image(dir, 'gone.png')

    const { entries } = syncMountStatus(dir, [
      { path: kept, name: 'cat.png' },
      { path: gone, name: 'gone.png' },
    ])
    writeMountStatus(dir, entries)
    await rm(gone)

    const again = syncMountStatus(dir, [{ path: kept, name: 'cat.png' }])
    writeMountStatus(dir, again.entries)

    const onDisk = readMountStatus(dir)
    expect(onDisk.map((entry) => entry.image_name)).toEqual(['cat.png'])
  })

  it('tells two same-named images apart by their subfolder', async () => {
    const dir = join(root, 'shoot')
    const one = await image(join(dir, 'a'), 'cover.png')
    const two = await image(join(dir, 'b'), 'cover.png')

    const { entries } = syncMountStatus(dir, [
      { path: one, name: 'cover.png' },
      { path: two, name: 'cover.png' },
    ])
    writeMountStatus(dir, entries)

    recordUpload(one, 'https://files.catbox.moe/one.png')

    // Same file name, different image: the second must not inherit the link.
    expect(findUploadedUrl(one)).toBe('https://files.catbox.moe/one.png')
    expect(findUploadedUrl(two)).toBeNull()
  })

  it('finds a nested image from the mounted root', async () => {
    const dir = join(root, 'shoot')
    const deep = await image(join(dir, 'a', 'b'), 'cover.png')

    const { entries } = syncMountStatus(dir, [{ path: deep, name: 'cover.png' }])
    writeMountStatus(dir, entries)
    recordUpload(deep, 'https://files.catbox.moe/deep.png')

    expect(findUploadedUrl(deep)).toBe('https://files.catbox.moe/deep.png')
  })

  it('appends an upload to an existing ledger in a parent folder', async () => {
    const dir = join(root, 'shoot')
    const nested = await image(join(dir, 'sub'), 'cat.png')

    const { entries } = syncMountStatus(dir, [{ path: nested, name: 'cat.png' }])
    writeMountStatus(dir, entries)

    expect(recordUpload(nested, 'https://files.catbox.moe/parent.png')).toBe(true)

    // Written next to the existing status.json, not into the subfolder.
    expect(hasMountStatus(join(dir, 'sub'))).toBe(false)
    expect(readMountStatus(dir)[0]).toMatchObject({
      image_name: 'cat.png',
      status: 'uploaded',
      url: 'https://files.catbox.moe/parent.png',
    })
  })

  it('updates an existing row in place rather than duplicating it', async () => {
    const dir = join(root, 'shoot')
    const path = await image(dir, 'cat.png')

    recordUpload(path, 'https://files.catbox.moe/first.png')
    recordUpload(path, 'https://files.catbox.moe/second.png')

    const entries = readMountStatus(dir)
    expect(entries).toHaveLength(1)
    expect(entries[0]!.url).toBe('https://files.catbox.moe/second.png')
  })

  it('treats a missing ledger as empty instead of throwing', () => {
    expect(readMountStatus(join(root, 'nothing-here'))).toEqual([])
    expect(hasMountStatus(join(root, 'nothing-here'))).toBe(false)
    expect(findUploadedUrl(join(root, 'nothing-here', 'cat.png'))).toBeNull()
  })

  it('survives a ledger that is not valid JSON', async () => {
    const dir = join(root, 'shoot')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'status.json'), '{ this is not json', 'utf8')

    expect(readMountStatus(dir)).toEqual([])

    // And it must still be writable, so a broken file can be repaired by a mount.
    const path = await image(dir, 'cat.png')
    const { entries } = syncMountStatus(dir, [{ path, name: 'cat.png' }])
    expect(writeMountStatus(dir, entries)).toBe(true)
    expect(readMountStatus(dir)).toHaveLength(1)
  })

  it('reads a hand-written ledger with alternate spellings', async () => {
    const dir = join(root, 'shoot')
    await mkdir(dir, { recursive: true })
    await writeFile(
      join(dir, 'status.json'),
      JSON.stringify([
        { image_name: 'cat.png', status: 'UPLOADED', url: 'https://files.catbox.moe/a.png' },
        // A row with no link counts as not uploaded, whatever it claims.
        { image_name: 'dog.png', status: 'uploaded', url: '' },
      ]),
      'utf8',
    )

    const entries = readMountStatus(dir)
    expect(entries.map((entry) => entry.status)).toEqual(['uploaded', 'not uploaded'])

    const path = await image(dir, 'cat.png')
    expect(findUploadedUrl(path)).toBe('https://files.catbox.moe/a.png')
  })

  it('accepts a ledger wrapped in an images array', async () => {
    const dir = join(root, 'shoot')
    await mkdir(dir, { recursive: true })
    await writeFile(
      join(dir, 'status.json'),
      JSON.stringify({ images: [{ image_name: 'cat.png', status: 'uploaded', url: 'https://x/y.png' }] }),
      'utf8',
    )

    expect(readMountStatus(dir)).toHaveLength(1)
    expect(readMountStatus(dir)[0]!.url).toBe('https://x/y.png')
  })

  it('ignores a blank URL rather than recording it', async () => {
    const dir = join(root, 'shoot')
    const path = await image(dir, 'cat.png')

    expect(recordUpload(path, '')).toBe(false)
    expect(hasMountStatus(dir)).toBe(false)
  })

  it('stamps uploadedAt on recorded uploads', async () => {
    const dir = join(root, 'shoot')
    const path = await image(dir, 'cat.png')

    recordUpload(path, 'https://files.catbox.moe/stamped.png')

    const entries = readMountStatus(dir)
    expect(entries[0]!.uploadedAt).toBeGreaterThan(0)
  })

  it('records an upscale link, local path, and factor on the same row', async () => {
    const dir = join(root, 'shoot')
    const path = await image(dir, 'cat.png')

    recordUpload(path, 'https://files.catbox.moe/original.png')
    expect(
      recordUpscaleUpload(path, {
        url: 'https://files.catbox.moe/cat_upscale2x.jpg',
        path: join(dir, 'cat_upscale2x.jpg'),
        factor: '2x',
      }),
    ).toBe(true)

    const entries = readMountStatus(dir)
    expect(entries).toHaveLength(1)
    expect(entries[0]!.url).toBe('https://files.catbox.moe/original.png')
    expect(entries[0]!.upscale_url).toBe('https://files.catbox.moe/cat_upscale2x.jpg')
    expect(entries[0]!.upscale_factor).toBe('2x')
    expect(entries[0]!.upscale_path).toContain('cat_upscale2x.jpg')
    expect(entries[0]!.upscaleUploadedAt).toBeGreaterThan(0)
  })

  it('finds a fresh upscale record for reuse', async () => {
    const dir = join(root, 'shoot')
    const path = await image(dir, 'cat.png')
    const upscalePath = join(dir, 'cat_upscale2x.jpg')

    recordUpscaleUpload(path, {
      url: 'https://files.catbox.moe/cat_upscale2x.jpg',
      path: upscalePath,
      factor: '2x',
    })

    expect(findUpscaleRecord(path)).toEqual({
      url: 'https://files.catbox.moe/cat_upscale2x.jpg',
      path: upscalePath,
      factor: '2x',
    })
  })

  it('keeps the saved upscale path when its link expires', async () => {
    const dir = join(root, 'shoot')
    const path = await image(dir, 'cat.png')
    const upscalePath = join(dir, 'cat_upscale2x.jpg')

    await writeFile(
      join(dir, 'status.json'),
      JSON.stringify([
        {
          image_name: 'cat.png',
          status: 'not uploaded',
          url: '',
          path: 'cat.png',
          upscale_url: 'https://files.catbox.moe/old_upscale.jpg',
          upscaleUploadedAt: Date.now() - 10 * 60 * 1000,
          upscale_path: upscalePath,
          upscale_factor: '2x',
        },
      ]),
      'utf8',
    )

    const record = findUpscaleRecord(path)
    expect(record?.url).toBe('')
    expect(record?.path).toBe(upscalePath)
    expect(record?.factor).toBe('2x')
  })

  it('preserves upscale fields when a folder is mounted again', async () => {
    const dir = join(root, 'shoot')
    const path = await image(dir, 'cat.png')

    const first = syncMountStatus(dir, [{ path, name: 'cat.png' }])
    writeMountStatus(dir, first.entries)
    recordUpscaleUpload(path, {
      url: 'https://files.catbox.moe/keep_upscale.jpg',
      path: join(dir, 'cat_upscale2x.jpg'),
      factor: '2x',
    })

    const second = syncMountStatus(dir, [{ path, name: 'cat.png' }])
    expect(second.entries[0]!.upscale_url).toBe('https://files.catbox.moe/keep_upscale.jpg')
    expect(second.entries[0]!.upscale_factor).toBe('2x')
    expect(second.entries[0]!.upscale_path).toContain('cat_upscale2x.jpg')
  })

  it('treats a hand-written row without uploadedAt as reusable', async () => {
    const dir = join(root, 'shoot')
    const path = await image(dir, 'cat.png')
    await mkdir(dir, { recursive: true })
    await writeFile(
      join(dir, 'status.json'),
      JSON.stringify([
        { image_name: 'cat.png', status: 'uploaded', url: 'https://files.catbox.moe/hand.png' },
      ]),
      'utf8',
    )

    expect(findUploadedUrl(path)).toBe('https://files.catbox.moe/hand.png')
  })

  it('expires a link recorded before the TTL passes, then replaces it', async () => {
    const dir = join(root, 'shoot')
    const path = await image(dir, 'cat.png')

    // Write the ledger by hand with an uploadedAt far in the past.
    await writeFile(
      join(dir, 'status.json'),
      JSON.stringify([
        {
          image_name: 'cat.png',
          status: 'uploaded',
          url: 'https://files.catbox.moe/old.png',
          uploadedAt: Date.now() - 10 * 60 * 1000, // 10 minutes ago, default TTL is 5
        },
      ]),
      'utf8',
    )

    // Stale: the lookup refuses it so the queue uploads again.
    expect(findUploadedUrl(path)).toBeNull()

    // The replacement upload overwrites the row with a fresh stamp.
    recordUpload(path, 'https://files.catbox.moe/new.png')
    expect(findUploadedUrl(path)).toBe('https://files.catbox.moe/new.png')

    const onDisk = JSON.parse(await readFile(join(dir, 'status.json'), 'utf8'))
    expect(onDisk[0].url).toBe('https://files.catbox.moe/new.png')
    expect(onDisk[0].uploadedAt).toBeGreaterThan(Date.now() - 60_000)
  })

  it('keeps a link recorded inside the TTL window', async () => {
    const dir = join(root, 'shoot')
    const path = await image(dir, 'cat.png')

    recordUpload(path, 'https://files.catbox.moe/fresh.png')
    expect(findUploadedUrl(path)).toBe('https://files.catbox.moe/fresh.png')
  })

  it('disables expiry when settings.json sets uploadReuseTtlMs to 0', async () => {
    const dir = join(root, 'shoot')
    const path = await image(dir, 'cat.png')

    // settings.json lives in the repo data/ dir; patch and restore around the check.
    // A fresh checkout, as on the build server, does not have the file yet.
    const settingsPath = join(process.cwd(), 'data', 'settings.json')
    const previous = existsSync(settingsPath) ? readFileSync(settingsPath, 'utf8') : null

    try {
      mkdirSync(dirname(settingsPath), { recursive: true })
      writeFileSync(
        settingsPath,
        JSON.stringify({ ...JSON.parse(previous ?? '{}'), uploadReuseTtlMs: 0 }),
        'utf8',
      )

      await writeFile(
        join(dir, 'status.json'),
        JSON.stringify([
          {
            image_name: 'cat.png',
            status: 'uploaded',
            url: 'https://files.catbox.moe/ancient.png',
            uploadedAt: Date.now() - 24 * 60 * 60 * 1000,
          },
        ]),
        'utf8',
      )

      expect(findUploadedUrl(path)).toBe('https://files.catbox.moe/ancient.png')
    } finally {
      if (previous === null) rmSync(settingsPath, { force: true })
      else writeFileSync(settingsPath, previous, 'utf8')
    }
  })

  it('drops stale URLs from the ledger view on re-mount', async () => {
    const dir = join(root, 'shoot')
    const path = await image(dir, 'cat.png')

    await writeFile(
      join(dir, 'status.json'),
      JSON.stringify([
        {
          image_name: 'cat.png',
          status: 'uploaded',
          url: 'https://files.catbox.moe/stale.png',
          uploadedAt: Date.now() - 10 * 60 * 1000,
        },
      ]),
      'utf8',
    )

    const { entries, uploaded } = syncMountStatus(dir, [{ path, name: 'cat.png' }])
    expect(uploaded.size).toBe(0)
    expect(entries[0]!.status).toBe('not uploaded')
    expect(entries[0]!.url).toBe('')
  })

  it('reports failure instead of throwing when the folder cannot be written', () => {
    const entries: MountStatusEntry[] = [
      { image_name: 'cat.png', status: 'not uploaded', url: '' },
    ]
    // A path that cannot exist: the caller logs and carries on.
    expect(writeMountStatus(join(root, 'nope', 'deep', 'deeper'), entries)).toBe(false)
  })
})
