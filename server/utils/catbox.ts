import { mkdir, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { withTimeout } from './abort'

const KNOWN_IMAGE_EXTENSION = /^\.(jpe?g|png|webp|gif|avif|bmp|tiff?|heic|heif)$/i

/**
 * Download a rendered result to the output folder, returning the saved path.
 *
 * Every result is saved as .jpg. Only a known image extension is replaced: any
 * other dotted text in the name (such as a model ID like "gpt-image2.6") is kept.
 *
 * Kept here because it is generic HTTP file streaming, independent of any host.
 */
export async function downloadResult(
  url: string,
  outputDir: string,
  fileName: string,
  signal?: AbortSignal,
): Promise<string> {
  await mkdir(outputDir, { recursive: true })

  const response = await fetch(url, {
    headers: { 'User-Agent': 'digen-render/1.0' },
    signal: withTimeout(300_000, signal),
  })
  if (!response.ok || !response.body) {
    throw new Error(`Download failed (HTTP ${response.status}): ${fileName}`)
  }

  const bytes = Buffer.from(await response.arrayBuffer())
  const safeName = sanitiseFileName(`${stripKnownExtension(fileName)}.jpg`)
  const path = join(outputDir, safeName)

  await writeFile(path, bytes)
  return path
}

/** Remove a trailing known image extension, leaving any other dotted text alone. */
function stripKnownExtension(name: string): string {
  const extension = extname(name)
  return KNOWN_IMAGE_EXTENSION.test(extension) ? name.slice(0, -extension.length) : name
}

/** Strip anything filesystem-hostile from a download filename. */
function sanitiseFileName(name: string): string {
  return (basename(name) || 'image.jpg').replace(/[\\/:*?"<>|]/g, '_')
}
