import { DIGEN_BASE, getAuth, getSettings, UPLOAD_PROVIDERS, type UploadProviderId } from './config'
import { uploadToDigen } from './digenUpload'
import { uploadToImg402 } from './img402'

/**
 * Upload dispatch for the image hosts.
 *
 * The queue only knows "give me a URL for this file"; which host that means is
 * decided here, from the provider the user picked in the UI. This module also
 * owns the liveness probe behind the panel's Test button.
 */

/** Upload one local file through the currently selected provider. */
export async function uploadWithSelectedProvider(
  filePath: string,
  signal?: AbortSignal,
): Promise<string> {
  const provider = getSettings().uploadProvider

  if (provider === 'digen' && !getAuth().digenToken) {
    throw new Error(
      'Digen hosting needs your Digen token: add one in Credentials, or pick img402.dev as the upload host',
    )
  }

  if (provider === 'digen') return uploadToDigen(filePath, signal)
  return uploadToImg402(filePath, signal)
}

export interface ProviderProbe {
  id: UploadProviderId
  label: string
  /** False when the provider needs a credential and none is stored. */
  configured: boolean
  alive: boolean
  latencyMs: number | null
  /** Human explanation of the probe result. */
  detail: string
}

const PROBE_TARGETS: Record<UploadProviderId, { url: string; expected: string }> = {
  img402: { url: 'https://img402.dev/', expected: 'img402.dev' },
  digen: { url: `${DIGEN_BASE}/`, expected: 'api.digen.ai' },
}

/** True when the provider's credential is stored and it may be used. */
function isConfigured(id: UploadProviderId): boolean {
  if (id === 'digen') return getAuth().digenToken.length > 0
  return true
}

const PROBE_TIMEOUT_MS = 10_000

/**
 * Reachability probe for one host, without uploading anything.
 *
 * A HEAD is tried first because it costs nothing; hosts that reject HEAD fall
 * back to a GET of the front page, which is still far cheaper than an upload.
 */
export async function probeProvider(id: UploadProviderId): Promise<ProviderProbe> {
  const info = UPLOAD_PROVIDERS.find((provider) => provider.id === id)
  if (!info) throw new Error(`Unknown upload provider: ${id}`)

  const configured = !info.requiresAuth || isConfigured(id)
  if (!configured) {
    return {
      id,
      label: info.label,
      configured: false,
      alive: false,
      latencyMs: null,
      detail: 'Not configured: add your Digen token in Credentials first',
    }
  }

  const target = PROBE_TARGETS[id]!
  const started = Date.now()

  for (const method of ['HEAD', 'GET'] as const) {
    try {
      const response = await fetch(target.url, {
        method,
        headers: { 'User-Agent': 'digen-render/1.0' },
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
        redirect: 'follow',
      })

      // A 5xx is a server that answered but is unhappy: still "alive" as a
      // host, with the status surfaced so the user can judge.
      if (response.status >= 500) {
        return {
          id,
          label: info.label,
          configured: true,
          alive: false,
          latencyMs: Date.now() - started,
          detail: `${target.expected} answered HTTP ${response.status}: server is failing`,
        }
      }
      return {
        id,
        label: info.label,
        configured: true,
        alive: true,
        latencyMs: Date.now() - started,
        detail: `${target.expected} reachable (HTTP ${response.status})`,
      }
    } catch (error) {
      // Timeout / DNS / TLS failures. A GET that also fails ends the probe.
      if (method === 'GET') {
        const reason = error instanceof Error ? error.message : String(error)
        return {
          id,
          label: info.label,
          configured: true,
          alive: false,
          latencyMs: null,
          detail: `${target.expected} unreachable: ${reason}`,
        }
      }
    }
  }

  // Unreachable: the for-of above always returns, but the type checker needs this.
  return {
    id,
    label: info.label,
    configured: true,
    alive: false,
    latencyMs: null,
    detail: `${target.expected} unreachable`,
  }
}
