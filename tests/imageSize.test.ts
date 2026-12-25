import { describe, expect, it } from 'vitest'
import {
  AUTO_RATIO,
  RATIO_IDS,
  formatImageSize,
  formatRatio,
  greatestCommonDivisor,
  hasImageExtension,
  matchResolutionPreset,
  parseAspectRatio,
  pixelBudgetFor,
  probeImage,
  solveRenderSize,
} from '../server/utils/imageSize'

describe('solveRenderSize', () => {
  it('fills the 1K pixel budget on a 3:2 source, like the web does', () => {
    const size = solveRenderSize({ width: 3000, height: 2000 }, '1K')
    // sqrt(1048576 * 1.5) = 1254.4 -> snapped 1256; sqrt(1048576 / 1.5) = 836.1 -> 840
    expect(size.width).toBe(1256)
    expect(size.height).toBe(840)
    // Snapping pushes the total slightly over; it must stay within ~1%.
    expect(size.width * size.height).toBeLessThan(1048576 * 1.01)
    expect(size.width / size.height).toBeCloseTo(1.5, 1)
  })

  it('fills the 1K budget for a portrait source', () => {
    const size = solveRenderSize({ width: 2000, height: 3000 }, '1K')
    expect(size.width).toBe(840)
    expect(size.height).toBe(1256)
  })

  it('stays within the 1K total budget regardless of ratio', () => {
    for (const source of [
      { width: 8000, height: 6000 },
      { width: 6000, height: 8000 },
      { width: 4000, height: 4000 },
      { width: 1333, height: 999 },
    ]) {
      const size = solveRenderSize(source, '1K')
      expect(size.width * size.height).toBeLessThanOrEqual(1048576 + 16384)
    }
  })

  it('scales a small source UP to the budget instead of staying small', () => {
    // The bug: 1K/2K used to refuse to exceed the source, so a 640x480 photo
    // came back 640x480 no matter which tier was selected.
    const size = solveRenderSize({ width: 640, height: 480 }, '1K')
    expect(size.width * size.height).toBeGreaterThan(1048576 * 0.9)
    expect(size.width).toBeGreaterThan(640)
    expect(size.height).toBeGreaterThan(480)
    // ...and it keeps the 4:3 ratio while doing so.
    expect(size.width / size.height).toBeCloseTo(4 / 3, 1)
  })

  it('reaches the 2K budget from a thumbnail-sized source', () => {
    const size = solveRenderSize({ width: 100, height: 100 }, '2K')
    expect(size.width).toBe(2048)
    expect(size.height).toBe(2048)
  })

  it('fills a budget that is smaller than the source too', () => {
    // Downscaling never regressed, but it is the same code path now.
    const size = solveRenderSize({ width: 6000, height: 4000 }, '1K')
    expect(size.width * size.height).toBeLessThanOrEqual(1048576 + 16384)
    expect(size.width).toBeLessThan(6000)
  })

  it('honours 2K as four times the 1K pixel budget', () => {
    const one = solveRenderSize({ width: 3000, height: 2000 }, '1K')
    const two = solveRenderSize({ width: 3000, height: 2000 }, '2K')
    expect(two.width).toBeCloseTo(one.width * 2, 0)
    expect(two.width * two.height).toBeGreaterThan(one.width * one.height)
  })

  it('keeps the source size when the tier is empty', () => {
    const size = solveRenderSize({ width: 1234, height: 567 }, '')
    expect(size.width).toBe(1232)
    expect(size.height).toBe(568)
  })

  it('snaps both sides to a multiple of 8', () => {
    for (const source of [
      { width: 1333, height: 999 },
      { width: 999, height: 1333 },
      { width: 1021, height: 777 },
    ]) {
      const size = solveRenderSize(source, '1K')
      expect(size.width % 8).toBe(0)
      expect(size.height % 8).toBe(0)
    }
  })

  it('keeps an extreme panorama inside the budget', () => {
    const size = solveRenderSize({ width: 6000, height: 200 }, '1K')
    expect(size.width * size.height).toBeLessThanOrEqual(1048576 + 16384)
    // 30:1 at a 1M-pixel budget gives ~5605x187 -> snapped, floored at 64.
    expect(size.height).toBeGreaterThanOrEqual(64)
  })

  it('never sends a dimension below the API floor', () => {
    for (const source of [
      { width: 6000, height: 200 },
      { width: 200, height: 6000 },
      { width: 9999, height: 3 },
      { width: 3, height: 9999 },
      { width: 1, height: 1 },
    ]) {
      const size = solveRenderSize(source, '1K')
      expect(Math.min(size.width, size.height)).toBeGreaterThanOrEqual(64)
    }
  })

  it('handles square sources without drift', () => {
    const size = solveRenderSize({ width: 5000, height: 5000 }, '1K')
    expect(size.width).toBe(1024)
    expect(size.height).toBe(1024)
  })

  it('survives a zero or malformed source', () => {
    const size = solveRenderSize({ width: 0, height: 0 }, '1K')
    expect(size.width).toBeGreaterThanOrEqual(64)
    expect(size.height).toBeGreaterThanOrEqual(64)
  })
})

