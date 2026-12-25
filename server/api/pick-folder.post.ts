import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { listDirectories } from '../utils/fsScan'

const run = promisify(execFile)

/**
 * Open the native Windows folder picker and return the chosen path.
 *
 * Browsing a 10k-file folder through the recursive HTTP browse endpoint is slow,
 * so this hands off to the OS dialog the user already knows. Falls back to a
 * clear error on non-Windows hosts, where the tree browser still works.
 */
export default defineEventHandler(async (event) => {
  if (process.platform !== 'win32') {
    throw createError({
      statusCode: 501,
      statusMessage: 'The native folder picker is only available on Windows',
    })
  }

  const body = await readBody<{ path?: string }>(event).catch(() => null)
  const startAt = String(body?.path || '').trim()
  const initial = startAt && existsSync(startAt) && statSync(startAt).isDirectory() ? startAt : ''

  // FolderBrowserDialog needs an STA thread to show reliably from a service.
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Application]::EnableVisualStyles()
$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
$dialog.Description = 'Select a folder to mount'
$dialog.ShowNewFolderButton = $true
${initial ? `$dialog.SelectedPath = '${initial.replace(/'/g, "''")}'` : ''}
if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
  [Console]::Out.Write($dialog.SelectedPath)
} else {
  [Console]::Out.Write('')
}
`

  try {
    const { stdout } = await run(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Sta',
        '-Command',
        script,
      ],
      {
        timeout: 120_000,
        windowsHide: true,
        maxBuffer: 1024 * 1024,
      },
    )

    const chosen = stdout.trim()
    if (!chosen) return { cancelled: true, path: null }

    // Confirm the folder is real before handing it back, then let the caller
    // reuse the same directory listing the browse dialog uses.
    const listing = await listDirectories(chosen)

    return {
      cancelled: false,
      path: resolve(chosen),
      current: listing.current,
      parent: listing.parent,
    }
  } catch (error) {
    // A cancelled dialog surfaces as a non-zero exit from PowerShell in some
    // Windows builds; treat any failure as "user dismissed" rather than a crash.
    const message = error instanceof Error ? error.message : String(error)
    console.warn('[digen-render] native folder picker did not return a path:', message)
    throw createError({ statusCode: 500, statusMessage: 'Folder picker failed to open' })
  }
})
