<script setup lang="ts">
const studio = useStudio()
const { text: t } = useLang()

const destinations = computed(() => studio.settings.value?.outputDestinations ?? [])

const upscaleDirValue = computed(() => studio.settings.value?.upscaleDir ?? '')
const upscaleDirResolved = computed(() => studio.settings.value?.upscaleDirResolved ?? '')

function saveUpscaleDir(value: string) {
  studio.saveSettings({ upscaleDir: value })
}

const historyEntries = computed(() => studio.creditHistory.value.list)

function formatDate(iso: string): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString()
}

onMounted(async () => {
  if (!studio.settings.value) await studio.loadState()
  if (studio.settings.value?.hasDigenToken) {
    await studio.refreshCreditHistory(0)
  }
})

function pickDestination(path: string) {
  studio.outputDir.value = path
  studio.saveSettings({ outputDir: path })
}

async function saveCurrent() {
  const path = studio.outputDir.value.trim()
  if (!path) return

  try {
    await $fetch('/api/output-destinations', { method: 'POST', body: { path } })
    await studio.reloadState()
    studio.flash('ok', t('output.saved'))
  } catch (error) {
    studio.flash('err', errorText(error))
  }
}

async function removeDestination(path: string) {
  try {
    await $fetch('/api/output-destinations', { method: 'DELETE', body: { path } })
    await studio.reloadState()
  } catch (error) {
    studio.flash('err', errorText(error))
  }
}

function errorText(error: unknown): string {
  const anyErr = error as { data?: { statusMessage?: string }; message?: string }
  return anyErr?.data?.statusMessage || anyErr?.message || t('output.requestFailed')
}
</script>

<template>
  <section class="panel p-4">
    <h2 class="mb-3 text-xs font-semibold uppercase tracking-wider text-ink-300">{{ t('output.title') }}</h2>

    <input
      v-model="studio.outputDir.value"
      class="field font-mono text-xs"
      :placeholder="t('output.placeholder')"
      spellcheck="false"
      @change="studio.saveSettings({ outputDir: studio.outputDir.value })"
    />

    <p class="mt-2 text-[11px] leading-relaxed text-ink-400">
      {{ t('output.description') }}
    </p>

    <button
      type="button"
      class="mt-2 w-full rounded border border-ink-700 px-2 py-1.5 text-xs text-ink-200 hover:bg-ink-800"
      :disabled="!studio.outputDir.value.trim()"
      @click="saveCurrent"
    >
      {{ t('output.saveCurrent') }}
    </button>

    <!-- Upscale folder: kept separate from the finished renders. -->
    <div class="mt-4 border-t border-ink-700 pt-3">
      <label class="mb-1 block text-[11px] font-semibold uppercase tracking-wider text-ink-400">
        {{ t('output.upscaleTitle') }}
      </label>
      <input
        class="field font-mono text-xs"
        :value="upscaleDirValue"
        :placeholder="t('output.upscalePlaceholder')"
        spellcheck="false"
        @change="saveUpscaleDir(($event.target as HTMLInputElement).value)"
      />
      <p class="mt-1.5 text-[11px] leading-relaxed text-ink-400">
        {{ t('output.upscaleDescription') }}
      </p>
      <p class="mt-1 truncate font-mono text-[10px] text-ink-500" :title="upscaleDirResolved">
        {{ upscaleDirResolved }}
      </p>
    </div>

    <div v-if="destinations.length" class="mt-3">
      <p class="mb-1 text-[11px] font-semibold uppercase tracking-wider text-ink-400">
        {{ t('output.savedHeading') }}
      </p>
      <ul class="space-y-1">
        <li
          v-for="entry in destinations"
          :key="entry.path"
          class="group flex items-center gap-1"
        >
          <button
            type="button"
            class="flex-1 truncate rounded px-2 py-1 text-left text-xs hover:bg-ink-800"
            :class="entry.path === studio.outputDir.value ? 'bg-ink-800 text-ink-100' : 'text-ink-300'"
            :title="entry.path"
            @click="pickDestination(entry.path)"
          >
            {{ entry.name }}
          </button>
          <button
            type="button"
            class="rounded px-1.5 py-1 text-xs text-ink-500 opacity-0 group-hover:opacity-100 hover:text-red-400"
            :title="t('output.removeTitle')"
            @click="removeDestination(entry.path)"
          >
            ✕
          </button>
        </li>
      </ul>
    </div>

    <!-- Credit usage history (scrollable) -->
    <div class="mt-4 border-t border-ink-700 pt-3">
      <div class="mb-2 flex items-center justify-between gap-2">
        <p class="text-[11px] font-semibold uppercase tracking-wider text-ink-400">
          {{ t('output.creditHistoryTitle') }}
        </p>
        <button
          type="button"
          class="rounded px-1.5 py-0.5 text-[11px] text-ink-400 hover:bg-ink-800 hover:text-ink-200"
          :disabled="studio.creditHistoryLoading.value"
          :title="t('output.creditHistoryReload')"
          @click="studio.refreshCreditHistory(0)"
        >
          {{ studio.creditHistoryLoading.value ? t('shared.refreshing') : t('shared.refresh') }}
        </button>
      </div>

      <div v-if="!studio.settings.value?.hasDigenToken" class="text-[11px] text-ink-500">
        {{ t('output.creditHistoryNoToken') }}
      </div>

      <div
        v-else-if="studio.creditHistory.value.error"
        class="text-[11px] text-rose-glow"
      >
        {{ studio.creditHistory.value.error }}
      </div>

      <div v-else-if="historyEntries.length" class="max-h-44 space-y-1 overflow-y-auto pr-1">
        <div
          v-for="entry in historyEntries"
          :key="entry.billID"
          class="flex items-center justify-between gap-2 rounded px-1.5 py-1 hover:bg-ink-800/50"
        >
          <div class="min-w-0">
            <p class="truncate text-[11px] text-ink-200">{{ entry.model || '—' }}</p>
            <p class="text-[10px] text-ink-500">{{ formatDate(entry.date) }}</p>
          </div>
          <span
            class="shrink-0 font-mono text-[11px]"
            :class="entry.creditType === 1 ? 'text-amber-300' : 'text-white'"
          >
            -{{ entry.credits.toLocaleString() }}
          </span>
        </div>
      </div>

      <div v-else class="text-[11px] text-ink-500">{{ t('output.creditHistoryEmpty') }}</div>
    </div>
  </section>
</template>
