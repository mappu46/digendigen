import { mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { basename, extname, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { downloadResult } from './catbox'
import { fetchCredit, fetchTask, submitRender, submitUpscale } from './digen'
import {
  effectiveUpscaleDir,
  getSettings,
  UPSCALE_FACTORS,
  type RenderJob,
  type RenderSettings,
  type UpscaleFactor,
} from './config'
import { probeImage, solveRenderSize } from './imageSize'
import { findUploadedUrl, findUpscaleRecord, recordUpload, recordUpscaleUpload } from './mountStatus'
import { uploadWithSelectedProvider } from './providers'
import { isAbortError } from './abort'

/**
 * The render queue.
 *
 * A module-level singleton with a fixed-size slot pool. Each slot runs one job
 * end to end: upload to catbox, submit to Digen, poll once per second, download
 * the result. A slot is only released when that job reaches a terminal state,
 * which is what makes the "only 2 at a time" behaviour fall out naturally: when
 * 1 of 2 finishes, exactly one queued job starts.
 */

export interface QueueState {
  running: boolean
  jobs: RenderJob[]
  startedAt: number | null
  completedAt: number | null
}

const state: QueueState = {
  running: false,
  jobs: [],
  startedAt: null,
  completedAt: null,
}

let active = 0
let cancelled = false
let dispatcher: Promise<void> | null = null

/** Individual jobs the user cancelled while the rest of the queue keeps going. */
const cancelledJobs = new Set<string>()

/** One AbortController per running job, so Cancel stops in-flight requests. */
const controllers = new Map<string, AbortController>()

export function getQueueState(): QueueState {
  return state
}

export function getActiveCount(): number {
  return active
}

export interface EnqueueInput {
  sourcePath?: string | null
  stagedPath?: string | null
  name?: string
  displayPath?: string
  /** True for a text-to-image job: no source file, no upload, no reference_images. */
  textToImage?: boolean
  /** How many images Digen should generate for this job (img2img: per image). */
  batchSize?: number
  /** Resolved prompt text, when the caller already resolved it. Falls back to settings.prompt when absent. */
  prompt?: string
}

/**
 * Add a job to the queue, probing the source image to resolve the render size.
 *
 * A text-to-image job carries no source, so its size comes straight from the
 * chosen tier and ratio rather than from a probed image.
 */
export async function enqueueJobs(inputs: EnqueueInput[]): Promise<RenderJob[]> {
  const settings = getSettings()
  const created: RenderJob[] = []

  for (const input of inputs) {
    const textToImage = input.textToImage === true
    const filePath = input.sourcePath || input.stagedPath
    if (!textToImage && !filePath) continue

    let solved: { width: number; height: number }
    let name: string

    if (textToImage) {
      // No source: solve from a neutral square so 'auto' yields 1:1, or from
      // the chosen ratio when one is set.
      solved = solveRenderSize({ width: 1024, height: 1024 }, settings.imageSize, {
        aspectRatio: settings.aspectRatio,
      })
      name = input.name || `txt2img_${state.jobs.length + created.length + 1}`
    } else {
      const dims = await probeImage(filePath!).catch(() => null)
      const source = dims
        ? { width: dims.width, height: dims.height }
        : { width: 1024, height: 1024 }

      solved = solveRenderSize(source, settings.imageSize, {
        aspectRatio: settings.aspectRatio,
      })
      name = input.name || stripExtension(basename(input.displayPath || filePath!))
    }

    const job: RenderJob = {
      id: randomUUID(),
      name,
      sourcePath: input.sourcePath || null,
      stagedPath: input.stagedPath || null,
      textToImage,
      width: solved.width,
      height: solved.height,
      prompt: input.prompt || settings.prompt,
      model: settings.model,
      imageSize: settings.imageSize,
      batchSize: Math.max(1, Math.floor(input.batchSize ?? settings.batchSize) || 1),
      status: 'pending',
      progress: 0,
      digenId: null,
      digenItemId: null,
      upscale: textToImage
        ? null
        : UPSCALE_FACTORS.includes(settings.upscale as UpscaleFactor)
          ? (settings.upscale as UpscaleFactor)
          : null,
      upscaleFailed: false,
      resultUrls: null,
      outputPath: null,
      outputPaths: null,
      upscalePath: null,
      savedCount: 0,
      error: null,
      createdAt: Date.now(),
      startedAt: null,
      finishedAt: null,
      polls: 0,
    }
    created.push(job)
    state.jobs.push(job)
  }

  return created
}

export function startQueue(): void {
  if (state.running) return
  state.running = true
  cancelled = false
  state.startedAt = Date.now()
  state.completedAt = null
  dispatcher = pump().finally(() => {
    dispatcher = null
  })
}

export function cancelQueue(): void {
  cancelled = true
  for (const controller of controllers.values()) controller.abort()
}

/** Cancel specific jobs; returns how many were still cancellable. */
export function cancelJobs(ids: string[]): number {
  const wanted = new Set(ids.filter(Boolean))
  if (!wanted.size) return 0
  let count = 0
  for (const job of state.jobs) {
    if (!wanted.has(job.id) || TERMINAL.has(job.status)) continue
    cancelledJobs.add(job.id)
    controllers.get(job.id)?.abort()
    if (job.status === 'pending') {
      finish(job, 'cancelled')
    }
    count += 1
  }
  return count
}

function jobCancelled(job: RenderJob): boolean {
  return cancelled || cancelledJobs.has(job.id)
}

export function clearFinished(): void {
  state.jobs = state.jobs.filter(
    (job) => job.status !== 'done' && job.status !== 'failed' && job.status !== 'cancelled',
  )
}

/** Re-queue every failed or cancelled job, optionally narrowed to specific ids. */
export function retryFailed(ids?: string[]): RenderJob[] {
  const wanted = ids && ids.length ? new Set(ids) : null
  const retried: RenderJob[] = []

  for (const job of state.jobs) {
    if (job.status !== 'failed' && job.status !== 'cancelled') continue
    if (wanted && !wanted.has(job.id)) continue
    cancelledJobs.delete(job.id) // clear per-job cancellation flag
    job.status = 'pending'
    job.progress = 0
    job.error = null
    job.digenId = null
    job.digenItemId = null
    job.resultUrls = null
    job.outputPath = null
    job.outputPaths = null
    job.upscalePath = null
    job.savedCount = 0
    job.startedAt = null
    job.finishedAt = null
    job.polls = 0
    job.upscaleFailed = false
    retried.push(job)
  }
  return retried
}

export function hasWork(): boolean {
  return state.jobs.some(
    (job) =>
      job.status === 'pending' ||
      job.status === 'uploading' ||
      job.status === 'upscaling' ||
      job.status === 'submitting' ||
      job.status === 'rendering' ||
      job.status === 'downloading',
  )
}

const TERMINAL: ReadonlySet<RenderJob['status']> = new Set([
  'done',
  'failed',
  'cancelled',
])

async function pump(): Promise<void> {
  const settings = getSettings()
  const limit = settings.concurrency

  while (true) {
    if (cancelled) {
      for (const job of state.jobs) {
        if (job.status === 'pending') {
          job.status = 'cancelled'
          job.finishedAt = Date.now()
        }
      }
      break
    }

    while (active < limit) {
      const next = state.jobs.find((job) => job.status === 'pending')
      if (!next) break
      next.status = 'uploading'
      active += 1
      void runJob(next, settings).finally(() => {
        active -= 1
      })
    }

    if (!hasWork() && active === 0) break
    await sleep(120)
  }

  state.running = false
  state.completedAt = Date.now()
}

/**
 * Resolve the image URL for a job, reusing status.json when possible.
 *
 * A folder that has been rendered once already knows every image's URL, so the
 * host is not asked to store the same bytes twice. The ledger is re-read per
 * job because it can change between mounts.
 */
async function imageUrlFor(job: RenderJob, filePath: string, signal?: AbortSignal): Promise<string> {
  const existing = findUploadedUrl(filePath)
  if (existing) return existing

  const imageUrl = await uploadWithSelectedProvider(filePath, signal)
  recordUpload(filePath, imageUrl)
  return imageUrl
}

async function runJob(job: RenderJob, settings: RenderSettings): Promise<void> {
  const filePath = job.sourcePath || job.stagedPath
  if (!job.textToImage && !filePath) {
    finish(job, 'failed', 'No source file for this job')
    return
  }

  const controller = new AbortController()
  controllers.set(job.id, controller)
  const signal = controller.signal

  /** Saved copy of the upscaled source, kept after the job finishes. */
  let upscaleFile: string | null = null

  try {
    if (jobCancelled(job)) {
      finish(job, 'cancelled')
      return
    }

    job.startedAt = Date.now()

    // Text-to-image has nothing to upload: go straight to submitting the prompt.
    let imageUrl: string | null = null
    if (job.textToImage) {
      job.progress = 30
    } else {
      job.progress = 10
      job.status = 'uploading'

      if (job.upscale) {
        // Reuse the ledger first: a fresh upscale link is handed straight to
        // Digen. When only the link expired, the saved upscale file is
        // re-uploaded — the upscale model is not run again.
        const known = findUpscaleRecord(filePath!)
        const sameFactor = known?.factor === job.upscale

        if (sameFactor && known?.url) {
          imageUrl = known.url
          job.upscalePath = known.path || null
          job.progress = 20
        } else if (sameFactor && known?.path && existsSync(known.path)) {
          try {
            imageUrl = await uploadWithSelectedProvider(known.path, signal)
            job.upscalePath = known.path
            recordUpscaleUpload(filePath!, {
              url: imageUrl,
              path: known.path,
              factor: job.upscale,
            })
            job.progress = 20
          } catch (error) {
            if (jobCancelled(job) || isAbortError(error)) throw error
            // Host rejected/refused the re-upload: fall through and run the
            // upscale pass again so the render still has a usable source.
          }
        }

        if (!imageUrl) {
          // No saved copy to reuse: upload the source, run the upscale, then
          // upload its saved result. A failed upscale falls back to the
          // original image instead of failing the whole job.
          const originalUrl = await imageUrlFor(job, filePath!, signal)
          job.progress = 20
          job.status = 'upscaling'

          try {
            upscaleFile = await runUpscale(job, settings, originalUrl, signal)
            imageUrl = await uploadWithSelectedProvider(upscaleFile, signal)
            job.upscalePath = upscaleFile
            recordUpscaleUpload(filePath!, {
              url: imageUrl,
              path: upscaleFile,
              factor: job.upscale,
            })
          } catch (error) {
            if (jobCancelled(job) || isAbortError(error)) throw error
            job.upscaleFailed = true
            imageUrl = originalUrl
          }
        }
      } else {
        imageUrl = await imageUrlFor(job, filePath!, signal)
      }

      job.progress = 20

      if (jobCancelled(job)) {
        finish(job, 'cancelled')
        return
      }
    }

    job.status = 'submitting'
    const submitted = await submitRender({
      imageUrl,
      prompt: job.prompt,
      model: job.model,
      width: job.width,
      height: job.height,
      imageSize: job.imageSize,
      batchSize: job.batchSize,
    }, signal)
    job.digenId = submitted.id
    job.digenItemId = submitted.itemId
    job.progress = 45
    job.status = 'rendering'

    const deadline = Date.now() + settings.timeoutMs

    while (true) {
      if (jobCancelled(job)) {
        finish(job, 'cancelled')
        return
      }
      if (Date.now() > deadline) {
        finish(job, 'failed', `Timed out after ${Math.round(settings.timeoutMs / 1000)}s`)
        return
      }

      const task = await fetchTask(submitted.id, signal)
      job.polls += 1

      if (task.done) {
        if (jobCancelled(job)) {
          finish(job, 'cancelled')
          return
        }

        job.resultUrls = task.resourceUrls
        job.progress = 85
        job.status = 'downloading'

        const outputDir = resolve(settings.outputDir)
        await mkdir(outputDir, { recursive: true })
        const index = indexOf(job)

        // Every entry of resource_urls is one generated image, so a batch_size
        // render saves all of them, not just the first.
        const sets = task.resourceSets.length ? task.resourceSets : [task.resourceUrls]
        const savedPaths: string[] = []
        for (let i = 0; i < sets.length; i += 1) {
          const set = sets[i]!
          if (jobCancelled(job)) {
            break
          }
          const source = pickResultUrl(set)
          const suffix = sets.length > 1 ? `_${String(i + 1).padStart(2, '0')}` : ''
          const fileName = `${outputName(job, index)}${suffix}`
          savedPaths.push(await downloadResult(source, outputDir, fileName, signal))
        }

        job.outputPath = savedPaths[0] ?? null
        job.outputPaths = savedPaths
        job.savedCount = savedPaths.length

        job.progress = 100
        finish(job, 'done')

        // One saved file means credits were spent: refresh the counters the
        // token badge shows. A failure here must not fail the finished job.
        await fetchCredit().catch(() => {})
        return
      }

      // Creep towards 90% while waiting so the card looks alive.
      job.progress = Math.min(90, 45 + job.polls * 2)
      await sleep(settings.pollIntervalMs)
    }
  } catch (error) {
    if (jobCancelled(job) || isAbortError(error)) {
      finish(job, 'cancelled')
    } else {
      finish(job, 'failed', error instanceof Error ? error.message : String(error))
    }
  } finally {
    controllers.delete(job.id)
    // The upscaled copy stays in the upscale folder on purpose: it is the
    // before/after source and, within the reuse TTL, replacing a link only
    // needs that saved file to be re-uploaded.
  }
}

/**
 * Run the upscale pass: submit the source to Digen's image-upscale model,
 * poll for the result, and save it into the upscale folder. Returns the saved
 * file path so the queue can re-upload it and record it in status.json.
 */
async function runUpscale(
  job: RenderJob,
  settings: RenderSettings,
  sourceUrl: string,
  signal: AbortSignal,
): Promise<string> {
  const sourcePath = job.sourcePath || job.stagedPath
  // The web app sends the source's own size, not the render budget: the
  // upscale target comes from upscale_model, so the payload mirrors it.
  const dims = (await probeImage(sourcePath!).catch(() => null))
    ?? { width: job.width, height: job.height }

  const submitted = await submitUpscale({
    imageUrl: sourceUrl,
    factor: job.upscale!,
    width: dims.width,
    height: dims.height,
    signal,
  })

  const deadline = Date.now() + settings.timeoutMs
  while (Date.now() <= deadline) {
    if (jobCancelled(job)) throw new Error('cancelled')
    const task = await fetchTask(submitted.id, signal)
    job.polls += 1

    if (task.done) {
      const upscaleDir = effectiveUpscaleDir(settings)
      await mkdir(upscaleDir, { recursive: true })
      const fileName = `${outputName(job, indexOf(job))}_upscale${job.upscale}`
      return await downloadResult(pickResultUrl(task.resourceUrls), upscaleDir, fileName, signal)
    }

    // Creep from 20% to 40% while the upscale runs so the card looks alive.
    job.progress = Math.min(40, 20 + job.polls * 2)
    await sleep(settings.pollIntervalMs)
  }
  throw new Error(`Upscale timed out after ${Math.round(settings.timeoutMs / 1000)}s`)
}

/** Prefer the highest-quality variant, falling back through the known fields. */
function pickResultUrl(urls: Record<string, string>): string {
  for (const key of ['imgV1', 'image', 'img', 'url', 'original']) {
    if (urls[key]) return urls[key]
  }
  const first = Object.values(urls)[0]
  if (!first) throw new Error('Digen returned no image URL')
  return first
}

function indexOf(job: RenderJob): number {
  return state.jobs.indexOf(job) + 1
}

function outputName(job: RenderJob, index: number): string {
  const padded = String(index).padStart(3, '0')
  const safeModel = job.model.replace(/[^a-zA-Z0-9._-]/g, '')
  const safeName = job.name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 60) || 'image'
  return `${safeName}_${safeModel}_${padded}`
}

function finish(job: RenderJob, status: RenderJob['status'], error?: string): void {
  job.status = status
  job.finishedAt = Date.now()
  if (error) job.error = error
  if (TERMINAL.has(status)) {
    // Free-form guard: keep a failed job from looking unfinished.
    if (job.progress >= 100 && status === 'failed') job.progress = 100
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolveFn) => setTimeout(resolveFn, ms))
}

export function stagingDir(): string {
  return join(process.cwd(), '.data', 'staging')
}

export function outputDir(): string {
  return join(process.cwd(), getSettings().outputDir)
}

export function stripExtension(name: string): string {
  return extname(name) ? name.slice(0, -extname(name).length) : name
}