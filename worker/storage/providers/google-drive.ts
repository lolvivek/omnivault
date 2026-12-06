import type { StorageProviderId } from '../../../shared/storage-types'
import { StorageError } from '../errors'
import { concatBytes, providerFetch, providerJson, readCapped, utf8, type Bytes } from '../http'
import type {
  ChangeSet,
  DownloadResult,
  ListOptions,
  ListResult,
  ProviderContext,
  ProviderIdentity,
  ProviderUsage,
  RemoteFile,
  StorageProvider,
  UploadInput,
} from '../types'

const ID: StorageProviderId = 'google-drive'
const API = 'https://www.googleapis.com/drive/v3'
const UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3'
const FOLDER_MIME = 'application/vnd.google-apps.folder'
const FIELDS = 'id,name,mimeType,size,modifiedTime,createdTime,parents,webViewLink'

/**
 * Google's native documents (Docs, Sheets, Slides) have no byte stream of their
 * own: they are exported. Everything else downloads with `alt=media`.
 */
const EXPORT_AS: Record<string, string> = {
  'application/vnd.google-apps.document': 'application/pdf',
  'application/vnd.google-apps.spreadsheet': 'application/pdf',
  'application/vnd.google-apps.presentation': 'application/pdf',
  'application/vnd.google-apps.drawing': 'image/png',
}

interface DriveFile {
  id: string
  name?: string
  mimeType?: string
  size?: string
  modifiedTime?: string
  createdTime?: string
  parents?: string[]
  webViewLink?: string
  trashed?: boolean
}

interface DriveList {
  files?: DriveFile[]
  nextPageToken?: string
}

interface DriveChange {
  fileId?: string
  removed?: boolean
  file?: DriveFile
}

interface DriveChangeList {
  changes?: DriveChange[]
  nextPageToken?: string
  newStartPageToken?: string
}

function auth(ctx: ProviderContext): Record<string, string> {
  return { Authorization: `Bearer ${ctx.accessToken}`, Accept: 'application/json' }
}

function normalize(raw: DriveFile): RemoteFile {
  const mimeType = raw.mimeType ?? null
  return {
    id: raw.id,
    name: raw.name ?? 'Untitled',
    mimeType,
    sizeBytes: mimeType === FOLDER_MIME || !raw.size ? null : Number(raw.size),
    isFolder: mimeType === FOLDER_MIME,
    modifiedAt: raw.modifiedTime ?? raw.createdTime ?? null,
    parentId: raw.parents?.[0] ?? null,
    webUrl: raw.webViewLink ?? null,
  }
}

/** `'` and `\` are Drive query syntax, so they cannot be passed through raw. */
function escapeQuery(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
}

function quote(value: string): string {
  return `'${escapeQuery(value)}'`
}

function folderParams(parentId: string | null): URLSearchParams {
  const params = new URLSearchParams({
    fields: `nextPageToken,files(${FIELDS})`,
    pageSize: '100',
    spaces: 'drive',
    orderBy: 'folder,name',
  })
  if (parentId) params.set('q', `(${quote(parentId)} in parents) and trashed = false`)
  else params.set('q', "'root' in parents and trashed = false")
  return params
}

function multipart(
  metadata: Record<string, unknown>,
  mimeType: string,
  bytes: Bytes,
): { boundary: string; body: Bytes } {
  const boundary = `omnivault${crypto.randomUUID().replace(/-/g, '')}`
  return {
    boundary,
    body: concatBytes([
      utf8(
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
          `${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`,
      ),
      bytes,
      utf8(`\r\n--${boundary}--`),
    ]),
  }
}

