/**
 * The unified storage API.
 *
 * Every route here takes the caller's own access token and reads the connection
 * row through PostgREST, so Row Level Security — not the URL — decides whose
 * account a file id belongs to. A client-supplied account id is never trusted
 * on its own: the row is looked up by `(id, user_id)`.
 */

import {
  MAX_TRANSFER_BYTES,
  MAX_UPLOAD_BYTES,
  isStorageProviderId,
  storageProviderLabel,
  STORAGE_PROVIDERS,
  type StorageProviderId,
  type TransferMode,
} from '../../shared/storage-types'
import { firstRow, isMissingSchemaError, rest } from '../services/supabase-rest'
import { discoverAccount } from '../storage/connect'
import { StorageError } from '../storage/errors'
import { readCapped } from '../storage/http'
import {
  authorizedProvider,
  cancelTransfer,
  connectionColumns,
  describeAccount,
  describeTransfer,
  disconnectConnection,
  encryptBundle,
  getConnection,
  listConnections,
  listTransfers,
  refreshAccountUsage,
  requireSecret,
  runTransfer,
  searchIndex,
  syncConnection,
  toUnifiedFile,
  type ConnectionRow,
  type StorageDbEnv,
} from '../storage/manager'
import {
  authorizeUrl,
  challengeFor,
  createVerifier,
  exchangeCode,
  providerCredentials,
  redirectUri,
  signState,
  stateHash,
  verifyState,
} from '../storage/oauth'
import { consumeRateLimit } from '../security/rate-limit'
import { invalidField, json, readJsonObject, rejectsOwnerField } from './http'

const MAX_NAME = 400
const MAX_SEARCH = 60
/** A separator cannot appear in a single path segment. */
const SEPARATOR = /[\\/]/

