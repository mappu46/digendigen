export interface ModelEntry {
  id: string
  label: string
  hint: string
}

export interface PromptEntry {
  id: string
  name: string
  prompt: string
  createdAt: number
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

export type UpscaleSetting = 'normal' | '2x' | '4x'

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
  upscale: '2x' | '4x' | null
  /** True when the upscale step failed and the job fell back to the original. */
  upscaleFailed: boolean
  digenId: string | null
  digenItemId: string | null
  resultUrls: Record<string, string> | null
  /** Images Digen was asked to generate for this job. */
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

export interface SizeOption {
  id: string
  label: string
  hint: string
}

/** One entry of the ratio picker: 'auto' plus the eight Digen presets. */
export interface RatioOption {
  id: string
  label: string
  side: string
}

export type UploadProviderId = 'img402' | 'digen'

export interface UploadProviderInfo {
  id: UploadProviderId
  label: string
  /** When true the provider needs a stored credential before it can be used. */
  requiresAuth: boolean
  maxUploadBytes: number
}

/** One row of the provider Test probe. */
export interface ProviderProbe {
  id: UploadProviderId
  label: string
  configured: boolean
  alive: boolean
  latencyMs: number | null
  detail: string
}

export interface RenderSettingsDto {
  hasDigenToken: boolean
  /** Returned verbatim: single-user localhost tool. */
  digenToken: string
  outputDir: string
  /** Configured upscale folder; blank means `<outputDir>/upscaled`. */
  upscaleDir: string
  /** Effective folder used for upscaled source copies. */
  upscaleDirResolved: string
  sourceDir: string
  prompt: string
  promptId: string | null
  model: string
  imageSize: string
  aspectRatio: string
  /** When true, render from the prompt alone (no source image). */
  textToImage: boolean
  /** Upscale pass before rendering: 'normal' off, or a 2x/4x factor. */
  upscale: UpscaleSetting
  concurrency: number
  pollIntervalMs: number
  timeoutMs: number
  loraId: string
  strength: string
  /** Which image host new uploads go through. */
  uploadProvider: UploadProviderId
  /** Images Digen generates per submit (text-to-image default; img2img is per-image). */
  batchSize: number
  /** How long a reused upload link stays trusted, in ms. 0 = never expire. */
  uploadReuseTtlMs: number
  /** Saved output folders, persisted in data/output_destination.json. */
  outputDestinations: OutputDestinationEntry[]
  providers: UploadProviderInfo[]
  models: ModelEntry[]
  imageSizes: string[]
  imageSizeOptions: SizeOption[]
  ratioOptions: RatioOption[]
}

/** One saved output folder in data/output_destination.json. */
export interface OutputDestinationEntry {
  path: string
  name: string
  addedAt: number
}

/** Credit state from Digen's /v1/credit/remain endpoint. */
export interface CreditInfo {
  subscribeStatus: string
  remained: number
  premiumRemained: number
  expiredAt: string
  periodType: string
  isMember: boolean
  rechargeType: string
  productID: string
}

export interface CreditResponse {
  credit: CreditInfo | null
  fetchedAt: number | null
  error: string | null
}

/** Daily check-in bonus state from Digen's /v1/credit/reward endpoint. */
export interface RewardInfo {
  /** Credits granted by the most recent claim (0 when the window is still used). */
  credits: number
  /** When the previous bonus was actually granted (UTC ISO). */
  lastRewardAt: string
  /** When the next bonus unlocks — the 24h cooldown end (UTC ISO). */
  nextRewardAt: string
}

export interface RewardResponse {
  reward: RewardInfo | null
  fetchedAt: number | null
  /** True when the request actually granted a fresh bonus. */
  claimed: boolean
  error: string | null
}

/** One credit usage bill from Digen's /v1/credit/history. */
export interface CreditHistoryEntry {
  billID: string
  /** ISO timestamp of the charge. */
  date: string
  /** Model recorded by Digen (e.g. flux2-klein). */
  model: string
  /** Credits used (positive number; shown as -N). */
  credits: number
  /** 0 = free credit, 1 = premium credit. */
  creditType: number
}

export interface CreditHistoryResponse {
  list: CreditHistoryEntry[]
  total: number
  page: number
  pageSize: number
  error: string | null
}

export interface QueueState {
  running: boolean
  jobs: RenderJob[]
  startedAt: number | null
  completedAt: number | null
  active: number
}

export interface StudioState {
  settings: RenderSettingsDto
  prompts: PromptEntry[]
  models: ModelEntry[]
  /** Start-up sync of the model list from digen.ai, reported by /api/state. */
  modelSync: ModelSyncState
  queue: QueueState
}

export interface ModelSyncState {
  status: 'idle' | 'syncing' | 'ok' | 'failed'
  syncedAt: number | null
  error: string | null
}

export interface ScannedFile {
  path: string
  name: string
  sizeBytes: number
  width: number | null
  height: number | null
  renderWidth: number | null
  renderHeight: number | null
}

export type RenderMode = 'single' | 'multi' | 'folder'

/** Result of reconciling a mounted folder's status.json. */
export interface MountStatusInfo {
  file: string
  path: string
  written: boolean
  exists: boolean
  uploaded: number
  images: number
}
