/**
 * Zero-dependency image dimension probing and output size solving.
 *
 * The Digen API accepts explicit width/height plus an `image_size` string.
 * The web app fills a TOTAL pixel budget (1K = 1024x1024 = 1,048,576 px,
 * 2K = 2048x2048), shapes it with a ratio (the source's own, or one chosen by
 * hand), sends `image_size` as "WxH", and tags `resolution_model` when the
 * ratio matches a preset.
 */

export interface ImageDims {
  width: number
  height: number
  type: string
}

/** Sentinel for "let the web decide": follow each source image's own ratio. */
export const AUTO_RATIO = 'auto'

/**
 * Below this the API is likely to reject the request outright, so it acts as a
 * floor. It is deliberately below the 64px floor the old code used for the
 * short side: that floor fought with the cap on wide panoramas.
 */
const MIN_SHORT_SIDE = 64
const LONGEST_EDGE = 4096

function readPng(buf: Buffer): ImageDims | null {
  if (buf.length < 24) return null
  if (buf.readUInt32BE(0) !== 0x89504e47) return null
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), type: 'png' }
}

function readGif(buf: Buffer): ImageDims | null {
  if (buf.length < 10) return null
  if (buf.toString('ascii', 0, 3) !== 'GIF') return null
  return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8), type: 'gif' }
}

function readJpeg(buf: Buffer): ImageDims | null {
  if (buf.length < 4) return null
  if (buf.readUInt16BE(0) !== 0xffd8) return null

  let offset = 2
  while (offset + 9 < buf.length) {
    if (buf[offset] !== 0xff) {
      offset += 1
      continue
    }
    const marker = buf[offset + 1]!

    // SOF0/1/2/3/5/6/7/9/10/11/13/14/15 carry the frame dimensions.
    if (
      (marker >= 0xc0 && marker <= 0xcf) &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc
    ) {
      return {
        height: buf.readUInt16BE(offset + 5),
        width: buf.readUInt16BE(offset + 7),
        type: 'jpeg',
      }
    }

    // Standalone markers carry no length field.
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      offset += 2
      continue
    }

    const segmentLength = buf.readUInt16BE(offset + 2)
    if (segmentLength < 2) return null
    offset += 2 + segmentLength
  }
  return null
}

function readWebp(buf: Buffer): ImageDims | null {
  if (buf.length < 30) return null
  if (buf.toString('ascii', 0, 4) !== 'RIFF') return null
  if (buf.toString('ascii', 8, 12) !== 'WEBP') return null

  const format = buf.toString('ascii', 12, 16)

  if (format === 'VP8 ') {
    return {
      width: buf.readUInt16LE(26) & 0x3fff,
      height: buf.readUInt16LE(28) & 0x3fff,
      type: 'webp',
    }
  }

  if (format === 'VP8L') {
    const bits = buf.readUInt32LE(21)
    return {
      width: (bits & 0x3fff) + 1,
      height: ((bits >> 14) & 0x3fff) + 1,
      type: 'webp',
    }
  }

  if (format === 'VP8X') {
    const width = 1 + (buf[24]! | (buf[25]! << 8) | (buf[26]! << 16))
    const height = 1 + (buf[27]! | (buf[28]! << 8) | (buf[29]! << 16))
    return { width, height, type: 'webp' }
  }

  return null
}

function readBmp(buf: Buffer): ImageDims | null {
  if (buf.length < 26) return null
  if (buf[0] !== 0x42 || buf[1] !== 0x4d) return null
  return { width: Math.abs(buf.readInt32LE(18)), height: Math.abs(buf.readInt32LE(22)), type: 'bmp' }
}

/** Read image dimensions straight from a file header. Only the first 64 KB is loaded. */
export async function probeImage(filePath: string): Promise<ImageDims | null> {
  const { open } = await import('node:fs/promises')
  const handle = await open(filePath, 'r')
  try {
    const { buffer } = await handle.read(Buffer.alloc(64 * 1024), 0, 64 * 1024, 0)
    return (
      readPng(buffer) ||
      readJpeg(buffer) ||
      readWebp(buffer) ||
      readGif(buffer) ||
      readBmp(buffer)
    )
  } finally {
    await handle.close()
  }
}

/** Total-pixel budget per named tier. 1K = 1024², 2K = 2048². */
export function pixelBudgetFor(imageSize: string): number | null {
  switch (imageSize) {
    case '1K':
      return 1024 * 1024
    case '2K':
      return 2048 * 2048
    case '':
      return null
    default:
      return null
  }
}

/** Ratio presets Digen's web app offers, as width/height. */
export const RESOLUTION_PRESETS: { label: string; ratio: number }[] = [
  { label: '1:1', ratio: 1 },
  { label: '2:3', ratio: 2 / 3 },
  { label: '3:4', ratio: 3 / 4 },
  { label: '9:16', ratio: 9 / 16 },
  { label: '21:9', ratio: 21 / 9 },
  { label: '3:2', ratio: 3 / 2 },
  { label: '4:3', ratio: 4 / 3 },
  { label: '16:9', ratio: 16 / 9 },
]

/**
 * Every ratio the picker offers, with its orientation.
 *
 * The list is the eight presets Digen tags as `resolution_model`, plus "auto",
 * which hands the ratio decision back to each image. Extras beyond the eight
 * would render fine but never earn a `resolution_model` tag, so they are left
 * out rather than offered as second-class citizens.
 */
