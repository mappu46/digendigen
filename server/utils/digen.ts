import {
  DIGEN_SUBMIT_URL,
  DIGEN_TASK_URL,
  getAuth,
  getDigenHeaders,
  getSettings,
} from './config'
import { formatImageSize, matchResolutionPreset } from './imageSize'
import { withTimeout } from './abort'

export interface SubmitResult {
  id: string
  itemId: string
}

export interface TaskResult {
  status: unknown
  isPro: unknown
  isMark: unknown
  /** Best URL of the first image, for the job card preview. */
  resourceUrls: Record<string, string>
  /** One entry per generated image: that image's size variants. */
  resourceSets: Record<string, string>[]
  done: boolean
}

/** Credit state from GET /v1/credit/remain. */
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

interface DigenEnvelope<T> {
  data?: T
  errCode?: number
  errMsg?: string
  sessionId?: string
}

/**
 * Headers for Digen API calls.
 *
 * data/digen_request_header.json is replayed verbatim (the browser header set
 * the API may require), then the live Digen-Token from data/auth.json is forced
 * on top so the stored credential always wins over any captured copy.
 */
export function authHeaders(): Record<string, string> {
  const { digenToken } = getAuth()
  if (!digenToken) throw new Error('Digen token is not set')

  const headers: Record<string, string> = {
    ...getDigenHeaders(),
    'Digen-Token': digenToken.trim(),
  }

  // Every authenticated call posts a JSON body. Node's fetch defaults a string
  // body to text/plain, which Digen cannot bind: every field then reads as
  // empty and the API answers with the misleading "required" validation error.
  // Force the JSON content type unless a captured header file provided one.
  if (!Object.keys(headers).some((key) => key.toLowerCase() === 'content-type')) {
    headers['Content-Type'] = 'application/json'
  }

  // Never send hop-by-hop / framing headers that node's fetch controls itself:
  // they are transport-level, and a stale or wrong value corrupts the request.
  for (const name of [
    'content-length',
    'accept-encoding',
    ':authority',
    ':method',
    ':path',
    ':scheme',
  ]) {
    delete headers[name]
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === name) delete headers[key]
    }
  }

  return headers
}

/**
 * POST a render to the Digen endpoint and return the job handle.
 *
 * With an imageUrl this is img2img: the uploaded image rides along as
 * reference_images[0]. Without one it is text-to-image: the prompt alone drives
 * the render, so no reference_images field is sent at all.
 */
export async function submitRender(input: {
  imageUrl?: string | null
  prompt: string
  model: string
  width: number
  height: number
  imageSize: string
  /** How many images Digen should generate for this submit. */
  batchSize: number
}, signal?: AbortSignal): Promise<SubmitResult> {
  const settings = getSettings()

  // image_size mirrors the web app: the explicit "WxH" string, and a
  // resolution_model tag only when the ratio matches one of Digen's presets.
  const resolutionModel = matchResolutionPreset(input.width, input.height)

  const payload: Record<string, unknown> = {
    image_size: formatImageSize(input.width, input.height),
    width: input.width,
    height: input.height,
    lora_id: settings.loraId,
    prompt: input.prompt,
    batch_size: Math.max(1, Math.floor(input.batchSize) || 1),
    // strength must be a string: a number makes Digen answer a 4000
    // unmarshal error instead of rendering.
    strength: settings.strength,
    model: input.model,
    ...(input.imageUrl ? { reference_images: [{ image_url: input.imageUrl }] } : {}),
    ...(resolutionModel ? { resolution_model: resolutionModel } : {}),
  }

  const response = await fetch(DIGEN_SUBMIT_URL, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify(payload),
    signal: withTimeout(120_000, signal),
  })

  const text = await response.text()
  if (!response.ok) {
    throw new Error(`Digen submit HTTP ${response.status}: ${text.slice(0, 300)}`)
  }

  const body = parseEnvelope<{ id?: string; itemId?: string }>(text)

  const id = body.data?.id
  if (!id) {
    const detail = body.errMsg && body.errMsg !== 'success' ? body.errMsg : text.slice(0, 300)
    throw new Error(`Digen submit returned no id (${detail})`)
  }

  return { id, itemId: body.data?.itemId || '' }
}

/**
 * Submit an upscale job to the image-upscale model, exactly as digen.ai's
 * image-upscale tool does: the source size is sent as-is in image_size, and
 * the target size comes from upscale_model, not from image_size.
 */
