<script setup lang="ts">
const studio = useStudio()
const { text: t, textWith: tw } = useLang()

const source = ref<string>('')
const savingDraft = ref(false)
const draftName = ref('')
const draftText = ref('')
const typing = ref(false)
let manualSaveTimer: ReturnType<typeof setTimeout> | null = null

const MANUAL = '__manual__'

/**
 * Id of the prompt being edited, or null.
 *
 * A saved prompt is read-only by design so you cannot drift from it by
 * accident. Pressing edit has to lift that lock, otherwise the text and title
 * boxes fill in but refuse every keystroke. Edit mode is what unlocks them,
 * independently of which prompt is currently selected.
 */
const editingId = ref<string | null>(null)

/** The text and title boxes only accept input when nothing saved is locked in. */
const locked = computed(() => studio.usingSavedPrompt.value && !editingId.value)

const selectedValue = computed({
  get: () => studio.usingSavedPrompt.value ? (studio.settings.value?.promptId ?? '') : MANUAL,
  set: (value: string) => {
    // Any explicit change of selection leaves edit mode behind.
    editingId.value = null
    if (manualSaveTimer) {
      clearTimeout(manualSaveTimer)
      manualSaveTimer = null
    }
    if (value === MANUAL) {
      // Seed the manual box with whatever text is currently in effect, so
      // switching to Manual never feels like the panel ate your prompt.
      draftText.value = studio.promptValue.value
      studio.setManualPrompt(draftText.value)
    }
    else studio.pickPrompt(value)
  },
})

// Keep the manual textarea in step with the server state, whether the user
// typed here, picked Manual from the dropdown, or edited data/*.json by hand.
// While the user is typing, saves echo back late, so the box is left alone.
watch(
  [() => studio.promptValue.value, () => studio.usingSavedPrompt.value],
  ([text, saved]) => {
    if (!saved && !typing.value && draftText.value !== text) draftText.value = text
  },
  { immediate: true },
)

function flushManualSave() {
  if (!manualSaveTimer) return
  clearTimeout(manualSaveTimer)
  manualSaveTimer = null
  studio.setManualPrompt(draftText.value)
}

function usePrompt(id: string) {
  editingId.value = null
  selectedValue.value = id
}

async function persistDraft() {
  if (!draftText.value.trim()) {
    studio.flash('err', t('prompt.emptyError'))
    return
  }
  savingDraft.value = true

  const saved = await studio.savePrompt(draftName.value, draftText.value, editingId.value ?? undefined)
  if (saved) {
    draftName.value = ''
    draftText.value = ''
    editingId.value = null
    // Select exactly what was written: the server may have renamed it to
    // "name (1)" when the title was already taken.
    await studio.pickPrompt(saved.id)
  }
  savingDraft.value = false
}

/**
 * Load a saved prompt into the boxes for editing.
 *
 * Selecting it too keeps the rest of the UI consistent, but the lock has to
 * come off or the boxes would be filled in and still refuse to take input.
 */
function editExisting(id: string) {
  const entry = studio.prompts.value.find((item) => item.id === id)
  if (!entry) return
  draftName.value = entry.name
  draftText.value = entry.prompt
  editingId.value = id
  studio.pickPrompt(id)
}

function cancelEditing() {
  editingId.value = null
  draftName.value = ''
}

async function deletePrompt(id: string) {
  // Editing entries that no longer exist would make Save create a surprise duplicate.
  if (editingId.value === id) cancelEditing()
  await studio.removePrompt(id)
}

function onManualInput() {
  // While editing a saved prompt, typing only changes the draft: switching the
  // global selection to Manual mid-edit would move the dropdown out from under
  // the user, and the edit is not committed until Save edit is pressed.
  if (editingId.value) return
  // One save after typing pauses, not one per keystroke: overlapping saves
  // could return older text and overwrite what was typed since.
  if (manualSaveTimer) clearTimeout(manualSaveTimer)
  manualSaveTimer = setTimeout(flushManualSave, 400)
}

function onManualFocus() {
  typing.value = true
}

function onManualBlur() {
  flushManualSave()
  typing.value = false
}

const activePrompt = computed(() => {
  const id = studio.settings.value?.promptId
  return studio.prompts.value.find((item) => item.id === id) ?? null
})
</script>

