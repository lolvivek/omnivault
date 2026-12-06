import { afterEach, describe, expect, it, vi } from 'vitest'
import { encryptBundle, runTransfer, type ConnectionRow } from './manager'

/**
 * A cross-provider transfer, end to end, over a fake network:
 *
 *   - PostgREST is a small in-memory stand-in under /rest/v1;
 *   - Google Drive and Dropbox answer with their real response shapes;
 *   - the real manager, token encryption and provider adapters all run.
 *
 * This proves the ordering the product depends on: an approval-free copy is
 * verified by reading it back, and a move deletes the source only afterwards.
 * It does not prove connectivity to Google or Dropbox themselves.
 */

const SECRET = 'test-encryption-secret-value'
const USER = '11111111-1111-4111-8111-111111111111'
const TRANSFER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const SOURCE_ACCOUNT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const DESTINATION_ACCOUNT = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const USER_TOKEN = 'user-access-token'

const env = {
  SUPABASE_URL: 'https://project.supabase.co',
  SUPABASE_ANON_KEY: 'anon-key',
  AI_KEY_ENCRYPTION_SECRET: SECRET,
}

interface Fake {
  transfer: Record<string, unknown>
  patches: Array<Record<string, unknown>>
  statusReads: number
  cancelAtStatusRead: number | null
  googleDeletes: number
  destinationDeletes: number
  uploads: number
  verifiedSize: number
  quota: { used: number; total: number }
}

function newFake(): Fake {
  return {
    transfer: {},
    patches: [],
    statusReads: 0,
    cancelAtStatusRead: null,
    googleDeletes: 0,
    destinationDeletes: 0,
    uploads: 0,
    verifiedSize: 12,
    quota: { used: 0, total: 100_000 },
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function postgrest(url: URL, method: string, body: string | null, fake: Fake): Response {
  if (method === 'POST') {
    const inserted = JSON.parse(body ?? '{}') as Record<string, unknown>
    fake.transfer = {
      id: TRANSFER_ID,
      source_account_id: inserted.source_account_id,
      destination_account_id: inserted.destination_account_id,
      source_file_id: inserted.source_file_id,
      file_name: inserted.file_name,
      size_bytes: inserted.size_bytes,
      mode: inserted.mode,
      status: inserted.status,
      progress: inserted.progress,
      destination_file_id: null,
      error: null,
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    }
    return json([{ ...fake.transfer }], 201)
  }

  if (method === 'PATCH') {
    const patch = JSON.parse(body ?? '{}') as Record<string, unknown>
    fake.patches.push(patch)
    Object.assign(fake.transfer, patch)
    return new Response(null, { status: 204 })
  }

  if (method === 'GET') {
    if (url.searchParams.get('select') === 'status') {
      fake.statusReads += 1
      if (fake.cancelAtStatusRead !== null && fake.statusReads >= fake.cancelAtStatusRead) {
        fake.transfer.status = 'cancelled'
      }
      return json([{ status: fake.transfer.status }])
    }
    return json([{ ...fake.transfer }])
  }

  return new Response('unexpected postgrest call', { status: 500 })
}

function install(fake: Fake, sourceToken: string, destinationToken: string): void {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const url = new URL(raw)
    const method = (init.method ?? 'GET').toUpperCase()
    const body = typeof init.body === 'string' ? init.body : null

    if (url.pathname.startsWith('/rest/v1/')) return postgrest(url, method, body, fake)

    if (url.hostname === 'www.googleapis.com') {
      expect(new Headers(init.headers).get('Authorization')).toBe(`Bearer ${sourceToken}`)

      if (url.pathname === '/drive/v3/files/source-1' && method === 'PATCH') {
        if (body?.includes('trashed')) fake.googleDeletes += 1
        return json({ id: 'source-1' })
      }
      if (url.pathname === '/drive/v3/files/source-1' && url.searchParams.get('alt') === 'media') {
        return new Response('hello world!', { status: 200 })
      }
      if (url.pathname === '/drive/v3/files/source-1') {
        return json({
          id: 'source-1',
          name: 'note.txt',
          mimeType: 'text/plain',
          size: '12',
          modifiedTime: '2026-01-01T00:00:00.000Z',
          parents: ['root'],
        })
      }
    }

    if (url.hostname === 'api.dropboxapi.com') {
      expect(new Headers(init.headers).get('Authorization')).toBe(`Bearer ${destinationToken}`)

      if (url.pathname === '/2/users/get_space_usage') {
        return json({
          used: fake.quota.used,
          allocation: { '.tag': 'individual', allocated: fake.quota.total },
        })
      }
      if (url.pathname === '/2/files/get_metadata') {
        return json({
          '.tag': 'file',
          name: 'note.txt',
          path_lower: '/note.txt',
          path_display: '/note.txt',
          size: fake.verifiedSize,
          server_modified: '2026-01-01T00:00:00.000Z',
        })
      }
      if (url.pathname === '/2/files/delete_v2') {
        fake.destinationDeletes += 1
        return json({ metadata: { '.tag': 'file', path_lower: '/note.txt' } })
      }
    }

    if (url.hostname === 'content.dropboxapi.com' && url.pathname === '/2/files/upload') {
      fake.uploads += 1
      return json({
        '.tag': 'file',
        name: 'note.txt',
        path_lower: '/note.txt',
        path_display: '/note.txt',
        size: 12,
        server_modified: '2026-01-01T00:00:00.000Z',
      })
    }

    return new Response(`unexpected request ${method} ${url.toString()}`, { status: 500 })
  })
}

