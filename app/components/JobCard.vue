<script setup lang="ts">
import type { JobStatus, RenderJob } from '~/types/studio'

const props = defineProps<{ job: RenderJob }>()
const studio = useStudio()
const { text: t, textWith: tw } = useLang()

const STATUS = computed<Record<JobStatus, { label: string; class: string }>>(() => ({
  pending: { label: t('job.statusPending'), class: 'border-ink-600 bg-ink-700/50 text-ink-300' },
  uploading: { label: t('job.statusUploading'), class: 'border-brand-400/40 bg-brand-500/15 text-brand-400' },
  upscaling: { label: t('job.statusUpscaling'), class: 'border-amber-glow/40 bg-amber-glow/15 text-amber-glow' },
  submitting: { label: t('job.statusSubmitting'), class: 'border-brand-400/40 bg-brand-500/15 text-brand-400' },
  rendering: { label: t('job.statusRendering'), class: 'border-amber-glow/40 bg-amber-glow/15 text-amber-glow' },
  downloading: { label: t('job.statusDownloading'), class: 'border-mint-400/40 bg-mint-500/15 text-mint-400' },
  done: { label: t('job.statusDone'), class: 'border-mint-400/40 bg-mint-500/15 text-mint-400' },
  failed: { label: t('job.statusFailed'), class: 'border-rose-glow/40 bg-rose-glow/15 text-rose-glow' },
  cancelled: { label: t('job.statusCancelled'), class: 'border-ink-600 bg-ink-700/50 text-ink-400' },
}))

const status = computed(() => STATUS.value[props.job.status])
const canCancel = computed(
  () => !['done', 'failed', 'cancelled'].includes(props.job.status),
)
const showProgress = computed(
  () => !['done', 'failed', 'cancelled'].includes(props.job.status),
)

const previewSrc = computed(() => {
  const saved = props.job.outputPath || props.job.outputPaths?.[0]
  if (saved) return `/api/preview?path=${encodeURIComponent(saved)}`
  if (props.job.resultUrls) {
    const best = props.job.resultUrls.imgV1 || props.job.resultUrls.image
    if (best) return best
  }
  const local = props.job.sourcePath || props.job.stagedPath
  return local ? `/api/preview?path=${encodeURIComponent(local)}` : ''
})

/** Original source preview, used by the before/after comparison view. */
const compareSrc = computed(() => {
  if (!studio.comparison.value || props.job.textToImage) return ''
  // Deliberately the original source, not the upscaled copy: the comparison
  // should show what the render changed, not the upscale preprocessing.
  const original = props.job.sourcePath || props.job.stagedPath
  return original ? `/api/preview?path=${encodeURIComponent(original)}` : ''
})

/** Every saved image for this job, as local files for the review overlay. */
const reviewImages = computed(() => {
  if (props.job.status !== 'done') return []
  const saved = (props.job.outputPaths ?? []).filter(Boolean)
  if (saved.length) {
    return saved.map((path) => ({
      src: `/api/preview?path=${encodeURIComponent(path)}`,
      label: path.split(/[\\/]/).pop() || path,
      compareSrc: compareSrc.value || undefined,
    }))
  }
  if (props.job.resultUrls) {
    const url = props.job.resultUrls.imgV1 || props.job.resultUrls.image
    if (url) return [{ src: url, label: props.job.name, compareSrc: compareSrc.value || undefined }]
  }
  return []
})

const lightboxOpen = ref(false)
const lightboxIndex = ref(0)

function openReview(index = 0) {
  lightboxIndex.value = index
  lightboxOpen.value = true
}

const elapsed = computed(() => {
  if (!props.job.startedAt) return ''
  const end = props.job.finishedAt ?? Date.now()
  const seconds = Math.max(0, Math.round((end - props.job.startedAt) / 1000))
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
})
</script>

