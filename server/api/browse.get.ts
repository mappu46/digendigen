import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { loadFromDisk } from '../utils/config'
import { listDirectories } from '../utils/fsScan'

loadFromDisk()

export default defineEventHandler(async (event) => {
  const query = getQuery(event)
  const requested = String(query.path || '').trim() || homedir()

  try {
    return await listDirectories(requested)
  } catch {
    // An invalid path falls back to the home folder so the dialog always opens.
    return await listDirectories(homedir()).catch(() => ({
      current: resolve(homedir()),
      parent: null,
      directories: [],
      drives: [{ name: 'C:\\', path: 'C:\\' }],
    }))
  }
})