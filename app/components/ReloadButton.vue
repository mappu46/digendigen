<script setup lang="ts">
const { text: t } = useLang()

/**
 * Shared Reload control.
 *
 * data/*.json can be edited by hand at any time, so every panel gets a way to
 * re-read from disk without reloading the page.
 */
withDefaults(
  defineProps<{
    label?: string
    busy?: boolean
  }>(),
  { label: '', busy: false },
)

defineEmits<{ reload: [] }>()
</script>

<template>
  <button
    class="inline-flex items-center gap-1.5 rounded-md border border-ink-700 bg-ink-850 px-2 py-1 text-[11px] text-ink-300 transition hover:border-brand-500 hover:text-ink-100 disabled:opacity-50"
    type="button"
    :disabled="busy"
    :title="t('shared.reloadTitle')"
    @click="$emit('reload')"
  >
    <span
      class="size-1.5 rounded-full"
      :class="busy ? 'animate-ping bg-brand-400' : 'bg-ink-500'"
    />
    <span>{{ busy ? t('shared.reloadBusy') : (label || t('shared.reload')) }}</span>
  </button>
</template>
