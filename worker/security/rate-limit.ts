/**
 * A fixed-window limiter for the storage routes.
 *
 * Scope, stated plainly: this lives in the Worker isolate's memory. It stops one
 * client from hammering a provider through a single instance, which is the
 * failure that actually costs a user their API quota. It is not a global
 * limiter — a second isolate has its own windows — so it complements provider
 * rate-limit handling rather than replacing it.
 */

interface Window {
  count: number
  resetAt: number
}

const windows = new Map<string, Window>()
const MAX_KEYS = 5_000

export function consumeRateLimit(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now()
  const current = windows.get(key)

  if (!current || current.resetAt <= now) {
    // Keep the map from growing without bound in a long-lived isolate.
    if (windows.size >= MAX_KEYS) {
      for (const [candidate, window] of windows) {
        if (window.resetAt <= now) windows.delete(candidate)
      }
      if (windows.size >= MAX_KEYS) windows.clear()
    }
    windows.set(key, { count: 1, resetAt: now + windowMs })
    return true
  }

  if (current.count >= limit) return false
  current.count += 1
  return true
}

/** Test seam: windows must not leak between cases. */
export function resetRateLimits(): void {
  windows.clear()
}
