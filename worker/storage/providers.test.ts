import { afterEach, describe, expect, it, vi } from 'vitest'
import { dropboxProvider } from './providers/dropbox'
import { googleDriveProvider } from './providers/google-drive'
import { oneDriveProvider } from './providers/onedrive'

/**
 * These tests replace `fetch` with a scripted responder: they prove how each
 * adapter builds a request and maps a provider response, not that the provider
 * is reachable or that the owner's OAuth app is approved. Real provider
 * integration is a separate, credentialed check.
 */

interface RecordedCall {
  url: URL
  method: string
  headers: Headers
  body: string | null
}

let calls: RecordedCall[] = []

function stubFetch(responder: (url: URL, init: RequestInit) => Response): void {
  calls = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const url = new URL(raw)
    calls.push({
      url,
      method: init.method ?? 'GET',
      headers: new Headers(init.headers),
      body: typeof init.body === 'string' ? init.body : null,
    })
    return responder(url, init)
  })
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
  calls = []
})

const ctx = { accessToken: 'provider-access-token' }
const options = { folderId: null, search: null, pageToken: null, pageSize: 100 }

describe('Google Drive adapter', () => {
  it('lists the root folder and normalises files and folders', async () => {
    stubFetch(() =>
      json({
        nextPageToken: 'page-2',
        files: [
          { id: 'folder-1', name: 'Photos', mimeType: 'application/vnd.google-apps.folder' },
          {
            id: 'file-1',
            name: 'holiday.png',
            mimeType: 'image/png',
            size: '2048',
            modifiedTime: '2026-01-01T00:00:00.000Z',
            parents: ['root'],
            webViewLink: 'https://drive.google.com/file/d/file-1',
          },
        ],
      }),
    )

    const page = await googleDriveProvider.listFiles(ctx, options)

    expect(calls[0].url.origin).toBe('https://www.googleapis.com')
    expect(calls[0].url.pathname).toBe('/drive/v3/files')
    expect(calls[0].url.searchParams.get('q')).toBe("'root' in parents and trashed = false")
    expect(calls[0].headers.get('Authorization')).toBe('Bearer provider-access-token')

    expect(page.nextPageToken).toBe('page-2')
    expect(page.files[0]).toMatchObject({ id: 'folder-1', isFolder: true, sizeBytes: null })
    expect(page.files[1]).toMatchObject({
      id: 'file-1',
      isFolder: false,
      sizeBytes: 2048,
      parentId: 'root',
    })
  })

  it('scopes a search to the folder and escapes an apostrophe', async () => {
    stubFetch(() => json({ files: [] }))

    await googleDriveProvider.listFiles(ctx, { ...options, folderId: 'folder-9' })
    expect(calls[0].url.searchParams.get('q')).toBe("('folder-9' in parents) and trashed = false")

    await googleDriveProvider.listFiles(ctx, { ...options, search: "O'Brien" })
    expect(calls[1].url.searchParams.get('q')).toBe("name contains 'O\\'Brien' and trashed = false")
  })

  it('exports a native Google document instead of requesting missing bytes', async () => {
    stubFetch((url) => {
      if (url.searchParams.get('alt') === 'media' || url.pathname.endsWith('/export')) {
        return new Response('pdf-bytes', { status: 200 })
      }
      return json({
        id: 'doc-1',
        name: 'Notes',
        mimeType: 'application/vnd.google-apps.document',
      })
    })

    const result = await googleDriveProvider.downloadFile(ctx, 'doc-1')

    expect(calls[1].url.pathname).toBe('/drive/v3/files/doc-1/export')
    expect(calls[1].url.searchParams.get('mimeType')).toBe('application/pdf')
    expect(result.name).toBe('Notes.pdf')
    expect(result.mimeType).toBe('application/pdf')
  })

  it('trashes on delete rather than destroying the file', async () => {
    stubFetch(() => json({ id: 'file-1' }))

    await googleDriveProvider.deleteFile(ctx, 'file-1')

    expect(calls[0].method).toBe('PATCH')
    expect(JSON.parse(calls[0].body ?? '{}')).toEqual({ trashed: true })
  })
})

