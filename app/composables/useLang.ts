import { computed, ref } from 'vue'

/**
 * Module-level singleton language state, shared by every panel.
 *
 * Languages are read from lang_*.txt on the server via GET /api/lang. The
 * active choice is cached in localStorage so a reload keeps the same language.
 * A missing key falls back to English, then to the key itself.
 */
interface Language {
  id: string
  label: string
  strings: Record<string, string>
}

const STORAGE_KEY = 'digen-render.lang'

const languages = ref<Language[]>([])
const activeId = ref('')
const loaded = ref(false)
const loadError = ref('')

/** English strings are the built-in fallback for missing keys. */
const english = ref<Record<string, string>>({})

const strings = computed<Record<string, string>>(() => {
  const found = languages.value.find((lang) => lang.id === activeId.value)
  return found?.strings ?? {}
})

function translate(key: string): string {
  const table = strings.value
  if (activeId.value && table[key] !== undefined) return table[key]
  if (english.value[key] !== undefined) return english.value[key]
  if (table[key] !== undefined) return table[key]
  return key
}

export function useLang() {
  function text(key: string): string {
    return translate(key)
  }

  /** Like text(), but {name} placeholders are filled in order of the args. */
  function textWith(key: string, values: Record<string, string | number>): string {
    let out = translate(key)
    for (const [name, value] of Object.entries(values)) {
      out = out.split(`{${name}}`).join(String(value))
    }
    return out
  }

  async function loadLang() {
    if (loaded.value) return
    loaded.value = true
    try {
      const data = await $fetch<{ languages: Language[] }>('/api/lang')
      languages.value = data.languages

      const en = data.languages.find((lang) => lang.id === 'English')
      if (en) english.value = en.strings

      const saved = readStorage()
      if (saved && languages.value.some((lang) => lang.id === saved)) {
        activeId.value = saved
      } else {
        activeId.value = languages.value[0]?.id ?? 'English'
      }
    } catch (error) {
      loadError.value = error instanceof Error ? error.message : String(error)
      // Last-resort fallback so the UI never looks empty.
      english.value = {}
      activeId.value = 'English'
      languages.value = [{ id: 'English', label: 'English', strings: {} }]
    }
  }

  function selectLang(id: string) {
    if (!languages.value.some((lang) => lang.id === id)) return
    activeId.value = id
    try {
      window.localStorage.setItem(STORAGE_KEY, id)
    } catch {
      // localStorage unavailable (private mode): choice is per-session only.
    }
  }

  return {
    text,
    textWith,
    loadLang,
    selectLang,
    languages,
    activeId,
    loaded,
    loadError,
  }
}

function readStorage(): string {
  try {
    return window.localStorage.getItem(STORAGE_KEY) ?? ''
  } catch {
    return ''
  }
}
