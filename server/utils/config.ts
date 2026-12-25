import { existsSync, readFileSync, statSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join, resolve } from 'node:path'
import { AUTO_RATIO, RATIO_IDS, RATIO_OPTIONS } from './imageSize'
import { FILES, filePath, readJson, writeJsonSync, type StoreFile } from './store'

/** Prompt collection entry, persisted in data/prompt.json. */
export interface PromptEntry {
  id: string
  name: string
  prompt: string
  createdAt: number
}

/** A render model, persisted in data/models.json. */
export interface ModelEntry {
  id: string
  label: string
  hint: string
}

export type JobStatus =
  | 'pending'
  | 'uploading'
  | 'upscaling'
  | 'submitting'
  | 'rendering'
  | 'downloading'
  | 'done'
  | 'failed'
  | 'cancelled'

/** The upscale radio choices: Normal means no upscale pass. */
export type UpscaleSetting = 'normal' | '2x' | '4x'
export const UPSCALE_OPTIONS = ['normal', '2x', '4x'] as const
export const UPSCALE_FACTORS = ['2x', '4x'] as const
export type UpscaleFactor = (typeof UPSCALE_FACTORS)[number]

export interface RenderJob {
  id: string
  name: string
  sourcePath: string | null
  stagedPath: string | null
  /** True for a text-to-image job: no source image, no upload, no reference_images. */
  textToImage: boolean
  width: number
  height: number
  prompt: string
  model: string
  imageSize: string
  status: JobStatus
  progress: number
  /** Upscale factor chosen at enqueue time, or null when disabled. */
  upscale: UpscaleFactor | null
  /** True when the upscale step failed and the job fell back to the original. */
  upscaleFailed: boolean
  digenId: string | null
  digenItemId: string | null
  resultUrls: Record<string, string> | null
  /** Images Digen should generate for this job. */
  batchSize: number
  /** First saved output file, kept for display compatibility. */
  outputPath: string | null
  /** Every saved output file from this job, in generation order. */
  outputPaths: string[] | null
  /** Saved upscaled source copy, when an upscale pass ran and kept a file. */
  upscalePath: string | null
  /** How many files actually landed in the output folder. */
  savedCount: number
  error: string | null
  createdAt: number
  startedAt: number | null
  finishedAt: number | null
  polls: number
}

/** Secrets, persisted in data/auth.json. */
export interface AuthConfig {
  digenToken: string
}

/** Everything else, persisted in data/settings.json. */
export interface RenderSettings {
  outputDir: string
  /**
   * Where upscaled source copies are kept. Blank means `<outputDir>/upscaled`,
   * which keeps them separate from the finished renders automatically.
   */
  upscaleDir: string
  sourceDir: string
  prompt: string
  promptId: string | null
  model: string
  imageSize: string
  /** Ratio id from RATIO_OPTIONS, or 'auto' to follow each source image. */
  aspectRatio: string
  /** When true, render from the prompt alone (no source image, no reference_images). */
  textToImage: boolean
  /** Upscale pass before rendering: 'normal' off, or a 2x/4x factor. */
  upscale: UpscaleSetting
  concurrency: number
  pollIntervalMs: number
  timeoutMs: number
  loraId: string
  strength: string
  /** Which image host new uploads go through, from UPLOAD_PROVIDERS. */
  uploadProvider: UploadProviderId
  /** Images Digen generates per submit (text-to-image default; img2img is per-image). */
  batchSize: number
  /**
   * How long a reused upload link stays trusted, in ms.
   * 0 disables expiry. Digen's own hosting expires reference images quickly,
   * so the default is 5 minutes; the ledger's uploadedAt is checked against it.
   */
  uploadReuseTtlMs: number
}

export const DEFAULT_MODELS: ModelEntry[] = [
  { id: 'image_motion', label: 'image_motion', hint: 'Motion-focused img2img' },
  { id: 'flux2-klein', label: 'flux2-klein', hint: 'Balanced general img2img' },
  { id: 'krea2-turbo', label: 'krea2-turbo', hint: 'Fastest, lower detail' },
  { id: 'gpt-image25', label: 'gpt-image25', hint: 'Highest fidelity' },
]

