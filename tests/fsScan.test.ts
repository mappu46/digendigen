/**
 * Folder scanning picks up exactly the images sitting at the level of the
 * mounted folder.
 *
 * Mounting D://Folder1 must collect Img1, Img2, Img3 but leave anything inside
 * a subfolder (e.g. MoreImageFolder) alone: those images are standalone, and
 * reaching into them would pull images the user did not ask for into the run.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { scanFolder } from '../server/utils/fsScan'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

let root: string

async function image(dir: string, name: string): Promise<void> {
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, name), PNG)
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'digen-scan-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('scanFolder', () => {
  it('collects only the images directly inside the mounted folder', async () => {
    const mount = join(root, 'Folder1')
    await image(mount, 'img1.png')
    await image(mount, 'img2.png')
    await image(mount, 'img3.png')
    await image(join(mount, 'MoreImageFolder'), 'img1.1.png')
    await image(join(mount, 'MoreImageFolder'), 'img1.2.png')

    const files = await scanFolder(mount)

    expect(files.map((file) => file.name).sort()).toEqual(['img1.png', 'img2.png', 'img3.png'])
  })

  it('ignores non-image files at the top level', async () => {
    const mount = join(root, 'Folder1')
    await image(mount, 'img1.png')
    await writeFile(join(mount, 'notes.txt'), 'hello', 'utf8')
    await writeFile(join(mount, 'status.json'), '[]', 'utf8')

    const files = await scanFolder(mount)

    expect(files.map((file) => file.name)).toEqual(['img1.png'])
  })

  it('returns an empty list when a folder holds only subfolders', async () => {
    const mount = join(root, 'Folder1')
    await image(join(mount, 'MoreImageFolder'), 'img1.1.png')

    const files = await scanFolder(mount)

    expect(files).toEqual([])
  })
})
