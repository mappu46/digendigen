import type {
  CreditHistoryResponse,
  CreditInfo,
  CreditResponse,
  ModelEntry,
  ModelSyncState,
  MountStatusInfo,
  PromptEntry,
  ProviderProbe,
  QueueState,
  RatioOption,
  RenderMode,
  RenderSettingsDto,
  RewardResponse,
  ScannedFile,
  SizeOption,
  UploadProviderId,
  UpscaleSetting,
} from '~/types/studio'

/**
 * Module-level singleton studio state.
 *
 * This app is a local, SPA-only tool (ssr: false), so module scope is safe and
 * guarantees every panel shares ONE copy of the state. The previous version
 * created fresh refs inside useStudio(), so each panel had its own empty copy:
 * data never appeared until that panel's own Reload was pressed, and the render
 * button read a credentials snapshot no panel ever filled.
 */
const settings = ref<RenderSettingsDto | null>(null)
const prompts = ref<PromptEntry[]>([])
const models = ref<ModelEntry[]>([])
const modelSync = ref<ModelSyncState>({ status: 'idle', syncedAt: null, error: null })
const queue = ref<QueueState>({ running: false, jobs: [], startedAt: null, completedAt: null, active: 0 })

const mode = ref<RenderMode>('single')
const selectedPath = ref<string | null>(null)
const pickedFiles = ref<ScannedFile[]>([])
const folderFiles = ref<ScannedFile[]>([])
const mountStatus = ref<MountStatusInfo | null>(null)
const checked = ref<Set<string>>(new Set())
/** When true, reviewing a finished job opens a before/after slider. */
const comparison = ref(false)
const outputDir = ref('')
const busy = ref(false)

/**
 * Per-image batch size, keyed by source path.
 *
 * img2img can spend a different number of generations per image, so the
 * thumbnail grid carries an editable count column. Images without an entry
 * use the settings default when the render starts.
 */
const batchSizes = ref<Record<string, number>>({})

/**
 * Workspace values at first load.
 *
 * restoreWorkspace() can run after the user has already started interacting
 * with the page (loadState() is awaited first). Anything that still equals
 * these initial values is safe to restore; anything the user changed must be
 * left alone so a late restore cannot undo their click.
 */
const initialWorkspace = {
  mode: mode.value,
  selectedPath: selectedPath.value,
  pickedFiles: pickedFiles.value,
  folderFiles: folderFiles.value,
  checked: checked.value,
  batchSizes: batchSizes.value,
  comparison: comparison.value,
}

/** Default batch size for text-to-image and images without a per-image value. */
const batchSize = computed({
  get: () => settings.value?.batchSize ?? 1,
  set: (value: number) => {
    void saveSettings({ batchSize: value })
  },
})
const notice = ref<{ kind: 'ok' | 'err'; text: string } | null>(null)
const stateLoadedAt = ref<number | null>(null)
const loadError = ref('')
const reloading = ref(false)
/** True while waiting for the bookmarklet to write a token into data/auth.json. */
const awaitingLogin = ref(false)

/** Latest credit counters from Digen, refreshed after each saved output file. */
const credit = ref<CreditInfo | null>(null)
const creditFetchedAt = ref<number | null>(null)
const creditError = ref('')

/** Daily check-in bonus state. */
const reward = ref<RewardResponse['reward']>(null)
const rewardFetchedAt = ref<number | null>(null)
const rewardError = ref('')

/** Credit usage history (most recent bills), shown under Output folder. */
const creditHistory = ref<CreditHistoryResponse>({ list: [], total: 0, page: 0, pageSize: 20, error: null })
const creditHistoryLoading = ref(false)

let timer: ReturnType<typeof setTimeout> | null = null
let lastStateSync = 0
const WORKSPACE_KEY = 'digen-render-workspace-v1'
const IMAGE_DB = 'digen-render-workspace'
const IMAGE_STORE = 'uploads'
let workspacePersistenceReady = false

function openWorkspaceDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(IMAGE_DB, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(IMAGE_STORE)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function saveUploadBlob(path: string, file: File) {
  try {
    const db = await openWorkspaceDb()
    await new Promise<void>((resolve, reject) => {
      const request = db.transaction(IMAGE_STORE, 'readwrite').objectStore(IMAGE_STORE).put(file, path)
      request.onsuccess = () => resolve()
      request.onerror = () => reject(request.error)
    })
    db.close()
  } catch { /* persistence is best-effort */ }
}

async function getUploadBlob(path: string): Promise<Blob | null> {
  try {
    const db = await openWorkspaceDb()
    const blob = await new Promise<Blob | null>((resolve, reject) => {
      const request = db.transaction(IMAGE_STORE).objectStore(IMAGE_STORE).get(path)
      request.onsuccess = () => resolve(request.result ?? null)
      request.onerror = () => reject(request.error)
    })
    db.close()
    return blob
  } catch { return null }
}

function persistWorkspace() {
  if (!workspacePersistenceReady || typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(WORKSPACE_KEY, JSON.stringify({
      mode: mode.value,
      selectedPath: selectedPath.value,
      pickedFiles: pickedFiles.value,
      folderFiles: folderFiles.value,
      checked: [...checked.value],
      batchSizes: batchSizes.value,
      comparison: comparison.value,
    }))
  } catch {
    // Workspace recovery is best-effort; keep the active session usable.
  }
}

if (typeof window !== 'undefined') {
  watch([mode, selectedPath, pickedFiles, folderFiles, checked, batchSizes, comparison], persistWorkspace, { deep: true })
}

async function restoreWorkspace() {
  if (typeof localStorage === 'undefined') return
  try {
    const raw = localStorage.getItem(WORKSPACE_KEY)
    if (!raw) { workspacePersistenceReady = true; return }
    const saved = JSON.parse(raw) as {
      mode?: RenderMode
      selectedPath?: string | null
      pickedFiles?: ScannedFile[]
      folderFiles?: ScannedFile[]
      checked?: string[]
      batchSizes?: Record<string, number>
      comparison?: boolean
    }

    // Apply saved settings before any asynchronous file work. The staging
    // restore below can take seconds, and applying prefs afterwards would
    // overwrite anything the user changed while the page was still loading
    // (notably the Comparison checkbox). This guard also covers the window
    // between page load and restoreWorkspace() itself: if the user has
    // already changed a value, keep their choice.
    if (
      saved.mode &&
      ['single', 'multi', 'folder'].includes(saved.mode) &&
      mode.value === initialWorkspace.mode
    ) {
      mode.value = saved.mode
    }
    if (pickedFiles.value === initialWorkspace.pickedFiles) {
      pickedFiles.value = Array.isArray(saved.pickedFiles) ? saved.pickedFiles : []
    }
    if (folderFiles.value === initialWorkspace.folderFiles) {
      folderFiles.value = Array.isArray(saved.folderFiles) ? saved.folderFiles : []
    }
    if (selectedPath.value === initialWorkspace.selectedPath) {
      selectedPath.value = saved.selectedPath ?? null
    }
    if (checked.value === initialWorkspace.checked) {
      checked.value = new Set(Array.isArray(saved.checked) ? saved.checked : [])
    }
    if (batchSizes.value === initialWorkspace.batchSizes) {
      batchSizes.value = saved.batchSizes ?? {}
    }
    if (comparison.value === initialWorkspace.comparison) {
      comparison.value = saved.comparison === true
    }
    workspacePersistenceReady = true

    // Snapshot the restored workspace. The async passes below only apply their
    // results when the user has not changed the source selection meanwhile.
    const restoredMode = mode.value
    let restoredPicked = pickedFiles.value
    let restoredFolder = folderFiles.value
    let restoredChecked = checked.value
    let restoredSelected = selectedPath.value
    const selectionChanged = () =>
      mode.value !== restoredMode ||
      pickedFiles.value !== restoredPicked ||
      folderFiles.value !== restoredFolder ||
      checked.value !== restoredChecked ||
      selectedPath.value !== restoredSelected

    // Recreate staged files when the server's temporary staging folder was cleared.
    const restored: ScannedFile[] = []
    const restoredPaths = new Map<string, string>()
    for (const file of restoredPicked) {
      const blob = await getUploadBlob(file.path)
      if (blob) {
        const ext = file.name.match(/\.[^.]+$/)?.[0] || '.png'
        const formFile = new File([blob], `${file.name}${ext}`, { type: blob.type || 'image/png' })
        const uploaded = await $fetch<{ path: string; name: string; sizeBytes: number }>(`/api/upload?name=${encodeURIComponent(formFile.name)}`, { method: 'POST', body: formFile }).catch(() => null)
        if (uploaded) {
          restored.push({ ...file, path: uploaded.path, name: uploaded.name, sizeBytes: uploaded.sizeBytes })
          restoredPaths.set(file.path, uploaded.path)
        }
      }
    }
    if (restoredPicked.length && !selectionChanged()) {
      pickedFiles.value = restored
      checked.value = new Set([...checked.value].map((path) => restoredPaths.get(path) ?? path))
      selectedPath.value = selectedPath.value ? restoredPaths.get(selectedPath.value) ?? selectedPath.value : null
      // These were our own writes, not user edits: refresh the snapshot so the
      // folder validation below can still run.
      restoredPicked = pickedFiles.value
      restoredChecked = checked.value
      restoredSelected = selectedPath.value
    }

    // Validate mounted files against disk so deleted/moved images don't linger.
    if (restoredMode === 'folder' && restoredFolder.length && !selectionChanged()) {
      const root = settings.value?.sourceDir
      if (root) {
        const data = await $fetch<{ files: ScannedFile[]; status?: MountStatusInfo | null }>('/api/scan', {
          method: 'POST', body: { path: root },
        })
        if (!selectionChanged()) {
          const validPaths = new Set(data.files.map((file) => file.path))
          folderFiles.value = data.files
          checked.value = new Set([...checked.value].filter((path) => validPaths.has(path)))
          mountStatus.value = data.status ?? null
          // Our own writes; keep the snapshot in sync for the final cleanup.
          restoredFolder = folderFiles.value
          restoredChecked = checked.value
        }
      }
    }

    if (!selectionChanged()) {
      const available = new Set([...pickedFiles.value, ...folderFiles.value].map((file) => file.path))
      checked.value = new Set([...checked.value].filter((path) => available.has(path)))
      if (selectedPath.value && !available.has(selectedPath.value)) selectedPath.value = pickedFiles.value[0]?.path ?? null
    }
  } catch {
    workspacePersistenceReady = true
  }
}

/** How often the client re-reads data/*.json while the page stays open. */
const STATE_SYNC_MS = 4000

/** Sentinel for "let the web decide", matching the server. */
export const AUTO_RATIO = 'auto'

/** Orientation word for a ratio label, used by the built-in fallback list. */
function sideOf(label: string): string {
  const [w = 1, h = 1] = label.split(':').map(Number)
  if (w === h) return 'square'
  return w > h ? 'landscape' : 'portrait'
}

const imageSizes = computed(() => settings.value?.imageSizes ?? ['1K', '2K', ''])

/** Size tiers with their labels, or a built-in set before state arrives. */
const imageSizeOptions = computed<SizeOption[]>(
  () =>
    settings.value?.imageSizeOptions ?? [
      { id: '1K', label: '1K', hint: '1,048,576 pixels total' },
      { id: '2K', label: '2K', hint: '4,194,304 pixels total' },
      { id: '', label: 'Source', hint: "keep the source's pixel count" },
    ],
)

/** Ratio rows for the picker: Auto plus the eight Digen presets. */
const ratioOptions = computed<RatioOption[]>(() => {
  if (settings.value?.ratioOptions?.length) return settings.value.ratioOptions

  const presets = ['1:1', '2:3', '3:4', '9:16', '21:9', '3:2', '4:3', '16:9']
  return [
    { id: AUTO_RATIO, label: 'Auto', side: 'web decides from the source' },
    ...presets.map((label) => ({ id: label, label, side: sideOf(label) })),
  ]
})

/** The ratio a render will use, defaulting to auto until state arrives. */
const aspectRatio = computed(() => settings.value?.aspectRatio ?? AUTO_RATIO)

/** When true, the next render is text-to-image: prompt only, no source image. */
const textToImage = computed(() => settings.value?.textToImage === true)

/** The upscale factor for the next render. Text-to-image has no source, so it
 * is always Normal there and the radio is disabled. */
const upscale = computed<UpscaleSetting>(() =>
  textToImage.value ? 'normal' : (settings.value?.upscale ?? 'normal'),
)

/** Pick a new upscale factor and persist it. */
async function setUpscale(value: UpscaleSetting) {
  await saveSettings({ upscale: value })
}

const usingSavedPrompt = computed(() => Boolean(settings.value?.promptId))

/** The image host new uploads go through, defaulting to img402 until state arrives. */
const uploadProvider = computed<UploadProviderId>(
  () => settings.value?.uploadProvider ?? 'img402',
)

/** Provider rows for the picker, or a built-in set before state arrives. */
const uploadProviders = computed(() => {
  if (settings.value?.providers?.length) return settings.value.providers
  return [
    { id: 'img402' as const, label: 'img402.dev', requiresAuth: false, maxUploadBytes: 10 * 1024 * 1024 },
    { id: 'digen' as const, label: 'Digen (built-in)', requiresAuth: true, maxUploadBytes: 20 * 1024 * 1024 },
  ]
})

/**
 * The prompt text a render will actually use.
 *
 * When a saved prompt is selected, resolve its text from the collection: it
 * stays correct even if settings.prompt is empty on disk.
 */
const promptValue = computed(() => {
  const current = settings.value
  if (!current) return ''
  if (current.promptId) {
    return prompts.value.find((item) => item.id === current.promptId)?.prompt ?? current.prompt
  }
  return current.prompt
})

const jobs = computed(() => queue.value.jobs)
const counts = computed(() => {
  const out = { total: jobs.value.length, done: 0, failed: 0, pending: 0, active: 0 }
  for (const job of jobs.value) {
    if (job.status === 'done') out.done += 1
    else if (job.status === 'failed') out.failed += 1
    else if (job.status === 'pending' || job.status === 'cancelled') out.pending += 1
    else out.active += 1
  }
  return out
})

const chosenFiles = computed<ScannedFile[]>(() => {
  if (mode.value === 'folder') return folderFiles.value.filter((f) => checked.value.has(f.path))
  if (mode.value === 'multi') return pickedFiles.value.filter((f) => checked.value.has(f.path))
  return pickedFiles.value.filter((f) => f.path === selectedPath.value)
})

const canRender = computed(() => {
  if (!authReady.value) return false
  if (!promptValue.value.trim()) return false
  // Text-to-image needs no source image, only a prompt and a token.
  if (textToImage.value) return true
  if (mode.value === 'single') return Boolean(selectedPath.value)
  return chosenFiles.value.length > 0
})

const blockReason = computed(() => {
  if (!settings.value?.hasDigenToken) return 'sources.blockNoToken'
  if (!promptValue.value.trim()) return 'sources.blockNoPrompt'
  if (textToImage.value) return ''
  if (mode.value === 'single' && !selectedPath.value) return 'sources.blockNoImage'
  if (mode.value !== 'single' && chosenFiles.value.length === 0) return 'sources.blockNoSelection'
  return ''
})

const authReady = computed(() => settings.value?.hasDigenToken === true)
const dataDirLabel = computed(() => 'data/')

/** True when enough time has passed to justify a full state re-read. */
function stateSyncDue(): boolean {
  return Date.now() - lastStateSync >= STATE_SYNC_MS
}

function flash(kind: 'ok' | 'err', text: string) {
  notice.value = { kind, text }
  setTimeout(() => {
    if (notice.value?.text === text) notice.value = null
  }, 6000)
}

function errorText(error: unknown): string {
  const anyErr = error as { statusMessage?: string; message?: string; data?: { statusMessage?: string } }
  return (
    anyErr?.data?.statusMessage || anyErr?.statusMessage || anyErr?.message || 'Request failed'
  )
}

async function loadState() {
  try {
    const data = await $fetch<{
      settings: RenderSettingsDto
      prompts: PromptEntry[]
      models: ModelEntry[]
      modelSync: ModelSyncState
      queue: QueueState
    }>('/api/state')

    settings.value = data.settings
    prompts.value = data.prompts ?? []
    models.value = data.models ?? []
    modelSync.value = data.modelSync ?? { status: 'idle', syncedAt: null, error: null }
    queue.value = { ...data.queue, active: data.queue.active ?? 0 }
    if (!outputDir.value) outputDir.value = data.settings.outputDir

    lastStateSync = Date.now()
    stateLoadedAt.value = lastStateSync
    loadError.value = ''
  } catch (error) {
    // Keep the last known state on screen and explain why it is stale,
    // rather than silently leaving empty panels behind.
    loadError.value = errorText(error)
  }
}

/** Manual refresh, wired to the Reload button on each panel. */
async function reloadState() {
  reloading.value = true
  await loadState()
  reloading.value = false
  if (!loadError.value) flash('ok', 'Reloaded from data/*.json')
}

function schedulePoll() {
  if (timer) clearTimeout(timer)
  const hasActiveWork = queue.value.jobs.some(
    (job) =>
      job.status === 'pending' ||
      job.status === 'uploading' ||
      job.status === 'submitting' ||
      job.status === 'rendering' ||
      job.status === 'downloading',
  )
  timer = setTimeout(poll, hasActiveWork ? 700 : 2000)
}

/**
 * Polls queue state and periodically re-reads the full state.
 *
 * data/*.json can be edited by hand while the page is open, and the server may
 * be restarted underneath it, so a queue-only poll would leave the UI showing
 * stale credentials, prompts, and models indefinitely.
 */
async function poll() {
  try {
    if (stateSyncDue()) {
      await loadState()
    } else {
      const data = await $fetch<{ queue: QueueState }>('/api/queue')
      queue.value = data.queue
    }

    // The server refreshes its credit cache after every saved file, so a
    // re-read whenever a job just finished keeps the badge current. Only done
    // jobs count: polling in-flight ones would burn the endpoint for nothing.
    const finishedJustNow = queue.value.jobs.some(
      (job) =>
        (job.status === 'done' || job.status === 'failed') &&
        typeof job.finishedAt === 'number' &&
        Date.now() - job.finishedAt < 4000,
    )
    if (finishedJustNow) await refreshCredit()
  } catch {
    // Transient poll failures are not worth surfacing.
  }
  schedulePoll()
}

/** Fetch the credit counters from the server (which hits the Digen endpoint). */
async function refreshCredit() {
  try {
    const data = await $fetch<CreditResponse>('/api/credit')
    credit.value = data.credit
    creditFetchedAt.value = data.fetchedAt
    creditError.value = data.error || ''
  } catch (error) {
    creditError.value = errorText(error)
  }
}

/** Fetch the credit usage history from the server (which hits the Digen endpoint). */
async function refreshCreditHistory(page = 0) {
  creditHistoryLoading.value = true
  try {
    const data = await $fetch<CreditHistoryResponse>(`/api/credit-history?page=${page}`)
    creditHistory.value = data
  } catch (error) {
    creditHistory.value = { list: [], total: 0, page, pageSize: 20, error: errorText(error) }
  } finally {
    creditHistoryLoading.value = false
  }
}

/**
 * Read the daily check-in state (claiming only when the 24h window has elapsed).
 *
 * The Digen reward endpoint grants on read, so the server reports the current
 * unlock time either way; `claimed` tells the UI whether this very call just
 * landed a fresh bonus.
 */
async function refreshReward() {
  try {
    const data = await $fetch<RewardResponse>('/api/credit-reward')
    reward.value = data.reward
    rewardFetchedAt.value = data.fetchedAt
    rewardError.value = data.error || ''
    if (data.claimed) {
      flash('ok', 'Daily check-in bonus claimed')
      await refreshCredit()
    }
    return data
  } catch (error) {
    rewardError.value = errorText(error)
    return null
  }
}

/**
 * Claim the daily bonus explicitly. Only enabled when the button is green.
 *
 * Unlike refreshReward (which reads state and only claims opportunistically),
 * this is a deliberate user action, so it always reports whether a fresh grant
 * landed.
 */
async function claimReward() {
  try {
    const data = await $fetch<RewardResponse>('/api/credit-reward', {
      method: 'POST',
    })
    reward.value = data.reward
    rewardFetchedAt.value = data.fetchedAt
    rewardError.value = data.error || ''
    if (data.claimed) {
      flash('ok', 'Daily check-in bonus claimed')
    } else {
      flash('err', 'Not claimable yet — check back when the countdown ends')
    }
    await refreshCredit()
    return data
  } catch (error) {
    rewardError.value = errorText(error)
    return null
  }
}

/**
 * True when the daily bonus can currently be claimed: the 24h cooldown has
 * elapsed. A missing reward state is treated as claimable (nothing claimed in
 * this app yet), so the first visit shows a green button.
 */
const rewardClaimable = computed(() => {
  const next = reward.value?.nextRewardAt
  if (!next) return true
  const unlock = new Date(next).getTime()
  if (Number.isNaN(unlock)) return true
  return Date.now() >= unlock
})

async function saveSettings(patch: Record<string, unknown>) {
  try {
    const data = await $fetch<{ settings: RenderSettingsDto }>('/api/settings', {
      method: 'POST',
      body: patch,
    })
    settings.value = data.settings
    lastStateSync = Date.now()
    stateLoadedAt.value = lastStateSync
    return true
  } catch (error) {
    flash('err', errorText(error))
    return false
  }
}

/**
 * Re-solve the render sizes shown under the thumbnails.
 *
 * Those numbers come from the scan, so changing the size tier or ratio would
 * otherwise leave them describing a setting that no longer applies.
 */
async function refreshPreviewSizes() {
  const paths = [...pickedFiles.value, ...folderFiles.value].map((file) => file.path)
  if (!paths.length) return

  try {
    const data = await $fetch<{ sizes: { path: string; width: number; height: number }[] }>(
      '/api/sizes',
      { method: 'POST', body: { paths } },
    )

    const byPath = new Map(data.sizes.map((row) => [row.path, row]))
    const apply = (file: ScannedFile): ScannedFile => {
      const row = byPath.get(file.path)
      return row ? { ...file, renderWidth: row.width, renderHeight: row.height } : file
    }

    pickedFiles.value = pickedFiles.value.map(apply)
    folderFiles.value = folderFiles.value.map(apply)
  } catch {
    // A stale label is not worth interrupting the user over.
  }
}

/** Change the size tier or ratio, then refresh the per-image size previews. */
async function chooseOutputSize(patch: { imageSize?: string; aspectRatio?: string }) {
  const ok = await saveSettings(patch)
  if (ok) await refreshPreviewSizes()
}

/**
 * Create or update a prompt in data/prompt.json.
 *
 * Returns the saved entry so the caller can select exactly what was written.
 * With `id` the existing entry is updated in place; the server renames a
 * duplicate title to "name (1)" so saving never silently overwrites another
 * prompt.
 */
async function savePrompt(
  name: string,
  prompt: string,
  id?: string,
): Promise<PromptEntry | null> {
  try {
    const data = await $fetch<{ prompts: PromptEntry[]; prompt: PromptEntry }>('/api/prompts', {
      method: 'POST',
      body: { id, name, prompt },
    })
    prompts.value = data.prompts
    flash('ok', id ? 'Prompt updated' : 'Prompt saved')
    return data.prompt
  } catch (error) {
    flash('err', errorText(error))
    return null
  }
}

async function clearCredentials() {
  const ok = await saveSettings({ clearAuth: true })
  if (ok) flash('ok', 'Credentials cleared')
}

/**
 * Flip on "awaiting login", then watch for the token to appear via the 4s poll.
 * The watch in PanelToken.vue fires the success flash once it lands.
 */
function beginLogin() {
  awaitingLogin.value = true
}

/** Cancel the login-wait without clearing anything already saved. */
function cancelLogin() {
  awaitingLogin.value = false
}

async function saveModel(input: { id: string; label?: string; hint?: string }) {
  try {
    const data = await $fetch<{ models: ModelEntry[] }>('/api/models', {
      method: 'POST',
      body: input,
    })
    models.value = data.models
    if (settings.value) settings.value.models = data.models
    return true
  } catch (error) {
    flash('err', errorText(error))
    return false
  }
}

async function removeModel(id: string) {
  try {
    const data = await $fetch<{ models: ModelEntry[]; deleted: boolean }>('/api/models', {
      method: 'POST',
      body: { action: 'delete', id },
    })
    models.value = data.models
    if (settings.value) settings.value.models = data.models
    flash('ok', 'Model removed')
  } catch (error) {
    flash('err', errorText(error))
  }
}

async function removePrompt(id: string) {
  try {
    const data = await $fetch<{ prompts: PromptEntry[]; deleted: boolean }>('/api/prompts', {
      method: 'POST',
      body: { action: 'delete', id },
    })
    prompts.value = data.prompts
    if (settings.value?.promptId === id) settings.value.promptId = null
  } catch (error) {
    flash('err', errorText(error))
  }
}

async function pickPrompt(id: string | null) {
  const entry = id ? prompts.value.find((item) => item.id === id) : null
  await saveSettings({ promptId: entry?.id ?? null, prompt: entry?.prompt ?? '' })
}

async function setManualPrompt(text: string) {
  await saveSettings({ promptId: null, prompt: text })
}

function toggle(path: string) {
  const next = new Set(checked.value)
  if (next.has(path)) next.delete(path)
  else next.add(path)
  checked.value = next
}

/** In single mode, clicking a thumbnail chooses exactly that image. */
function selectSingle(path: string) {
  selectedPath.value = path
  checked.value = new Set([path])
}

function setAll(paths: string[], on: boolean) {
  const next = new Set(checked.value)
  for (const path of paths) {
    if (on) next.add(path)
    else next.delete(path)
  }
  checked.value = next
}

function addPickedFiles(files: ScannedFile[]) {
  pickedFiles.value = [...files, ...pickedFiles.value]
  if (mode.value === 'single') {
    selectedPath.value = pickedFiles.value[0]?.path ?? null
    checked.value = new Set(selectedPath.value ? [selectedPath.value] : [])
  } else {
    checked.value = new Set([...checked.value, ...files.map((f) => f.path)])
  }
}

function removePicked(path: string) {
  pickedFiles.value = pickedFiles.value.filter((f) => f.path !== path)
  const next = new Set(checked.value)
  next.delete(path)
  checked.value = next
  if (selectedPath.value === path) selectedPath.value = pickedFiles.value[0]?.path ?? null
  const batches = { ...batchSizes.value }
  delete batches[path]
  batchSizes.value = batches
}

/** Set the per-image batch size for one source image. */
function setBatchSize(path: string, value: number) {
  const bounded = Math.max(1, Math.min(10, Math.floor(value) || 1))
  batchSizes.value = { ...batchSizes.value, [path]: bounded }
}

/**
 * Scan a folder, check every image found, and reconcile its status.json.
 *
 * Mounting writes status.json into the folder: one row per image holding
 * "uploaded" / "not uploaded" and the URL it was already given. Renders then
 * reuse those links, so re-running a folder does not fill the image host with
 * duplicates.
 */
async function scanFolder(path: string) {
  busy.value = true
  try {
    const data = await $fetch<{
      root: string
      files: ScannedFile[]
      status?: MountStatusInfo | null
    }>('/api/scan', {
      method: 'POST',
      body: { path },
    })
    folderFiles.value = data.files
    checked.value = new Set(data.files.map((f) => f.path))
    mountStatus.value = data.status ?? null
    await saveSettings({ sourceDir: path })
    flash(
      'ok',
      `Found ${data.files.length} image${data.files.length === 1 ? '' : 's'}` +
        (data.status?.uploaded ? ` · ${data.status.uploaded} already uploaded` : ''),
    )
    return data
  } catch (error) {
    flash('err', errorText(error))
    return null
  } finally {
    busy.value = false
  }
}

async function stageFiles(fileList: File[]): Promise<void> {
  busy.value = true
  try {
    const staged: ScannedFile[] = []
    for (const file of fileList) {
      if (!file.type.startsWith('image/') && !/\.(jpe?g|png|webp|gif|bmp|avif|tiff?)$/i.test(file.name)) {
        continue
      }
      const res = await $fetch<{ path: string; name: string; sizeBytes: number }>(
        `/api/upload?name=${encodeURIComponent(file.name)}`,
        { method: 'POST', body: file },
      )
      staged.push({
        path: res.path,
        name: res.name,
        sizeBytes: res.sizeBytes,
        width: null,
        height: null,
        renderWidth: null,
        renderHeight: null,
      })
      await saveUploadBlob(res.path, file)
    }
    if (staged.length) addPickedFiles(staged)
    if (staged.length > 1 && mode.value === 'single') {
      flash('ok', 'Single mode keeps one image. Switch to Batch images to render all of them.')
    }
    if (staged.length < fileList.length) {
      flash('err', `Skipped ${fileList.length - staged.length} non-image file(s)`)
    }
  } catch (error) {
    flash('err', errorText(error))
  } finally {
    busy.value = false
  }
}

/** Flip the text-to-image toggle and persist it, so it survives a restart. */
async function setTextToImage(on: boolean) {
  await saveSettings({ textToImage: on })
}

/**
 * Probe one upload host (or all of them) for liveness.
 *
 * Returns null on a transport failure so the panel can show its own error; a
 * response always carries every probe row the server produced.
 */
async function testProviders(provider?: UploadProviderId): Promise<ProviderProbe[] | null> {
  try {
    const data = await $fetch<{ results: ProviderProbe[] }>('/api/providers-test', {
      method: 'POST',
      body: provider ? { provider } : {},
    })
    return data.results
  } catch (error) {
    flash('err', errorText(error))
    return null
  }
}

async function startRender() {
  if (!canRender.value) return
  busy.value = true
  try {
    if (textToImage.value) {
      await $fetch('/api/render', {
        method: 'POST',
        body: {
          mode: mode.value,
          paths: [],
          selected: [],
          textToImage: true,
          batchSize: batchSize.value,
        },
      })
      flash('ok', 'Queued 1 text-to-image render')
      await poll()
      return
    }

    const paths =
      mode.value === 'single'
        ? selectedPath.value
          ? [selectedPath.value]
          : []
        : chosenFiles.value.map((file) => file.path)

    // Only send per-image values that differ from the default, so a hand-edited
    // settings.json change mid-session still wins for untouched images.
    const batchSizesBody: Record<string, number> = {}
    for (const path of paths) {
      const value = batchSizes.value[path]
      if (value && value !== batchSize.value) batchSizesBody[path] = value
    }

    await $fetch('/api/render', {
      method: 'POST',
      body: {
        mode: mode.value,
        paths,
        selected: [],
        textToImage: false,
        batchSize: batchSize.value,
        batchSizes: batchSizesBody,
      },
    })
    flash('ok', `Queued ${paths.length} render${paths.length === 1 ? '' : 's'}`)
    await poll()
  } catch (error) {
    flash('err', errorText(error))
  } finally {
    busy.value = false
  }
}

async function cancelRender() {
  await $fetch('/api/cancel', { method: 'POST' }).catch((error) => flash('err', errorText(error)))
  await poll()
}

/** Cancel a single job, leaving the rest of the queue running. */
async function cancelJob(id: string) {
  try {
    await $fetch('/api/cancel', { method: 'POST', body: { id } })
  } catch (error) {
    flash('err', errorText(error))
  }
  await poll()
}

/** Cancel every queued and in-flight job. */
async function cancelAll() {
  await cancelRender()
}

async function retryFailed(ids?: string[]) {
  await $fetch('/api/retry', { method: 'POST', body: { ids } }).catch((error) =>
    flash('err', errorText(error)),
  )
  await poll()
}

async function clearFinished() {
  await $fetch('/api/clear', { method: 'POST' }).catch((error) => flash('err', errorText(error)))
  await poll()
}

const studio = {
  settings,
  prompts,
  models,
  modelSync,
  queue,
  mode,
  selectedPath,
  pickedFiles,
  folderFiles,
  mountStatus,
  checked,
  comparison,
  outputDir,
  batchSizes,
  setBatchSize,
  batchSize,
  busy,
  notice,
  stateLoadedAt,
  loadError,
  reloading,
  reloadState,
  authReady,
  dataDirLabel,
  imageSizes,
  imageSizeOptions,
  ratioOptions,
  aspectRatio,
  textToImage,
  setTextToImage,
  upscale,
  setUpscale,
  usingSavedPrompt,
  promptValue,
  uploadProvider,
  uploadProviders,
  testProviders,
  jobs,
  counts,
  chosenFiles,
  canRender,
  blockReason,
  loadState,
  restoreWorkspace,
  poll,
  refreshCredit,
  credit,
  creditFetchedAt,
  creditError,
  refreshCreditHistory,
  creditHistory,
  creditHistoryLoading,
  refreshReward,
  claimReward,
  reward,
  rewardFetchedAt,
  rewardError,
  rewardClaimable,
  saveSettings,
  chooseOutputSize,
  refreshPreviewSizes,
  clearCredentials,
  awaitingLogin,
  beginLogin,
  cancelLogin,
  saveModel,
  removeModel,
  savePrompt,
  removePrompt,
  pickPrompt,
  setManualPrompt,
  toggle,
  selectSingle,
  setAll,
  addPickedFiles,
  removePicked,
  scanFolder,
  stageFiles,
  startRender,
  cancelRender,
  cancelJob,
  cancelAll,
  retryFailed,
  clearFinished,
  flash,
}

export type StudioStore = typeof studio

export function useStudio(): StudioStore {
  return studio
}