export const IMAGE_SIZES = ['1K', '2K', ''] as const

/** Human-facing labels for the size tiers, shared by the settings DTO. */
export const IMAGE_SIZE_LABELS: { id: string; label: string; hint: string }[] = [
  { id: '1K', label: '1K', hint: '1,048,576 pixels total' },
  { id: '2K', label: '2K', hint: '4,194,304 pixels total' },
  { id: '', label: 'Source', hint: "keep the source's pixel count" },
]

/**
 * Base URLs are overridable through the environment so the queue can be
 * exercised against a local stub without touching real credits.
 */
export const DIGEN_BASE = (process.env.DIGEN_API_BASE || 'https://api.digen.ai').replace(/\/+$/, '')

export const DIGEN_SUBMIT_URL = `${DIGEN_BASE}/v2/tools/text_to_image`
export const DIGEN_TASK_URL = `${DIGEN_BASE}/v6/video/get_task_v2`
/** Reference-image host used by Digen's own image editor. */
export const DIGEN_UPLOAD_URL = `${DIGEN_BASE}/v1/tools/upload`
export const IMG402_UPLOAD_URL = (
  process.env.IMG402_API_URL || 'https://img402.dev/api/free'
).replace(/\/+$/, '')

export const IMG402_MAX_UPLOAD_BYTES = 10 * 1024 * 1024
/** Digen's editor resizes references; this is a generous local guard. */
export const DIGEN_MAX_UPLOAD_BYTES = 20 * 1024 * 1024

/** Which image host uploads go through. */
export type UploadProviderId = 'img402' | 'digen'

export const UPLOAD_PROVIDER_IDS: readonly UploadProviderId[] = ['img402', 'digen']

export interface ProviderInfo {
  id: UploadProviderId
  label: string
  /** When true the provider cannot be used until its credential is stored. */
  requiresAuth: boolean
  maxUploadBytes: number
}

export const UPLOAD_PROVIDERS: ProviderInfo[] = [
  {
    id: 'img402',
    label: 'img402.dev',
    requiresAuth: false,
    maxUploadBytes: IMG402_MAX_UPLOAD_BYTES,
  },
  {
    id: 'digen',
    label: 'Digen (built-in)',
    requiresAuth: true,
    maxUploadBytes: DIGEN_MAX_UPLOAD_BYTES,
  },
]

export const DEFAULT_SETTINGS: RenderSettings = {
  outputDir: resolve(process.cwd(), 'output'),
  upscaleDir: '',
  sourceDir: '',
  prompt: '',
  promptId: null,
  model: 'flux2-klein',
  imageSize: '1K',
  aspectRatio: AUTO_RATIO,
  textToImage: false,
  upscale: 'normal',
  concurrency: 2,
  pollIntervalMs: 1000,
  timeoutMs: 300_000,
  loraId: '',
  strength: '0.9',
  uploadProvider: 'img402',
  batchSize: 1,
  uploadReuseTtlMs: 5 * 60 * 1000,
}

/** A saved output-folder destination, persisted in data/output_destination.json. */
export interface OutputDestination {
  path: string
  name: string
  addedAt: number
}

const auth: AuthConfig = { digenToken: '' }
const settings: RenderSettings = { ...DEFAULT_SETTINGS }
const prompts: PromptEntry[] = []
const models: ModelEntry[] = []
const outputDestinations: OutputDestination[] = []

/**
 * Extra request headers to send to the Digen API, loaded verbatim from
 * data/digen_request_header.json.
 *
 * The browser sends a specific set of browser/session headers (Digen-Appversion,
 * Digen-Platform, Sec-Ch-Ua, User-Agent, ...) that the API may require. This
 * file lets you replay the exact header set a captured browser request used,
 * edited by hand at any time.
 */
let digenHeaders: Record<string, string> = {}