<template>
  <section class="panel p-4">
    <div class="mb-3 flex items-center justify-between gap-2">
      <h2 class="text-xs font-semibold uppercase tracking-wider text-ink-300">{{ t('prompt.title') }}</h2>
      <ReloadButton
        :label="tw('prompt.reloadWithCount', { count: studio.prompts.value.length })"
        :busy="studio.reloading.value"
        @reload="studio.reloadState()"
      />
    </div>

    <!-- ============================ Basic Prompt ============================ -->
    <p
      v-if="studio.prompts.value.length === 0"
      class="mb-2 rounded-md border border-ink-700 bg-ink-850 px-2.5 py-2 text-[11px] text-ink-400"
    >
      {{ t('prompt.empty') }}
    </p>

    <select v-model="selectedValue" class="field">
      <option :value="MANUAL">{{ t('prompt.manual') }}</option>
      <option v-for="item in studio.prompts.value" :key="item.id" :value="item.id">
        {{ item.name }}
      </option>
    </select>

    <div v-if="activePrompt" class="mt-2 flex items-start justify-between gap-2">
      <p class="scroll-thin max-h-20 overflow-y-auto text-[11px] leading-relaxed text-ink-400">
        {{ activePrompt.prompt }}
      </p>
      <button
        class="shrink-0 text-[11px] text-brand-400 hover:text-brand-500"
        type="button"
        @click="
          editingId === activePrompt.id ? cancelEditing() : editExisting(activePrompt.id)
        "
      >
        {{ editingId === activePrompt.id ? t('prompt.edit') : t('prompt.cancelEdit') }}
      </button>
    </div>

    <p
      v-if="editingId && activePrompt?.id !== editingId"
      class="mt-2 rounded-md border border-brand-500/30 bg-brand-500/10 px-2.5 py-1.5 text-[11px] text-brand-400"
    >
      {{ t('prompt.editingAnother') }}
    </p>

    <textarea
      class="field mt-3 min-h-28 resize-y font-mono text-xs leading-relaxed"
      v-model="draftText"
      :placeholder="locked ? t('prompt.lockedPlaceholder') : t('prompt.textPlaceholder')"
      :disabled="locked"
      @input="onManualInput"
      @focus="onManualFocus"
      @blur="onManualBlur"
    />

    <div class="mt-3 flex items-center gap-2">
      <input
        v-model="draftName"
        class="field min-w-0 flex-1 text-xs"
        :placeholder="editingId ? t('prompt.renamePlaceholder') : t('prompt.namePlaceholder')"
        :disabled="locked"
      />
      <button
        v-if="editingId"
        class="btn-ghost shrink-0"
        type="button"
        @click="cancelEditing"
      >
        {{ t('prompt.cancelEdit') }}
      </button>
      <button
        class="btn-primary shrink-0"
        type="button"
        :disabled="savingDraft || locked"
        @click="persistDraft"
      >
        {{ savingDraft ? t('prompt.saving') : editingId ? t('prompt.saveEdit') : t('prompt.save') }}
      </button>
    </div>

    <div v-if="studio.prompts.value.length" class="mt-3 border-t border-ink-800 pt-3">
      <p class="mb-2 text-[11px] uppercase tracking-wider text-ink-400">
        {{ tw('prompt.collectionWithCount', { count: studio.prompts.value.length }) }}
      </p>
      <ul class="scroll-thin max-h-44 space-y-1 overflow-y-auto">
        <li
          v-for="item in studio.prompts.value"
          :key="item.id"
          class="group flex items-center gap-2 rounded-md px-2 py-1.5 transition hover:bg-ink-800"
          :class="editingId === item.id ? 'ring-1 ring-brand-500/40' : ''"
        >
          <button
            class="min-w-0 flex-1 text-left"
            type="button"
            :title="item.prompt"
            @click="usePrompt(item.id)"
          >
            <span
              class="block truncate text-xs"
              :class="
                studio.settings.value?.promptId === item.id
                  ? 'text-brand-400'
                  : 'text-ink-200'
              "
            >
              {{ item.name }}
            </span>
          </button>
          <button
            class="text-[11px] transition"
            :class="
              editingId === item.id
                ? 'text-brand-400 opacity-100'
                : 'text-ink-500 opacity-0 group-hover:opacity-100 hover:text-ink-200'
            "
            type="button"
            @click="editingId === item.id ? cancelEditing() : editExisting(item.id)"
          >
            {{ editingId === item.id ? t('prompt.cancelEdit') : t('prompt.edit') }}
          </button>
          <button
            class="text-[11px] text-ink-500 opacity-0 transition group-hover:opacity-100 hover:text-rose-glow"
            type="button"
            @click="deletePrompt(item.id)"
          >
            {{ t('prompt.delete') }}
          </button>
        </li>
      </ul>
    </div>
  </section>
</template>