export const googleDriveProvider: StorageProvider = {
  id: ID,

  async getIdentity(ctx): Promise<ProviderIdentity> {
    const about = await providerJson<{
      user?: { emailAddress?: string; displayName?: string; permissionId?: string }
    }>(ID, `${API}/about?fields=user(emailAddress,displayName,permissionId)`, { headers: auth(ctx) })

    const user = about?.user ?? {}
    return {
      accountId: user.permissionId ?? user.emailAddress ?? 'unknown',
      accountEmail: user.emailAddress ?? null,
      accountName: user.displayName ?? user.emailAddress ?? null,
    }
  },

  async getUsage(ctx): Promise<ProviderUsage> {
    const about = await providerJson<{
      storageQuota?: { limit?: string; usage?: string }
    }>(ID, `${API}/about?fields=storageQuota(limit,usage)`, { headers: auth(ctx) })

    const quota = about?.storageQuota
    // A Drive with no `limit` is a Workspace account with pooled storage. That
    // is unknown, not zero, so it is reported as null.
    return {
      usedBytes: quota?.usage ? Number(quota.usage) : null,
      totalBytes: quota?.limit ? Number(quota.limit) : null,
    }
  },

  async listFiles(ctx, options: ListOptions): Promise<ListResult> {
    if (options.search) {
      const params = new URLSearchParams({
        q: `name contains ${quote(options.search)} and trashed = false`,
        fields: `nextPageToken,files(${FIELDS})`,
        pageSize: String(options.pageSize),
      })
      if (options.pageToken) params.set('pageToken', options.pageToken)
      const page = await providerJson<DriveList>(ID, `${API}/files?${params}`, { headers: auth(ctx) })
      return {
        files: (page?.files ?? []).map(normalize),
        nextPageToken: page?.nextPageToken ?? null,
      }
    }

    const params = folderParams(options.folderId)
    params.set('pageSize', String(options.pageSize))
    if (options.pageToken) params.set('pageToken', options.pageToken)

    const page = await providerJson<DriveList>(ID, `${API}/files?${params}`, { headers: auth(ctx) })
    return { files: (page?.files ?? []).map(normalize), nextPageToken: page?.nextPageToken ?? null }
  },

  async getFileMetadata(ctx, fileId): Promise<RemoteFile> {
    const file = await providerJson<DriveFile>(
      ID,
      `${API}/files/${encodeURIComponent(fileId)}?fields=${FIELDS}`,
      { headers: auth(ctx) },
    )
    return normalize(file)
  },

  async createFolder(ctx, name, parentId): Promise<RemoteFile> {
    const file = await providerJson<DriveFile>(ID, `${API}/files?fields=${FIELDS}`, {
      method: 'POST',
      headers: { ...auth(ctx), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name,
        mimeType: FOLDER_MIME,
        parents: [parentId ?? 'root'],
      }),
    })
    return normalize(file)
  },

  async uploadFile(ctx, input: UploadInput): Promise<RemoteFile> {
    const form = multipart(
      {
        name: input.name,
        parents: [input.parentId ?? 'root'],
        ...(input.mimeType ? { mimeType: input.mimeType } : {}),
      },
      input.mimeType || 'application/octet-stream',
      input.bytes,
    )
    const file = await providerJson<DriveFile>(
      ID,
      `${UPLOAD_API}/files?uploadType=multipart&fields=${FIELDS}`,
      {
        method: 'POST',
        headers: {
          ...auth(ctx),
          'Content-Type': `multipart/related; boundary=${form.boundary}`,
        },
        body: form.body,
      },
    )
    return normalize(file)
  },

  async downloadFile(ctx, fileId): Promise<DownloadResult> {
    const meta = await this.getFileMetadata(ctx, fileId)
    if (meta.isFolder) {
      throw new StorageError('unsupported_operation', 'A folder cannot be downloaded as a file.', 400, {
        provider: ID,
      })
    }

    const exportType = meta.mimeType ? EXPORT_AS[meta.mimeType] : undefined
    const url = exportType
      ? `${API}/files/${encodeURIComponent(fileId)}/export?mimeType=${encodeURIComponent(exportType)}`
      : `${API}/files/${encodeURIComponent(fileId)}?alt=media`

    const response = await providerFetch(ID, url, { headers: auth(ctx) })
    const bytes = await readCapped(response, 64 * 1024 * 1024)
    return {
      bytes,
      name: exportType ? `${meta.name}.pdf` : meta.name,
      mimeType: exportType ?? meta.mimeType,
    }
  },

  async deleteFile(ctx, fileId): Promise<void> {
    // Trash rather than destroy: a mis-click stays recoverable in Drive itself.
    await providerJson<DriveFile>(ID, `${API}/files/${encodeURIComponent(fileId)}?fields=id`, {
      method: 'PATCH',
      headers: { ...auth(ctx), 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashed: true }),
    })
  },

  async renameFile(ctx, fileId, name): Promise<RemoteFile> {
    const file = await providerJson<DriveFile>(
      ID,
      `${API}/files/${encodeURIComponent(fileId)}?fields=${FIELDS}`,
      {
        method: 'PATCH',
        headers: { ...auth(ctx), 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      },
    )
    return normalize(file)
  },

  async moveFile(ctx, fileId, parentId): Promise<RemoteFile> {
    const current = await this.getFileMetadata(ctx, fileId)
    const params = new URLSearchParams({
      addParents: parentId ?? 'root',
      fields: FIELDS,
    })
    if (current.parentId) params.set('removeParents', current.parentId)

    const file = await providerJson<DriveFile>(ID, `${API}/files/${encodeURIComponent(fileId)}?${params}`, {
      method: 'PATCH',
      headers: { ...auth(ctx), 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    })
    return normalize(file)
  },

  async copyFile(ctx, fileId, parentId): Promise<RemoteFile> {
    const source = await this.getFileMetadata(ctx, fileId)
    const file = await providerJson<DriveFile>(
      ID,
      `${API}/files/${encodeURIComponent(fileId)}/copy?fields=${FIELDS}`,
      {
        method: 'POST',
        headers: { ...auth(ctx), 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: source.name, parents: [parentId ?? 'root'] }),
      },
    )
    return normalize(file)
  },

  async listChanges(ctx, cursor): Promise<ChangeSet> {
    if (!cursor) {
      const start = await providerJson<{ startPageToken?: string }>(ID, `${API}/changes/startPageToken`, {
        headers: auth(ctx),
      })
      return { upserts: [], deletedIds: [], cursor: start?.startPageToken ?? null }
    }

    const params = new URLSearchParams({
      pageToken: cursor,
      pageSize: '100',
      includeRemoved: 'true',
      fields: `nextPageToken,newStartPageToken,changes(fileId,removed,file(${FIELDS},trashed))`,
    })
    const page = await providerJson<DriveChangeList>(ID, `${API}/changes?${params}`, {
      headers: auth(ctx),
    })

    const upserts: RemoteFile[] = []
    const deletedIds: string[] = []
    for (const change of page?.changes ?? []) {
      if (!change.fileId) continue
      if (change.removed || change.file?.trashed) deletedIds.push(change.fileId)
      else if (change.file) upserts.push(normalize(change.file))
    }

    return {
      upserts,
      deletedIds,
      cursor: page?.nextPageToken ?? page?.newStartPageToken ?? cursor,
    }
  },
}