/** Headers for Digen API calls, merged over the programmatic defaults. */
export function getDigenHeaders(): Record<string, string> {
  return digenHeaders
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

/**
 * Load the optional header replay file.
 *
 * Keys are used as sent (case preserved); values may be blank on purpose so the
 * user can fill them in later. Digen-Token is filtered out: it is injected from
 * data/auth.json at call time and must never come from a captured copy that
 * could go stale.
 */
function loadDigenHeaders(): void {
  const stored = readJson<Record<string, unknown>>('digen_request_header.json')
  const captured: Record<string, string> = {}

  if (stored && !Array.isArray(stored)) {
    for (const [key, value] of Object.entries(stored)) {
      if (typeof value !== 'string') continue
      if (key.toLowerCase() === 'digen-token') continue
      captured[key] = value
    }
  }

  // Digen's API rejects every call with errCode 4004 "session can't be nil"
  // unless a Digen-Sessionid header rides along. A fresh install has no
  // captured header file to replay, so the app must generate its own session
  // identity instead of failing: any non-empty session id is accepted, and a
  // stable per-install value keeps requests looking like one continuous
  // browser session. Captured values still win when a header file provides
  // them, so a replayed browser set is never overwritten.
  const has = (name: string) =>
    Object.keys(captured).some((key) => key.toLowerCase() === name.toLowerCase())

  if (!has('Digen-Sessionid')) captured['Digen-Sessionid'] = randomUUID()
  if (!has('Digen-Deviceid')) captured['Digen-Deviceid'] = randomUUID().replaceAll('-', '')
  if (!has('Digen-Platform')) captured['Digen-Platform'] = 'web'
  if (!has('Digen-Systemtype')) captured['Digen-Systemtype'] = 'Windows'
  if (!has('Digen-Systemversion')) captured['Digen-Systemversion'] = '10'

  digenHeaders = captured
}

function loadAuth(): void {
  const stored = readJson<Partial<AuthConfig>>('auth.json')

  // A file that exists but cannot be parsed must never be treated as "no
  // credentials saved", or the next write silently destroys the real values.
  if (stored === undefined && existsSync(filePath('auth.json'))) {
    console.warn(
      '[digen-render] auth.json could not be read; keeping in-memory values and NOT overwriting it',
    )
    return
  }

  auth.digenToken = typeof stored?.digenToken === 'string' ? stored.digenToken.trim() : ''
}

function loadSettings(): void {
  const stored = readJson<Partial<RenderSettings>>('settings.json')
  if (!stored) return

  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof RenderSettings)[]) {
    const value = stored[key]
    if (value === undefined) continue
    if (key === 'promptId') {
      // promptId is nullable by design, so a null on disk must load, not be skipped.
      settings.promptId = typeof value === 'string' && value ? value : null
      continue
    }
    if (value === null) continue
    if (typeof value !== typeof DEFAULT_SETTINGS[key]) continue
    ;(settings[key] as RenderSettings[keyof RenderSettings]) = value
  }

  // Guard the loaded value, in case the file was typed by hand.
  if (!RATIO_IDS.includes(settings.aspectRatio)) settings.aspectRatio = AUTO_RATIO

  // picrd.com was replaced by img402.dev after picrd's upload endpoint started
  // answering HTTP 500 to every request. A settings file written before the
  // swap still says "picrd", which is no longer a valid provider: map it over
  // instead of leaving the picker on a host that cannot be selected any more.
  const wantedProvider = String(settings.uploadProvider ?? '').trim()
  if (wantedProvider === 'picrd' || wantedProvider === 'catbox') {
    settings.uploadProvider = 'img402'
  } else if (!UPLOAD_PROVIDER_IDS.includes(wantedProvider as UploadProviderId)) {
    settings.uploadProvider = DEFAULT_SETTINGS.uploadProvider
  }
}

function loadPrompts(): void {
  prompts.length = 0

  const stored = readJson<PromptEntry[]>('prompt.json')
  if (!Array.isArray(stored)) return

  for (const entry of stored) {
    if (!entry || typeof entry.id !== 'string' || typeof entry.prompt !== 'string') continue
    prompts.push({
      id: entry.id,
      name: typeof entry.name === 'string' && entry.name ? entry.name : entry.id,
      prompt: entry.prompt,
      createdAt: typeof entry.createdAt === 'number' ? entry.createdAt : Date.now(),
    })
  }
}