<template>
  <article class="panel overflow-hidden">
    <div class="relative flex items-center justify-center bg-ink-850" :class="{ 'ring-2 ring-amber-glow': job.upscaleFailed }" style="aspect-ratio: 4/3;">
      <img
        v-if="previewSrc"
        :src="previewSrc"
        :alt="job.name"
        class="size-full object-contain"
        loading="lazy"
        @error="($event.target as HTMLImageElement).style.visibility = 'hidden'"
      />

      <span
        class="absolute left-2 top-2 rounded-full border px-2 py-0.5 text-[10px] font-medium backdrop-blur"
        :class="status.class"
      >
        {{ status.label }}
      </span>

      <span
        v-if="job.upscaleFailed"
        class="absolute bottom-2 left-2 rounded-full border border-amber-glow/60 bg-ink-950/80 px-2 py-0.5 text-[10px] font-medium text-amber-glow backdrop-blur"
        :title="t('job.upscaleFailedTitle')"
      >
        {{ t('job.upscaleFailed') }}
      </span>

      <span
        v-if="job.status === 'rendering' && job.polls"
        class="absolute right-2 top-2 rounded-full bg-ink-950/80 px-2 py-0.5 font-mono text-[10px] text-ink-300"
      >
        {{ t('job.poll') }} {{ job.polls }}
      </span>

      <button
        v-if="reviewImages.length"
        type="button"
        class="absolute right-2 top-2 z-10 rounded border border-white/20 bg-ink-950/80 px-2 py-1 text-[10px] font-medium text-ink-100 backdrop-blur hover:bg-brand-500/40"
        :title="t('job.fullscreenTitle')"
        @click.stop="openReview()"
      >
        {{ t('job.fullscreen') }}
      </button>

      <div v-if="showProgress" class="absolute inset-x-0 bottom-0 h-1 bg-ink-800">
        <div
          class="h-full transition-[width] duration-300 bg-brand-500"
          :style="{ width: `${job.progress}%` }"
        />
      </div>
    </div>

    <div class="p-2.5">
      <p class="truncate text-xs text-ink-200" :title="job.name">{{ job.name }}</p>
      <p class="mt-0.5 truncate font-mono text-[10px] text-ink-500">
        {{ job.width }}x{{ job.height }} · {{ job.model }} · ×{{ job.batchSize || 1 }}
        <template v-if="elapsed"> · {{ elapsed }}</template>
      </p>

      <p
        v-if="job.error"
        class="mt-1.5 break-words text-[10px] leading-relaxed text-rose-glow/90"
        :title="job.error"
      >
        {{ job.error }}
      </p>

      <p
        v-else-if="job.outputPaths && job.outputPaths.length > 1"
        class="mt-1.5 font-mono text-[10px] text-mint-400/80"
      >
        {{ tw('job.savedImages', { count: job.savedCount || job.outputPaths.length }) }}
        <span
          class="block truncate text-ink-500"
          :title="job.outputPaths.join('\n')"
        >
          {{ job.outputPaths[0] }}
        </span>
      </p>

      <p
        v-else-if="job.outputPath"
        class="mt-1.5 truncate font-mono text-[10px] text-mint-400/80"
        :title="job.outputPath"
      >
        {{ job.outputPath }}
      </p>

      <div v-if="reviewImages.length > 1" class="mt-1.5 flex gap-1 overflow-x-auto pb-0.5">
        <button
          v-for="(image, i) in reviewImages"
          :key="image.src"
          type="button"
          class="relative size-16 shrink-0 overflow-hidden rounded border border-ink-700 transition hover:border-brand-400"
          :title="tw('job.thumbTitle', { name: image.label })"
          @click="openReview(i)"
        >
          <img :src="image.src" :alt="image.label" class="size-full object-contain" loading="lazy" />
        </button>
      </div>

      <div v-if="canCancel" class="mt-2">
        <button
          class="btn-danger w-full py-1 text-[11px]"
          type="button"
          :title="t('job.cancelTitle')"
          @click="studio.cancelJob(job.id)"
        >
          {{ t('job.cancel') }}
        </button>
      </div>

      <div
        v-else-if="job.status === 'failed' || job.status === 'cancelled'"
        class="mt-2"
      >
        <button class="btn-ghost w-full py-1 text-[11px]" type="button" @click="studio.retryFailed([job.id])">
          {{ t('job.retry') }}
        </button>
      </div>
    </div>

    <ImageLightbox
      :open="lightboxOpen"
      :images="reviewImages"
      :index="lightboxIndex"
      @close="lightboxOpen = false"
      @update:index="lightboxIndex = $event"
    />
  </article>
</template>