describe('ratio control', () => {
  it('offers auto plus the eight Digen presets', () => {
    expect(RATIO_IDS[0]).toBe(AUTO_RATIO)
    expect(RATIO_IDS.slice(1)).toEqual([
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

  it('parses a preset id into a ratio, and auto into null', () => {
    expect(parseAspectRatio('16:9')).toBeCloseTo(16 / 9, 6)
    expect(parseAspectRatio('2:3')).toBeCloseTo(2 / 3, 6)
    expect(parseAspectRatio('auto')).toBeNull()
    expect(parseAspectRatio('')).toBeNull()
    expect(parseAspectRatio('99:1')).toBeNull()
  })

  it('forces the chosen ratio onto an image of another shape', () => {
    // A portrait source forced to 16:9 must come out landscape.
    const size = solveRenderSize(
      { width: 1000, height: 2000 },
      '1K',
      { aspectRatio: '16:9' },
    )
    expect(size.width / size.height).toBeCloseTo(16 / 9, 1)
    expect(size.width).toBeGreaterThan(size.height)
    expect(size.width * size.height).toBeLessThanOrEqual(1048576 + 16384)
  })

  it('applies the same ratio to every image in a batch', () => {
    const sources = [
      { width: 4000, height: 3000 },
      { width: 800, height: 1200 },
      { width: 2500, height: 2500 },
    ]
    for (const source of sources) {
      const size = solveRenderSize(source, '1K', { aspectRatio: '3:2' })
      expect(size.width / size.height).toBeCloseTo(1.5, 1)
    }
  })

  it('follows the source ratio under auto', () => {
    const size = solveRenderSize({ width: 3000, height: 1000 }, '1K', { aspectRatio: 'auto' })
    expect(size.width / size.height).toBeCloseTo(3, 0)
  })

  it('reshapes the source pixel count when no tier is selected', () => {
    // "Source" keeps the pixel count, not the shape, when a ratio is forced.
    const source = { width: 1600, height: 900 }
    const size = solveRenderSize(source, '', { aspectRatio: '1:1' })
    expect(size.width).toBe(size.height)
    expect(size.width * size.height).toBeCloseTo(1600 * 900, -4)
  })

  it('leaves the source untouched under auto with no tier', () => {
    const size = solveRenderSize({ width: 1600, height: 900 }, '', { aspectRatio: 'auto' })
    expect(size.width).toBe(1600)
    expect(size.height).toBe(904)
  })

  it('stays usable when the stored ratio is unknown', () => {
    // A hand-edited settings.json must not wedge the solver.
    const size = solveRenderSize({ width: 3000, height: 2000 }, '1K', { aspectRatio: 'nonsense' })
    expect(size.width / size.height).toBeCloseTo(1.5, 1)
  })

  it('sends resolution_model for a forced preset ratio', () => {
    const size = solveRenderSize({ width: 4000, height: 3000 }, '1K', { aspectRatio: '16:9' })
    expect(matchResolutionPreset(size.width, size.height)).toBe('16:9')
  })
})

describe('pixelBudgetFor', () => {
  it('maps tiers to total pixel budgets', () => {
    expect(pixelBudgetFor('1K')).toBe(1024 * 1024)
    expect(pixelBudgetFor('2K')).toBe(2048 * 2048)
    expect(pixelBudgetFor('')).toBeNull()
    expect(pixelBudgetFor('unknown')).toBeNull()
  })
})

describe('formatImageSize', () => {
  it('renders the WxH string the web app sends', () => {
    expect(formatImageSize(1397, 750)).toBe('1397x750')
    expect(formatImageSize(1024, 1024)).toBe('1024x1024')
  })
})

describe('matchResolutionPreset', () => {
  it('matches exact preset ratios', () => {
    expect(matchResolutionPreset(1024, 1024)).toBe('1:1')
    expect(matchResolutionPreset(1920, 1080)).toBe('16:9')
    expect(matchResolutionPreset(1080, 1920)).toBe('9:16')
    expect(matchResolutionPreset(1500, 1000)).toBe('3:2')
    expect(matchResolutionPreset(1000, 1500)).toBe('2:3')
    expect(matchResolutionPreset(1200, 1600)).toBe('3:4')
    expect(matchResolutionPreset(1600, 1200)).toBe('4:3')
  })

  it('matches 21:9 in both orientations', () => {
    expect(matchResolutionPreset(2520, 1080)).toBe('21:9')
    expect(matchResolutionPreset(1080, 2520)).toBeNull()
  })

  it('returns null for off-preset ratios', () => {
    // 1397/750 = 1.8627, not close to any preset.
    expect(matchResolutionPreset(1397, 750)).toBeNull()
  })

  it('accepts small snapping drift', () => {
    // 16:9 would be 1024x576; 1024x568 is within tolerance.
    expect(matchResolutionPreset(1024, 568)).toBe('16:9')
  })
})

describe('formatRatio', () => {
  it('reduces to a clean ratio', () => {
    expect(formatRatio({ width: 1024, height: 683 })).toBe('1024:683')
    expect(formatRatio({ width: 800, height: 600 })).toBe('4:3')
  })
})

describe('greatestCommonDivisor', () => {
  it('computes the gcd', () => {
    expect(greatestCommonDivisor(1024, 683)).toBe(1)
    expect(greatestCommonDivisor(800, 600)).toBe(200)
  })
})

describe('hasImageExtension', () => {
  it('accepts known image types', () => {
    expect(hasImageExtension('a/b/photo.JPG')).toBe(true)
    expect(hasImageExtension('x.png')).toBe(true)
    expect(hasImageExtension('y.webp')).toBe(true)
  })

  it('rejects everything else', () => {
    expect(hasImageExtension('notes.txt')).toBe(false)
    expect(hasImageExtension('clip.mp4')).toBe(false)
    expect(hasImageExtension('noext')).toBe(false)
  })
})

describe('probeImage', () => {
  const fixtures = [
    {
      name: 'pixel.png',
      bytes: Buffer.from(
        '89504e470d0a1a0a0000000d49484452000000640000000a8000600000200',
        'hex',
      ),
      width: 100,
      height: 10,
    },
  ]

  it('reads PNG dimensions from the header', async () => {
    const { mkdtemp, writeFile } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')

    const dir = await mkdtemp(join(tmpdir(), 'probe-'))
    const file = join(dir, fixtures[0]!.name)
    await writeFile(file, fixtures[0]!.bytes)

    const dims = await probeImage(file)
    expect(dims?.width).toBe(100)
    expect(dims?.height).toBe(10)
    expect(dims?.type).toBe('png')
  })

  it('returns null for a non-image file', async () => {
    const { mkdtemp, writeFile } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')

    const dir = await mkdtemp(join(tmpdir(), 'probe-'))
    const file = join(dir, 'notes.txt')
    await writeFile(file, 'just some text, definitely not an image header')

    expect(await probeImage(file)).toBeNull()
  })
})