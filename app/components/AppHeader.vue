<script setup lang="ts">
const studio = useStudio()
const { text: t, textWith: tw, loadLang, selectLang, languages, activeId } = useLang()
const { status: update } = useUpdate()

const syncedAgo = ref('')

let labelTimer: ReturnType<typeof setInterval> | null = null

function refreshLabel() {
  const at = studio.stateLoadedAt.value
  if (!at) {
    syncedAgo.value = ''
    return
  }
  const seconds = Math.round((Date.now() - at) / 1000)
  syncedAgo.value = seconds < 2 ? t('header.justNow') : `${seconds}s ago`
}

onMounted(async () => {
  await loadLang()
  refreshLabel()
  labelTimer = setInterval(refreshLabel, 1000)
})

onBeforeUnmount(() => {
  if (labelTimer) clearInterval(labelTimer)
})

const authState = computed(() => {
  if (studio.authReady.value) {
    return {
      label: t('header.authReady'),
      detail: t('header.authReadyDetail'),
      dot: 'bg-mint-400',
      ring: 'border-mint-400/30 bg-mint-500/10',
      text: 'text-mint-400',
    }
  }
  return {
    label: t('header.authNotReady'),
    detail: t('header.authNotReadyDetail'),
    dot: 'bg-amber-glow',
    ring: 'border-amber-glow/30 bg-amber-glow/10',
    text: 'text-amber-glow',
  }
})
</script>

<template>
  <header class="sticky top-0 z-40 border-b border-ink-800 bg-ink-950/85 backdrop-blur">
    <div class="mx-auto flex max-w-[1800px] items-center gap-4 px-5 py-3">
      <div class="flex items-center gap-2.5">
        <div
          class="grid size-8 place-items-center rounded-lg bg-gradient-to-br from-brand-400 to-brand-600 text-sm font-bold text-white"
        >
          D
        </div>
        <div>
          <h1 class="text-sm font-semibold leading-tight">{{ t('app.title') }}</h1>
          <p class="text-[11px] leading-tight text-ink-400">
            {{ t('app.subtitle') }}
            <span v-if="update" class="text-ink-500">· v{{ update.current }}</span>
          </p>
        </div>
      </div>

      <div class="ml-auto flex items-center gap-2.5">
        <UpdateButton />

        <!-- Language switcher: one button per lang_*.txt file. -->
        <div
          class="flex items-center gap-1 rounded-full border border-ink-700 bg-ink-850 px-1.5 py-1"
          :title="t('lang.buttonTitle')"
        >
          <button
            v-for="lang in languages"
            :key="lang.id"
            type="button"
            class="rounded-full px-2 py-0.5 text-[11px] font-medium transition"
            :class="
              activeId === lang.id
                ? 'bg-brand-500/20 text-brand-400'
                : 'text-ink-400 hover:bg-ink-800 hover:text-ink-100'
            "
            @click="selectLang(lang.id)"
          >
            {{ lang.label }}
          </button>
        </div>

        <!-- Auth readiness, the state that gates everything else. -->
        <div
          class="flex items-center gap-2.5 rounded-full border px-3 py-1"
          :class="authState.ring"
          :title="authState.detail"
        >
          <span class="relative flex size-2">
            <span
              v-if="studio.authReady.value"
              class="absolute inline-flex size-full animate-ping rounded-full bg-mint-400 opacity-60"
            />
            <span class="relative inline-flex size-2 rounded-full" :class="authState.dot" />
          </span>
          <span class="text-[11px] font-medium" :class="authState.text">
            {{ authState.label }}
          </span>
        </div>

        <div
          class="flex items-center gap-1.5 rounded-full border border-ink-700 bg-ink-850 px-2.5 py-1 text-[11px] text-ink-300"
          :title="t('header.slotsTitle')"
        >
          <span class="text-ink-400">{{ t('header.slotsLabel') }}</span>
          <span class="font-mono text-ink-100">{{ studio.queue.value.active }}</span>
          <span class="text-ink-400">/ {{ studio.settings.value?.concurrency ?? 2 }}</span>
        </div>

        <div
          class="flex items-center gap-1.5 rounded-full border border-ink-700 bg-ink-850 px-2.5 py-1 text-[11px] text-ink-300"
          :title="syncedAgo ? `Settings re-read ${syncedAgo}` : t('header.queueTitle')"
        >
          <span
            class="size-1.5 rounded-full"
            :class="studio.queue.value.running ? 'animate-pulse bg-mint-400' : 'bg-ink-500'"
          />
          {{ studio.queue.value.running ? t('header.queueRunning') : t('header.queueIdle') }}
          <span class="text-ink-600">·</span>
          <span class="text-ink-500">{{ syncedAgo || t('header.queueSyncing') }}</span>
        </div>
      </div>
    </div>
  </header>
</template>