function hasControlCharacter(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

function limitFor(userId: string, bucket: string, limit: number, windowMs: number): void {
  if (!consumeRateLimit(`${userId}:${bucket}`, limit, windowMs)) {
    throw new StorageError('rate_limited', 'Too many storage requests. Wait a moment and try again.', 429, {
      retryAfterSeconds: Math.ceil(windowMs / 1000),
    })
  }
}

function readString(value: string | null, field: string, max: number): string {
  const trimmed = (value ?? '').trim()
  if (trimmed.length === 0 || trimmed.length > max) {
    throw new StorageError('invalid_request', `The ${field} is missing or too long.`, 400)
  }
  return trimmed
}

function checkFileName(value: string): string {
  const name = value.trim()
  if (name.length === 0 || name.length > MAX_NAME) {
    throw new StorageError('invalid_request', 'A file name must be 1–400 characters.', 400)
  }
  if (name === '.' || name === '..' || SEPARATOR.test(name) || hasControlCharacter(name)) {
    throw new StorageError(
      'invalid_request',
      'That file name contains a character the providers reject.',
      400,
    )
  }
  return name
}

function requireAccountId(url: URL): string {
  return readString(url.searchParams.get('accountId'), 'account id', 36)
}

// ---------------------------------------------------------------------------
// Providers and connections
// ---------------------------------------------------------------------------

export async function listStorageProviders(env: StorageDbEnv): Promise<Response> {
  return json({
    providers: STORAGE_PROVIDERS.map((provider) => ({
      ...provider,
      configured: providerCredentials(env, provider.id) !== null,
    })),
    // The exact address the owner registers with each provider.
    redirectUri: redirectUri(env),
    tokenStorageReady: (env.AI_KEY_ENCRYPTION_SECRET ?? '').trim().length >= 16,
  })
}

export async function connectStorageProvider(
  env: StorageDbEnv,
  token: string,
  userId: string,
  request: Request,
): Promise<Response> {
  limitFor(userId, 'connect', 10, 60_000)

  const body = await readJsonObject(request)
  if (body instanceof Response) return body
  if (rejectsOwnerField(body)) return json({ error: 'owner_id_not_accepted' }, 400)
  if (!isStorageProviderId(body.provider)) return invalidField('provider')

  const provider = body.provider
  const credentials = providerCredentials(env, provider)
  if (!credentials) {
    throw new StorageError(
      'provider_not_configured',
      `${storageProviderLabel(provider)} is not configured on this server yet.`,
      503,
      { provider },
    )
  }

  const origin = redirectUri(env)
  if (!origin) {
    throw new StorageError(
      'missing_origin',
      'APP_ORIGIN is not set, so the OAuth redirect has no address to return to.',
      503,
      { provider },
    )
  }

  const secret = requireSecret(env)
  const verifier = createVerifier()
  const challenge = await challengeFor(verifier)

  const state = await signState(
    { v: 1, userId, provider, nonce: crypto.randomUUID(), exp: Math.floor(Date.now() / 1000) + 600 },
    secret,
  )

  await rest(env, token, 'storage_oauth_states?select=id', {
    method: 'POST',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({
      user_id: userId,
      provider,
      state_hash: await stateHash(state),
      code_verifier: verifier,
      expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
    }),
  })

  return json({
    authorizeUrl: authorizeUrl(provider, { origin, state, challenge, credentials }),
    provider,
  })
}

export async function completeStorageConnection(
  env: StorageDbEnv,
  token: string,
  userId: string,
  request: Request,
): Promise<Response> {
  limitFor(userId, 'callback', 20, 60_000)

  const body = await readJsonObject(request)
  if (body instanceof Response) return body
  if (rejectsOwnerField(body)) return json({ error: 'owner_id_not_accepted' }, 400)

  if (typeof body.code !== 'string' || body.code.length === 0 || body.code.length > 4096) {
    return invalidField('code')
  }
  if (typeof body.state !== 'string' || body.state.length === 0 || body.state.length > 4096) {
    return invalidField('state')
  }

  const secret = requireSecret(env)
  const verified = await verifyState(body.state, secret)
  if (!verified.ok) {
    throw new StorageError(
      verified.reason,
      verified.reason === 'state_expired'
        ? 'That sign-in link expired. Start the connection again.'
        : 'That sign-in link is not valid for this account.',
      400,
    )
  }

  // The provider is carried inside the signed state, so the callback does not
  // depend on the browser remembering which button was pressed.
  const requested = isStorageProviderId(body.provider) ? body.provider : null
  const provider = requested ?? verified.payload.provider
  if (requested && requested !== verified.payload.provider) {
    throw new StorageError('invalid_state', 'That sign-in link is for a different provider.', 400, {
      provider: requested,
    })
  }

  // The state names the user it was issued to, so a link obtained by somebody
  // else cannot be attached to this session.
  if (verified.payload.userId !== userId) {
    throw new StorageError(
      'invalid_state',
      'That sign-in link belongs to a different OmniVault account.',
      403,
      { provider },
    )
  }
  const hash = await stateHash(body.state)
  const pendingRows = await rest(
    env,
    token,
    `storage_oauth_states?user_id=eq.${encodeURIComponent(
      userId,
    )}&state_hash=eq.${encodeURIComponent(hash)}&select=id,code_verifier,expires_at&limit=1`,
  )
  const pending = firstRow<{ id: string; code_verifier: string; expires_at: string }>(pendingRows)
  if (!pending) {
    throw new StorageError('invalid_state', 'That sign-in attempt was already used or has expired.', 400, {
      provider,
    })
  }

  // Single use, whether or not the exchange below succeeds.
  await rest(env, token, `storage_oauth_states?id=eq.${encodeURIComponent(pending.id)}`, {
    method: 'DELETE',
    headers: { Prefer: 'return=minimal' },
  })

  if (Date.parse(pending.expires_at) < Date.now()) {
    throw new StorageError('state_expired', 'That sign-in attempt expired. Start again.', 400, {
      provider,
    })
  }

  const credentials = providerCredentials(env, provider)
  const origin = redirectUri(env)
  if (!credentials || !origin) {
    throw new StorageError(
      'provider_not_configured',
      `${storageProviderLabel(provider)} is not configured on this server yet.`,
      503,
      { provider },
    )
  }

  const bundle = await exchangeCode(provider, credentials, {
    code: body.code,
    redirectUri: origin,
    verifier: pending.code_verifier,
  })

  const account = await discoverAccount(provider, bundle.accessToken)
  const row = await persistConnection(env, token, userId, {
    provider,
    accountId: account.accountId,
    accountEmail: account.accountEmail,
    accountName: account.accountName,
    tokenCiphertext: await encryptBundle(bundle, secret),
    usedBytes: account.usedBytes,
    totalBytes: account.totalBytes,
  })

  if (row) {
    // A reconnect starts a fresh metadata walk, so a stale cursor is dropped.
    await rest(
      env,
      token,
      `storage_connections?id=eq.${encodeURIComponent(row.id)}&user_id=eq.${encodeURIComponent(userId)}`,
      {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({ sync_cursor: null, status: 'connected', last_error: null }),
      },
    )
  }

  return json({ account: row ? describeAccount(row) : null }, 201)
}

async function persistConnection(
  env: StorageDbEnv,
  token: string,
  userId: string,
  input: {
    provider: StorageProviderId
    accountId: string
    accountEmail: string | null
    accountName: string | null
    tokenCiphertext: string
    usedBytes: number | null
    totalBytes: number | null
  },
): Promise<ConnectionRow | null> {
  const rows = await rest(
    env,
    token,
    `storage_connections?on_conflict=user_id,provider,account_id&select=${connectionColumns()}`,
    {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
      body: JSON.stringify({
        user_id: userId,
        provider: input.provider,
        account_id: input.accountId,
        account_email: input.accountEmail,
        account_name: input.accountName,
        token_ciphertext: input.tokenCiphertext,
        used_bytes: input.usedBytes,
        total_bytes: input.totalBytes,
        status: 'connected',
        last_error: null,
      }),
    },
  )
  return firstRow<ConnectionRow>(Array.isArray(rows) ? rows : [])
}

export async function listStorageAccounts(
  env: StorageDbEnv,
  token: string,
  userId: string,
): Promise<Response> {
  try {
    const rows = await listConnections(env, token, userId)
    return json({ accounts: rows.map(describeAccount), schemaReady: true })
  } catch (cause) {
    // A missing table is a migration that has not been run, not a broken
    // account; the page says so instead of showing an empty list as fact.
    if (isMissingSchemaError(cause)) return json({ accounts: [], schemaReady: false })
    throw cause
  }
}

export async function disconnectStorageAccount(
  env: StorageDbEnv,
  token: string,
  userId: string,
  connectionId: string,
): Promise<Response> {
  limitFor(userId, 'disconnect', 10, 60_000)
  const connection = await getConnection(env, token, userId, connectionId)
  const result = await disconnectConnection(env, token, userId, connection)
  return json({ disconnected: true, revokedAtProvider: result.revoked })
}

export async function storageAccountUsage(
  env: StorageDbEnv,
  token: string,
  userId: string,
  connectionId: string,
): Promise<Response> {
  limitFor(userId, 'usage', 30, 60_000)
  const connection = await getConnection(env, token, userId, connectionId)
  const usage = await refreshAccountUsage(env, token, userId, connection)
  const available =
    usage.usedBytes !== null && usage.totalBytes !== null
      ? Math.max(0, usage.totalBytes - usage.usedBytes)
      : null

  return json({
    accountId: connection.id,
    provider: connection.provider,
    usedBytes: usage.usedBytes,
    totalBytes: usage.totalBytes,
    availableBytes: available,
    exact: usage.totalBytes !== null,
  })
}

export async function syncStorageAccount(
  env: StorageDbEnv,
  token: string,
  userId: string,
  connectionId: string,
): Promise<Response> {
  limitFor(userId, 'sync', 12, 60_000)
  const connection = await getConnection(env, token, userId, connectionId)
  return json(await syncConnection(env, token, userId, connection))
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

export async function browseStorageFiles(
  env: StorageDbEnv,
  token: string,
  userId: string,
  url: URL,
): Promise<Response> {
  limitFor(userId, 'browse', 120, 60_000)

  const connection = await getConnection(env, token, userId, requireAccountId(url))
  const { provider, ctx } = await authorizedProvider(env, token, userId, connection)

  const pageToken = url.searchParams.get('pageToken')
  const requestedSize = Number(url.searchParams.get('pageSize') ?? '100')
  const rawSearch = (url.searchParams.get('search') ?? '').trim()

  const page = await provider.listFiles(ctx, {
    folderId: url.searchParams.get('folderId') || null,
    search: rawSearch.length > 0 ? rawSearch.slice(0, MAX_SEARCH) : null,
    pageToken: pageToken && pageToken.length <= 4096 ? pageToken : null,
    pageSize: Number.isFinite(requestedSize) ? Math.min(Math.max(requestedSize, 1), 200) : 100,
  })

  return json({
    files: page.files.map((file) => toUnifiedFile(connection, file)),
    nextPageToken: page.nextPageToken,
    accountId: connection.id,
  })
}

export async function uploadStorageFile(
  env: StorageDbEnv,
  token: string,
  userId: string,
  url: URL,
  request: Request,
): Promise<Response> {
  limitFor(userId, 'upload', 30, 60_000)

  const name = checkFileName(url.searchParams.get('name') ?? '')
  const parentId = url.searchParams.get('parentId') || null

  const declared = Number(request.headers.get('Content-Length') ?? '')
  if (Number.isFinite(declared) && declared > MAX_UPLOAD_BYTES) {
    throw new StorageError(
      'file_too_large',
      `Uploads through the API are limited to ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB.`,
      413,
    )
  }

  const connection = await getConnection(env, token, userId, requireAccountId(url))
  const { provider, ctx } = await authorizedProvider(env, token, userId, connection)

  // The body is capped while it is read, so a missing Content-Length cannot
  // turn into unbounded memory use.
  const bytes = await readCapped(new Response(request.body), MAX_UPLOAD_BYTES)
  if (bytes.byteLength === 0) {
    throw new StorageError('invalid_request', 'The upload had no content.', 400)
  }

  const file = await provider.uploadFile(ctx, {
    name,
    parentId,
    mimeType: request.headers.get('Content-Type') || 'application/octet-stream',
    bytes,
  })

  return json({ file: toUnifiedFile(connection, file) }, 201)
}

export async function downloadStorageFile(
  env: StorageDbEnv,
  token: string,
  userId: string,
  url: URL,
): Promise<Response> {
  limitFor(userId, 'download', 60, 60_000)

  const fileId = readString(url.searchParams.get('fileId'), 'file id', 2048)
  const connection = await getConnection(env, token, userId, requireAccountId(url))
  const { provider, ctx } = await authorizedProvider(env, token, userId, connection)
  const result = await provider.downloadFile(ctx, fileId)

  const asciiName = result.name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')
  return new Response(result.bytes, {
    status: 200,
    headers: {
      'Content-Type': result.mimeType ?? 'application/octet-stream',
      'Content-Length': String(result.bytes.byteLength),
      'Content-Disposition': `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(
        result.name,
      )}`,
      'Cache-Control': 'no-store',
    },
  })
}

export async function deleteStorageFile(
  env: StorageDbEnv,
  token: string,
  userId: string,
  url: URL,
): Promise<Response> {
  limitFor(userId, 'delete', 60, 60_000)

  const fileId = readString(url.searchParams.get('fileId'), 'file id', 2048)
  const connection = await getConnection(env, token, userId, requireAccountId(url))
  const { provider, ctx } = await authorizedProvider(env, token, userId, connection)

  await provider.deleteFile(ctx, fileId)
  return json({ deleted: true })
}

export async function updateStorageFile(
  env: StorageDbEnv,
  token: string,
  userId: string,
  url: URL,
  request: Request,
): Promise<Response> {
  limitFor(userId, 'mutate', 60, 60_000)

  const fileId = readString(url.searchParams.get('fileId'), 'file id', 2048)

  const body = await readJsonObject(request)
  if (body instanceof Response) return body
  if (rejectsOwnerField(body)) return json({ error: 'owner_id_not_accepted' }, 400)

  const allowed = ['name', 'parentId']
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) return json({ error: 'unknown_field', field: key, allowed }, 400)
  }
  if (!('name' in body) && !('parentId' in body)) {
    throw new StorageError('invalid_request', 'Nothing to change: send a name or a parentId.', 400)
  }

  const connection = await getConnection(env, token, userId, requireAccountId(url))
  const { provider, ctx } = await authorizedProvider(env, token, userId, connection)

  let file = await provider.getFileMetadata(ctx, fileId)
  if ('name' in body) {
    if (typeof body.name !== 'string') return invalidField('name')
    file = await provider.renameFile(ctx, fileId, checkFileName(body.name))
  }
  if ('parentId' in body) {
    if (body.parentId !== null && typeof body.parentId !== 'string') return invalidField('parentId')
    file = await provider.moveFile(ctx, fileId, (body.parentId as string | null) ?? null)
  }

  return json({ file: toUnifiedFile(connection, file) })
}

