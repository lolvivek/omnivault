import {
  MAX_TRANSFER_BYTES,
  type StorageAccount,
  type StorageConnectionStatus,
  type StorageProviderId,
  type StorageSyncResult,
  type StorageTransfer,
  type TransferMode,
  type UnifiedFile,
} from '../../shared/storage-types'
import { decryptApiKey, encryptApiKey } from '../key-vault'
import { firstRow, rest, type SupabaseEnv } from '../services/supabase-rest'
import { StorageError } from './errors'
import { readCapped } from './http'
import { providerCredentials, refreshTokens, revokeTokens, type StorageEnv, type TokenBundle } from './oauth'
import { googleDriveProvider } from './providers/google-drive'
import { dropboxProvider } from './providers/dropbox'
import { oneDriveProvider } from './providers/onedrive'
import type { ProviderContext, RemoteFile, StorageProvider } from './types'

export interface StorageDbEnv extends SupabaseEnv, StorageEnv {
  AI_KEY_ENCRYPTION_SECRET?: string
}

const PROVIDERS: Record<StorageProviderId, StorageProvider> = {
  'google-drive': googleDriveProvider,
  dropbox: dropboxProvider,
  onedrive: oneDriveProvider,
}

export function providerFor(id: StorageProviderId): StorageProvider {
  return PROVIDERS[id]
}

export interface ConnectionRow {
  id: string
  user_id: string
  provider: StorageProviderId
  account_id: string
  account_email: string | null
  account_name: string | null
  token_ciphertext: string
  status: StorageConnectionStatus
  last_error: string | null
  last_synced_at: string | null
  sync_cursor: string | null
  used_bytes: number | null
  total_bytes: number | null
  created_at: string
}

const CONNECTION_COLUMNS =
  'id,user_id,provider,account_id,account_email,account_name,token_ciphertext,status,last_error,' +
  'last_synced_at,sync_cursor,used_bytes,total_bytes,created_at'

export function connectionColumns(): string {
  return CONNECTION_COLUMNS
}

export function requireSecret(env: StorageDbEnv): string {
  const secret = (env.AI_KEY_ENCRYPTION_SECRET ?? '').trim()
  if (secret.length < 16) {
    throw new StorageError(
      'provider_not_configured',
      'AI_KEY_ENCRYPTION_SECRET is not set, so connection tokens cannot be stored safely.',
      503,
    )
  }
  return secret
}

export async function encryptBundle(bundle: TokenBundle, secret: string): Promise<string> {
  return await encryptApiKey(JSON.stringify(bundle), secret)
}

export async function decryptBundle(ciphertext: string, secret: string): Promise<TokenBundle> {
  const plain = await decryptApiKey(ciphertext, secret)
  if (!plain) {
    throw new StorageError(
      'connection_expired',
      'The saved connection could not be read. Reconnect the account.',
      401,
    )
  }
  try {
    const parsed = JSON.parse(plain) as TokenBundle
    if (typeof parsed.accessToken !== 'string') throw new Error('missing token')
    return parsed
  } catch {
    throw new StorageError(
      'connection_expired',
      'The saved connection could not be read. Reconnect the account.',
      401,
    )
  }
}

export async function getConnection(
  env: StorageDbEnv,
  token: string,
  userId: string,
  connectionId: string,
): Promise<ConnectionRow> {
  const rows = await rest(
    env,
    token,
    `storage_connections?id=eq.${encodeURIComponent(connectionId)}&user_id=eq.${encodeURIComponent(
      userId,
    )}&select=${CONNECTION_COLUMNS}&limit=1`,
  )
  const row = firstRow<ConnectionRow>(rows)
  if (!row) {
    throw new StorageError('not_connected', 'That storage account is not connected.', 404)
  }
  return row
}

export async function listConnections(
  env: StorageDbEnv,
  token: string,
  userId: string,
): Promise<ConnectionRow[]> {
  const rows = await rest(
    env,
    token,
    `storage_connections?user_id=eq.${encodeURIComponent(
      userId,
    )}&select=${CONNECTION_COLUMNS}&order=created_at.asc&limit=50`,
  )
  return Array.isArray(rows) ? (rows as ConnectionRow[]) : []
}

