import type { StorageProviderId } from '../../shared/storage-types'
import { expired, StorageError } from './errors'

/** Bytes are always backed by a real ArrayBuffer, which WebCrypto accepts. */
export type Bytes = Uint8Array<ArrayBuffer>

export function toBytes(source: ArrayBuffer | Uint8Array<ArrayBufferLike>): Bytes {
  if (source instanceof Uint8Array) {
    const copy = new Uint8Array(new ArrayBuffer(source.byteLength))
    copy.set(source)
    return copy
  }
  return new Uint8Array(source)
}

export function concatBytes(parts: Bytes[]): Bytes {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0)
  const merged = new Uint8Array(new ArrayBuffer(total))
  let offset = 0
  for (const part of parts) {
    merged.set(part, offset)
    offset += part.byteLength
  }
  return merged
}

export function utf8(text: string): Bytes {
  return toBytes(new TextEncoder().encode(text))
}

/** Short, safe excerpt of a provider error body. Never returned to the browser. */
async function readDetail(response: Response): Promise<string> {
  try {
    const text = await response.text()
    return text.replace(/\s+/g, ' ').slice(0, 300)
  } catch {
    return ''
  }
}

function retryAfter(response: Response): number | undefined {
  const header = response.headers.get('Retry-After')
  if (!header) return undefined
  const seconds = Number(header)
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 30) : undefined
}

const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504])

/**
 * One place for outbound provider calls: retries the two cases every provider
 * documents (rate limiting and a transient 5xx), turns 401/403 into
 * `connection_expired`, and caps the wait so a request does not outlive its
 * serverless function.
 */
export async function providerFetch(
  provider: StorageProviderId,
  url: string,
  init: RequestInit,
  attempt = 0,
): Promise<Response> {
  let response: Response
  try {
    response = await fetch(url, init)
  } catch (cause) {
    if (attempt < 2) {
      await sleep(300 * (attempt + 1))
      return providerFetch(provider, url, init, attempt + 1)
    }
    throw new StorageError(
      'provider_error',
      `${provider} could not be reached. Check the connection and try again.`,
      502,
      { provider, detail: cause instanceof Error ? cause.message : 'network_error' },
    )
  }

  if (response.ok) return response

  if (response.status === 401 || response.status === 403) {
    // A 403 is not always an expired grant: Google and Dropbox both answer 403
    // for a rate limit or a missing scope. Reading the body keeps a quota error
    // from being reported as "reconnect your account".
    const detail = await readDetail(response.clone())
    if (/rateLimitExceeded|userRateLimitExceeded|quotaExceeded|too_many_requests/i.test(detail)) {
      throw new StorageError(
        'provider_rate_limited',
        `${provider} is rate limiting requests. Wait a moment and try again.`,
        429,
        { provider, detail },
      )
    }
    if (/missing_scope|insufficientPermissions|insufficientFilePermissions|access_denied/i.test(detail)) {
      throw new StorageError(
        'unsupported_operation',
        `${provider} did not grant the permission this action needs. Reconnect and allow file access.`,
        403,
        { provider, detail },
      )
    }
    throw expired(provider)
  }

  const wait = retryAfter(response)
  if (RETRYABLE_STATUS.has(response.status) && attempt < 2) {
    const delay = wait !== undefined ? wait * 1000 : 400 * (attempt + 1)
    await sleep(Math.min(delay, 4000))
    return providerFetch(provider, url, init, attempt + 1)
  }

  const detail = await readDetail(response)
  if (response.status === 429) {
    throw new StorageError(
      'provider_rate_limited',
      `${provider} is rate limiting requests. Wait a moment and try again.`,
      429,
      { provider, detail, retryAfterSeconds: wait },
    )
  }
  if (response.status === 404) {
    throw new StorageError('provider_error', 'That file or folder no longer exists.', 404, {
      provider,
      detail,
    })
  }
  if (response.status === 413) {
    throw new StorageError('file_too_large', 'The provider rejected the file as too large.', 413, {
      provider,
      detail,
    })
  }

  throw new StorageError(
    'provider_error',
    `${provider} rejected the request.`,
    response.status >= 500 ? 502 : 400,
    { provider, detail },
  )
}

export async function providerJson<T>(
  provider: StorageProviderId,
  url: string,
  init: RequestInit,
): Promise<T> {
  const response = await providerFetch(provider, url, init)
  const text = await response.text()
  if (text.length === 0) return null as T
  try {
    return JSON.parse(text) as T
  } catch {
    throw new StorageError('provider_error', `${provider} returned an unexpected response.`, 502, {
      provider,
      detail: text.slice(0, 200),
    })
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Reads a response body with a hard ceiling, so one file cannot exhaust memory. */
export async function readCapped(response: Response, maxBytes: number): Promise<Bytes> {
  const length = Number(response.headers.get('Content-Length') ?? '')
  if (Number.isFinite(length) && length > maxBytes) {
    throw new StorageError(
      'file_too_large',
      'This file is larger than OmniVault can move through the API.',
      413,
    )
  }

  if (!response.body) return new Uint8Array(new ArrayBuffer(0))

  const reader = response.body.getReader()
  const chunks: Bytes[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value || value.byteLength === 0) continue
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel()
      throw new StorageError(
        'file_too_large',
        'This file is larger than OmniVault can move through the API.',
        413,
      )
    }
    chunks.push(toBytes(value))
  }
  return concatBytes(chunks)
}