export async function copyStorageFile(
  env: StorageDbEnv,
  token: string,
  userId: string,
  request: Request,
): Promise<Response> {
  limitFor(userId, 'mutate', 60, 60_000)

  const body = await readJsonObject(request)
  if (body instanceof Response) return body
  if (rejectsOwnerField(body)) return json({ error: 'owner_id_not_accepted' }, 400)

  const accountId = typeof body.accountId === 'string' ? body.accountId : ''
  const fileId = typeof body.fileId === 'string' ? body.fileId : ''
  if (accountId.length === 0) return invalidField('accountId')
  if (fileId.length === 0) return invalidField('fileId')
  const parentId = body.parentId === null || body.parentId === undefined ? null : body.parentId
  if (parentId !== null && typeof parentId !== 'string') return invalidField('parentId')

  const connection = await getConnection(env, token, userId, accountId)
  const { provider, ctx } = await authorizedProvider(env, token, userId, connection)
  const file = await provider.copyFile(ctx, fileId, parentId)

  return json({ file: toUnifiedFile(connection, file) }, 201)
}

export async function createStorageFolder(
  env: StorageDbEnv,
  token: string,
  userId: string,
  request: Request,
): Promise<Response> {
  limitFor(userId, 'mutate', 60, 60_000)

  const body = await readJsonObject(request)
  if (body instanceof Response) return body
  if (rejectsOwnerField(body)) return json({ error: 'owner_id_not_accepted' }, 400)

  const accountId = typeof body.accountId === 'string' ? body.accountId : ''
  if (accountId.length === 0) return invalidField('accountId')
  if (typeof body.name !== 'string') return invalidField('name')
  const parentId = body.parentId === null || body.parentId === undefined ? null : body.parentId
  if (parentId !== null && typeof parentId !== 'string') return invalidField('parentId')

  const connection = await getConnection(env, token, userId, accountId)
  const { provider, ctx } = await authorizedProvider(env, token, userId, connection)
  const file = await provider.createFolder(ctx, checkFileName(body.name), parentId)

  return json({ file: toUnifiedFile(connection, file) }, 201)
}