export async function submitUpscale(input: {
  imageUrl: string
  factor: '2x' | '4x'
  width: number
  height: number
  signal?: AbortSignal
}): Promise<SubmitResult> {
  const payload: Record<string, unknown> = {
    image_size: `${input.width}x${input.height}`,
    batch_size: 1,
    resolution_model: 'auto',
    reference_images: [{ image_url: input.imageUrl }],
    model: 'image-upscale',
    prompt: 'upscale it',
    upscale_model: input.factor,
  }

  const response = await fetch(DIGEN_SUBMIT_URL, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify(payload),
    signal: withTimeout(120_000, input.signal),
  })

  const text = await response.text()
  if (!response.ok) {
    throw new Error(`Digen upscale submit HTTP ${response.status}: ${text.slice(0, 300)}`)
  }

  const body = parseEnvelope<{ id?: string; itemId?: string }>(text)
  const id = body.data?.id
  if (!id) {
    const detail = body.errMsg && body.errMsg !== 'success' ? body.errMsg : text.slice(0, 300)
    throw new Error(`Digen upscale submit returned no id (${detail})`)
  }

  return { id, itemId: body.data?.itemId || '' }
}

interface TaskEnvelope {
  status?: unknown
  isPro?: unknown
  isMark?: unknown
  resource_urls?: Array<Record<string, unknown>> | null
}

/** Poll once for a job's status and its resource URLs. */
export async function fetchTask(jobId: string, signal?: AbortSignal): Promise<TaskResult> {
  const response = await fetch(DIGEN_TASK_URL, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ jobID: jobId }),
    signal: withTimeout(60_000, signal),
  })

  const text = await response.text()
  if (!response.ok) {
    throw new Error(`Digen task HTTP ${response.status}: ${text.slice(0, 300)}`)
  }

  const body = parseEnvelope<TaskEnvelope>(text)

  // Every entry of resource_urls is one generated image, each holding several
  // size variants (thumbnail/image/imgV1/...). Collect per-entry variant maps
  // so a batch render can save every image it produced.
  const resourceSets: Record<string, string>[] = []
  for (const entry of body.data?.resource_urls ?? []) {
    const variants: Record<string, string> = {}
    for (const [key, value] of Object.entries(entry)) {
      if (typeof value === 'string' && /^https?:\/\//i.test(value)) variants[key] = value
    }
    if (Object.keys(variants).length) resourceSets.push(variants)
  }

  // The payload stays empty until the render finishes, so a usable image URL is
  // the reliable completion signal. Any non-empty resource set counts as done.
  const done = resourceSets.length > 0

  const first = resourceSets[0] ?? {}

  return {
    status: body.data?.status,
    isPro: body.data?.isPro,
    isMark: body.data?.isMark,
    resourceUrls: first,
    resourceSets,
    done,
  }
}

function parseEnvelope<T>(text: string): DigenEnvelope<T> {
  try {
    return JSON.parse(text) as DigenEnvelope<T>
  } catch {
    throw new Error(`Digen returned an unreadable response: ${text.slice(0, 200)}`)
  }
}

const DIGEN_CREDIT_URL = `${(process.env.DIGEN_API_BASE || 'https://api.digen.ai').replace(/\/+$/, '')}/v1/credit/remain`
const DIGEN_IMAGE_MODELS_URL = `${(process.env.DIGEN_API_BASE || 'https://api.digen.ai').replace(/\/+$/, '')}/v1/lyart/image-models`

/** One entry of GET /v1/lyart/image-models, trimmed to what the picker needs. */
export interface DigenImageModel {
  value: string
  label: string
  description_en?: string
  description?: string
  ultra?: boolean
  tags?: { name?: string }[] | null
}

/**
 * Latest known credit state plus when it was fetched.
 *
 * The queue refreshes this after every saved output file, so the header badge
 * always reflects the cost of the renders that just finished.
 */
let creditCache: { info: CreditInfo; fetchedAt: number } | null = null

export function getCachedCredit(): { info: CreditInfo; fetchedAt: number } | null {
  return creditCache
}

export function setCachedCredit(info: CreditInfo): void {
  creditCache = { info, fetchedAt: Date.now() }
}

/** GET the remaining credit (free + premium) using the render request headers. */
export async function fetchCredit(): Promise<CreditInfo> {
  const response = await fetch(DIGEN_CREDIT_URL, {
    method: 'GET',
    headers: authHeaders(),
    signal: AbortSignal.timeout(30_000),
  })

  const text = await response.text()
  if (!response.ok) {
    throw new Error(`Digen credit HTTP ${response.status}: ${text.slice(0, 300)}`)
  }

  const body = parseEnvelope<CreditInfo & { remained?: unknown; premiumRemained?: unknown }>(text)
  const data = body.data
  if (!data) throw new Error('Digen credit response had no data')

  const info: CreditInfo = {
    subscribeStatus: typeof data.subscribeStatus === 'string' ? data.subscribeStatus : '',
    remained: Number(data.remained) || 0,
    premiumRemained: Number(data.premiumRemained) || 0,
    expiredAt: typeof data.expiredAt === 'string' ? data.expiredAt : '',
    periodType: typeof data.periodType === 'string' ? data.periodType : '',
    isMember: Boolean(data.isMember),
    rechargeType: typeof data.rechargeType === 'string' ? data.rechargeType : '',
    productID: typeof data.productID === 'string' ? data.productID : '',
  }

  setCachedCredit(info)
  return info
}

/** One entry of GET /v1/credit/history. */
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