function loadOutputDestinations(): void {
  outputDestinations.length = 0

  const stored = readJson<OutputDestination[]>('output_destination.json')
  if (!Array.isArray(stored)) return

  for (const entry of stored) {
    if (!entry || typeof entry.path !== 'string' || !entry.path.trim()) continue
    outputDestinations.push({
      path: entry.path,
      name: typeof entry.name === 'string' && entry.name ? entry.name : entry.path,
      addedAt: typeof entry.addedAt === 'number' ? entry.addedAt : Date.now(),
    })
  }
}

function loadModels(): void {
  models.length = 0

  const stored = readJson<ModelEntry[]>('models.json')
  const source = Array.isArray(stored) && stored.length ? stored : DEFAULT_MODELS

  for (const entry of source) {
    if (!entry || typeof entry.id !== 'string' || !entry.id.trim()) continue
    models.push({
      id: entry.id.trim(),
      label: typeof entry.label === 'string' && entry.label ? entry.label : entry.id.trim(),
      hint: typeof entry.hint === 'string' ? entry.hint : '',
    })
  }

  // A model removed from models.json must not linger as the selected one.
  if (!models.some((model) => model.id === settings.model)) {
    settings.model = models[0]?.id ?? DEFAULT_SETTINGS.model
  }
}

/**
 * Create any missing data files so the layout is discoverable on first run.
 *
 * Existing files are never touched: overwriting here would destroy a file the
 * user edited by hand, or one we could not parse.
 */
function seedFiles(): void {
  writeJsonSync('models.json', models, { skipIfExists: true })
  writeJsonSync('prompt.json', prompts, { skipIfExists: true })
  writeJsonSync('auth.json', auth, { skipIfExists: true })
  writeJsonSync('output_destination.json', outputDestinations, { skipIfExists: true })
}

let loaded = false
const stamps: Partial<Record<StoreFile, string>> = {}

/** Modification time and size of a data file, or blank when it does not exist. */
function stampOf(name: StoreFile): string {
  try {
    const { mtimeMs, size } = statSync(filePath(name))
    // Two writes within one clock tick share a time, so the size counts too.
    return `${mtimeMs}:${size}`
  } catch {
    return ''
  }
}

/**
 * True when any data file changed on disk since the last load.
 *
 * Editing data/auth.json by hand while the server runs is a normal thing to do,
 * so the process must notice instead of serving its start-up snapshot forever.
 */
function anyFileChanged(): boolean {
  for (const name of Object.values(FILES)) {
    if (stampOf(name) !== (stamps[name] ?? '')) return true
  }
  return false
}

function recordStamps(): void {
  for (const name of Object.values(FILES)) {
    stamps[name] = stampOf(name)
  }
}

export function loadFromDisk(cwd = process.cwd()): void {
  const firstLoad = !loaded
  if (!firstLoad && !anyFileChanged()) return

  loaded = true

  loadAuth()
  loadSettings()
  loadPrompts()
  loadModels()
  loadOutputDestinations()
  loadDigenHeaders()

  // .env only fills gaps: anything already saved in data/*.json wins, so a
  // value typed into the UI is never silently replaced on restart.
  const env = readDotEnv(resolve(cwd, '.env'))
  const pick = (name: string) => (process.env[name]?.trim() || env[name]?.trim() || '')

  if (!auth.digenToken) auth.digenToken = pick('DIGEN_TOKEN')

  const outputDir = pick('OUTPUT_DIR')
  if (!settings.outputDir || settings.outputDir === DEFAULT_SETTINGS.outputDir) {
    if (outputDir) settings.outputDir = resolve(outputDir)
  }

  const sourceDir = pick('SOURCE_DIR')
  if (!settings.sourceDir && sourceDir) settings.sourceDir = resolve(sourceDir)

  // Only seed on the very first load, otherwise an external edit would be
  // immediately overwritten by our own defaults.
  if (firstLoad) {
    seedFiles()
    persistSettings()
  }

  recordStamps()
}

// ---------------------------------------------------------------------------
// Accessors
// ---------------------------------------------------------------------------

export function getAuth(): AuthConfig {
  return auth
}