export async function searchStorage(
  env: StorageDbEnv,
  token: string,
  userId: string,
  url: URL,
): Promise<Response> {
  limitFor(userId, 'search', 60, 60_000)

  const term = (url.searchParams.get('search') ?? '').trim()
  const requested = Number(url.searchParams.get('limit') ?? '50')

  try {
    const result = await searchIndex(env, token, userId, {
      search: term.length > 0 ? term : null,
      limit: Number.isFinite(requested) ? requested : 50,
    })
    return json({
      entries: result.rows.map((row) => ({
        accountId: row.connection_id,
        provider: row.provider,
        id: row.provider_file_id,
        name: row.name,
        mimeType: row.mime_type,
        sizeBytes: row.size_bytes,
        isFolder: row.is_folder,
        modifiedAt: row.modified_at,
        parentId: row.parent_id,
      })),
      indexed: result.indexed,
    })
  } catch (cause) {
    if (isMissingSchemaError(cause)) return json({ entries: [], indexed: false })
    throw cause
  }
}

// ---------------------------------------------------------------------------
// Transfers
// ---------------------------------------------------------------------------

export async function listStorageTransfers(
  env: StorageDbEnv,
  token: string,
  userId: string,
): Promise<Response> {
  try {
    const rows = await listTransfers(env, token, userId)
    return json({
      transfers: rows.map(describeTransfer),
      executor: 'request-driven',
      maxTransferBytes: MAX_TRANSFER_BYTES,
    })
  } catch (cause) {
    if (isMissingSchemaError(cause)) {
      return json({ transfers: [], executor: 'request-driven', maxTransferBytes: MAX_TRANSFER_BYTES })
    }
    throw cause
  }
}

