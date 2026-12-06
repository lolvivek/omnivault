import type { StorageProviderId } from '../../shared/storage-types'
import type { Bytes } from './http'

/**
 * The interface every storage provider implements.
 *
 * Adding a provider means adding one file in `worker/storage/providers` and one
 * entry in the registry. The routes, the explorer and the transfer engine above
 * this boundary never learn a provider's name.
 */

/** A provider's file, normalised. Ids are the provider's own, never invented. */
export interface RemoteFile {
  id: string
  name: string
  mimeType: string | null
  sizeBytes: number | null
  isFolder: boolean
  modifiedAt: string | null
  parentId: string | null
  webUrl: string | null
}

export interface ProviderIdentity {
  accountId: string
  accountEmail: string | null
  accountName: string | null
}

/** Null means "this provider does not report it", never "zero". */
export interface ProviderUsage {
  usedBytes: number | null
  totalBytes: number | null
}

export interface ListOptions {
  /** null is the account root. */
  folderId: string | null
  /** A server-side search where the provider supports one. */
  search: string | null
  pageToken: string | null
  pageSize: number
}

export interface ListResult {
  files: RemoteFile[]
  nextPageToken: string | null
}

export interface UploadInput {
  name: string
  parentId: string | null
  mimeType: string
  bytes: Bytes
}

export interface DownloadResult {
  bytes: Bytes
  name: string
  mimeType: string | null
}

/**
 * An incremental change set: what the provider says changed since `cursor`.
 * `cursor` is opaque and provider-specific; it is stored per connection.
 */
export interface ChangeSet {
  upserts: RemoteFile[]
  deletedIds: string[]
  cursor: string | null
}

export interface ProviderContext {
  /** Always a fresh access token: the manager refreshes before calling. */
  accessToken: string
}

export interface StorageProvider {
  readonly id: StorageProviderId

  getIdentity(ctx: ProviderContext): Promise<ProviderIdentity>
  getUsage(ctx: ProviderContext): Promise<ProviderUsage>

  listFiles(ctx: ProviderContext, options: ListOptions): Promise<ListResult>
  getFileMetadata(ctx: ProviderContext, fileId: string): Promise<RemoteFile>

  createFolder(ctx: ProviderContext, name: string, parentId: string | null): Promise<RemoteFile>
  uploadFile(ctx: ProviderContext, input: UploadInput): Promise<RemoteFile>
  downloadFile(ctx: ProviderContext, fileId: string): Promise<DownloadResult>
  deleteFile(ctx: ProviderContext, fileId: string): Promise<void>

  renameFile(ctx: ProviderContext, fileId: string, name: string): Promise<RemoteFile>
  moveFile(ctx: ProviderContext, fileId: string, parentId: string | null): Promise<RemoteFile>
  copyFile(ctx: ProviderContext, fileId: string, parentId: string | null): Promise<RemoteFile>

  /**
   * Changes since `cursor`. A null cursor starts a new sync token, which returns
   * no changes on the first call for every provider implemented here.
   */
  listChanges(ctx: ProviderContext, cursor: string | null): Promise<ChangeSet>
}

/** Folders are the only thing this app treats as a container. */
export function isFolderMime(mimeType: string | null): boolean {
  return mimeType === 'application/vnd.google-apps.folder'
}

export function baseName(path: string): string {
  const parts = path.split('/').filter((part) => part.length > 0)
  return parts.length > 0 ? parts[parts.length - 1] : ''
}

export function parentPath(path: string): string | null {
  const trimmed = path.replace(/\/+$/, '')
  const index = trimmed.lastIndexOf('/')
  if (index < 0) return null
  return index === 0 ? '' : trimmed.slice(0, index)
}

export function joinPath(parent: string | null, name: string): string {
  const base = (parent ?? '').replace(/\/+$/, '')
  return base.length === 0 ? `/${name}` : `${base}/${name}`
}
