import type { StorageProviderId } from '../../../shared/storage-types'
import { StorageError } from '../errors'
import { providerFetch, providerJson, readCapped } from '../http'
import {
  baseName,
  joinPath,
  parentPath,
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

const ID: StorageProviderId = 'dropbox'
const API = 'https://api.dropboxapi.com/2'
const CONTENT = 'https://content.dropboxapi.com/2'
const ROOT = ''

/**
 * Dropbox addresses everything by path, not by id: `list_folder` takes a path
 * and returns paths. The unified id for a Dropbox entry is therefore its
 * `path_lower`, which is stable until the entry is renamed or moved — and every
 * rename or move returns the new path, so the explorer refreshes correctly.
 */
interface DropboxEntry {
  '.tag'?: string
  id?: string
  name?: string
  path_lower?: string
  path_display?: string
  size?: number
  client_modified?: string
  server_modified?: string
}

interface DropboxList {
  entries?: DropboxEntry[]
  cursor?: string
  has_more?: boolean
}

interface DropboxSpace {
  used?: number
  allocation?: { '.tag'?: string; allocated?: number }
}

function auth(ctx: ProviderContext): Record<string, string> {
  return { Authorization: `Bearer ${ctx.accessToken}` }
}

function apiHeaders(ctx: ProviderContext): Record<string, string> {
  return { ...auth(ctx), 'Content-Type': 'application/json' }
}

function normalize(entry: DropboxEntry): RemoteFile | null {
  const path = entry.path_lower ?? ''
  if (path.length === 0) return null
  const isFolder = entry['.tag'] === 'folder'
  return {
    id: path,
    name: entry.name ?? baseName(path),
    mimeType: null,
    sizeBytes: isFolder || typeof entry.size !== 'number' ? null : entry.size,
    isFolder,
    modifiedAt: entry.server_modified ?? entry.client_modified ?? null,
    parentId: parentPath(path),
    webUrl: entry.path_display
      ? `https://www.dropbox.com/home${entry.path_display.split('/').map(encodeURIComponent).join('/')}`
      : null,
  }
}

function normalizeAll(entries: DropboxEntry[] | undefined): RemoteFile[] {
  const files: RemoteFile[] = []
  for (const entry of entries ?? []) {
    if (entry['.tag'] === 'deleted') continue
    const file = normalize(entry)
    if (file) files.push(file)
  }
  return files
}

/** The path a file must be addressed by, given a unified id. */
function pathFor(fileId: string): string {
  return fileId.startsWith('/') ? fileId : `/${fileId}`
}

export const dropboxProvider: StorageProvider = {
  id: ID,

  async getIdentity(ctx): Promise<ProviderIdentity> {
    const account = await providerJson<{
      account_id?: string
      email?: string
      name?: { display_name?: string }
    }>(ID, `${API}/users/get_current_account`, {
      method: 'POST',
      headers: { ...apiHeaders(ctx), 'Content-Type': 'application/json' },
      body: 'null',
    })

    return {
      accountId: account?.account_id ?? 'unknown',
      accountEmail: account?.email ?? null,
      accountName: account?.name?.display_name ?? account?.email ?? null,
    }
  },

  async getUsage(ctx): Promise<ProviderUsage> {
    const space = await providerJson<DropboxSpace>(ID, `${API}/users/get_space_usage`, {
      method: 'POST',
      headers: apiHeaders(ctx),
      body: 'null',
    })

    // A team account reports a shared allocation that says nothing about this
    // member's own headroom, so it is reported as unknown rather than as theirs.
    const individual = space?.allocation?.['.tag'] !== 'team'
    return {
      usedBytes: typeof space?.used === 'number' ? space.used : null,
      totalBytes:
        individual && typeof space?.allocation?.allocated === 'number' ? space.allocation.allocated : null,
    }
  },

  async listFiles(ctx, options: ListOptions): Promise<ListResult> {
    if (options.search) {
      const result = await providerJson<{
        matches?: Array<{ metadata?: { metadata?: DropboxEntry } }>
        has_more?: boolean
      }>(ID, `${API}/files/search_v2`, {
        method: 'POST',
        headers: apiHeaders(ctx),
        body: JSON.stringify({
          query: options.search,
          options: { max_results: Math.min(options.pageSize, 100), file_status: { '.tag': 'active' } },
        }),
      })

      const files: RemoteFile[] = []
      for (const match of result?.matches ?? []) {
        const entry = match.metadata?.metadata
        if (!entry) continue
        const file = normalize(entry)
        if (file) files.push(file)
      }
      return { files, nextPageToken: null }
    }

    // Continuing an existing page only needs the cursor; Dropbox ignores path.
    if (options.pageToken) return await continueListing(ctx, options.pageToken)

    const page = await providerJson<DropboxList>(ID, `${API}/files/list_folder`, {
      method: 'POST',
      headers: apiHeaders(ctx),
      body: JSON.stringify({
        path: options.folderId ? pathFor(options.folderId) : ROOT,
        recursive: false,
        include_deleted: false,
        limit: Math.min(options.pageSize, 200),
      }),
    })

    return {
      files: normalizeAll(page?.entries),
      nextPageToken: page?.has_more && page.cursor ? page.cursor : null,
    }
  },

  async getFileMetadata(ctx, fileId): Promise<RemoteFile> {
    const entry = await providerJson<DropboxEntry>(ID, `${API}/files/get_metadata`, {
      method: 'POST',
      headers: apiHeaders(ctx),
      body: JSON.stringify({ path: pathFor(fileId) }),
    })
    const file = normalize(entry)
    if (!file) throw new StorageError('provider_error', 'That file no longer exists.', 404, { provider: ID })
    return file
  },

  async createFolder(ctx, name, parentId): Promise<RemoteFile> {
    const created = await providerJson<{ metadata?: DropboxEntry }>(ID, `${API}/files/create_folder_v2`, {
      method: 'POST',
      headers: apiHeaders(ctx),
      body: JSON.stringify({ path: joinPath(parentId, name), autorename: true }),
    })
    const file = normalize(created?.metadata ?? {})
    if (!file)
      throw new StorageError('provider_error', 'Dropbox did not return the new folder.', 502, {
        provider: ID,
      })
    return file
  },

  async uploadFile(ctx, input: UploadInput): Promise<RemoteFile> {
    const metadata = await providerJson<DropboxEntry>(ID, `${CONTENT}/files/upload`, {
      method: 'POST',
      headers: {
        ...auth(ctx),
        'Content-Type': 'application/octet-stream',
        'Dropbox-API-Arg': JSON.stringify({
          path: joinPath(input.parentId, input.name),
          mode: { '.tag': 'add' },
          autorename: true,
          mute: false,
        }),
      },
      body: input.bytes,
    })
    const file = normalize(metadata ?? {})
    if (!file)
      throw new StorageError('provider_error', 'Dropbox did not return the uploaded file.', 502, {
        provider: ID,
      })
    return file
  },

  async downloadFile(ctx, fileId): Promise<DownloadResult> {
    const response = await providerFetch(ID, `${CONTENT}/files/download`, {
      method: 'POST',
      headers: {
        ...auth(ctx),
        'Content-Type': 'application/octet-stream',
        'Dropbox-API-Arg': JSON.stringify({ path: pathFor(fileId) }),
      },
    })

    const bytes = await readCapped(response, 64 * 1024 * 1024)
    const header = response.headers.get('Dropbox-API-Result')
    let name = baseName(fileId)
    try {
      const parsed = header ? (JSON.parse(header) as DropboxEntry) : null
      if (parsed?.name) name = parsed.name
    } catch {
      // The header is a convenience; the path still names the file.
    }
    return { bytes, name, mimeType: null }
  },

  async deleteFile(ctx, fileId): Promise<void> {
    await providerJson<unknown>(ID, `${API}/files/delete_v2`, {
      method: 'POST',
      headers: apiHeaders(ctx),
      body: JSON.stringify({ path: pathFor(fileId) }),
    })
  },

  async renameFile(ctx, fileId, name): Promise<RemoteFile> {
    const path = pathFor(fileId)
    const parent = parentPath(path)
    const moved = await providerJson<{ metadata?: DropboxEntry }>(ID, `${API}/files/move_v2`, {
      method: 'POST',
      headers: apiHeaders(ctx),
      body: JSON.stringify({
        from_path: path,
        to_path: joinPath(parent, name),
        autorename: false,
        allow_ownership_transfer: false,
      }),
    })
    const file = normalize(moved?.metadata ?? {})
    if (!file)
      throw new StorageError('provider_error', 'Dropbox did not return the renamed file.', 502, {
        provider: ID,
      })
    return file
  },

  async moveFile(ctx, fileId, parentId): Promise<RemoteFile> {
    const path = pathFor(fileId)
    const moved = await providerJson<{ metadata?: DropboxEntry }>(ID, `${API}/files/move_v2`, {
      method: 'POST',
      headers: apiHeaders(ctx),
      body: JSON.stringify({
        from_path: path,
        to_path: joinPath(parentId, baseName(path)),
        autorename: false,
        allow_ownership_transfer: false,
      }),
    })
    const file = normalize(moved?.metadata ?? {})
    if (!file)
      throw new StorageError('provider_error', 'Dropbox did not return the moved file.', 502, {
        provider: ID,
      })
    return file
  },

  async copyFile(ctx, fileId, parentId): Promise<RemoteFile> {
    const path = pathFor(fileId)
    const copied = await providerJson<{ metadata?: DropboxEntry }>(ID, `${API}/files/copy_v2`, {
      method: 'POST',
      headers: apiHeaders(ctx),
      body: JSON.stringify({
        from_path: path,
        to_path: joinPath(parentId, baseName(path)),
        autorename: true,
        allow_ownership_transfer: false,
      }),
    })
    const file = normalize(copied?.metadata ?? {})
    if (!file)
      throw new StorageError('provider_error', 'Dropbox did not return the copied file.', 502, {
        provider: ID,
      })
    return file
  },

  async listChanges(ctx, cursor): Promise<ChangeSet> {
    if (!cursor) {
      const latest = await providerJson<{ cursor?: string }>(
        ID,
        `${API}/files/list_folder/get_latest_cursor`,
        {
          method: 'POST',
          headers: apiHeaders(ctx),
          body: JSON.stringify({ path: ROOT, recursive: true, include_deleted: false }),
        },
      )
      return { upserts: [], deletedIds: [], cursor: latest?.cursor ?? null }
    }

    const upserts: RemoteFile[] = []
    const deletedIds: string[] = []
    let next = cursor
    let hasMore = true
    let pages = 0

    // A metadata sync is bounded: one page per call keeps a slow account from
    // holding a serverless request open. The returned cursor continues the walk.
    while (hasMore && pages < 2) {
      const page = await providerJson<DropboxList>(ID, `${API}/files/list_folder/continue`, {
        method: 'POST',
        headers: apiHeaders(ctx),
        body: JSON.stringify({ cursor: next }),
      })
      for (const entry of page?.entries ?? []) {
        if (entry['.tag'] === 'deleted') {
          if (entry.path_lower) deletedIds.push(entry.path_lower)
          continue
        }
        const file = normalize(entry)
        if (file) upserts.push(file)
      }
      next = page?.cursor ?? next
      hasMore = Boolean(page?.has_more)
      pages += 1
    }

    return { upserts, deletedIds, cursor: next }
  },
}

async function continueListing(ctx: ProviderContext, cursor: string): Promise<ListResult> {
  const page = await providerJson<DropboxList>(ID, `${API}/files/list_folder/continue`, {
    method: 'POST',
    headers: apiHeaders(ctx),
    body: JSON.stringify({ cursor }),
  })
  return {
    files: normalizeAll(page?.entries),
    nextPageToken: page?.has_more && page.cursor ? page.cursor : null,
  }
}
