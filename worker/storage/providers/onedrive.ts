import type { StorageProviderId } from '../../../shared/storage-types'
import { StorageError } from '../errors'
import { providerFetch, providerJson, readCapped } from '../http'
import {
  type ChangeSet,
  type DownloadResult,
  type ListOptions,
  type ListResult,
  type ProviderContext,
  type ProviderIdentity,
  type ProviderUsage,
  type RemoteFile,
  type StorageProvider,
  type UploadInput,
} from '../types'

const ID: StorageProviderId = 'onedrive'
const GRAPH = 'https://graph.microsoft.com/v1.0'
const SELECT = 'id,name,size,folder,file,createdDateTime,lastModifiedDateTime,webUrl,parentReference'
const GRAPH_HOST = 'graph.microsoft.com'

interface GraphItem {
  id?: string
  name?: string
  size?: number
  folder?: { childCount?: number }
  file?: { mimeType?: string }
  createdDateTime?: string
  lastModifiedDateTime?: string
  webUrl?: string
  parentReference?: { id?: string; path?: string }
  deleted?: unknown
}

interface GraphList {
  value?: GraphItem[]
  '@odata.nextLink'?: string
  '@odata.deltaLink'?: string
}

function auth(ctx: ProviderContext): Record<string, string> {
  return { Authorization: `Bearer ${ctx.accessToken}`, Accept: 'application/json' }
}

function normalize(item: GraphItem): RemoteFile {
  return {
    id: item.id ?? '',
    name: item.name ?? 'Untitled',
    mimeType: item.file?.mimeType ?? null,
    sizeBytes: typeof item.size === 'number' ? item.size : null,
    isFolder: Boolean(item.folder),
    modifiedAt: item.lastModifiedDateTime ?? item.createdDateTime ?? null,
    parentId: item.parentReference?.id ?? null,
    webUrl: item.webUrl ?? null,
  }
}

function normalizeAll(items: GraphItem[] | undefined): RemoteFile[] {
  const files: RemoteFile[] = []
  for (const item of items ?? []) {
    if (item.deleted) continue
    const file = normalize(item)
    if (file.id) files.push(file)
  }
  return files
}

/**
 * Graph returns absolute `@odata.nextLink` / `@odata.deltaLink` URLs that the
 * client is expected to call back. They are echoed through this API, so the
 * host is checked before use: an echoed URL must never become an open proxy.
 */
function trustedGraphUrl(value: string): string | null {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.hostname === GRAPH_HOST ? url.toString() : null
  } catch {
    return null
  }
}

function childrenUrl(folderId: string | null, pageSize: number): string {
  const params = new URLSearchParams({ $select: SELECT, $top: String(Math.min(pageSize, 200)) })
  return folderId
    ? `${GRAPH}/me/drive/items/${encodeURIComponent(folderId)}/children?${params}`
    : `${GRAPH}/me/drive/root/children?${params}`
}

function contentUrl(parentId: string | null, name: string): string {
  const segment = `${encodeURIComponent(name)}:/content`
  return parentId
    ? `${GRAPH}/me/drive/items/${encodeURIComponent(parentId)}:/${segment}`
    : `${GRAPH}/me/drive/root:/${segment}`
}

