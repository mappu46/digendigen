import { existsSync } from 'node:fs'
import { loadFromDisk } from '../utils/config'
import { previewSizes, scanFolder } from '../utils/fsScan'
import { syncMountStatus, writeMountStatus } from '../utils/mountStatus'

loadFromDisk()

export default defineEventHandler(async (event) => {
  const body = await readBody<{ path?: string }>(event)
  const target = String(body?.path || '').trim()

  if (!target) {
    throw createError({ statusCode: 400, statusMessage: 'Provide a folder path' })
  }

  try {
    const files = await scanFolder(target)
    const sizes = previewSizes(files)
    const listed = files.map((file, index) => ({
      ...file,
      renderWidth: sizes[index]?.width ?? null,
      renderHeight: sizes[index]?.height ?? null,
    }))

    // Mounting a folder writes status.json into it: one row per image with
    // "uploaded" / "not uploaded" and the URL it was given. Re-renders then
    // reuse those links instead of uploading the same bytes again, which is
    // what keeps the image host from filling up with duplicates.
    const { entries, uploaded } = syncMountStatus(target, files)
    const wroteStatus = writeMountStatus(target, entries)

    return {
      root: target,
      count: files.length,
      files: listed,
      status: {
        file: 'status.json',
        path: target,
        written: wroteStatus,
        exists: existsSync(target),
        uploaded: uploaded.size,
        images: entries.length,
      },
    }
  } catch (error) {
    throw createError({
      statusCode: 400,
      statusMessage: error instanceof Error ? error.message : 'Could not scan that folder',
    })
  }
})