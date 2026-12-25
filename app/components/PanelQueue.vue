<script setup lang="ts">
const studio = useStudio()
const { text: t, textWith: tw } = useLang()

const filter = ref<'all' | 'active' | 'done' | 'failed' | 'cancelled'>('all')

const visible = computed(() => {
  const jobs = studio.jobs.value
  switch (filter.value) {
    case 'active':
      return jobs.filter((job) => !['done', 'failed', 'cancelled'].includes(job.status))
    case 'done':
      return jobs.filter((job) => job.status === 'done')
    case 'failed':
      return jobs.filter((job) => job.status === 'failed')
    case 'cancelled':
      return jobs.filter((job) => job.status === 'cancelled')
    default:
      return jobs
  }
})

const FILTERS = computed(() => [
  { id: 'all' as const, label: t('queue.filterAll') },
  { id: 'active' as const, label: t('queue.filterActive') },
  { id: 'done' as const, label: t('queue.filterDone') },
  { id: 'failed' as const, label: t('queue.filterFailed') },
  { id: 'cancelled' as const, label: t('queue.filterCancelled') },
])

const hasActive = computed(() => studio.counts.value.active + studio.counts.value.pending > 0)

const retryableIds = computed(() =>
  studio.jobs.value
    .filter((job) => job.status === 'failed' || job.status === 'cancelled')
    .map((job) => job.id),
)
</script>

<template>
  <section class="panel overflow-hidden">
    <div class="flex flex-wrap items-center gap-3 border-b border-ink-800 p-3">
      <h2 class="text-xs font-semibold uppercase tracking-wider text-ink-300">{{ t('queue.title') }}</h2>

      <div class="flex gap-1">
        <button
          v-for="item in FILTERS"
          :key="item.id"
          class="rounded-md px-2.5 py-1 text-[11px] transition"
          :class="
            filter === item.id
              ? 'bg-ink-700 text-ink-100'
              : 'text-ink-400 hover:bg-ink-800 hover:text-ink-200'
          "
          type="button"
          @click="filter = item.id"
        >
          {{ item.label }}
        </button>
      </div>

      <label
        class="flex cursor-pointer select-none items-center gap-1.5 rounded-md border border-ink-700 px-2 py-1 text-[11px] transition"
        :class="studio.comparison.value ? 'border-brand-500/50 bg-brand-500/10 text-brand-400' : 'text-ink-400 hover:text-ink-200'"
        :title="t('queue.comparisonTitle')"
      >
        <input
          type="checkbox"
          class="size-3 accent-brand-500"
          :checked="studio.comparison.value"
          @change="studio.comparison.value = ($event.target as HTMLInputElement).checked"
        />
        {{ t('queue.comparison') }}
      </label>

      <div class="ml-auto flex items-center gap-3 text-[11px]">
        <ReloadButton
          :label="t('queue.reload')"
          :busy="studio.reloading.value"
          @reload="studio.reloadState()"
        />
        <span class="text-mint-400">{{ studio.counts.value.done }} {{ t('queue.done') }}</span>
        <span class="text-amber-glow">{{ studio.counts.value.active }} {{ t('queue.active') }}</span>
        <span class="text-rose-glow">{{ studio.counts.value.failed }} {{ t('queue.failed') }}</span>
        <span class="text-ink-400">{{ studio.counts.value.pending }} {{ t('queue.pending') }}</span>

        <button
          v-if="hasActive"
          class="btn-danger py-1 text-[11px]"
          type="button"
          @click="studio.cancelAll()"
        >
          {{ t('queue.cancelAll') }}
        </button>

        <button
          v-if="retryableIds.length"
          class="btn-ghost py-1 text-[11px]"
          type="button"
          @click="studio.retryFailed(retryableIds)"
        >
          {{ tw('queue.retry', { count: retryableIds.length }) }}
        </button>
        <button class="btn-ghost py-1 text-[11px]" type="button" @click="studio.clearFinished()">
          {{ t('queue.clearFinished') }}
        </button>
      </div>
    </div>

    <div v-if="visible.length" class="grid gap-3 p-4 sm:grid-cols-3 lg:grid-cols-5 2xl:grid-cols-7">
      <JobCard v-for="job in visible" :key="job.id" :job="job" />
    </div>

    <div v-else class="grid place-items-center px-4 py-14 text-center">
      <p class="text-sm text-ink-400">
        {{ studio.jobs.value.length ? t('queue.emptyFiltered') : t('queue.empty') }}
      </p>
      <p class="mt-1 text-[11px] text-ink-500">
        {{ t('queue.emptyHint') }}
      </p>
    </div>
  </section>
</template>
