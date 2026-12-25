<script setup lang="ts">
/**
 * Before/after review: the original source on the left, the finished render on
 * the right, split by a movable divider. Moving the pointer left or right (or
 * dragging the divider) reveals more of either image.
 */
const props = defineProps<{
  before: string
  after: string
  label?: string
}>()

const { text: t } = useLang()

const box = ref<HTMLDivElement | null>(null)
const position = ref(50)

function clamp(value: number): number {
  return Math.min(100, Math.max(0, value))
}

function updateFromEvent(event: PointerEvent) {
  const element = box.value
  if (!element) return

  const rect = element.getBoundingClientRect()
  if (!rect.width) return

  position.value = clamp(((event.clientX - rect.left) / rect.width) * 100)
}

function onPointerDown(event: PointerEvent) {
  // Capture so a drag that leaves the image keeps tracking the pointer.
  ;(event.currentTarget as HTMLElement | null)?.setPointerCapture?.(event.pointerId)
  updateFromEvent(event)
}
</script>

<template>
  <div
    ref="box"
    class="relative inline-block max-h-full max-w-full select-none overflow-hidden rounded shadow-2xl"
    style="touch-action: none"
    @pointermove="updateFromEvent"
    @pointerdown="onPointerDown"
  >
    <!-- The finished render defines the box size. -->
    <img
      :src="props.after"
      :alt="props.label || t('compare.after')"
      class="block max-h-[calc(100vh-190px)] max-w-full object-contain"
      draggable="false"
    />

    <!-- The original is clipped to the divider position. -->
    <img
      :src="props.before"
      :alt="t('compare.before')"
      class="pointer-events-none absolute inset-0 h-full w-full object-contain"
      :style="{ clipPath: `inset(0 ${100 - position}% 0 0)` }"
      draggable="false"
    />

    <span
      class="pointer-events-none absolute left-2 top-2 rounded bg-black/65 px-2 py-0.5 text-[11px] font-medium text-white"
    >
      {{ t('compare.before') }}
    </span>
    <span
      class="pointer-events-none absolute right-2 top-2 rounded bg-black/65 px-2 py-0.5 text-[11px] font-medium text-white"
    >
      {{ t('compare.after') }}
    </span>

    <div
      class="pointer-events-none absolute inset-y-0 w-px bg-white/90 shadow-[0_0_10px_rgba(0,0,0,0.8)]"
      :style="{ left: `${position}%` }"
    >
      <div
        class="absolute left-1/2 top-1/2 grid size-9 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-white/95 text-sm text-black shadow-lg"
      >
        ↔
      </div>
    </div>

    <span
      class="pointer-events-none absolute bottom-2 left-1/2 -translate-x-1/2 rounded bg-black/60 px-2 py-0.5 text-[10px] text-white/80"
    >
      {{ t('compare.hint') }}
    </span>
  </div>
</template>