export function getSettings(): RenderSettings {
  return settings
}

/**
 * Resolve the folder upscaled source copies are stored in.
 *
 * A blank `upscaleDir` means "next to the renders but not mixed with them":
 * `<outputDir>/upscaled`. A value the user typed wins verbatim.
 */
export function effectiveUpscaleDir(current: RenderSettings = settings): string {
  const raw = (current.upscaleDir || '').trim()
  if (raw) return resolve(raw)
  return resolve(current.outputDir, 'upscaled')
}

export function getPromptCollection(): PromptEntry[] {
  return prompts
}

export function getModelCollection(): ModelEntry[] {
  return models
}

export function getOutputDestinations(): OutputDestination[] {
  return outputDestinations
}

/**
 * Remember an output folder in data/output_destination.json.
 *
 * Saving the path currently in use is the normal case; saving another path
 * only records it, it does not switch the active outputDir.
 */
export function addOutputDestination(path: string, name?: string): OutputDestination {
  const clean = resolve(path.trim())
  if (!clean) throw new Error('A folder path is required')

  const existing = outputDestinations.find((entry) => entry.path.toLowerCase() === clean.toLowerCase())
  if (existing) {
    if (name && name.trim() && name.trim() !== existing.name) {
      existing.name = name.trim()
      writeJsonSync('output_destination.json', outputDestinations)
    }
    return existing
  }

  const created: OutputDestination = {
    path: clean,
    name: name?.trim() || clean,
    addedAt: Date.now(),
  }
  outputDestinations.push(created)
  writeJsonSync('output_destination.json', outputDestinations)
  return created
}

export function removeOutputDestination(path: string): boolean {
  const index = outputDestinations.findIndex(
    (entry) => entry.path.toLowerCase() === resolve(path.trim()).toLowerCase(),
  )
  if (index === -1) return false

  outputDestinations.splice(index, 1)
  writeJsonSync('output_destination.json', outputDestinations)
  return true
}

// ---------------------------------------------------------------------------
// Mutations, each persisting immediately
// ---------------------------------------------------------------------------

/**
 * Merge credential fields and persist.
 *
 * A blank string means "leave it alone", so a half-filled form cannot wipe a
 * stored secret. Use clearAuth() to actually remove credentials.
 */
export function setAuth(patch: Partial<AuthConfig>): AuthConfig {
  if (typeof patch.digenToken === 'string' && patch.digenToken.trim()) {
    auth.digenToken = patch.digenToken.trim()
  }
  writeJsonSync('auth.json', auth)
  return auth
}

export function clearAuth(): AuthConfig {
  auth.digenToken = ''
  writeJsonSync('auth.json', auth)
  return auth
}

/**
 * Make a prompt name unique within the collection.
 *
 * Saving "test" when "test" already exists must not silently overwrite it, so
 * the new entry is renamed to "test (1)", then "test (2)" if that is taken too.
 * `ignoreId` lets an entry keep its own name while being edited.
 */
export function uniquePromptName(name: string, ignoreId?: string): string {
  const base = name.trim() || 'Prompt'
  const taken = new Set(
    prompts.filter((item) => item.id !== ignoreId).map((item) => item.name.toLowerCase()),
  )
  if (!taken.has(base.toLowerCase())) return base

  // Strip any existing " (n)" suffix before numbering, so re-saving "test (1)"
  // produces "test (2)" rather than "test (1) (1)".
  const stripped = base.replace(/\s+\(\d+\)$/, '').trim() || base

  for (let n = 1; ; n += 1) {
    const candidate = `${stripped} (${n})`
    if (!taken.has(candidate.toLowerCase())) return candidate
  }
}

export function upsertPrompt(entry: { id?: string; name: string; prompt: string }): PromptEntry {
  let saved: PromptEntry

  if (entry.id) {
    const found = prompts.find((item) => item.id === entry.id)
    if (found) {
      const name = entry.name.trim()
      // An edit only renames when the user actually typed something: the Save
      // box doubles as a "new prompt" box, so a blank must leave the title be.
      if (name) found.name = uniquePromptName(name, found.id)
      found.prompt = entry.prompt
      writeJsonSync('prompt.json', prompts)
      return found
    }
  }

  saved = {
    id: crypto.randomUUID(),
    name: uniquePromptName(entry.name.trim() || `Prompt ${prompts.length + 1}`),
    prompt: entry.prompt,
    createdAt: Date.now(),
  }
  prompts.unshift(saved)
  writeJsonSync('prompt.json', prompts)
  return saved
}

