import type { StorageErrorCode, StorageProviderId } from '../../shared/storage-types'

/**
 * A storage failure the API can explain.
 *
 * Provider responses are never passed through verbatim: a Google or Dropbox
 * error body can contain the user's account id or a slice of a request, and the
 * browser has no business seeing either. The message is written here, the
 * provider's own codes stay in the log-facing `detail`.
 */
export class StorageError extends Error {
  readonly code: StorageErrorCode
  readonly status: number
  readonly provider: StorageProviderId | undefined
  readonly detail: string
  readonly retryAfterSeconds: number | undefined

  constructor(
    code: StorageErrorCode,
    message: string,
    status = 400,
    options: {
      provider?: StorageProviderId
      detail?: string
      retryAfterSeconds?: number
    } = {},
  ) {
    super(message)
    this.name = 'StorageError'
    this.code = code
    this.status = status
    this.provider = options.provider
    this.detail = options.detail ?? ''
    this.retryAfterSeconds = options.retryAfterSeconds
  }

  toBody(): {
    error: StorageErrorCode
    message: string
    provider?: StorageProviderId
    retryAfterSeconds?: number
  } {
    return {
      error: this.code,
      message: this.message,
      ...(this.provider ? { provider: this.provider } : {}),
      ...(this.retryAfterSeconds !== undefined ? { retryAfterSeconds: this.retryAfterSeconds } : {}),
    }
  }
}

/** The provider refused the token: the user has to connect the account again. */
export function expired(provider: StorageProviderId): StorageError {
  return new StorageError(
    'connection_expired',
    'This connection has expired. Reconnect the account to continue.',
    401,
    { provider },
  )
}
