<script setup lang="ts">
const { status, installingVersion, check, install } = useUpdate()
const { text: t, textWith: tw } = useLang()

const RECHECK_MS = 10 * 60 * 1000
let timer: ReturnType<typeof setInterval> | null = null

onMounted(() => {
  void check()
  timer = setInterval(check, RECHECK_MS)
})

onBeforeUnmount(() => {
  if (timer) clearInterval(timer)
})
</script>

<template>
  <button
    v-if="status?.available"
    type="button"
    class="flex items-center gap-2 rounded-full bg-mint-500 px-3 py-1 text-[11px] font-semibold text-ink-950 transition hover:bg-mint-400"
    :title="t('update.title')"
    @click="install"
  >
    <span class="size-1.5 animate-pulse rounded-full bg-ink-950" />
    {{ tw('update.available', { version: status.latest ?? '' }) }}
  </button>

  <!-- Teleported: the header's backdrop blur would otherwise trap a fixed overlay. -->
  <Teleport to="body">
    <div
      v-if="installingVersion"
      class="fixed inset-0 z-[60] grid place-items-center bg-ink-950/85 px-5 backdrop-blur-sm"
    >
      <div class="panel max-w-md px-6 py-5 text-center">
        <p class="text-sm font-semibold text-mint-400">
          {{ tw('update.installing', { version: installingVersion }) }}
        </p>
        <p class="mt-1.5 text-xs text-ink-300">{{ t('update.installingHint') }}</p>
      </div>
    </div>
  </Teleport>
</template>