export function deletePrompt(id: string): boolean {
  const index = prompts.findIndex((item) => item.id === id)
  if (index === -1) return false

  prompts.splice(index, 1)
  writeJsonSync('prompt.json', prompts)

  if (settings.promptId === id) patchSettings({ promptId: null })
  return true
}

export function upsertModel(entry: { id?: string; label?: string; hint?: string }): ModelEntry {
  const id = (entry.id ?? '').trim()
  if (!id) throw new Error('A model id is required')

  const found = models.find((model) => model.id === id)
  if (found) {
    if (entry.label !== undefined) found.label = entry.label.trim() || found.label
    if (entry.hint !== undefined) found.hint = entry.hint.trim()
    writeJsonSync('models.json', models)
    return found
  }

  const created: ModelEntry = {
    id,
    label: entry.label?.trim() || id,
    hint: entry.hint?.trim() || '',
  }
  models.push(created)
  writeJsonSync('models.json', models)

  // A collection with no usable model would block rendering, so adopt the new one.
  if (!models.some((model) => model.id === settings.model)) settings.model = created.id
  return created
}

export function deleteModel(id: string): boolean {
  const index = models.findIndex((model) => model.id === id)
  if (index === -1) return false
  if (models.length <= 1) throw new Error('Keep at least one model')

  models.splice(index, 1)
  writeJsonSync('models.json', models)

  if (settings.model === id) patchSettings({ model: models[0]!.id })
  return true
}

/**
 * Replace the model list with the live digen.ai catalogue and persist it.
 *
 * Runs at server start-up, so data/models.json always mirrors what the website
 * offers right now; nothing is typed in by hand. The previously selected model
 * stays selected when it still exists, otherwise the first model takes over.
 */
export function replaceModels(
  entries: { id: string; label?: string; hint?: string }[],
): ModelEntry[] {
  const next: ModelEntry[] = []
  const seen = new Set<string>()

  for (const entry of entries) {
    const id = entry.id?.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    next.push({
      id,
      label: entry.label?.trim() || id,
      hint: entry.hint?.trim() || '',
    })
  }

  if (!next.length) throw new Error('Digen returned an empty model list')

  models.length = 0
  models.push(...next)
  writeJsonSync('models.json', models)

  if (!models.some((model) => model.id === settings.model)) {
    patchSettings({ model: models[0]!.id })
  }
  return [...models]
}

/** Latest model-sync outcome, surfaced so the UI can show it instead of guessing. */
export interface ModelSyncState {
  status: 'idle' | 'syncing' | 'ok' | 'failed'
  /** When the last successful sync finished. */
  syncedAt: number | null
  error: string | null
}

const modelSyncState: ModelSyncState = { status: 'idle', syncedAt: null, error: null }

export function getModelSyncState(): ModelSyncState {
  return { ...modelSyncState }
}

export function setModelSyncState(patch: Partial<ModelSyncState>): void {
  Object.assign(modelSyncState, patch)
}

type NumericSetting = 'concurrency' | 'pollIntervalMs' | 'timeoutMs' | 'batchSize' | 'uploadReuseTtlMs'

const NUMERIC_BOUNDS: Record<NumericSetting, { min: number; max: number; fallback: number }> = {
  concurrency: { min: 1, max: 5, fallback: 2 },
  pollIntervalMs: { min: 250, max: 60_000, fallback: 1000 },
  timeoutMs: { min: 10_000, max: 3_600_000, fallback: 300_000 },
  batchSize: { min: 1, max: 10, fallback: 1 },
  uploadReuseTtlMs: { min: 0, max: 86_400_000, fallback: 300_000 },
}

