<script setup lang="ts">
import type { ProviderProbe, UploadProviderId } from '~/types/studio'

const studio = useStudio()
const { text: t, textWith: tw } = useLang()

const probes = ref<Record<string, ProviderProbe>>({})
const testing = ref<UploadProviderId | null>(null)

const providers = computed(() => studio.uploadProviders.value)
const selected = computed(() => studio.uploadProvider.value)
const hasDigenToken = computed(() => studio.settings.value?.hasDigenToken === true)

/** A provider with unmet credentials cannot be picked at all. */
function isDisabled(id: UploadProviderId): boolean {
  if (id === 'digen') return !hasDigenToken.value
  return false
}

function disabledHint(id: UploadProviderId): string {
  return id === 'digen' ? t('uploader.digenDisabled') : ''
}

function sizeLabel(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(0)} MB ${t('uploader.sizeMax')}`
}

async function choose(id: UploadProviderId) {
  if (isDisabled(id)) return
  await studio.saveSettings({ uploadProvider: id })
}

async function runTest(id: UploadProviderId) {
  testing.value = id
  const results = await studio.testProviders(id)
  if (results) {
    for (const probe of results) probes.value[probe.id] = probe
  }
  testing.value = null
}

// A provider whose credential disappears (cleared, hand-edited auth.json) while
// selected must move off it: the provider is unusable and the queue would fail
// every upload.
watch(
  hasDigenToken,
  (digen) => {
    if (selected.value === 'digen' && !digen) {
      void studio.saveSettings({ uploadProvider: 'img402' })
    }
  },
  { immediate: true },
)

// Draw a status dot per provider on load, so the panel shows host health
// without waiting for a manual Test press. Failures are silent here.
onMounted(async () => {
  const results = await studio.testProviders()
  if (results) {
    for (const probe of results) probes.value[probe.id] = probe
  }
})

function dotClass(id: UploadProviderId): string {
  const probe = probes.value[id]
  if (testing.value === id) return 'bg-amber-glow animate-pulse'
  if (!probe) return 'bg-ink-500'
  if (!probe.configured) return 'bg-ink-500'
  return probe.alive ? 'bg-mint-400' : 'bg-rose-glow'
}

function probeText(id: UploadProviderId): string {
  const probe = probes.value[id]
  if (testing.value === id) return t('shared.testing')
  if (!probe) return ''
  if (!probe.configured) return probe.detail
  const latency = probe.latencyMs === null ? '' : ` · ${probe.latencyMs} ms`
  return `${probe.detail}${latency}`
}
</script>

<template>
  <section class="panel p-4">
    <div class="mb-3 flex items-center justify-between gap-2">
      <h2 class="text-xs font-semibold uppercase tracking-wider text-ink-300">
        {{ t('uploader.title') }}
      </h2>
    </div>

    <div class="space-y-1.5">
      <label
        v-for="provider in providers"
        :key="provider.id"
        class="flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 text-sm transition"
        :class="
          isDisabled(provider.id)
            ? 'cursor-not-allowed opacity-40'
            : selected === provider.id
              ? 'border-brand-500/60 bg-brand-500/10'
              : 'border-ink-700 bg-ink-850 hover:border-ink-600'
        "
      >
        <input
          type="radio"
          name="upload-provider"
          class="accent-brand-500"
          :checked="selected === provider.id"
          :disabled="isDisabled(provider.id)"
          @change="choose(provider.id)"
        />

        <span class="relative flex size-2" :title="probeText(provider.id)">
          <span class="absolute inline-flex size-full rounded-full opacity-0" />
          <span class="relative inline-flex size-2 rounded-full" :class="dotClass(provider.id)" />
        </span>

        <span class="font-medium text-ink-100">{{ provider.label }}</span>
        <span class="text-[10px] text-ink-400">{{ sizeLabel(provider.maxUploadBytes) }}</span>

        <button
          class="btn-ghost ml-auto px-2.5 py-1 text-xs"
          type="button"
          :disabled="testing !== null || isDisabled(provider.id)"
          @click.prevent="runTest(provider.id)"
        >
          {{ testing === provider.id ? t('shared.testing') : t('shared.test') }}
        </button>
      </label>

      <template v-if="isDisabled('digen')">
        <p
          v-for="id in (['digen'] as const).filter((item) => isDisabled(item))"
          :key="id"
          class="rounded-md border border-amber-glow/30 bg-amber-glow/10 px-2.5 py-1.5 text-[11px] text-amber-glow"
        >
          {{ disabledHint(id) }}
        </p>
      </template>

      <p
        v-if="probes[selected] && !probes[selected]!.configured"
        class="rounded-md border border-amber-glow/30 bg-amber-glow/10 px-2.5 py-1.5 text-[11px] text-amber-glow"
      >
        {{ probeText(selected) }}
      </p>
      <p
        v-else-if="probes[selected] && !probes[selected]!.alive"
        class="rounded-md border border-rose-glow/30 bg-rose-glow/10 px-2.5 py-1.5 text-[11px] text-rose-glow"
      >
        {{ probeText(selected) }}
      </p>
    </div>

    <p class="mt-2.5 text-[11px] leading-relaxed text-ink-400">
      {{ t('uploader.description') }}
    </p>

    <label class="mt-3 block">
      <span class="mb-1 block text-[11px] text-ink-400">
        {{ t('uploader.reuseLabel') }}
      </span>
      <input
        class="field py-1.5 font-mono text-xs"
        type="number"
        min="0"
        step="0.5"
        :value="(studio.settings.value?.uploadReuseTtlMs ?? 300000) / 60000"
        @change="
          studio.saveSettings({
            uploadReuseTtlMs: Math.round(
              Number(($event.target as HTMLInputElement).value) * 60000,
            ),
          })
        "
      />
    </label>
    <p class="mt-1.5 text-[11px] leading-relaxed text-ink-400">
      {{ t('uploader.reuseHint') }}
    </p>
  </section>
</template>