export const oneDriveProvider: StorageProvider = {
  id: ID,

  async getIdentity(ctx): Promise<ProviderIdentity> {
    const me = await providerJson<{
      id?: string
      displayName?: string
      userPrincipalName?: string
      mail?: string
    }>(ID, `${GRAPH}/me?$select=id,displayName,userPrincipalName,mail`, { headers: auth(ctx) })

    return {
      accountId: me?.id ?? 'unknown',
      accountEmail: me?.mail ?? me?.userPrincipalName ?? null,
      accountName: me?.displayName ?? me?.userPrincipalName ?? null,
    }
  },

  async getUsage(ctx): Promise<ProviderUsage> {
    const drive = await providerJson<{
      quota?: { total?: number; used?: number; remaining?: number }
    }>(ID, `${GRAPH}/me/drive?$select=quota`, { headers: auth(ctx) })

    const quota = drive?.quota
    return {
      usedBytes: typeof quota?.used === 'number' ? quota.used : null,
      totalBytes: typeof quota?.total === 'number' ? quota.total : null,
    }
  },

  async listFiles(ctx, options: ListOptions): Promise<ListResult> {
    if (options.search) {
      const base = options.folderId
        ? `${GRAPH}/me/drive/items/${encodeURIComponent(options.folderId)}/search(q='${encodeURIComponent(
            options.search,
          )}')`
        : `${GRAPH}/me/drive/root/search(q='${encodeURIComponent(options.search)}')`
      const page = await providerJson<GraphList>(ID, `${base}?$select=${SELECT}`, {
        headers: auth(ctx),
      })
      return {
        files: normalizeAll(page?.value),
        nextPageToken: page?.['@odata.nextLink'] ? trustedGraphUrl(page['@odata.nextLink']) : null,
      }
    }

    const url = options.pageToken
      ? trustedGraphUrl(options.pageToken)
      : childrenUrl(options.folderId, options.pageSize)
    if (!url) {
      throw new StorageError('invalid_request', 'That page link is not a Microsoft Graph address.', 400, {
        provider: ID,
      })
    }

    const page = await providerJson<GraphList>(ID, url, { headers: auth(ctx) })
    return {
      files: normalizeAll(page?.value),
      nextPageToken: page?.['@odata.nextLink'] ? trustedGraphUrl(page['@odata.nextLink']) : null,
    }
  },

  async getFileMetadata(ctx, fileId): Promise<RemoteFile> {
    const item = await providerJson<GraphItem>(
      ID,
      `${GRAPH}/me/drive/items/${encodeURIComponent(fileId)}?$select=${SELECT}`,
      { headers: auth(ctx) },
    )
    if (!item?.id) {
      throw new StorageError('provider_error', 'That file no longer exists.', 404, { provider: ID })
    }
    return normalize(item)
  },

  async createFolder(ctx, name, parentId): Promise<RemoteFile> {
    const url = parentId
      ? `${GRAPH}/me/drive/items/${encodeURIComponent(parentId)}/children`
      : `${GRAPH}/me/drive/root/children`

    const item = await providerJson<GraphItem>(ID, url, {
      method: 'POST',
      headers: { ...auth(ctx), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, folder: {}, '@microsoft.graph.conflictBehavior': 'rename' }),
    })
    return normalize(item)
  },

  async uploadFile(ctx, input: UploadInput): Promise<RemoteFile> {
    const item = await providerJson<GraphItem>(ID, contentUrl(input.parentId, input.name), {
      method: 'PUT',
      headers: {
        ...auth(ctx),
        'Content-Type': input.mimeType || 'application/octet-stream',
      },
      body: input.bytes,
    })
    return normalize(item)
  },

  async downloadFile(ctx, fileId): Promise<DownloadResult> {
    const meta = await this.getFileMetadata(ctx, fileId)
    if (meta.isFolder) {
      throw new StorageError('unsupported_operation', 'A folder cannot be downloaded as a file.', 400, {
        provider: ID,
      })
    }

    const response = await providerFetch(
      ID,
      `${GRAPH}/me/drive/items/${encodeURIComponent(fileId)}/content`,
      { headers: auth(ctx) },
    )
    const bytes = await readCapped(response, 64 * 1024 * 1024)
    return { bytes, name: meta.name, mimeType: meta.mimeType }
  },

  async deleteFile(ctx, fileId): Promise<void> {
    await providerFetch(ID, `${GRAPH}/me/drive/items/${encodeURIComponent(fileId)}`, {
      method: 'DELETE',
      headers: auth(ctx),
    })
  },

  async renameFile(ctx, fileId, name): Promise<RemoteFile> {
    const item = await providerJson<GraphItem>(ID, `${GRAPH}/me/drive/items/${encodeURIComponent(fileId)}`, {
      method: 'PATCH',
      headers: { ...auth(ctx), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    })
    return normalize(item)
  },

  async moveFile(ctx, fileId, parentId): Promise<RemoteFile> {
    const item = await providerJson<GraphItem>(ID, `${GRAPH}/me/drive/items/${encodeURIComponent(fileId)}`, {
      method: 'PATCH',
      headers: { ...auth(ctx), 'Content-Type': 'application/json' },
      body: JSON.stringify({ parentReference: parentId ? { id: parentId } : { path: '/drive/root' } }),
    })
    return normalize(item)
  },

  /**
   * Graph's own copy endpoint is asynchronous: it answers 202 and finishes
   * later, which makes "the copy exists" impossible to assert in the request
   * that asked for it. A streamed copy keeps the operation verifiable, at the
   * cost of moving the bytes through here — acceptable at the 32 MiB ceiling.
   */
  async copyFile(ctx, fileId, parentId): Promise<RemoteFile> {
    const source = await this.downloadFile(ctx, fileId)
    return await this.uploadFile(ctx, {
      name: source.name,
      parentId,
      mimeType: source.mimeType ?? 'application/octet-stream',
      bytes: source.bytes,
    })
  },

  async listChanges(ctx, cursor): Promise<ChangeSet> {
    const url = cursor ? trustedGraphUrl(cursor) : `${GRAPH}/me/drive/root/delta`
    if (!url) {
      throw new StorageError('invalid_request', 'That sync cursor is not a Microsoft Graph address.', 400, {
        provider: ID,
      })
    }

    const page = await providerJson<GraphList>(ID, url, { headers: auth(ctx) })
    const upserts: RemoteFile[] = []
    const deletedIds: string[] = []

    for (const item of page?.value ?? []) {
      if (!item.id) continue
      if (item.deleted) deletedIds.push(item.id)
      else upserts.push(normalize(item))
    }

    const next =
      trustedGraphUrl(page?.['@odata.nextLink'] ?? '') ??
      trustedGraphUrl(page?.['@odata.deltaLink'] ?? '') ??
      cursor

    return { upserts, deletedIds, cursor: next }
  },
}