function isNumericSetting(key: string): key is NumericSetting {
  return (
    key === 'concurrency' ||
    key === 'pollIntervalMs' ||
    key === 'timeoutMs' ||
    key === 'batchSize' ||
    key === 'uploadReuseTtlMs'
  )
}

export function patchSettings(patch: Partial<RenderSettings>): RenderSettings {
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue

    if (isNumericSetting(key)) {
      const bounds = NUMERIC_BOUNDS[key]
      const numeric = Number(value)
      if (!Number.isFinite(numeric)) continue
      // A 0 is meaningful for bounds that start at 0 (TTL 0 = never expire),
      // so it must not fall through the `|| fallback` guard below.
      if (numeric === 0 && bounds.min === 0) {
        settings[key] = 0 as RenderSettings[NumericSetting]
        continue
      }
      settings[key] = Math.min(bounds.max, Math.max(bounds.min, numeric || bounds.fallback))
      continue
    }

    if (key === 'promptId') {
      // null is meaningful here: it means "Manual prompt". Skipping it would
      // leave the user stuck on a saved prompt.
      settings.promptId = typeof value === 'string' && value ? value : null
      continue
    }

    // A ratio the picker never offered (a typo in settings.json, or one removed
    // from the list) would silently stop applying, so it is rejected outright.
    if (key === 'aspectRatio') {
      if (typeof value !== 'string') continue
      const wanted = value.trim()
      if (!RATIO_IDS.includes(wanted)) continue
      settings.aspectRatio = wanted
      continue
    }

    if (key === 'uploadProvider') {
      if (typeof value !== 'string') continue
      const wanted = value.trim() as UploadProviderId
      if (!UPLOAD_PROVIDER_IDS.includes(wanted)) continue
      settings.uploadProvider = wanted
      continue
    }

    if (key === 'upscale') {
      if (typeof value !== 'string') continue
      const wanted = value.trim() as UpscaleSetting
      if (!UPSCALE_OPTIONS.includes(wanted)) continue
      settings.upscale = wanted
      continue
    }

    if (!(key in settings)) continue
    if (value === null) continue
    if (typeof value !== typeof settings[key as keyof RenderSettings]) continue

    Object.assign(settings, { [key]: value })
  }

  persistSettings()
  return settings
}

export function persistSettings(): void {
  writeJsonSync('settings.json', settings)
}

/**
 * Shape sent to the browser.
 *
 * This tool is single-user and runs only on localhost, so the token
 * is returned verbatim. That is deliberate: the Credentials panel shows what is
 * actually stored so you can confirm the file was read instead of guessing.
 */
export function publicSettings() {
  return {
    hasDigenToken: auth.digenToken.length > 0,
    digenToken: auth.digenToken,
    outputDir: settings.outputDir,
    upscaleDir: settings.upscaleDir,
    upscaleDirResolved: effectiveUpscaleDir(),
    sourceDir: settings.sourceDir,
    prompt: settings.prompt,
    promptId: settings.promptId,
    model: settings.model,
    imageSize: settings.imageSize,
    aspectRatio: settings.aspectRatio,
    textToImage: settings.textToImage,
    upscale: settings.upscale,
    concurrency: settings.concurrency,
    pollIntervalMs: settings.pollIntervalMs,
    timeoutMs: settings.timeoutMs,
    loraId: settings.loraId,
    strength: settings.strength,
    uploadProvider: settings.uploadProvider,
    batchSize: settings.batchSize,
    uploadReuseTtlMs: settings.uploadReuseTtlMs,
    outputDestinations,
    providers: UPLOAD_PROVIDERS,
    models,
    imageSizes: IMAGE_SIZES,
    imageSizeOptions: IMAGE_SIZE_LABELS,
    ratioOptions: RATIO_OPTIONS,
  }
}

function readDotEnv(file: string): Record<string, string> {
  if (!existsSync(file)) return {}
  const out: Record<string, string> = {}

  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (line.trim().startsWith('#')) continue
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)?\s*$/)
    if (!match) continue

    let value = (match[2] || '').trim()
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length > 1) ||
      (value.startsWith("'") && value.endsWith("'") && value.length > 1)
    ) {
      value = value.slice(1, -1)
    }
    out[match[1]!] = value
  }

  return out
}