export async function createStorageTransfer(
  env: StorageDbEnv,
  token: string,
  userId: string,
  request: Request,
): Promise<Response> {
  limitFor(userId, 'transfer', 12, 60_000)

  const body = await readJsonObject(request)
  if (body instanceof Response) return body
  if (rejectsOwnerField(body)) return json({ error: 'owner_id_not_accepted' }, 400)

  const sourceAccountId = typeof body.sourceAccountId === 'string' ? body.sourceAccountId : ''
  const destinationAccountId = typeof body.destinationAccountId === 'string' ? body.destinationAccountId : ''
  const sourceFileId = typeof body.sourceFileId === 'string' ? body.sourceFileId : ''
  if (sourceAccountId.length === 0) return invalidField('sourceAccountId')
  if (destinationAccountId.length === 0) return invalidField('destinationAccountId')
  if (sourceFileId.length === 0 || sourceFileId.length > 2048) return invalidField('sourceFileId')

  const mode: TransferMode = body.mode === 'move' ? 'move' : 'copy'
  const destinationFolderId =
    body.destinationFolderId === null || body.destinationFolderId === undefined
      ? null
      : body.destinationFolderId
  if (destinationFolderId !== null && typeof destinationFolderId !== 'string') {
    return invalidField('destinationFolderId')
  }

  // Both connections are resolved by `(id, user_id)`, so a transfer can only
  // ever cross two accounts the caller actually owns.
  const sourceConnection = await getConnection(env, token, userId, sourceAccountId)
  const destinationConnection = await getConnection(env, token, userId, destinationAccountId)

  const transfer = await runTransfer(env, token, userId, {
    sourceConnection,
    destinationConnection,
    sourceFileId,
    destinationFolderId,
    mode,
  })

  return json({ transfer }, 201)
}

export async function cancelStorageTransfer(
  env: StorageDbEnv,
  token: string,
  userId: string,
  transferId: string,
): Promise<Response> {
  limitFor(userId, 'transfer', 30, 60_000)
  return json({ transfer: await cancelTransfer(env, token, userId, transferId) })
}