describe('Dropbox adapter', () => {
  it('lists the root by path and uses path_lower as the unified id', async () => {
    stubFetch(() =>
      json({
        cursor: 'cursor-1',
        has_more: true,
        entries: [
          { '.tag': 'folder', name: 'Photos', path_lower: '/photos', path_display: '/Photos' },
          {
            '.tag': 'file',
            id: 'id:abc',
            name: 'a.jpg',
            path_lower: '/photos/a.jpg',
            path_display: '/Photos/a.jpg',
            size: 512,
            server_modified: '2026-01-02T00:00:00.000Z',
          },
        ],
      }),
    )

    const page = await dropboxProvider.listFiles(ctx, options)

    expect(JSON.parse(calls[0].body ?? '{}')).toMatchObject({
      path: '',
      recursive: false,
      include_deleted: false,
    })
    expect(page.nextPageToken).toBe('cursor-1')
    expect(page.files[0]).toMatchObject({ id: '/photos', isFolder: true })
    expect(page.files[1]).toMatchObject({
      id: '/photos/a.jpg',
      parentId: '/photos',
      sizeBytes: 512,
    })
  })

  it('addresses an upload by path with the API argument header', async () => {
    stubFetch(() =>
      json({
        '.tag': 'file',
        name: 'note.txt',
        path_lower: '/note.txt',
        path_display: '/note.txt',
        size: 5,
        server_modified: '2026-01-02T00:00:00.000Z',
      }),
    )

    const file = await dropboxProvider.uploadFile(ctx, {
      name: 'note.txt',
      parentId: null,
      mimeType: 'text/plain',
      bytes: new Uint8Array(new ArrayBuffer(5)),
    })

    expect(calls[0].url.host).toBe('content.dropboxapi.com')
    expect(JSON.parse(calls[0].headers.get('Dropbox-API-Arg') ?? '{}')).toMatchObject({
      path: '/note.txt',
    })
    expect(file.id).toBe('/note.txt')
  })

  it('reports an unknown Dropbox quota as null, not zero', async () => {
    stubFetch(() => json({ used: 1234, allocation: { '.tag': 'team', allocated: 999999 } }))

    const usage = await dropboxProvider.getUsage(ctx)

    expect(usage.usedBytes).toBe(1234)
    expect(usage.totalBytes).toBeNull()
  })
})

describe('OneDrive adapter', () => {
  it('lists children through Microsoft Graph and maps the folder facet', async () => {
    stubFetch(() =>
      json({
        value: [
          { id: 'i1', name: 'Photos', folder: { childCount: 2 }, parentReference: { id: 'root' } },
          {
            id: 'i2',
            name: 'a.png',
            size: 99,
            file: { mimeType: 'image/png' },
            lastModifiedDateTime: '2026-01-03T00:00:00Z',
            webUrl: 'https://onedrive.live.com/i2',
          },
        ],
      }),
    )

    const page = await oneDriveProvider.listFiles(ctx, options)

    expect(calls[0].url.host).toBe('graph.microsoft.com')
    expect(calls[0].url.pathname).toBe('/v1.0/me/drive/root/children')
    expect(page.files[0]).toMatchObject({ id: 'i1', isFolder: true })
    expect(page.files[1]).toMatchObject({ id: 'i2', sizeBytes: 99, mimeType: 'image/png' })
  })

  it('refuses a page link that is not a Microsoft Graph address', async () => {
    stubFetch(() => json({ value: [] }))

    await expect(
      oneDriveProvider.listFiles(ctx, { ...options, pageToken: 'https://evil.example/steal' }),
    ).rejects.toMatchObject({ code: 'invalid_request' })
    expect(calls).toHaveLength(0)
  })

  it('drops an untrusted nextLink rather than echoing it to the client', async () => {
    stubFetch(() =>
      json({
        value: [],
        '@odata.nextLink': 'https://evil.example/next',
      }),
    )

    const page = await oneDriveProvider.listFiles(ctx, options)
    expect(page.nextPageToken).toBeNull()
  })
})

describe('expired credentials', () => {
  it('maps a provider 401 to connection_expired for every adapter', async () => {
    for (const provider of [googleDriveProvider, dropboxProvider, oneDriveProvider]) {
      stubFetch(() => new Response('unauthorised', { status: 401 }))
      await expect(provider.listFiles(ctx, { ...options, folderId: 'x' })).rejects.toMatchObject({
        code: 'connection_expired',
      })
    }
  })
})
