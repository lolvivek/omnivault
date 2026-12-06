import { isStorageProviderId, type StorageProviderId } from '../../shared/storage-types'
import { StorageError } from './errors'

/**
 * OAuth for the three storage providers.
 *
 * The rules this file exists to enforce:
 *   - the callback is a real address the owner registers, never derived from a
 *     request Host header;
 *   - every authorisation carries a signed `state` bound to one user, so a code
 *     obtained by someone else cannot be attached to another account;
 *   - PKCE is used everywhere it is offered, and the verifier never leaves the
 *     server;
 *   - client secrets are read from the Worker environment only.
 */

export type StorageEnv = {
  APP_ORIGIN?: string
  GOOGLE_CLIENT_ID?: string
  GOOGLE_CLIENT_SECRET?: string
  DROPBOX_CLIENT_ID?: string
  DROPBOX_CLIENT_SECRET?: string
  ONEDRIVE_CLIENT_ID?: string
  ONEDRIVE_CLIENT_SECRET?: string
}

export interface ProviderCredentials {
  clientId: string
  clientSecret: string
}

export interface TokenBundle {
  accessToken: string
  refreshToken: string | null
  /** ISO timestamp, or null when the provider issues tokens without one. */
  expiresAt: string | null
  scope: string | null
  tokenType: string
}

export interface ConnectInput {
  userId: string
  provider: StorageProviderId
  verifier: string
  origin: string
}

const AUTHORIZE_URL: Record<StorageProviderId, string> = {
  'google-drive': 'https://accounts.google.com/o/oauth2/v2/auth',
  dropbox: 'https://www.dropbox.com/oauth2/authorize',
  onedrive: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
}

const TOKEN_URL: Record<StorageProviderId, string> = {
  'google-drive': 'https://oauth2.googleapis.com/token',
  dropbox: 'https://api.dropboxapi.com/oauth2/token',
  onedrive: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
}

/**
 * The narrowest scope each provider offers that still supports browsing and
 * managing existing files. Google has no narrower scope for "all files"; the
 * others are explicit lists rather than whole-account defaults.
 */
export const SCOPES: Record<StorageProviderId, string[]> = {
  'google-drive': ['https://www.googleapis.com/auth/drive'],
  dropbox: ['account_info.read', 'files.metadata.read', 'files.content.read', 'files.content.write'],
  onedrive: ['offline_access', 'Files.ReadWrite.All', 'User.Read'],
}

/** The exact path the owner registers as the redirect URI. */
export const REDIRECT_PATH = '/storage-callback'

export function providerCredentials(
  env: StorageEnv,
  provider: StorageProviderId,
): ProviderCredentials | null {
  const pair: Record<StorageProviderId, [string | undefined, string | undefined]> = {
    'google-drive': [env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET],
    dropbox: [env.DROPBOX_CLIENT_ID, env.DROPBOX_CLIENT_SECRET],
    onedrive: [env.ONEDRIVE_CLIENT_ID, env.ONEDRIVE_CLIENT_SECRET],
  }
  const [clientId, clientSecret] = pair[provider]
  const id = (clientId ?? '').trim()
  const secret = (clientSecret ?? '').trim()
  // A placeholder value from an example file is not a configuration.
  if (id.length < 8 || secret.length < 8) return null
  if (/^(your|example|changeme|placeholder|xxx)/i.test(id)) return null
  return { clientId: id, clientSecret: secret }
}

/**
 * `APP_ORIGIN` is required rather than derived from the request: the redirect
 * URI must match what is registered with each provider byte for byte, and a
 * Host header is attacker-controlled.
 */
export function redirectUri(env: StorageEnv): string | null {
  const raw = (env.APP_ORIGIN ?? '').trim().replace(/\/+$/, '')
  if (raw.length === 0) return null
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' && url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
      return null
    }
    return `${url.origin}${REDIRECT_PATH}`
  } catch {
    return null
  }
}

export function isSecureOrigin(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.hostname === '127.0.0.1' || url.hostname === 'localhost'
  } catch {
    return false
  }
}

// ---------------------------------------------------------------------------
// PKCE
// ---------------------------------------------------------------------------

function base64Url(bytes: Uint8Array<ArrayBuffer>): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function createVerifier(): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(48)))
}