function connection(overrides: Partial<ConnectionRow>): ConnectionRow {
  return {
    id: SOURCE_ACCOUNT,
    user_id: USER,
    provider: 'google-drive',
    account_id: 'google-account',
    account_email: 'owner@example.com',
    account_name: 'Owner',
    token_ciphertext: '',
    status: 'connected',
    last_error: null,
    last_synced_at: null,
    sync_cursor: null,
    used_bytes: null,
    total_bytes: null,
    created_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

async function connections(): Promise<{ source: ConnectionRow; destination: ConnectionRow }> {
  const expiresAt = new Date(Date.now() + 3_600_000).toISOString()
  const sourceToken = await encryptBundle(
    {
      accessToken: 'google-token',
      refreshToken: null,
      expiresAt,
      scope: null,
      tokenType: 'Bearer',
    },
    SECRET,
  )
  const destinationToken = await encryptBundle(
    {
      accessToken: 'dropbox-token',
      refreshToken: null,
      expiresAt,
      scope: null,
      tokenType: 'Bearer',
    },
    SECRET,
  )

  return {
    source: connection({ id: SOURCE_ACCOUNT, provider: 'google-drive', token_ciphertext: sourceToken }),
    destination: connection({
      id: DESTINATION_ACCOUNT,
      provider: 'dropbox',
      account_id: 'dropbox-account',
      token_ciphertext: destinationToken,
    }),
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('cross-provider transfer', () => {
  it('copies the bytes and verifies the copy at the destination', async () => {
    const fake = newFake()
    const { source, destination } = await connections()
    install(fake, 'google-token', 'dropbox-token')

    const transfer = await runTransfer(env, USER_TOKEN, USER, {
      sourceConnection: source,
      destinationConnection: destination,
      sourceFileId: 'source-1',
      destinationFolderId: null,
      mode: 'copy',
    })

    expect(transfer.status).toBe('completed')
    expect(transfer.progress).toBe(100)
    expect(transfer.destinationFileId).toBe('/note.txt')
    expect(transfer.fileName).toBe('note.txt')
    expect(fake.uploads).toBe(1)
    // A copy must never touch the source.
    expect(fake.googleDeletes).toBe(0)
    expect(fake.destinationDeletes).toBe(0)
    // Progress only ever moves forward through the recorded steps.
    expect(fake.patches.map((patch) => patch.progress)).toEqual([15, 30, 55, 80, 100])
  })

  it('deletes the source on a move, but only after the copy is verified', async () => {
    const fake = newFake()
    const { source, destination } = await connections()
    install(fake, 'google-token', 'dropbox-token')

    const transfer = await runTransfer(env, USER_TOKEN, USER, {
      sourceConnection: source,
      destinationConnection: destination,
      sourceFileId: 'source-1',
      destinationFolderId: null,
      mode: 'move',
    })

    expect(transfer.status).toBe('completed')
    expect(fake.uploads).toBe(1)
    expect(fake.googleDeletes).toBe(1)
  })

  it('keeps the original when the destination copy does not match', async () => {
    const fake = newFake()
    fake.verifiedSize = 999
    const { source, destination } = await connections()
    install(fake, 'google-token', 'dropbox-token')

    await expect(
      runTransfer(env, USER_TOKEN, USER, {
        sourceConnection: source,
        destinationConnection: destination,
        sourceFileId: 'source-1',
        destinationFolderId: null,
        mode: 'move',
      }),
    ).rejects.toMatchObject({ code: 'provider_error' })

    // The whole point: verification failed, so nothing was removed.
    expect(fake.googleDeletes).toBe(0)
    expect(fake.transfer.status).toBe('failed')
    expect(String(fake.transfer.error)).toContain('original was kept')
  })

  it('refuses a destination without room and never uploads', async () => {
    const fake = newFake()
    fake.quota = { used: 10, total: 12 }
    const { source, destination } = await connections()
    install(fake, 'google-token', 'dropbox-token')

    await expect(
      runTransfer(env, USER_TOKEN, USER, {
        sourceConnection: source,
        destinationConnection: destination,
        sourceFileId: 'source-1',
        destinationFolderId: null,
        mode: 'copy',
      }),
    ).rejects.toMatchObject({ code: 'quota_exceeded' })

    expect(fake.uploads).toBe(0)
    expect(fake.googleDeletes).toBe(0)
  })

  it('stops before the destructive step when the transfer is cancelled', async () => {
    const fake = newFake()
    // The second status read happens after the upload and before the source is
    // removed, which is exactly where a cancel has to be honoured.
    fake.cancelAtStatusRead = 2
    const { source, destination } = await connections()
    install(fake, 'google-token', 'dropbox-token')

    const transfer = await runTransfer(env, USER_TOKEN, USER, {
      sourceConnection: source,
      destinationConnection: destination,
      sourceFileId: 'source-1',
      destinationFolderId: null,
      mode: 'move',
    })

    expect(transfer.status).toBe('cancelled')
    expect(fake.uploads).toBe(1)
    expect(fake.googleDeletes).toBe(0)
  })

  it('rejects a folder, which is not transferred as a single file', async () => {
    const fake = newFake()
    const { source, destination } = await connections()
    install(fake, 'google-token', 'dropbox-token')
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const url = new URL(raw)
      const method = (init.method ?? 'GET').toUpperCase()
      if (url.pathname.startsWith('/rest/v1/')) {
        return postgrest(url, method, typeof init.body === 'string' ? init.body : null, fake)
      }
      // The source reports a folder instead of a file.
      return json({
        id: 'source-1',
        name: 'Photos',
        mimeType: 'application/vnd.google-apps.folder',
      })
    })

    await expect(
      runTransfer(env, USER_TOKEN, USER, {
        sourceConnection: source,
        destinationConnection: destination,
        sourceFileId: 'source-1',
        destinationFolderId: null,
        mode: 'copy',
      }),
    ).rejects.toMatchObject({ code: 'unsupported_operation' })

    expect(fake.uploads).toBe(0)
  })
})
