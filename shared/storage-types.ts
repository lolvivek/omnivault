/**
 * The unified storage contract, shared by the Worker and the browser.
 *
 * OmniVault does not store the user's files. A connection holds an encrypted
 * provider token and a copy of the provider's metadata; the bytes stay in the
 * user's own Google Drive, Dropbox or OneDrive. Everything below is therefore a
 * *view* over several independent accounts, never one physical filesystem.
 */

export const STORAGE_PROVIDER_IDS = ['google-drive', 'dropbox', 'onedrive'] as const

export type StorageProviderId = (typeof STORAGE_PROVIDER_IDS)[number]

export interface StorageProviderInfo {
  id: StorageProviderId
  label: string
  /** Shown under the Connect button so the permission ask is not a surprise. */
  detail: string
}

export const STORAGE_PROVIDERS: StorageProviderInfo[] = [
  {
    id: 'google-drive',
    label: 'Google Drive',
    detail: 'Read and manage files in the Drive you choose at sign-in.',
  },
  {
    id: 'dropbox',
    label: 'Dropbox',
    detail: 'Read and manage files in your Dropbox account.',
  },
  {
    id: 'onedrive',
    label: 'OneDrive',
    detail: 'Read and manage files in your Microsoft OneDrive.',
  },
]

export function isStorageProviderId(value: unknown): value is StorageProviderId {
  return typeof value === 'string' && (STORAGE_PROVIDER_IDS as readonly string[]).includes(value)
}

export function storageProviderLabel(id: string): string {
  return STORAGE_PROVIDERS.find((provider) => provider.id === id)?.label ?? id
}

export type StorageConnectionStatus = 'connected' | 'syncing' | 'expired' | 'error'

export interface StorageAccount {
  id: string
  provider: StorageProviderId
  accountEmail: string | null
  accountName: string | null
  status: StorageConnectionStatus
  /** Last successful metadata sync, or null when it has never run. */
  lastSyncedAt: string | null
  connectedAt: string
  usedBytes: number | null
  totalBytes: number | null
  lastError: string | null
}

/**
 * `usedBytes`/`totalBytes` are null when the provider does not report them.
 * Zero means zero: it is never used as a stand-in for "unknown".
 */
export interface StorageUsage {
  accountId: string
  provider: StorageProviderId
  usedBytes: number | null
  totalBytes: number | null
  availableBytes: number | null
  /** False when the provider gave no quota figure at all. */
  exact: boolean
}

export interface UnifiedFile {
  accountId: string
  provider: StorageProviderId
  /** The provider's own identifier. Never invented, never rewritten. */
  id: string
  name: string
  mimeType: string | null
  sizeBytes: number | null
  isFolder: boolean
  modifiedAt: string | null
  parentId: string | null
  webUrl: string | null
}

export interface StorageFilePage {
  files: UnifiedFile[]
  nextPageToken: string | null
  accountId: string
}

export type StorageErrorCode =
  | 'not_connected'
  | 'provider_not_configured'
  | 'connection_expired'
  | 'provider_error'
  | 'provider_rate_limited'
  | 'unsupported_operation'
  | 'file_too_large'
  | 'quota_exceeded'
  | 'rate_limited'
  | 'invalid_state'
  | 'state_expired'
  | 'missing_origin'
  | 'invalid_request'
  | 'destination_exists'

export interface StorageErrorBody {
  error: StorageErrorCode
  message: string
  /** Which provider answered, when the failure came from one. */
  provider?: StorageProviderId
  retryAfterSeconds?: number
}

export interface StorageProvidersResponse {
  providers: Array<StorageProviderInfo & { configured: boolean }>
  /** The exact callback that must be registered with each provider. */
  redirectUri: string | null
  /** True when connection tokens can be encrypted at rest. */
  tokenStorageReady: boolean
}

export interface StorageAccountsResponse {
  accounts: StorageAccount[]
  /** True once the metadata tables exist; false means "run the migrations". */
  schemaReady: boolean
}

export interface ConnectStorageResponse {
  authorizeUrl: string
  provider: StorageProviderId
}

export interface ConnectStorageRequest {
  provider: StorageProviderId
}

export interface CompleteStorageRequest {
  code: string
  state: string
  /**
   * Optional: the signed state already names the provider. Sent when the
   * browser knows it, checked against the state when present.
   */
  provider?: StorageProviderId
}

export interface StorageMutateRequest {
  name?: string
  parentId?: string | null
}

export interface StorageCopyRequest {
  accountId: string
  fileId: string
  parentId?: string | null
}

export interface StorageFolderRequest {
  accountId: string
  name: string
  parentId?: string | null
}

export type TransferMode = 'copy' | 'move'

export type TransferStatus = 'queued' | 'running' | 'verifying' | 'completed' | 'failed' | 'cancelled'

export interface StorageTransfer {
  id: string
  sourceAccountId: string
  destinationAccountId: string
  sourceFileId: string
  fileName: string
  sizeBytes: number | null
  mode: TransferMode
  status: TransferStatus
  /** Percentages of the copy that has been acknowledged, 0–100. */
  progress: number
  destinationFileId: string | null
  error: string | null
  createdAt: string
  updatedAt: string
}

export interface StorageTransferRequest {
  sourceAccountId: string
  sourceFileId: string
  destinationAccountId: string
  destinationFolderId?: string | null
  mode?: TransferMode
}

export interface StorageTransfersResponse {
  transfers: StorageTransfer[]
  /**
   * Transfers run inside the request that starts them. There is no durable
   * queue in this deployment, and saying so is better than implying one.
   */
  executor: 'request-driven'
  maxTransferBytes: number
}

export interface StorageSyncResult {
  accountId: string
  upserted: number
  deleted: number
  cursor: string | null
  lastSyncedAt: string
}

export interface StorageIndexEntry {
  accountId: string
  provider: StorageProviderId
  id: string
  name: string
  mimeType: string | null
  sizeBytes: number | null
  isFolder: boolean
  modifiedAt: string | null
  parentId: string | null
}

export interface StorageIndexResponse {
  entries: StorageIndexEntry[]
  /** True when a metadata sync has produced rows for this account set. */
  indexed: boolean
}

/**
 * 32 MiB. Serverless requests are short-lived: larger files should be moved by
 * the provider's own client, and the API says so instead of timing out.
 */
export const MAX_TRANSFER_BYTES = 32 * 1024 * 1024

/** Direct browser uploads share the same ceiling, for the same reason. */
export const MAX_UPLOAD_BYTES = MAX_TRANSFER_BYTES
