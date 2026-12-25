import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * List the available UI languages and return their string tables.
 *
 * Each `lang_*.txt` in the project root is one language; the button label is
 * the part after "lang_" minus ".txt" (e.g. lang_English.txt → "English").
 * File format: one `key = value` per line, with `//` comments allowed.
 */
export default defineEventHandler(() => {
  const root = process.cwd()
  let files: string[] = []
  try {
    files = readdirSync(root).filter(
      (name) => name.startsWith('lang_') && name.endsWith('.txt'),
    )
  } catch {
    // No readable project root: serve English only below.
  }

  const languages: { id: string; label: string; strings: Record<string, string> }[] = []
  for (const file of files.sort()) {
    const id = file.slice('lang_'.length, -'.txt'.length)
    const strings = parseLangFile(join(root, file))
    languages.push({ id, label: id, strings })
  }

  // Always ensure English exists so the header has at least one button.
  if (!languages.some((lang) => lang.id === 'English')) {
    languages.unshift({
      id: 'English',
      label: 'English',
      strings: {},
    })
  }

  return { languages }
})

function parseLangFile(path: string): Record<string, string> {
  const out: Record<string, string> = {}
  let lines: string[]
  try {
    lines = readFileSync(path, 'utf8').split(/\r?\n/)
  } catch {
    return out
  }

  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('//')) continue
    const eq = trimmed.indexOf('=')
    if (eq === -1) continue
    const key = trimmed.slice(0, eq).trim()
    const value = trimmed.slice(eq + 1).trim()
    if (key) out[key] = value
  }
  return out
}