export function describeAccount(row: ConnectionRow): StorageAccount {
  return {
    id: row.id,
    provider: row.provider,
    accountEmail: row.account_email,
    accountName: row.account_name,
    status: row.status,
    lastSyncedAt: row.last_synced_at,
    connectedAt: row.created_at,
    usedBytes: row.used_bytes,
    totalBytes: row.total_bytes,
    lastError: row.last_error,
  }
}

function expiresSoon(bundle: TokenBundle): boolean {
  if (!bundle.expiresAt) return false
  const expiry = Date.parse(bundle.expiresAt)
  if (!Number.isFinite(expiry)) return false
  // Two minutes of slack: a token that expires mid-request is worse than a
  // refresh that turns out to be unnecessary.
  return expiry - Date.now() < 120_000
}

async function patchConnection(
  env: StorageDbEnv,
  token: string,
  userId: string,
  connectionId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  await rest(
    env,
    token,
    `storage_connections?id=eq.${encodeURIComponent(connectionId)}&user_id=eq.${encodeURIComponent(userId)}`,
    {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify(patch),
    },
  )
}

/**
 * Returns a provider handle with a usable access token: refreshing and
 * persisting a rotated token first when it is close to expiry.
 */
export async function authorizedProvider(
  env: StorageDbEnv,
  token: string,
  userId: string,
  connection: ConnectionRow,
): Promise<{ provider: StorageProvider; ctx: ProviderContext; bundle: TokenBundle }> {
  const secret = requireSecret(env)
  const provider = providerFor(connection.provider)
  let bundle = await decryptBundle(connection.token_ciphertext, secret)

  if (expiresSoon(bundle) && bundle.refreshToken) {
    const credentials = providerCredentials(env, connection.provider)
    if (!credentials) {
      throw new StorageError(
        'provider_not_configured',
        `${connection.provider} is not configured on this server.`,
        503,
        { provider: connection.provider },
      )
    }
    try {
      bundle = await refreshTokens(connection.provider, credentials, bundle.refreshToken)
      await patchConnection(env, token, userId, connection.id, {
        token_ciphertext: await encryptBundle(bundle, secret),
        status: 'connected',
        last_error: null,
      })
    } catch (cause) {
      await patchConnection(env, token, userId, connection.id, {
        status: 'expired',
        last_error: cause instanceof Error ? cause.message.slice(0, 300) : 'refresh_failed',
      })
      throw cause
    }
  }

  return { provider, ctx: { accessToken: bundle.accessToken }, bundle }
}

/** Refreshes the account's quota figures and returns them. */
export async function refreshAccountUsage(
  env: StorageDbEnv,
  token: string,
  userId: string,
  connection: ConnectionRow,
): Promise<{ usedBytes: number | null; totalBytes: number | null }> {
  const { provider, ctx } = await authorizedProvider(env, token, userId, connection)
  const usage = await provider.getUsage(ctx)
  await patchConnection(env, token, userId, connection.id, {
    used_bytes: usage.usedBytes,
    total_bytes: usage.totalBytes,
  })
  return usage
}

export async function disconnectConnection(
  env: StorageDbEnv,
  token: string,
  userId: string,
  connection: ConnectionRow,
): Promise<{ revoked: boolean }> {
  const secret = requireSecret(env)
  const credentials = providerCredentials(env, connection.provider)

  let revoked = false
  if (credentials) {
    try {
      const bundle = await decryptBundle(connection.token_ciphertext, secret)
      revoked = await revokeTokens(connection.provider, credentials, bundle)
    } catch {
      // A connection whose token cannot be read still has to be removable.
      revoked = false
    }
  }

  await rest(
    env,
    token,
    `storage_connections?id=eq.${encodeURIComponent(connection.id)}&user_id=eq.${encodeURIComponent(userId)}`,
    { method: 'DELETE', headers: { Prefer: 'return=minimal' } },
  )

  return { revoked }
}

export function toUnifiedFile(connection: ConnectionRow, file: RemoteFile): UnifiedFile {
  return {
    accountId: connection.id,
    provider: connection.provider,
    id: file.id,
    name: file.name,
    mimeType: file.mimeType,
    sizeBytes: file.sizeBytes,
    isFolder: file.isFolder,
    modifiedAt: file.modifiedAt,
    parentId: file.parentId,
    webUrl: file.webUrl,
  }
}

