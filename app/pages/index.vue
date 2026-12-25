<script setup lang="ts">
const studio = useStudio()

onMounted(async () => {
  await studio.loadState()
  await studio.restoreWorkspace()
  studio.poll()
})
</script>

<template>
  <div class="min-h-screen bg-ink-950">
    <AppHeader />

    <div
      v-if="studio.loadError.value"
      class="mx-auto max-w-[1800px] px-5 pt-4"
    >
      <div
        class="flex flex-wrap items-center gap-3 rounded-lg border border-rose-glow/30 bg-rose-glow/10 px-4 py-2.5 text-sm text-rose-glow"
      >
        <span class="font-medium">Cannot read server state</span>
        <span class="text-xs opacity-80">{{ studio.loadError.value }}</span>
        <button
          class="btn-danger ml-auto py-1 text-xs"
          type="button"
          :disabled="studio.reloading.value"
          @click="studio.reloadState()"
        >
          {{ studio.reloading.value ? 'Retrying...' : 'Retry' }}
        </button>
      </div>
    </div>

    <main
      class="mx-auto grid max-w-[1800px] gap-5 px-5 pb-16 pt-5 xl:grid-cols-[400px_minmax(0,1fr)]"
    >
      <aside class="flex flex-col gap-4">
        <PanelToken />
        <PanelUploader />
        <PanelPrompt />
        <PanelModel />
        <PanelOutput />
      </aside>

      <section class="flex min-w-0 flex-col gap-4">
        <PanelSources />
        <PanelQueue />
      </section>
    </main>

    <Transition name="fade">
      <div v-if="studio.notice.value" class="fixed bottom-5 left-1/2 z-50 -translate-x-1/2">
        <div
          class="max-w-lg rounded-lg border px-4 py-2.5 text-sm shadow-xl backdrop-blur"
          :class="
            studio.notice.value.kind === 'ok'
              ? 'border-mint-400/30 bg-mint-500/15 text-mint-400'
              : 'border-rose-glow/30 bg-rose-glow/15 text-rose-glow'
          "
        >
          {{ studio.notice.value.text }}
        </div>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.2s ease;
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}
</style>
