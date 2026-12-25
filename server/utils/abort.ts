/**
 * Build an AbortSignal that fires on either the caller's cancellation or the
 * per-request timeout.
 *
 * Node's fetch accepts one signal, so a request that must honour both a hard
 * timeout and a user pressing Cancel needs them combined. `AbortSignal.any`
 * is available in every Node version this app supports.
 */
export function withTimeout(timeoutMs: number, signal?: AbortSignal | null): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

/** True when an error came from an aborted request rather than a real failure. */
export function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError')
  )
}
