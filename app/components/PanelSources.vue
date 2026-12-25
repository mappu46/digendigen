<script setup lang="ts">
import type { RenderMode } from '~/types/studio'

const studio = useStudio()
const { text: t, textWith: tw } = useLang()

const folderPath = ref('')
const showBrowse = ref(false)
const browsing = ref(false)
const picking = ref(false)
const browseState = ref<{
  current: string
  parent: string | null
  directories: { name: string; path: string }[]
  drives: { name: string; path: string }[]
} | null>(null)

const lastScan = ref<{ count: number; ms: number } | null>(null)

const dragActive = ref(false)
const fileInput = ref<HTMLInputElement | null>(null)

// The mounted folder is server-side state (settings.sourceDir), so restore the
// input from it. Without this the path box looked empty after every reload even
// though the folder and its images were still mounted.
watch(
  () => studio.settings.value?.sourceDir,
  (dir) => {
    if (dir) folderPath.value = dir
  },
  { immediate: true },
)

const MODES = computed<{ id: RenderMode; label: string; hint: string }[]>(() => [
  { id: 'single', label: t('sources.modeSingle'), hint: t('sources.modeSingleHint') },
  { id: 'multi', label: t('sources.modeMulti'), hint: t('sources.modeMultiHint') },
  { id: 'folder', label: t('sources.modeFolder'), hint: t('sources.modeFolderHint') },
])

const sourceFiles = computed(() =>
  studio.mode.value === 'folder' ? studio.folderFiles.value : studio.pickedFiles.value,
)

const chosenCount = computed(() => {
  if (studio.mode.value === 'single') return studio.selectedPath.value ? 1 : 0
  return studio.chosenFiles.value.length
})

function setMode(mode: RenderMode) {
  studio.mode.value = mode
  if (mode === 'folder') {
    if (!studio.folderFiles.value.length) {
      // Do not force a dialog on switching modes; the buttons are right there.
      folderPath.value = studio.settings.value?.sourceDir || ''
    }
    return
  }
  if (mode === 'single') {
    // Single renders exactly the one highlighted image.
    const first = studio.pickedFiles.value[0]?.path ?? null
    studio.selectedPath.value = first
    studio.checked.value = new Set(first ? [first] : [])
    return
  }
  // Batch images: everything already picked participates in the render.
  studio.checked.value = new Set(studio.pickedFiles.value.map((file) => file.path))
}

/**
 * Open a standard Windows file dialog in folder-picking mode (IFileDialog +
 * FOS_PICKFOLDERS), then mount whatever folder the user chose. Modern look,
 * folders only — individual files cannot be picked here.
 */
async function pickNativeFolder() {
  picking.value = true
  try {
    const result = await $fetch<{ cancelled: boolean; path: string | null }>(
      '/api/pick-folder',
      { method: 'POST', body: { path: folderPath.value || undefined } },
    )

    if (result.cancelled || !result.path) {
      studio.flash('ok', t('sources.pickerCancelled'))
      return
    }

    folderPath.value = result.path
    await mountFolder(result.path)
  } catch {
    studio.flash('err', t('sources.pickerFailed'))
  } finally {
    picking.value = false
  }
}

/** Scan a folder and check every image found. */
async function mountFolder(path: string) {
  const startedAt = performance.now()
  const data = await studio.scanFolder(path)
  if (!data) return

  lastScan.value = {
    count: data.files.length,
    ms: Math.round(performance.now() - startedAt),
  }
}

async function openBrowse(startPath?: string) {
  browsing.value = true
  showBrowse.value = true
  await loadBrowse(
    startPath || folderPath.value || studio.settings.value?.sourceDir || '',
  )
}

async function loadBrowse(path: string) {
  try {
    browseState.value = await $fetch('/api/browse', { query: { path } })
  } catch {
    studio.flash('err', t('sources.scanFailed'))
  } finally {
    browsing.value = false
  }
}

async function confirmBrowse() {
  if (!browseState.value) return
  const target = browseState.value.current
  showBrowse.value = false
  folderPath.value = target
  await studio.scanFolder(target)
}

