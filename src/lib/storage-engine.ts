import type {
  CompleteStorageRequest,
  ConnectStorageResponse,
  StorageAccountsResponse,
  StorageIndexResponse,
  StorageProviderId,
  StorageProvidersResponse,
  StorageSyncResult,
  StorageTransfer,
  StorageTransferRequest,
  StorageTransfersResponse,
  UnifiedFile,
} from '../../shared/storage-types'
import { apiRequest } from './api'

/**
 * The browser's whole view of unified storage. Every call goes to `/api` with
 * the caller's own token; nothing here talks to a provider directly, so no
 * provider token ever reaches this code.
 */

export function listStorageProviders(token: string): Promise<StorageProvidersResponse> {
  return apiRequest<StorageProvidersResponse>('/api/storage/providers', token)
}

export function listStorageAccounts(token: string): Promise<StorageAccountsResponse> {
  return apiRequest<StorageAccountsResponse>('/api/storage/accounts', token)
}

export function beginStorageConnection(
  token: string,
  provider: StorageProviderId,
): Promise<ConnectStorageResponse> {
  return apiRequest<ConnectStorageResponse>('/api/storage/connect', token, {
    method: 'POST',
    body: JSON.stringify({ provider }),
  })
}

export function completeStorageConnection(
  token: string,
  body: CompleteStorageRequest,
): Promise<{ account: unknown }> {
  return apiRequest<{ account: unknown }>('/api/storage/callback', token, {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function disconnectStorageAccount(
  token: string,
  accountId: string,
): Promise<{ disconnected: boolean; revokedAtProvider: boolean }> {
  return apiRequest<{ disconnected: boolean; revokedAtProvider: boolean }>(
    `/api/storage/accounts/${encodeURIComponent(accountId)}`,
    token,
    { method: 'DELETE' },
  )
}

export function refreshStorageUsage(
  token: string,
  accountId: string,
): Promise<{ usedBytes: number | null; totalBytes: number | null; exact: boolean }> {
  return apiRequest(`/api/storage/accounts/${encodeURIComponent(accountId)}/usage`, token)
}

export function syncStorageAccount(token: string, accountId: string): Promise<StorageSyncResult> {
  return apiRequest<StorageSyncResult>(`/api/storage/accounts/${encodeURIComponent(accountId)}/sync`, token, {
    method: 'POST',
  })
}

export interface BrowseOptions {
  accountId: string
  folderId?: string | null
  search?: string | null
  pageToken?: string | null
  pageSize?: number
}

export function browseStorage(
  token: string,
  options: BrowseOptions,
): Promise<{ files: UnifiedFile[]; nextPageToken: string | null; accountId: string }> {
  const params = new URLSearchParams({ accountId: options.accountId })
  if (options.folderId) params.set('folderId', options.folderId)
  if (options.search) params.set('search', options.search)
  if (options.pageToken) params.set('pageToken', options.pageToken)
  if (options.pageSize) params.set('pageSize', String(options.pageSize))

  return apiRequest(`/api/storage/files?${params}`, token)
}

export function searchStorageIndex(token: string, search: string, limit = 60): Promise<StorageIndexResponse> {
  const params = new URLSearchParams({ limit: String(limit) })
  if (search.length > 0) params.set('search', search)
  return apiRequest<StorageIndexResponse>(`/api/storage/index?${params}`, token)
}

export function uploadStorageFile(
  token: string,
  options: { accountId: string; parentId: string | null; file: File },
): Promise<{ file: UnifiedFile }> {
  const params = new URLSearchParams({
    accountId: options.accountId,
    name: options.file.name,
  })
  if (options.parentId) params.set('parentId', options.parentId)

  return apiRequest(`/api/storage/files?${params}`, token, {
    method: 'POST',
    body: options.file,
    // Explicit: apiRequest's JSON default must not win for a binary body.
    headers: { 'Content-Type': options.file.type || 'application/octet-stream' },
  })
}

export function createStorageFolder(
  token: string,
  options: { accountId: string; name: string; parentId: string | null },
): Promise<{ file: UnifiedFile }> {
  return apiRequest('/api/storage/files/folder', token, {
    method: 'POST',
    body: JSON.stringify(options),
  })
}

export function renameStorageFile(
  token: string,
  options: { accountId: string; fileId: string; name: string },
): Promise<{ file: UnifiedFile }> {
  const params = new URLSearchParams({ accountId: options.accountId, fileId: options.fileId })
  return apiRequest(`/api/storage/files?${params}`, token, {
    method: 'PATCH',
    body: JSON.stringify({ name: options.name }),
  })
}

export function deleteStorageFile(
  token: string,
  options: { accountId: string; fileId: string },
): Promise<{ deleted: boolean }> {
  const params = new URLSearchParams({ accountId: options.accountId, fileId: options.fileId })
  return apiRequest(`/api/storage/files?${params}`, token, { method: 'DELETE' })
}

export function listStorageTransfers(token: string): Promise<StorageTransfersResponse> {
  return apiRequest<StorageTransfersResponse>('/api/storage/transfers', token)
}

export function createStorageTransfer(
  token: string,
  body: StorageTransferRequest,
): Promise<{ transfer: StorageTransfer }> {
  return apiRequest('/api/storage/transfers', token, {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function cancelStorageTransfer(
  token: string,
  transferId: string,
): Promise<{ transfer: StorageTransfer }> {
  return apiRequest(`/api/storage/transfers/${encodeURIComponent(transferId)}/cancel`, token, {
    method: 'POST',
  })
}

/**
 * Downloads through the API so the access token never has to be placed in a
 * URL. The browser receives the bytes and hands them to the normal save flow.
 */
export async function saveStorageFile(
  token: string,
  options: { accountId: string; fileId: string; name: string },
): Promise<void> {
  const params = new URLSearchParams({
    accountId: options.accountId,
    fileId: options.fileId,
  })
  const response = await fetch(`/api/storage/download?${params}`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  if (!response.ok) {
    let message = 'The file could not be downloaded.'
    try {
      const body = (await response.json()) as { message?: string }
      if (body.message) message = body.message
    } catch {
      // The status is enough.
    }
    throw new Error(message)
  }

  const blob = await response.blob()
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = options.name
  link.rel = 'noopener'
  document.body.append(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

export function formatBytes(bytes: number | null): string {
  if (bytes === null) return '—'
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index += 1
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[index]}`
}

export function fileKind(file: { isFolder: boolean; mimeType: string | null }): string {
  if (file.isFolder) return 'folder'
  const mime = file.mimeType ?? ''
  if (mime.startsWith('image/')) return 'image'
  if (mime.startsWith('video/')) return 'video'
  if (mime.startsWith('audio/')) return 'audio'
  if (
    mime.startsWith('text/') ||
    mime.includes('pdf') ||
    mime.includes('word') ||
    mime.includes('document') ||
    mime.includes('sheet') ||
    mime.includes('presentation') ||
    mime.includes('excel') ||
    mime.includes('powerpoint')
  ) {
    return 'document'
  }
  return 'other'
}
