import { previewSizesFor } from '../utils/fsScan'
import { loadFromDisk } from '../utils/config'

loadFromDisk()

/**
 * Re-solve the render size for paths the client already has on screen.
 *
 * The grid under each thumbnail shows the size a render will request, and that
 * number depends on the size tier and ratio. Both can change while a folder
 * stays mounted, and a full rescan just to refresh a label would re-walk the
 * whole tree, so this re-solves the listed paths against current settings.
 *
 * Paths that cannot be probed fall back to a square, matching the scan.
 */
export default defineEventHandler(async (event) => {
  const body = await readBody<{ paths?: string[] }>(event)
  const paths = Array.isArray(body?.paths) ? body.paths.filter((p) => typeof p === 'string') : []

  if (!paths.length) return { sizes: [] }

  const sizes = await previewSizesFor(paths)
  return {
    sizes: paths.map((path, index) => ({
      path,
      width: sizes[index]?.width ?? null,
      height: sizes[index]?.height ?? null,
    })),
  }
})