async function scanTypedPath() {
  const target = folderPath.value.trim()
  if (!target) {
    studio.flash('err', t('sources.pasteEmpty'))
    return
  }
  await mountFolder(target)
}

async function onDrop(event: DragEvent) {
  dragActive.value = false
  const files = Array.from(event.dataTransfer?.files ?? [])
  if (files.length) await studio.stageFiles(files)
}

async function onPickFiles(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  if (files.length) await studio.stageFiles(files)
  input.value = ''
}

function toggleAll(on: boolean) {
  studio.setAll(
    sourceFiles.value.map((file) => file.path),
    on,
  )
}

function formatSize(bytes: number): string {
  if (!bytes) return ''
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** Per-image batch size shown in the column; falls back to the setting. */
function batchOf(path: string): number {
  return studio.batchSizes.value[path] ?? studio.batchSize.value
}

function onBatchInput(path: string, event: Event) {
  const value = Number((event.target as HTMLInputElement).value)
  studio.setBatchSize(path, value)
}
</script>

<template>
  <section class="panel overflow-hidden">
    <div class="flex flex-wrap items-center gap-2 border-b border-ink-800 p-3">
      <button
        v-for="option in MODES"
        :key="option.id"
        class="rounded-lg border px-3.5 py-2 text-left transition"
        :class="
          studio.mode.value === option.id
            ? 'border-brand-500 bg-brand-500/12'
            : 'border-ink-700 bg-ink-850 hover:border-ink-600'
        "
        type="button"
        @click="setMode(option.id)"
      >
        <span class="block text-xs font-medium">{{ option.label }}</span>
        <span class="block text-[10px] text-ink-400">{{ option.hint }}</span>
      </button>

      <div class="ml-auto flex items-center gap-2">
        <span class="text-[11px] text-ink-400">
          <span class="font-mono text-ink-100">{{ chosenCount }}</span>
          {{ t('sources.selected') }}
        </span>

        <!-- Upscale factor: render from a Digen-upscaled copy of the source.
             Disabled for text-to-image, which has no source image to scale. -->
        <div
          class="flex select-none items-center gap-1 rounded-lg border px-2 py-1.5"
          :class="
            studio.textToImage.value
              ? 'pointer-events-none cursor-not-allowed border-ink-800 bg-ink-900/50 opacity-40'
              : 'border-ink-700 bg-ink-850'
          "
          :title="t('sources.upscaleTitle')"
        >
          <span class="mr-1 text-[11px] font-medium text-ink-300">{{ t('sources.upscaleLabel') }}</span>
          <label
            v-for="option in (['normal', '2x', '4x'] as const)"
            :key="option"
            class="flex cursor-pointer items-center gap-1 px-1 text-[11px] font-medium"
            :class="studio.upscale.value === option ? 'text-brand-400' : 'text-ink-400 hover:text-ink-200'"
          >
            <input
              type="radio"
              class="size-3 accent-brand-500"
              :value="option"
              :checked="studio.upscale.value === option"
              @change="studio.setUpscale(option)"
            />
            {{ option === 'normal' ? t('sources.upscaleNormal') : option }}
          </label>
        </div>

        <label
          class="flex cursor-pointer select-none items-center gap-1.5 rounded-lg border px-2.5 py-2 transition"
          :class="
            studio.textToImage.value
              ? 'border-brand-500 bg-brand-500/12 text-ink-100'
              : 'border-ink-700 bg-ink-850 text-ink-300 hover:border-ink-600'
          "
          :title="t('sources.textToImageTitle')"
        >
          <input
            type="checkbox"
            class="size-3.5 accent-brand-500"
            :checked="studio.textToImage.value"
            @change="studio.setTextToImage(($event.target as HTMLInputElement).checked)"
          />
          <span class="text-[11px] font-medium">{{ t('sources.textToImage') }}</span>
        </label>

        <!-- Batch size: images per submit. Next to the toggle it applies to
             text-to-image; for img2img it is the per-image default. -->
        <label
          class="flex select-none items-center gap-1.5 rounded-lg border border-ink-700 bg-ink-850 px-2.5 py-2 text-ink-300"
          :title="t('sources.batchTitle')"
        >
          <span class="text-[11px] font-medium">{{ t('sources.batchLabel') }}</span>
          <input
            type="number"
            min="1"
            max="10"
            class="w-12 rounded border border-ink-700 bg-ink-900 px-1.5 py-0.5 text-center font-mono text-[11px] text-ink-100"
            :value="studio.batchSize.value"
            @change="studio.batchSize.value = Number(($event.target as HTMLInputElement).value)"
          />
        </label>

        <button class="btn-danger" type="button" :disabled="studio.busy.value" @click="studio.cancelRender()">
          {{ t('sources.cancelRender') }}
        </button>
        <button
          class="btn-primary"
          type="button"
          :disabled="!studio.canRender.value || studio.busy.value"
          :title="studio.blockReason.value ? t(studio.blockReason.value) : ''"
          @click="studio.startRender()"
        >
          {{ studio.textToImage.value ? t('sources.render') : tw('sources.renderWithCount', { count: chosenCount }) }}
        </button>
      </div>
    </div>

    <p
      v-if="studio.blockReason.value"
      class="border-b border-ink-800 bg-ink-850/60 px-4 py-2 text-[11px] text-amber-glow"
    >
      {{ studio.blockReason.value }}
    </p>

    <!-- Folder mount -->
    <div v-if="studio.mode.value === 'folder'" class="p-4">
      <div class="flex flex-wrap items-center gap-2">
        <input
          v-model="folderPath"
          class="field min-w-0 flex-1 font-mono text-xs"
          :placeholder="t('sources.folderPlaceholder')"
          spellcheck="false"
          @keyup.enter="scanTypedPath"
        />
        <button
          class="btn-primary"
          type="button"
          :disabled="studio.busy.value || !folderPath.trim()"
          @click="scanTypedPath"
        >
          {{ studio.busy.value ? t('sources.mounting') : t('sources.mount') }}
        </button>
        <button
          class="btn-ghost"
          type="button"
          :disabled="picking || studio.busy.value"
          @click="pickNativeFolder"
        >
          {{ picking ? t('sources.selectingFolder') : t('sources.selectFolder') }}
        </button>
        <button class="btn-ghost" type="button" :disabled="studio.busy.value" @click="openBrowse()">
          {{ t('sources.browseTree') }}
        </button>
      </div>

      <div v-if="lastScan" class="mt-2 flex items-center gap-2 text-[11px] text-ink-400">
        <span class="text-mint-400">{{ t('sources.mounted') }}</span>
        <span class="font-mono text-ink-200">{{ lastScan.count }}</span>
        <span>{{ t('sources.mountedImagesIn') }}</span>
        <span class="font-mono text-ink-200">{{ lastScan.ms }}ms</span>
      </div>

      <!-- status.json: the upload ledger for this folder -->
      <div
        v-if="studio.mountStatus.value"
        class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-ink-700 bg-ink-850 px-2.5 py-2 text-[11px]"
      >
        <span class="font-mono text-ink-200">{{ t('sources.statusFile') }}</span>
        <span
          class="text-[10px]"
          :class="studio.mountStatus.value.written ? 'text-mint-400' : 'text-amber-glow'"
        >
          {{ studio.mountStatus.value.written ? t('sources.statusWritten') : t('sources.statusNotWritten') }}
        </span>
        <span class="text-ink-400">
          <span class="font-mono text-ink-100">{{ studio.mountStatus.value.uploaded }}</span>
          {{ t('sources.statusOf') }}
          <span class="font-mono text-ink-100">{{ studio.mountStatus.value.images }}</span>
          {{ t('sources.statusUploaded') }}
        </span>
      </div>
    </div>

    <!-- Selection header for thumbnail grids, including mounted folders. -->
    <div
      v-if="sourceFiles.length"
      class="flex flex-wrap items-center gap-2 border-b border-ink-800 p-3"
    >
      <button class="text-[11px] text-brand-400 hover:text-brand-500" type="button" @click="toggleAll(true)">
        {{ t('sources.selectAll') }}
      </button>
      <button class="text-[11px] text-ink-400 hover:text-ink-200" type="button" @click="toggleAll(false)">
        {{ t('sources.selectNone') }}
      </button>
      <button
        class="ml-auto text-[11px] text-ink-400 hover:text-ink-200"
        type="button"
        @click="toggleAll(studio.checked.value.size !== sourceFiles.length)"
      >
        {{ t('sources.invert') }}
      </button>
    </div>

    <!-- File picker / drop zone -->
    <div
      v-else-if="studio.mode.value !== 'folder'"
      class="m-4 grid cursor-pointer place-items-center rounded-lg border border-dashed px-6 py-8 text-center transition"
      :class="dragActive ? 'border-brand-500 bg-brand-500/8' : 'border-ink-600 hover:border-ink-500'"
      @click="fileInput?.click()"
      @dragover.prevent="dragActive = true"
      @dragleave.prevent="dragActive = false"
      @drop.prevent="onDrop"
    >
      <input
        ref="fileInput"
        type="file"
        accept="image/*"
        :multiple="studio.mode.value === 'multi'"
        class="hidden"
        @change="onPickFiles"
      />
      <p class="text-sm text-ink-200">
        {{ studio.mode.value === 'single' ? t('sources.dropSingle') : t('sources.dropMulti') }}
      </p>
      <p class="mt-1 text-[11px] text-ink-400">{{ t('sources.dropFormats') }}</p>
    </div>

    <!-- Scanning feedback, so a big folder never looks like a hang -->
    <div
      v-if="studio.busy.value && studio.mode.value === 'folder'"
      class="border-t border-ink-800 p-4"
    >
      <div class="mb-2 flex items-center gap-2">
        <span class="size-2 animate-pulse rounded-full bg-brand-400" />
        <span class="text-xs text-ink-200">{{ t('sources.scanning') }}</span>
      </div>
      <div class="h-1 overflow-hidden rounded-full bg-ink-800">
        <div class="h-full w-1/3 animate-pulse rounded-full bg-brand-500" />
      </div>
    </div>

    <!-- Selection grid -->
    <div v-if="sourceFiles.length" class="border-t border-ink-800 p-4">
      <div
        class="grid gap-2.5"
        :class="
          studio.mode.value === 'single'
            ? 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4'
            : 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6'
        "
      >
        <button
          v-for="file in sourceFiles"
          :key="file.path"
          class="group relative flex flex-col overflow-hidden rounded-lg border text-left transition"
          :class="
            studio.checked.value.has(file.path)
              ? 'border-brand-500 ring-1 ring-brand-500/40'
              : 'border-ink-700 hover:border-ink-500'
          "
          type="button"
          @click="studio.mode.value === 'single' ? studio.selectSingle(file.path) : studio.toggle(file.path)"
        >
          <div class="relative flex items-center justify-center bg-ink-900" style="aspect-ratio: 3/4;">
            <img
              :src="`/api/preview?path=${encodeURIComponent(file.path)}`"
              :alt="file.name"
              class="size-full object-contain"
              loading="lazy"
            />

            <span
              v-if="studio.checked.value.has(file.path)"
              class="absolute left-1.5 top-1.5 grid size-5 place-items-center rounded-full bg-brand-500 text-[11px] font-bold text-white"
            >
              ✓
            </span>

            <button
              v-if="studio.mode.value !== 'folder'"
              class="absolute right-1.5 top-1.5 hidden size-5 place-items-center rounded-full bg-ink-950/80 text-[11px] text-ink-300 group-hover:grid hover:text-rose-glow"
              type="button"
              @click.stop="studio.removePicked(file.path)"
              :title="t('sources.removeImage')"
            >
              ×
            </button>
          </div>

          <span class="block px-2 py-1.5">
            <span class="block truncate text-[11px] text-ink-200">{{ file.name }}</span>
            <span class="flex items-center justify-between gap-1">
              <span class="truncate font-mono text-[10px] text-ink-500">
                <template v-if="file.renderWidth">
                  {{ file.renderWidth }}x{{ file.renderHeight }}
                </template>
                <template v-else-if="file.width && file.height">
                  {{ file.width }}x{{ file.height }}
                </template>
                <template v-if="file.sizeBytes"> · {{ formatSize(file.sizeBytes) }}</template>
              </span>

              <!-- Per-image batch size: how many results this one image yields -->
              <label
                v-if="!studio.textToImage.value"
                class="flex shrink-0 items-center gap-0.5 text-[10px] text-ink-400"
                :title="tw('sources.batchSizeTitle', { name: file.name })"
                @click.stop
              >
                <span class="text-ink-500">×B</span>
                <input
                  type="number"
                  min="1"
                  max="10"
                  class="w-9 rounded border border-ink-700 bg-ink-900 px-1 py-0.5 text-center font-mono text-[10px] text-ink-100 focus:border-brand-500"
                  :value="batchOf(file.path)"
                  @change="onBatchInput(file.path, $event)"
                  @click.stop
                />
              </label>
            </span>
          </span>
        </button>
      </div>
    </div>

    <!-- Folder browser -->
    <Teleport to="body">
      <div
        v-if="showBrowse"
        class="fixed inset-0 z-50 grid place-items-center bg-ink-950/80 p-6 backdrop-blur-sm"
        @click.self="showBrowse = false"
      >
        <div class="panel flex max-h-[80vh] w-full max-w-2xl flex-col overflow-hidden">
          <div class="flex items-center justify-between border-b border-ink-800 px-4 py-3">
            <h3 class="text-sm font-semibold">{{ t('sources.browseTitle') }}</h3>
            <button class="text-xs text-ink-400 hover:text-ink-100" type="button" @click="showBrowse = false">
              {{ t('sources.browseCancel') }}
            </button>
          </div>

          <div class="border-b border-ink-800 px-4 py-2">
            <p class="scroll-thin truncate font-mono text-xs text-ink-300">
              {{ browseState?.current }}
            </p>
          </div>

          <div
            v-if="browseState?.drives?.length"
            class="flex flex-wrap gap-1.5 border-b border-ink-800 px-4 py-2"
          >
            <button
              v-for="drive in browseState.drives"
              :key="drive.path"
              class="rounded border border-ink-700 px-2 py-0.5 font-mono text-[11px] text-ink-300 hover:border-ink-500 hover:text-ink-100"
              type="button"
              @click="loadBrowse(drive.path)"
            >
              {{ drive.name }}
            </button>
          </div>

          <div class="scroll-thin flex-1 overflow-y-auto p-2">
            <button
              v-if="browseState?.parent"
              class="w-full rounded-md px-3 py-2 text-left text-xs text-ink-400 hover:bg-ink-800 hover:text-ink-100"
              type="button"
              @click="loadBrowse(browseState.parent!)"
            >
              {{ t('sources.browseUp') }}
            </button>

            <button
              v-for="dir in browseState?.directories ?? []
              "
              :key="dir.path"
              class="block w-full rounded-md px-3 py-2 text-left font-mono text-xs text-ink-200 transition hover:bg-ink-800"
              type="button"
              @click="loadBrowse(dir.path)"
            >
              {{ dir.name }}
            </button>

            <p
              v-if="!browseState?.directories?.length && !browseState?.parent"
              class="px-3 py-6 text-center text-xs text-ink-500"
            >
              {{ t('sources.browseEmpty') }}
            </p>
          </div>

          <div class="flex items-center justify-end gap-2 border-t border-ink-800 px-4 py-3">
            <button class="btn-ghost" type="button" @click="showBrowse = false">{{ t('sources.browseCancel') }}</button>
            <button class="btn-primary" type="button" :disabled="!browseState" @click="confirmBrowse">
              {{ t('sources.browseConfirm') }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>
  </section>
</template>