/**
 * Fetch the credit usage history.
 *
 * Mirrors Digen's own /en/credits page: the same endpoint, paginated the same
 * way (0-based page, pageSize entries). Each bill carries the model id, the
 * charge time, and how many credits were consumed.
 */
export async function fetchCreditHistory(page = 0, pageSize = 20): Promise<{
  list: CreditHistoryEntry[]
  total: number
}> {
  const response = await fetch(
    `${DIGEN_BASE}/v1/credit/history?page=${page}&pageSize=${pageSize}`,
    {
      method: 'GET',
      headers: authHeaders(),
      signal: AbortSignal.timeout(30_000),
    },
  )

  const text = await response.text()
  if (!response.ok) {
    throw new Error(`Digen credit history HTTP ${response.status}: ${text.slice(0, 300)}`)
  }

  const body = parseEnvelope<{ list?: unknown[]; total?: unknown }>(text)
  const data = body.data
  if (!data || !Array.isArray(data.list)) {
    throw new Error('Digen credit history response had no list')
  }

  const list: CreditHistoryEntry[] = []
  for (const raw of data.list) {
    const entry = raw as Record<string, unknown>
    if (!entry || typeof entry.billID !== 'string') continue
    list.push({
      billID: entry.billID,
      date: typeof entry.createAt === 'string' ? entry.createAt : '',
      model: (typeof entry.consumeType === 'string' && entry.consumeType) ? entry.consumeType : '',
      credits: Number(entry.consumed) || 0,
      creditType: Number(entry.creditType) || 0,
    })
  }

  return { list, total: Number(data.total) || 0 }
}

const DIGEN_REWARD_URL = `${DIGEN_BASE}/v1/credit/reward`

/** Daily bonus check-in state from POST /v1/credit/reward?action=Login. */
export interface RewardInfo {
  /** Credits granted by the most recent claim (0 when the window is still used). */
  credits: number
  /** When the previous bonus was actually granted (UTC ISO). */
  lastRewardAt: string
  /** When the next bonus can be claimed — the 24h cooldown unlock time (UTC ISO). */
  nextRewardAt: string
}

/**
 * Claim the daily check-in bonus, or learn when the current one unlocks.
 *
 * Digen's reward endpoint is POST-only: calling it both answers the current
 * state and attempts the claim. The response always carries lastRewardAt and
 * nextRewardAt, so even an already-claimed call tells us exactly when the next
 * grant becomes available. `claimed` is true only for a fresh, successful grant.
 */
export async function claimDailyReward(): Promise<{ info: RewardInfo; claimed: boolean }> {
  const response = await fetch(`${DIGEN_REWARD_URL}?action=Login`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({}),
    signal: AbortSignal.timeout(30_000),
  })

  const text = await response.text()
  if (!response.ok) {
    throw new Error(`Digen reward HTTP ${response.status}: ${text.slice(0, 300)}`)
  }

  const body = parseEnvelope<RewardInfo & { errMsg?: string }>(text)
  const data = body.data

  const info: RewardInfo = {
    credits: Number(data?.credits) || 0,
    lastRewardAt: typeof data?.lastRewardAt === 'string' ? data.lastRewardAt : '',
    nextRewardAt: typeof data?.nextRewardAt === 'string' ? data.nextRewardAt : '',
  }

  // errMsg "success" means this call just granted the bonus; anything else
  // ("have rewarded", ...) means the window was already used and the payload
  // merely reports when it reopens.
  const claimed = body.errMsg === 'success'
  setCachedReward(info)
  return { info, claimed }
}

/** Latest known reward state plus when it was fetched. */
let rewardCache: { info: RewardInfo; fetchedAt: number } | null = null

export function getCachedReward(): { info: RewardInfo; fetchedAt: number } | null {
  return rewardCache
}

export function setCachedReward(info: RewardInfo): void {
  rewardCache = { info, fetchedAt: Date.now() }
}

/**
 * GET the model catalogue the digen.ai website itself uses
 * (same endpoint its web app calls; no auth required).
 *
 * Returns entries in the site's display order, which the picker keeps.
 */
export async function fetchImageModels(): Promise<DigenImageModel[]> {
  const response = await fetch(`${DIGEN_IMAGE_MODELS_URL}?preview=false&env=prod`, {
    method: 'GET',
    signal: AbortSignal.timeout(30_000),
  })

  const text = await response.text()
  if (!response.ok) {
    throw new Error(`Digen image models HTTP ${response.status}: ${text.slice(0, 300)}`)
  }

  // This endpoint answers { code: 0, data: [...] } rather than the envelope
  // the other endpoints use, so parse it on its own terms.
  const body = JSON.parse(text) as { code?: number; data?: DigenImageModel[]; message?: string }
  if (body.code !== 0 || !Array.isArray(body.data)) {
    throw new Error(`Digen image models returned code ${body.code}: ${text.slice(0, 200)}`)
  }

  return body.data.filter(
    (entry) => entry && typeof entry.value === 'string' && entry.value.trim(),
  )
}