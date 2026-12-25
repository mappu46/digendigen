<script setup lang="ts">
const studio = useStudio()
const { text: t, textWith: tw } = useLang()

const newModelId = ref('')
const newModelLabel = ref('')
const newModelHint = ref('')

function chooseModel(id: string) {
  studio.saveSettings({ model: id })
}

async function addModel() {
  const id = newModelId.value.trim()
  if (!id) return

  const ok = await studio.saveModel({ id, label: newModelLabel.value, hint: newModelHint.value })
  if (!ok) return

  newModelId.value = ''
  newModelLabel.value = ''
  newModelHint.value = ''
  await studio.saveSettings({ model: id })
  studio.flash('ok', tw('model.saved', { id }))
}

/** Size tier and ratio both change the rendered size, so both refresh the grid. */
function chooseSize(id: string) {
  studio.chooseOutputSize({ imageSize: id })
}

function chooseRatio(id: string) {
  studio.chooseOutputSize({ aspectRatio: id })
}
</script>

<template>
  <section class="panel p-4">
    <div class="mb-3 flex items-center justify-between gap-2">
      <h2 class="text-xs font-semibold uppercase tracking-wider text-ink-300">{{ t('model.title') }}</h2>
      <ReloadButton
        :label="tw('model.reload', { count: studio.models.value.length })"
        :busy="studio.reloading.value"
        @reload="studio.reloadState()"
      />
    </div>

    <p
      v-if="studio.modelSync.value.status === 'failed'"
      class="mb-3 rounded-md border border-amber-glow/25 bg-amber-glow/10 px-2.5 py-2 text-[11px] text-amber-glow"
    >
      {{ t('model.syncFailed') }}: {{ studio.modelSync.value.error }}
    </p>

    <div v-if="studio.models.value.length" class="grid grid-cols-2 gap-2">
      <button
        v-for="model in studio.models.value"
        :key="model.id"
        class="rounded-lg border px-3 py-2.5 text-left transition"
        :class="
          studio.settings.value?.model === model.id
            ? 'border-brand-500 bg-brand-500/12 text-ink-100'
            : 'border-ink-700 bg-ink-850 text-ink-300 hover:border-ink-600'
        "
        type="button"
        @click="chooseModel(model.id)"
      >
        <span class="flex items-center gap-1">
          <span class="min-w-0 flex-1 truncate font-mono text-xs">{{ model.label }}</span>
          <span
            class="shrink-0 text-[11px] text-ink-500 opacity-0 transition hover:text-rose-glow group-hover:opacity-100"
            :class="studio.models.value.length > 1 ? '' : 'invisible'"
            role="button"
            tabindex="0"
            @click.stop="studio.removeModel(model.id)"
            @keyup.enter.stop="studio.removeModel(model.id)"
          >
            ×
          </span>
        </span>
        <span class="block truncate text-[10px] text-ink-400">
          {{ model.hint || model.id }}
        </span>
      </button>
    </div>

    <p v-else class="mb-3 rounded-md border border-amber-glow/25 bg-amber-glow/10 px-2.5 py-2 text-[11px] text-amber-glow">
      {{ t('model.empty') }}
    </p>

    <details class="mt-3">
      <summary class="cursor-pointer text-[11px] text-ink-400 hover:text-ink-200">
        {{ t('model.addHeading') }}
      </summary>
      <div class="mt-2 space-y-2">
        <input
          v-model="newModelId"
          class="field font-mono text-xs"
          :placeholder="t('model.idPlaceholder')"
          spellcheck="false"
        />
        <div class="grid grid-cols-2 gap-2">
          <input
            v-model="newModelLabel"
            class="field text-xs"
            :placeholder="t('model.labelPlaceholder')"
          />
          <input
            v-model="newModelHint"
            class="field text-xs"
            :placeholder="t('model.hintPlaceholder')"
          />
        </div>
        <button
          class="btn-ghost w-full py-1.5 text-[11px]"
          type="button"
          :disabled="!newModelId.trim()"
          @click="addModel"
        >
          {{ t('model.save') }}
        </button>
      </div>
    </details>

    <h2 class="mb-2 mt-4 text-xs font-semibold uppercase tracking-wider text-ink-300">
      {{ t('model.sizeTitle') }}
    </h2>
    <div class="grid grid-cols-3 gap-2">
      <button
        v-for="size in studio.imageSizeOptions.value"
        :key="size.id || 'source'"
        class="rounded-lg border px-2 py-2 text-center transition"
        :class="
          (studio.settings.value?.imageSize ?? '1K') === size.id
            ? 'border-mint-500 bg-mint-500/12 text-ink-100'
            : 'border-ink-700 bg-ink-850 text-ink-300 hover:border-ink-600'
        "
        type="button"
        @click="chooseSize(size.id)"
      >
        <span class="block text-xs font-medium">{{ size.label }}</span>
        <span class="block text-[10px] text-ink-400">{{ size.hint }}</span>
      </button>
    </div>

    <div class="mb-2 mt-4 flex items-baseline justify-between gap-2">
      <h2 class="text-xs font-semibold uppercase tracking-wider text-ink-300">{{ t('model.ratioTitle') }}</h2>
      <span class="text-[10px] text-ink-500">
        {{ studio.aspectRatio.value === 'auto' ? t('model.ratioAuto') : studio.aspectRatio.value }}
      </span>
    </div>
    <div class="grid grid-cols-3 gap-2">
      <button
        v-for="ratio in studio.ratioOptions.value"
        :key="ratio.id"
        class="rounded-lg border px-2 py-1.5 text-center transition"
        :class="
          (studio.settings.value?.aspectRatio ?? 'auto') === ratio.id
            ? 'border-brand-500 bg-brand-500/12 text-ink-100'
            : 'border-ink-700 bg-ink-850 text-ink-300 hover:border-ink-600'
        "
        type="button"
        @click="chooseRatio(ratio.id)"
      >
        <span class="block font-mono text-[11px] font-medium">{{ ratio.label }}</span>
        <span class="block truncate text-[10px] text-ink-400">{{ ratio.side }}</span>
      </button>
    </div>

    <p class="mt-3 text-[11px] leading-relaxed text-ink-400">
      {{ t('model.sizeRatioNote') }}
    </p>

    <details class="mt-3 border-t border-ink-800 pt-3">
      <summary class="cursor-pointer text-[11px] text-ink-400 hover:text-ink-200">
        {{ t('model.advancedHeading') }}
      </summary>
      <div class="mt-2 grid grid-cols-2 gap-2">
        <label class="block">
          <span class="mb-1 block text-[11px] text-ink-400">{{ t('model.strengthLabel') }}</span>
          <input
            class="field py-1.5 font-mono text-xs"
            :value="studio.settings.value?.strength"
            @change="studio.saveSettings({ strength: ($event.target as HTMLInputElement).value })"
          />
        </label>
        <label class="block">
          <span class="mb-1 block text-[11px] text-ink-400">{{ t('model.loraLabel') }}</span>
          <input
            class="field py-1.5 font-mono text-xs"
            :placeholder="t('model.loraPlaceholder')"
            :value="studio.settings.value?.loraId"
            @change="studio.saveSettings({ loraId: ($event.target as HTMLInputElement).value })"
          />
        </label>
        <label class="block">
          <span class="mb-1 block text-[11px] text-ink-400">{{ t('model.pollLabel') }}</span>
          <input
            class="field py-1.5 font-mono text-xs"
            type="number"
            min="250"
            :value="studio.settings.value?.pollIntervalMs"
            @change="
              studio.saveSettings({
                pollIntervalMs: Number(($event.target as HTMLInputElement).value),
              })
            "
          />
        </label>
        <label class="block">
          <span class="mb-1 block text-[11px] text-ink-400">{{ t('model.timeoutLabel') }}</span>
          <input
            class="field py-1.5 font-mono text-xs"
            type="number"
            min="10"
            :value="Math.round((studio.settings.value?.timeoutMs ?? 300000) / 1000)"
            @change="
              studio.saveSettings({
                timeoutMs: Number(($event.target as HTMLInputElement).value) * 1000,
              })
            "
          />
        </label>
      </div>
    </details>
  </section>
</template>
