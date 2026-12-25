/**
 * Update check and install, shared by the header button and version label.
 *
 * Only the packaged app reports updates (see server/utils/updater.ts).
 */
interface UpdateStatus {
  supported: boolean
  current: string
  latest: string | null
  available: boolean
  bootId: string
}

// Long enough for the launcher to give up on a new version and restore the old.
const RESTART_TIMEOUT_MS = 240_000

const status = ref<UpdateStatus | null>(null)
/** Version being installed, or empty when idle. */
const installingVersion = ref('')

function fetchStatus() {
  return $fetch<UpdateStatus>('/api/update')
}

/** Wait for the restarted server: it answers with a different boot id. */
async function waitForRestart(previousBoot: string): Promise<UpdateStatus | null> {
  const deadline = Date.now() + RESTART_TIMEOUT_MS
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1000))
    try {
      const next = await fetchStatus()
      if (next.bootId !== previousBoot) return next
    } catch {
      // Still restarting.
    }
  }
  return null
}

export function useUpdate() {
  const studio = useStudio()
  const { text: t } = useLang()

  async function check() {
    try {
      status.value = await fetchStatus()
    } catch {
      // The next check will tell.
    }
  }

  async function install() {
    if (!status.value?.latest || installingVersion.value) return
    const previousBoot = status.value.bootId
    installingVersion.value = status.value.latest

    try {
      const result = await $fetch<{ version: string }>('/api/update', {
        method: 'POST',
        headers: { 'x-digen-update': '1' },
      })
      installingVersion.value = result.version
    } catch (error) {
      const failure = error as { data?: { statusMessage?: string }; message?: string }
      studio.flash('err', failure.data?.statusMessage || failure.message || t('update.failed'))
      installingVersion.value = ''
      await check()
      return
    }

    const next = await waitForRestart(previousBoot)
    if (next?.current === installingVersion.value) {
      window.location.reload()
      return
    }

    // The same old version came back, so the launcher restored it.
    if (next) {
      status.value = next
      await studio.loadState()
    }
    studio.flash('err', t(next ? 'update.failed' : 'update.timeout'))
    installingVersion.value = ''
  }

  return { status, installingVersion, check, install }
}