export async function challengeFor(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return base64Url(new Uint8Array(digest))
}

// ---------------------------------------------------------------------------
// Signed state
// ---------------------------------------------------------------------------

export interface StatePayload {
  v: 1
  userId: string
  provider: StorageProviderId
  /** Random per attempt; the database row is keyed by its hash. */
  nonce: string
  exp: number
}

const encoder = new TextEncoder()

async function hmacKey(secret: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(`oauth-state:${secret}`))
  return crypto.subtle.importKey('raw', digest, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
}

export async function signState(payload: StatePayload, secret: string): Promise<string> {
  const body = base64Url(new Uint8Array(encoder.encode(JSON.stringify(payload))))
  const signature = await crypto.subtle.sign('HMAC', await hmacKey(secret), encoder.encode(body))
  return `${body}.${base64Url(new Uint8Array(signature))}`
}

export async function verifyState(
  state: string,
  secret: string,
): Promise<{ ok: true; payload: StatePayload } | { ok: false; reason: 'invalid_state' | 'state_expired' }> {
  const [body, signature] = state.split('.')
  if (!body || !signature) return { ok: false, reason: 'invalid_state' }

  let signatureBytes: Uint8Array<ArrayBuffer>
  let bodyBytes: Uint8Array<ArrayBuffer>
  try {
    signatureBytes = fromBase64Url(signature)
    bodyBytes = fromBase64Url(body)
  } catch {
    return { ok: false, reason: 'invalid_state' }
  }

  const valid = await crypto.subtle.verify(
    'HMAC',
    await hmacKey(secret),
    signatureBytes,
    encoder.encode(body),
  )
  if (!valid) return { ok: false, reason: 'invalid_state' }

  let payload: StatePayload
  try {
    payload = JSON.parse(new TextDecoder().decode(bodyBytes)) as StatePayload
  } catch {
    return { ok: false, reason: 'invalid_state' }
  }

  if (
    payload?.v !== 1 ||
    typeof payload.userId !== 'string' ||
    !isStorageProviderId(payload.provider) ||
    typeof payload.nonce !== 'string' ||
    typeof payload.exp !== 'number'
  ) {
    return { ok: false, reason: 'invalid_state' }
  }

  if (payload.exp * 1000 < Date.now()) return { ok: false, reason: 'state_expired' }
  return { ok: true, payload }
}