// ---------------------------------------------------------------------------
// Transfers
// ---------------------------------------------------------------------------

const TRANSFER_COLUMNS =
  'id,source_account_id,destination_account_id,source_file_id,file_name,size_bytes,mode,status,' +
  'progress,destination_file_id,error,created_at,updated_at'

export interface TransferRow {
  id: string
  source_account_id: string
  destination_account_id: string
  source_file_id: string
  file_name: string
  size_bytes: number | null
  mode: TransferMode
  status: StorageTransfer['status']
  progress: number
  destination_file_id: string | null
  error: string | null
  created_at: string
  updated_at: string
}

export function describeTransfer(row: TransferRow): StorageTransfer {
  return {
    id: row.id,
    sourceAccountId: row.source_account_id,
    destinationAccountId: row.destination_account_id,
    sourceFileId: row.source_file_id,
    fileName: row.file_name,
    sizeBytes: row.size_bytes,
    mode: row.mode,
    status: row.status,
    progress: row.progress,
    destinationFileId: row.destination_file_id,
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export async function listTransfers(
  env: StorageDbEnv,
  token: string,
  userId: string,
): Promise<TransferRow[]> {
  const rows = await rest(
    env,
    token,
    `storage_transfers?user_id=eq.${encodeURIComponent(
      userId,
    )}&select=${TRANSFER_COLUMNS}&order=created_at.desc&limit=50`,
  )
  return Array.isArray(rows) ? (rows as TransferRow[]) : []
}

async function patchTransfer(
  env: StorageDbEnv,
  token: string,
  userId: string,
  transferId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  await rest(
    env,
    token,
    `storage_transfers?id=eq.${encodeURIComponent(transferId)}&user_id=eq.${encodeURIComponent(userId)}`,
    {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify(patch),
    },
  )
}

/** A cancelled transfer must stop before it removes anything. */
async function isCancelled(
  env: StorageDbEnv,
  token: string,
  userId: string,
  transferId: string,
): Promise<boolean> {
  const rows = await rest(
    env,
    token,
    `storage_transfers?id=eq.${encodeURIComponent(transferId)}&user_id=eq.${encodeURIComponent(
      userId,
    )}&select=status&limit=1`,
  )
  return firstRow<{ status: string }>(rows)?.status === 'cancelled'
}

export interface TransferInput {
  sourceConnection: ConnectionRow
  destinationConnection: ConnectionRow
  sourceFileId: string
  destinationFolderId: string | null
  mode: TransferMode
}

/**
 * Copies (or moves) one file between two connected accounts.
 *
 * The invariant that matters: a `move` deletes its source only after the
 * destination copy has been read back and matched on name and size. If
 * verification fails, the original is untouched and the transfer is failed.
 */
export async function runTransfer(
  env: StorageDbEnv,
  token: string,
  userId: string,
  input: TransferInput,
): Promise<StorageTransfer> {
  const created = await rest(env, token, 'storage_transfers?select=' + TRANSFER_COLUMNS, {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({
      user_id: userId,
      source_account_id: input.sourceConnection.id,
      destination_account_id: input.destinationConnection.id,
      source_file_id: input.sourceFileId,
      file_name: 'pending',
      size_bytes: null,
      mode: input.mode,
      status: 'running',
      progress: 5,
    }),
  })

  const row = firstRow<TransferRow>(Array.isArray(created) ? created : [])
  if (!row) {
    throw new StorageError('provider_error', 'The transfer could not be recorded.', 500)
  }

  const source = await authorizedProvider(env, token, userId, input.sourceConnection)
  const destination = await authorizedProvider(env, token, userId, input.destinationConnection)

  try {
    const meta = await source.provider.getFileMetadata(source.ctx, input.sourceFileId)
    if (meta.isFolder) {
      throw new StorageError(
        'unsupported_operation',
        'Folders are copied one level per request; transferring a folder is not supported yet.',
        400,
      )
    }
    if (meta.sizeBytes !== null && meta.sizeBytes > MAX_TRANSFER_BYTES) {
      throw new StorageError(
        'file_too_large',
        `Files over ${Math.round(MAX_TRANSFER_BYTES / (1024 * 1024))} MB cannot move through the API. Use the provider's own client for this file.`,
        413,
      )
    }

    await patchTransfer(env, token, userId, row.id, {
      file_name: meta.name,
      size_bytes: meta.sizeBytes,
      progress: 15,
    })

    // Only refuse on a capacity figure the provider actually reported.
    const usage = await destination.provider.getUsage(destination.ctx)
    if (
      usage.totalBytes !== null &&
      usage.usedBytes !== null &&
      meta.sizeBytes !== null &&
      usage.usedBytes + meta.sizeBytes > usage.totalBytes
    ) {
      throw new StorageError(
        'quota_exceeded',
        'The destination account does not have room for this file.',
        409,
      )
    }

    if (await isCancelled(env, token, userId, row.id)) {
      return (await listOneTransfer(env, token, userId, row.id)) ?? describeTransfer(row)
    }

    await patchTransfer(env, token, userId, row.id, { progress: 30 })
    const download = await source.provider.downloadFile(source.ctx, input.sourceFileId)

    await patchTransfer(env, token, userId, row.id, { progress: 55 })
    const uploaded = await destination.provider.uploadFile(destination.ctx, {
      name: meta.name,
      parentId: input.destinationFolderId,
      mimeType: download.mimeType ?? meta.mimeType ?? 'application/octet-stream',
      bytes: download.bytes,
    })

    await patchTransfer(env, token, userId, row.id, {
      progress: 80,
      status: 'verifying',
      destination_file_id: uploaded.id,
    })

    // Read the copy back from the provider: this is the verification step.
    const verified = await destination.provider.getFileMetadata(destination.ctx, uploaded.id)
    const expectedSize = meta.sizeBytes ?? download.bytes.byteLength
    if (verified.name !== uploaded.name) {
      throw new StorageError(
        'provider_error',
        'The destination renamed the copy, so the transfer could not be verified.',
        502,
        { provider: input.destinationConnection.provider },
      )
    }
    if (verified.sizeBytes !== null && verified.sizeBytes !== expectedSize) {
      throw new StorageError(
        'provider_error',
        `The destination copy is ${verified.sizeBytes} bytes but the source was ${expectedSize}. The original was kept.`,
        502,
        { provider: input.destinationConnection.provider },
      )
    }

    if (await isCancelled(env, token, userId, row.id)) {
      return (await listOneTransfer(env, token, userId, row.id)) ?? describeTransfer(row)
    }

    if (input.mode === 'move') {
      await source.provider.deleteFile(source.ctx, input.sourceFileId)
    }

    await patchTransfer(env, token, userId, row.id, {
      status: 'completed',
      progress: 100,
      error: null,
    })

    const finished = await listOneTransfer(env, token, userId, row.id)
    return finished ?? describeTransfer({ ...row, status: 'completed', progress: 100 })
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : 'The transfer failed.'
    await patchTransfer(env, token, userId, row.id, {
      status: 'failed',
      error: message.slice(0, 500),
    }).catch(() => undefined)
    throw cause
  }
}

async function listOneTransfer(
  env: StorageDbEnv,
  token: string,
  userId: string,
  transferId: string,
): Promise<StorageTransfer | null> {
  const rows = await rest(
    env,
    token,
    `storage_transfers?id=eq.${encodeURIComponent(transferId)}&user_id=eq.${encodeURIComponent(
      userId,
    )}&select=${TRANSFER_COLUMNS}&limit=1`,
  )
  const row = firstRow<TransferRow>(rows)
  return row ? describeTransfer(row) : null
}

export async function cancelTransfer(
  env: StorageDbEnv,
  token: string,
  userId: string,
  transferId: string,
): Promise<StorageTransfer> {
  const rows = await rest(
    env,
    token,
    `storage_transfers?id=eq.${encodeURIComponent(transferId)}&user_id=eq.${encodeURIComponent(
      userId,
    )}&select=${TRANSFER_COLUMNS}&limit=1`,
  )
  const row = firstRow<TransferRow>(rows)
  if (!row) throw new StorageError('invalid_request', 'No such transfer.', 404)

  if (row.status === 'completed' || row.status === 'failed') {
    throw new StorageError(
      'invalid_request',
      `This transfer already ${row.status}. A finished transfer cannot be cancelled.`,
      409,
    )
  }
  if (row.status === 'cancelled') return describeTransfer(row)

  await patchTransfer(env, token, userId, transferId, {
    status: 'cancelled',
    error: 'Cancelled by the owner.',
  })
  return describeTransfer({ ...row, status: 'cancelled', error: 'Cancelled by the owner.' })
}

// ---------------------------------------------------------------------------
// Metadata sync and index
// ---------------------------------------------------------------------------

interface UpsertRow {
  user_id: string
  connection_id: string
  provider: StorageProviderId
  provider_file_id: string
  name: string
  mime_type: string | null
  size_bytes: number | null
  is_folder: boolean
  parent_id: string | null
  modified_at: string | null
  indexed_at: string
}

/** Escapes a value for a PostgREST `in.(...)` list. */
function quoteList(values: string[]): string {
  return values.map((value) => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join(',')
}

export async function syncConnection(
  env: StorageDbEnv,
  token: string,
  userId: string,
  connection: ConnectionRow,
): Promise<StorageSyncResult> {
  const { provider, ctx } = await authorizedProvider(env, token, userId, connection)
  const cursor = connection.sync_cursor
  const changes = await provider.listChanges(ctx, cursor)
  const now = new Date().toISOString()

  const upserts: UpsertRow[] = changes.upserts
    .filter((file) => file.id.length > 0 && !file.isFolder)
    .slice(0, 500)
    .map((file) => ({
      user_id: userId,
      connection_id: connection.id,
      provider: connection.provider,
      provider_file_id: file.id,
      name: file.name.slice(0, 400),
      mime_type: file.mimeType,
      size_bytes: file.sizeBytes,
      is_folder: file.isFolder,
      parent_id: file.parentId,
      modified_at: file.modifiedAt,
      indexed_at: now,
    }))

  if (upserts.length > 0) {
    await rest(env, token, 'storage_file_index?on_conflict=connection_id,provider_file_id&select=id', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(upserts),
    })
  }

  const deleted = changes.deletedIds.slice(0, 500)
  if (deleted.length > 0) {
    await rest(
      env,
      token,
      `storage_file_index?connection_id=eq.${encodeURIComponent(
        connection.id,
      )}&provider_file_id=in.(${encodeURIComponent(quoteList(deleted))})`,
      { method: 'DELETE', headers: { Prefer: 'return=minimal' } },
    )
  }

  await patchConnection(env, token, userId, connection.id, {
    sync_cursor: changes.cursor,
    last_synced_at: now,
    status: 'connected',
    last_error: null,
  })

  return {
    accountId: connection.id,
    upserted: upserts.length,
    deleted: deleted.length,
    cursor: changes.cursor,
    lastSyncedAt: now,
  }
}

export interface IndexRow {
  connection_id: string
  provider: StorageProviderId
  provider_file_id: string
  name: string
  mime_type: string | null
  size_bytes: number | null
  is_folder: boolean
  parent_id: string | null
  modified_at: string | null
}

export async function searchIndex(
  env: StorageDbEnv,
  token: string,
  userId: string,
  options: { search: string | null; limit: number },
): Promise<{ rows: IndexRow[]; indexed: boolean }> {
  const params = new URLSearchParams({
    user_id: `eq.${userId}`,
    select:
      'connection_id,provider,provider_file_id,name,mime_type,size_bytes,is_folder,parent_id,modified_at',
    order: 'modified_at.desc.nullslast',
    limit: String(Math.min(Math.max(options.limit, 1), 200)),
    is_folder: 'eq.false',
  })

  const term = (options.search ?? '')
    .replace(/[^a-zA-Z0-9 ._-]/g, '')
    .trim()
    .slice(0, 60)
  if (term.length > 0) params.set('name', `ilike.*${term}*`)

  const rows = await rest(env, token, `storage_file_index?${params}`)
  const list = Array.isArray(rows) ? (rows as IndexRow[]) : []
  return { rows: list, indexed: list.length > 0 }
}

/** Used by the transfer route to check the destination really belongs to the user. */
export async function readSourceFile(
  env: StorageDbEnv,
  token: string,
  userId: string,
  connection: ConnectionRow,
  fileId: string,
): Promise<RemoteFile> {
  const { provider, ctx } = await authorizedProvider(env, token, userId, connection)
  return await provider.getFileMetadata(ctx, fileId)
}

export { readCapped }
