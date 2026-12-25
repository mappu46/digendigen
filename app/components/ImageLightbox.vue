<script setup lang="ts">
/**
 * Full-screen review overlay for finished renders.
 *
 * Uses the local saved file through /api/preview, so the image shown is the
 * actual file in the output folder (not an expiring CDN link) and can be
 * reviewed at full resolution without opening Explorer.
 */
const props = defineProps<{
  open: boolean
  images: { src: string; label: string; compareSrc?: string }[]
  index?: number
}>()

const { text: t } = useLang()

const emit = defineEmits<{
  close: []
  'update:index': [value: number]
}>()

const currentIndex = computed(() => {
  const value = props.index ?? 0
  if (!props.images.length) return 0
  return Math.min(Math.max(0, value), props.images.length - 1)
})

const currentImage = computed(() => props.images[currentIndex.value] ?? null)

function step(delta: number) {
  if (props.images.length < 2) return
  const next = (currentIndex.value + delta + props.images.length) % props.images.length
  emit('update:index', next)
}

function onKey(event: KeyboardEvent) {
  if (!props.open) return
  if (event.key === 'Escape') emit('close')
  else if (event.key === 'ArrowLeft') step(-1)
  else if (event.key === 'ArrowRight') step(1)
}

watch(
  () => props.open,
  (open) => {
    if (typeof window === 'undefined') return
    if (open) window.addEventListener('keydown', onKey)
    else window.removeEventListener('keydown', onKey)
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') window.removeEventListener('keydown', onKey)
})
</script>

<template>
  <Teleport to="body">
    <Transition name="lightbox">
      <div
        v-if="open && currentImage"
        class="fixed inset-0 z-[100] flex flex-col bg-black/95 backdrop-blur-sm"
        @click.self="emit('close')"
      >
        <div class="flex shrink-0 items-center gap-3 px-4 py-3 text-xs text-ink-300">
          <span class="min-w-0 flex-1 truncate font-mono text-ink-200">
            {{ currentImage.label }}
          </span>
          <span v-if="images.length > 1" class="font-mono text-[11px] text-ink-400">
            {{ currentIndex + 1 }} / {{ images.length }}
          </span>
          <span
            v-if="currentImage.compareSrc"
            class="rounded border border-brand-400/40 bg-brand-500/15 px-2 py-0.5 text-[10px] font-medium text-brand-400"
          >
            {{ t('queue.comparison') }}
          </span>
          <a
            :href="currentImage.src"
            target="_blank"
            rel="noreferrer"
            class="rounded border border-ink-600 px-2.5 py-1 text-[11px] text-ink-200 hover:bg-ink-800"
          >
            {{ t('shared.openOriginal') }}
          </a>
          <button
            type="button"
            class="rounded border border-ink-600 px-2.5 py-1 text-[11px] text-ink-200 hover:bg-ink-800"
            @click="emit('close')"
          >
            {{ t('shared.closeLightbox') }}
          </button>
        </div>

        <div class="relative flex min-h-0 flex-1 items-center justify-center px-4 pb-4" @click.self="emit('close')">
          <button
            v-if="images.length > 1"
            type="button"
            class="absolute left-4 z-10 grid size-10 place-items-center rounded-full border border-white/15 bg-black/50 text-xl text-white hover:bg-black/80"
            title="Previous image"
            @click="step(-1)"
          >
            ‹
          </button>

          <ImageCompare
            v-if="currentImage.compareSrc"
            :key="currentImage.src"
            :before="currentImage.compareSrc"
            :after="currentImage.src"
            :label="currentImage.label"
          />

          <img
            v-else
            :src="currentImage.src"
            :alt="currentImage.label"
            class="max-h-full max-w-full rounded object-contain shadow-2xl"
          />

          <button
            v-if="images.length > 1"
            type="button"
            class="absolute right-4 z-10 grid size-10 place-items-center rounded-full border border-white/15 bg-black/50 text-xl text-white hover:bg-black/80"
            title="Next image"
            @click="step(1)"
          >
            ›
          </button>
        </div>

        <div
          v-if="images.length > 1"
          class="flex shrink-0 gap-2 overflow-x-auto px-4 pb-4"
        >
          <button
            v-for="(image, i) in images"
            :key="image.src"
            type="button"
            class="relative size-20 shrink-0 overflow-hidden rounded border-2 transition"
            :class="i === currentIndex ? 'border-brand-400' : 'border-transparent opacity-60 hover:opacity-100'"
            :title="image.label"
            @click="emit('update:index', i)"
          >
            <img :src="image.src" :alt="image.label" class="size-full object-contain" loading="lazy" />
          </button>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.lightbox-enter-active,
.lightbox-leave-active {
  transition: opacity 0.15s ease;
}
.lightbox-enter-from,
.lightbox-leave-to {
  opacity: 0;
}
</style>