export function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const normalised = value.replace(/-/g, '+').replace(/_/g, '/')
  const padded = normalised + '='.repeat((4 - (normalised.length % 4)) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(new ArrayBuffer(binary.length))
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

/** SHA-256 of the state, which is what the database stores instead of the state. */
export async function stateHash(state: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(state))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

// ---------------------------------------------------------------------------
// Authorise / exchange / refresh / revoke
// ---------------------------------------------------------------------------

export interface AuthorizeOptions {
  origin: string
  state: string
  challenge: string
  credentials: ProviderCredentials
}

export function authorizeUrl(provider: StorageProviderId, options: AuthorizeOptions): string {
  const separateScope = provider === 'dropbox'
  const params = new URLSearchParams({
    client_id: options.credentials.clientId,
    response_type: 'code',
    redirect_uri: options.origin,
    state: options.state,
    code_challenge: options.challenge,
    code_challenge_method: 'S256',
  })

  if (separateScope) {
    params.set('scope', SCOPES[provider].join(' '))
    // Dropbox only returns a refresh token when asked for offline access.
    params.set('token_access_type', 'offline')
  } else {
    params.set('scope', SCOPES[provider].join(' '))
  }

  if (provider === 'google-drive') {
    params.set('access_type', 'offline')
    params.set('include_granted_scopes', 'true')
    // Without a forced consent Google omits the refresh token on reconnects.
    params.set('prompt', 'consent')
  }
  if (provider === 'onedrive') params.set('response_mode', 'query')

  return `${AUTHORIZE_URL[provider]}?${params}`
}

interface TokenResponse {
  access_token?: string
  refresh_token?: string
  expires_in?: number
  scope?: string
  token_type?: string
  error?: string
  error_description?: string
}

function tokenHeaders(provider: StorageProviderId, credentials: ProviderCredentials): Record<string, string> {
  if (provider === 'dropbox') {
    // Dropbox requires HTTP Basic with the app key and secret for token calls.
    return {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: `Basic ${btoa(`${credentials.clientId}:${credentials.clientSecret}`)}`,
    }
  }
  return { 'Content-Type': 'application/x-www-form-urlencoded' }
}

async function callToken(
  provider: StorageProviderId,
  credentials: ProviderCredentials,
  body: URLSearchParams,
): Promise<TokenResponse> {
  const response = await fetch(TOKEN_URL[provider], {
    method: 'POST',
    headers: tokenHeaders(provider, credentials),
    body,
  })

  const text = await response.text()
  let parsed: TokenResponse
  try {
    parsed = text.length > 0 ? (JSON.parse(text) as TokenResponse) : {}
  } catch {
    parsed = {}
  }

  if (!response.ok) {
    const code = parsed.error ?? `http_${response.status}`
    // `invalid_grant` means the refresh token is dead: reconnect, do not retry.
    if (code === 'invalid_grant' || code === 'expired_token' || response.status === 400) {
      throw new StorageError(
        'connection_expired',
        'The provider rejected the connection. Reconnect the account to continue.',
        401,
        { provider, detail: code },
      )
    }
    throw new StorageError('provider_error', 'The provider refused the sign-in exchange.', 502, {
      provider,
      detail: code,
    })
  }

  return parsed
}

export async function exchangeCode(
  provider: StorageProviderId,
  credentials: ProviderCredentials,
  input: { code: string; redirectUri: string; verifier: string },
): Promise<TokenBundle> {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: input.code,
    redirect_uri: input.redirectUri,
    code_verifier: input.verifier,
    client_id: credentials.clientId,
  })
  // Google and Microsoft take the secret in the body; Dropbox in Basic auth.
  if (provider !== 'dropbox') body.set('client_secret', credentials.clientSecret)

  const tokens = await callToken(provider, credentials, body)
  if (!tokens.access_token) {
    throw new StorageError('provider_error', 'The provider returned no access token.', 502, {
      provider,
    })
  }

  return {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token ?? null,
    expiresAt:
      typeof tokens.expires_in === 'number' && tokens.expires_in > 0
        ? new Date(Date.now() + tokens.expires_in * 1000).toISOString()
        : null,
    scope: tokens.scope ?? null,
    tokenType: tokens.token_type ?? 'Bearer',
  }
}

export async function refreshTokens(
  provider: StorageProviderId,
  credentials: ProviderCredentials,
  refreshToken: string,
): Promise<TokenBundle> {
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: credentials.clientId,
  })
  if (provider !== 'dropbox') body.set('client_secret', credentials.clientSecret)

  const tokens = await callToken(provider, credentials, body)
  if (!tokens.access_token) {
    throw new StorageError('connection_expired', 'The provider returned no access token.', 401, {
      provider,
    })
  }

  return {
    accessToken: tokens.access_token,
    // Microsoft rotates refresh tokens and returns a new one; keeping the old
    // value would work once and then fail, so the returned value wins.
    refreshToken: tokens.refresh_token ?? refreshToken,
    expiresAt:
      typeof tokens.expires_in === 'number' && tokens.expires_in > 0
        ? new Date(Date.now() + tokens.expires_in * 1000).toISOString()
        : null,
    scope: tokens.scope ?? null,
    tokenType: tokens.token_type ?? 'Bearer',
  }
}

/** Best effort: a revoked grant at the provider is what disconnecting means. */
export async function revokeTokens(
  provider: StorageProviderId,
  credentials: ProviderCredentials,
  tokens: TokenBundle,
): Promise<boolean> {
  try {
    if (provider === 'google-drive') {
      const target = tokens.refreshToken ?? tokens.accessToken
      const response = await fetch(
        `https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(target)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        },
      )
      return response.ok
    }

    if (provider === 'dropbox') {
      const response = await fetch('https://api.dropboxapi.com/2/auth/token/revoke', {
        method: 'POST',
        headers: { Authorization: `Bearer ${tokens.accessToken}` },
      })
      return response.ok
    }

    // Microsoft has no token revocation endpoint for delegated grants; the
    // encrypted copy is deleted and the user can remove consent in their
    // Microsoft account if they want the grant gone at the provider too.
    return false
  } catch {
    return false
  }
  void credentials
}