export const RATIO_OPTIONS: { id: string; label: string; ratio: number | null; side: string }[] = [
  { id: AUTO_RATIO, label: 'Auto', ratio: null, side: 'web decides from the source' },
  ...RESOLUTION_PRESETS.map((preset) => ({
    id: preset.label,
    label: preset.label,
    ratio: preset.ratio,
    side: describeRatio(preset.ratio),
  })),
]

/** The ids a caller may legally pass as `aspectRatio`. */
export const RATIO_IDS: string[] = RATIO_OPTIONS.map((option) => option.id)

/**
 * Turn a stored ratio id into a width/height number.
 *
 * Anything unrecognised falls back to null, which means "no fixed ratio", so a
 * hand-edited settings.json can never wedge the app on a dead value.
 */
export function parseAspectRatio(aspectRatio: string | null | undefined): number | null {
  const wanted = (aspectRatio ?? '').trim()
  if (!wanted || wanted === AUTO_RATIO) return null
  return RATIO_OPTIONS.find((option) => option.id === wanted)?.ratio ?? null
}

function describeRatio(ratio: number): string {
  if (ratio === 1) return 'square'
  return ratio > 1 ? 'landscape' : 'portrait'
}

function snap(value: number): number {
  const SNAP = 8
  return Math.max(SNAP, Math.round(value / SNAP) * SNAP)
}

export interface RenderSizeOptions {
  /** Ratio id from RATIO_OPTIONS, or 'auto'/null to follow the source. */
  aspectRatio?: string | null
}

/**
 * Compute the render size for a source image.
 *
 * With a pixel tier the output ALWAYS fills it, whatever the source measures:
 * the app asks for "render at 1K", not "render at the source size", and the
 * output provides its own detail. Refusing to go past the source was the bug —
 * a 640x480 source came back 640x480 even with 2K selected. The tier is a TOTAL
 * pixel budget, not a longest-side cap: 1K covers 1024x1024 = 1,048,576 pixels,
 * spread over the ratio (1397x750 for 3:2, matching Digen's own web behaviour).
 * Both sides snap to multiples of 8.
 *
 * With no tier ("Source") the ratio still applies: the source's pixel count is
 * reshaped to the requested ratio, preserving area.
 */
export function solveRenderSize(
  source: { width: number; height: number },
  imageSize: string,
  options: RenderSizeOptions | string | null = null,
): { width: number; height: number } {
  const aspectRatio = typeof options === 'string' || options === null ? null : options.aspectRatio

  const srcW = Math.max(1, Math.round(source.width))
  const srcH = Math.max(1, Math.round(source.height))
  const budget = pixelBudgetFor(imageSize)
  const fixedRatio = parseAspectRatio(aspectRatio)
  const ratio = fixedRatio ?? srcW / srcH

  // No tier: keep the source's pixel count, reshaped to the ratio.
  if (budget === null) {
    const area = srcW * srcH
    return {
      width: clamp(snap(Math.sqrt(area * ratio))),
      height: clamp(snap(Math.sqrt(area / ratio))),
    }
  }

  // Fill the budget: long side = sqrt(budget * ratio), short side = budget / long.
  // Upscaling is wanted here, so nothing clamps this back to the source size.
  const width = Math.sqrt(budget * ratio)
  const height = Math.sqrt(budget / ratio)

  return { width: clamp(snap(width)), height: clamp(snap(height)) }
}

/** "WxH" string for image_size, e.g. "1397x750". */
export function formatImageSize(width: number, height: number): string {
  return `${width}x${height}`
}

/**
 * The preset whose ratio matches the solved size within tolerance, or null.
 * Digen's web only tags resolution_model when the ratio is one of the presets.
 */
export function matchResolutionPreset(
  width: number,
  height: number,
  tolerance = 0.02,
): string | null {
  const ratio = width / height
  let best: { label: string; delta: number } | null = null

  for (const preset of RESOLUTION_PRESETS) {
    const delta = Math.abs(ratio - preset.ratio) / preset.ratio
    if (delta <= tolerance && (best === null || delta < best.delta)) {
      best = { label: preset.label, delta }
    }
  }

  return best?.label ?? null
}

/**
 * The budget always wins. An extreme ratio such as 30:1 therefore yields a
 * short side below MIN_SHORT_SIDE at 1K, because raising it would push the
 * total past the pixel budget the caller asked for.
 */
function clamp(value: number): number {
  return Math.min(LONGEST_EDGE, Math.max(MIN_SHORT_SIDE, value))
}

export function formatRatio(dims: { width: number; height: number }): string {
  const divisor = greatestCommonDivisor(dims.width, dims.height)
  if (divisor <= 1) return `${dims.width}:${dims.height}`
  return `${dims.width / divisor}:${dims.height / divisor}`
}

export function greatestCommonDivisor(a: number, b: number): number {
  let x = Math.abs(Math.round(a))
  let y = Math.abs(Math.round(b))
  while (y) {
    const next = x % y
    x = y
    y = next
  }
  return x || 1
}

export const IMAGE_EXTENSIONS = new Set([
  'jpg',
  'jpeg',
  'png',
  'webp',
  'gif',
  'bmp',
  'tif',
  'tiff',
  'avif',
  'jfif',
  'heic',
])

export function hasImageExtension(filePath: string): boolean {
  const match = filePath.toLowerCase().match(/\.([a-z0-9]+)$/)
  return match ? IMAGE_EXTENSIONS.has(match[1]!) : false
}