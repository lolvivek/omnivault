import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { SignJWT, exportJWK, generateKeyPair, type JWK } from 'jose'
import type { Profile, UserSettings } from '../shared/api-types'
import { handleRequest, type ApiEnv } from './app'

/**
 * These tests exercise the real request handler against a local stand-in for
 * Supabase (GoTrue + PostgREST). The stand-in returns rows only for the
 * authenticated user, the same way RLS policies do.
 *
 * The policies themselves live in SQL and can only be proven against a live
 * Supabase project; the project notes record that as pending.
 */

const USER_ID = '11111111-1111-4111-8111-111111111111'
const OTHER_ID = '22222222-2222-4222-8222-222222222222'

let baseUrl = ''
let signingKey: CryptoKey
let wrongKey: CryptoKey
let jwks: { keys: JWK[] }
let server: ReturnType<typeof createServer>

let profile: Profile
let settings: UserSettings

interface StubThread {
  id: string
  user_id: string
  title: string
  created_at: string
  updated_at: string
}

interface StubMessage {
  id: string
  user_id: string
  thread_id: string
  role: string
  content: string
  model: string | null
  created_at: string
}

interface StubAttachment {
  id: string
  user_id: string
  message_id: string
  name: string
  mime_type: string
  size_bytes: number
  storage_path: string
  created_at: string
}

interface StubProviderKey {
  id: string
  user_id: string
  provider: string
  model: string
  key_ciphertext: string
  key_hint: string
  base_url: string | null
  is_active: boolean
  updated_at: string
}

interface StubMemory {
  id: string
  user_id: string
  source: string
  name: string
  source_url: string
  preview: string
  content: string
  char_count: number
  created_at: string
}

let threads: StubThread[] = []
let messages: StubMessage[] = []
let attachments: StubAttachment[] = []
let providerKeys: StubProviderKey[] = []
let memories: StubMemory[] = []
let clock = 0
/** What the stand-in model endpoint answers with. */
let providerMode: 'sse' | 'empty' | 'page' = 'sse'

function nowIso(): string {
  clock += 1
  return new Date(Date.UTC(2026, 0, 1, 0, 0, 0, clock)).toISOString()
}

function defaultProfile(): Profile {
  return {
    id: USER_ID,
    display_name: 'Test User',
    avatar_url: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  }
}

function defaultSettings(): UserSettings {
  return {
    user_id: USER_ID,
    theme: 'system',
    locale: 'en',
    timezone: 'UTC',
    default_upload_privacy: 'private',
    notify_on_upload: true,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  }
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  if (chunks.length === 0) return {}
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
}

function idParam(url: URL, name: string): string {
  return (url.searchParams.get(name) ?? '').replace(/^eq\./, '')
}

async function supabaseStub(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', baseUrl)
  const authorization = req.headers.authorization ?? ''

  if (url.pathname === '/auth/v1/.well-known/jwks.json') {
    send(res, 200, jwks)
    return
  }

  if (url.pathname === '/auth/v1/user') {
    if (authorization === 'Bearer legacy-opaque-token') {
      send(res, 200, { id: USER_ID, email: 'user@example.com' })
      return
    }
    send(res, 401, { message: 'invalid claim: token is not a JWT' })
    return
  }

  if (url.pathname === '/rest/v1/profiles') {
    if (req.method === 'GET') {
      send(res, 200, idParam(url, 'id') === USER_ID ? [profile] : [])
      return
    }
    if (req.method === 'PATCH') {
      const patch = await readBody(req)
      profile = { ...profile, ...(patch as Partial<Profile>), updated_at: new Date().toISOString() }
      send(res, 200, [profile])
      return
    }
  }

  if (url.pathname === '/model/chat/completions') {
    if (providerMode === 'page') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end('<!DOCTYPE html><title>Page Not Found</title>')
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    if (providerMode === 'empty') {
      res.end('data: [DONE]\n\n')
      return
    }
    res.write('data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n')
    res.write('data: {"choices":[{"delta":{"content":" there"}}]}\n\n')
    res.write('data: [DONE]\n\n')
    res.end()
    return
  }

  if (url.pathname.startsWith('/storage/v1/object/authenticated/chat-attachments/')) {
    res.writeHead(200, { 'Content-Type': 'text/plain' })
    res.end('attachment body')
    return
  }

  if (url.pathname === '/rest/v1/chat_threads') {
    if (req.method === 'GET') {
      const wanted = url.searchParams.get('id')
      send(res, 200, wanted ? threads.filter((row) => row.id === wanted.replace(/^eq\./, '')) : threads)
      return
    }
    if (req.method === 'POST') {
      const body = await readBody(req)
      const thread: StubThread = {
        id: randomUUID(),
        user_id: USER_ID,
        title: typeof body.title === 'string' ? body.title : 'New chat',
        created_at: nowIso(),
        updated_at: nowIso(),
      }
      threads = [thread, ...threads]
      send(res, 200, [thread])
      return
    }
    if (req.method === 'DELETE') {
      const wanted = idParam(url, 'id')
      const removed = threads.filter((row) => row.id === wanted)
      threads = threads.filter((row) => row.id !== wanted)
      messages = messages.filter((row) => row.thread_id !== wanted)
      attachments = attachments.filter((row) => messages.some((message) => message.id === row.message_id))
      send(res, 200, removed)
      return
    }
  }

  if (url.pathname === '/rest/v1/chat_messages') {
    if (req.method === 'GET') {
      const wanted = idParam(url, 'thread_id')
      const rows = messages.filter((row) => row.thread_id === wanted)
      const descending = (url.searchParams.get('order') ?? '').includes('desc')
      send(res, 200, descending ? [...rows].reverse() : rows)
      return
    }
    if (req.method === 'POST') {
      const body = await readBody(req)
      const message: StubMessage = {
        id: randomUUID(),
        user_id: USER_ID,
        thread_id: String(body.thread_id ?? ''),
        role: String(body.role ?? 'user'),
        content: String(body.content ?? ''),
        model: typeof body.model === 'string' ? body.model : null,
        created_at: nowIso(),
      }
      messages.push(message)
      send(res, 200, [message])
      return
    }
  }

  if (url.pathname === '/rest/v1/chat_attachments') {
    if (req.method === 'GET') {
      const filter = url.searchParams.get('message_id') ?? ''
      const ids = filter
        .replace(/^in\.\(/, '')
        .replace(/\)$/, '')
        .split(',')
        .filter(Boolean)
      send(
        res,
        200,
        attachments.filter((row) => ids.includes(row.message_id)),
      )
      return
    }
    if (req.method === 'POST') {
      const body = await readBody(req)
      const rows = (Array.isArray(body) ? body : [body]) as Array<Record<string, unknown>>
      for (const row of rows) {
        attachments.push({
          id: randomUUID(),
          user_id: USER_ID,
          message_id: String(row.message_id ?? ''),
          name: String(row.name ?? ''),
          mime_type: String(row.mime_type ?? ''),
          size_bytes: Number(row.size_bytes ?? 0),
          storage_path: String(row.storage_path ?? ''),
          created_at: nowIso(),
        })
      }
      send(res, 200, [])
      return
    }
  }

  if (url.pathname === '/rest/v1/user_ai_keys') {
    const owner = idParam(url, 'user_id')
    const onlyActive = url.searchParams.get('is_active') === 'eq.true'
    const keyId = idParam(url, 'id')
    const owns = (key: StubProviderKey) => key.user_id === USER_ID && (!owner || owner === USER_ID)

    if (req.method === 'GET') {
      const rows = providerKeys
        .filter((key) => owns(key) && (!onlyActive || key.is_active) && (!keyId || key.id === keyId))
        .sort((a, b) => Number(b.is_active) - Number(a.is_active) || b.updated_at.localeCompare(a.updated_at))
      send(res, 200, url.searchParams.get('limit') === '1' ? rows.slice(0, 1) : rows)
      return
    }
    if (req.method === 'POST') {
      const body = await readBody(req)
      const row: StubProviderKey = {
        id: randomUUID(),
        user_id: USER_ID,
        provider: String(body.provider ?? ''),
        model: String(body.model ?? ''),
        key_ciphertext: String(body.key_ciphertext ?? ''),
        key_hint: String(body.key_hint ?? ''),
        base_url: typeof body.base_url === 'string' ? body.base_url : null,
        is_active: false,
        updated_at: nowIso(),
      }
      providerKeys.push(row)
      send(res, 201, [row])
      return
    }
    if (req.method === 'PATCH') {
      const patch = await readBody(req)
      const targets = providerKeys.filter((key) =>
        keyId ? key.id === keyId : onlyActive ? key.is_active : true,
      )
      for (const key of targets) {
        if (typeof patch.is_active === 'boolean') key.is_active = patch.is_active
        key.updated_at = nowIso()
      }
      send(res, 200, targets)
      return
    }
    if (req.method === 'DELETE') {
      const removed = providerKeys.filter((key) => (keyId ? key.id === keyId : owns(key)))
      providerKeys = providerKeys.filter((key) => !removed.includes(key))
      send(res, 200, removed)
      return
    }
  }

  if (url.pathname === '/rest/v1/vault_memories') {
    const owner = idParam(url, 'user_id')
    const memoryId = idParam(url, 'id')
    const sourceUrl = url.searchParams.get('source_url')?.replace(/^eq\./, '')
    const owns = (row: StubMemory) => row.user_id === USER_ID && (!owner || owner === USER_ID)

    if (req.method === 'GET') {
      send(
        res,
        200,
        memories.filter(owns).sort((a, b) => b.created_at.localeCompare(a.created_at)),
      )
      return
    }
    if (req.method === 'POST') {
      const body = await readBody(req)
      const row: StubMemory = {
        id: randomUUID(),
        user_id: USER_ID,
        source: String(body.source ?? ''),
        name: String(body.name ?? ''),
        source_url: String(body.source_url ?? ''),
        preview: String(body.preview ?? ''),
        content: String(body.content ?? ''),
        char_count: Number(body.char_count ?? 0),
        created_at: nowIso(),
      }
      memories.push(row)
      send(res, 201, [row])
      return
    }
    if (req.method === 'DELETE') {
      const removed = memories.filter((row) =>
        memoryId ? row.id === memoryId : sourceUrl ? row.source_url === sourceUrl : owns(row),
      )
      memories = memories.filter((row) => !removed.includes(row))
      send(res, 200, removed)
      return
    }
  }

  if (url.pathname === '/rest/v1/user_settings') {
    if (req.method === 'GET') {
      send(res, 200, idParam(url, 'user_id') === USER_ID ? [settings] : [])
      return
    }
    if (req.method === 'PATCH') {
      const patch = await readBody(req)
      settings = {
        ...settings,
        ...(patch as Partial<UserSettings>),
        updated_at: new Date().toISOString(),
      }
      send(res, 200, [settings])
      return
    }
  }

  send(res, 404, { message: `unhandled ${req.method ?? 'GET'} ${url.pathname}` })
}

function env(): ApiEnv {
  return {
    SUPABASE_URL: baseUrl,
    SUPABASE_ANON_KEY: 'anon-test-key',
    OPENAI_API_KEY: 'test-model-key',
    OPENAI_BASE_URL: `${baseUrl}/model`,
    CHAT_MODEL: 'test-model',
    AI_KEY_ENCRYPTION_SECRET: 'test-encryption-secret',
  }
}

async function token(
  options: { iss?: string; aud?: string; exp?: number; sub?: string; key?: CryptoKey } = {},
): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  return new SignJWT({ email: 'user@example.com' })
    .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
    .setIssuer(options.iss ?? `${baseUrl}/auth/v1`)
    .setAudience(options.aud ?? 'authenticated')
    .setSubject(options.sub ?? USER_ID)
    .setIssuedAt(now)
    .setExpirationTime(options.exp ?? now + 3600)
    .sign(options.key ?? signingKey)
}

function call(path: string, init: RequestInit = {}, apiEnv: ApiEnv = env()): Promise<Response> {
  return handleRequest(new Request(`http://localhost${path}`, init), apiEnv)
}

function authed(
  accessToken: string,
  path = '/api/me',
  init: RequestInit = {},
  apiEnv: ApiEnv = env(),
): Promise<Response> {
  return call(
    path,
    {
      ...init,
      headers: { Authorization: `Bearer ${accessToken}`, ...(init.headers ?? {}) },
    },
    apiEnv,
  )
}

beforeAll(async () => {
  const keys = await generateKeyPair('RS256', { extractable: true })
  const other = await generateKeyPair('RS256', { extractable: true })
  signingKey = keys.privateKey
  wrongKey = other.privateKey
  jwks = {
    keys: [{ ...(await exportJWK(keys.publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' }],
  }

  server = createServer((req, res) => {
    void supabaseStub(req, res).catch(() => {
      res.writeHead(500)
      res.end()
    })
  })

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()))
  })
})

beforeEach(() => {
  profile = defaultProfile()
  settings = defaultSettings()
  threads = []
  messages = []
  attachments = []
  providerKeys = []
  memories = []
  providerMode = 'sse'
  clock = 0
})

describe('public routes', () => {
  it('reports health without requiring a token', async () => {
    const response = await call('/api/health', {}, {})
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      ok: true,
      supabaseConfigured: false,
      serviceRoleKeyUsed: false,
    })
  })

  it('returns 404 for an unknown route', async () => {
    const response = await call('/api/does-not-exist')
    expect(response.status).toBe(404)
    expect(await response.json()).toMatchObject({ error: 'not_found' })
  })

  it('refuses protected routes when the server has no Supabase configuration', async () => {
    const response = await call('/api/me', {}, {})
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ error: 'server_not_configured' })
  })
})

describe('access token verification', () => {
  it('rejects a request with no bearer token', async () => {
    const response = await call('/api/me')
    expect(response.status).toBe(401)
    expect(response.headers.get('www-authenticate')).toBe('Bearer')
    expect(await response.json()).toMatchObject({ error: 'AUTH_REQUIRED', reason: 'missing_token' })
  })

  it('rejects a token signed by a key the project does not publish', async () => {
    const forged = await token({ key: wrongKey })
    const response = await authed(forged)
    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ error: 'AUTH_REQUIRED' })
  })

  it('rejects an expired token', async () => {
    const expired = await token({ exp: Math.floor(Date.now() / 1000) - 60 })
    const response = await authed(expired)
    expect(response.status).toBe(401)
  })

  it('rejects a token issued for a different project', async () => {
    const foreign = await token({ iss: 'https://other-project.supabase.co/auth/v1' })
    const response = await authed(foreign)
    expect(response.status).toBe(401)
  })

  it('rejects a token with the wrong audience', async () => {
    const wrongAudience = await token({ aud: 'service_role' })
    const response = await authed(wrongAudience)
    expect(response.status).toBe(401)
  })

  it('accepts a valid token and returns the server-verified identity', async () => {
    const response = await authed(await token())
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      user: { id: USER_ID, email: 'user@example.com' },
      profile: { id: USER_ID, display_name: 'Test User' },
      settings: { user_id: USER_ID, theme: 'system' },
      serverVerified: true,
    })
  })

  it('falls back to Supabase introspection for a legacy opaque token', async () => {
    const response = await authed('legacy-opaque-token')
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ user: { id: USER_ID }, serverVerified: true })
  })

  it('rejects unsupported methods on a protected route', async () => {
    const response = await authed(await token(), '/api/me', { method: 'PUT' })
    expect(response.status).toBe(405)
    expect(response.headers.get('allow')).toBe('GET, PATCH')
  })
})

describe('profile writes', () => {
  it('refuses a body that tries to choose the owner', async () => {
    const response = await authed(await token(), '/api/me', {
      method: 'PATCH',
      body: JSON.stringify({ user_id: OTHER_ID, display_name: 'Impostor' }),
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'owner_id_not_accepted' })
    expect(profile.display_name).toBe('Test User')
  })

  it('updates the display name of the signed-in user', async () => {
    const response = await authed(await token(), '/api/me', {
      method: 'PATCH',
      body: JSON.stringify({ display_name: '  Renamed User  ' }),
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ profile: { display_name: 'Renamed User' } })
  })

  it('rejects an avatar URL that is not https', async () => {
    const response = await authed(await token(), '/api/me', {
      method: 'PATCH',
      body: JSON.stringify({ avatar_url: 'javascript:alert(1)' }),
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'invalid_field_value', field: 'avatar_url' })
  })

  it('rejects fields the user may not edit', async () => {
    const response = await authed(await token(), '/api/me', {
      method: 'PATCH',
      body: JSON.stringify({ email: 'attacker@example.com' }),
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'unknown_field', field: 'email' })
  })

  it('rejects malformed JSON', async () => {
    const response = await authed(await token(), '/api/me', {
      method: 'PATCH',
      body: '{not json',
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'invalid_json' })
  })
})

describe('settings', () => {
  it('returns the caller settings', async () => {
    const response = await authed(await token(), '/api/settings')
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ settings: { theme: 'system', locale: 'en' } })
  })

  it('rejects an invalid theme', async () => {
    const response = await authed(await token(), '/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({ theme: 'neon' }),
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'invalid_field_value', field: 'theme' })
  })

  it('rejects a client-supplied owner id', async () => {
    const response = await authed(await token(), '/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({ user_id: OTHER_ID, theme: 'dark' }),
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'owner_id_not_accepted' })
  })

  it('saves valid settings', async () => {
    const response = await authed(await token(), '/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({ theme: 'dark', locale: 'bn', notify_on_upload: false }),
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      settings: { theme: 'dark', locale: 'bn', notify_on_upload: false },
    })
  })

  it('rejects an empty patch', async () => {
    const response = await authed(await token(), '/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({}),
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'no_valid_fields' })
  })
})

describe('account isolation probe', () => {
  it('returns zero rows when the caller requests another account', async () => {
    const response = await authed(await token(), `/api/probe/profile?id=${OTHER_ID}`)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      requestedId: OTHER_ID,
      callerId: USER_ID,
      isSelf: false,
      rowCount: 0,
      rows: [],
      enforcedBy: 'row_level_security',
    })
  })

  it('returns the caller row for their own id', async () => {
    const response = await authed(await token(), `/api/probe/profile?id=${USER_ID}`)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ isSelf: true, rowCount: 1 })
  })

  it('rejects a malformed id', async () => {
    const response = await authed(await token(), '/api/probe/profile?id=not-a-uuid')
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'invalid_id' })
  })
})

describe('chat', () => {
  async function newThread(accessToken: string): Promise<string> {
    const response = await authed(accessToken, '/api/chat/threads', {
      method: 'POST',
      body: JSON.stringify({ title: 'Test chat' }),
    })
    const body = (await response.json()) as { thread: { id: string } }
    return body.thread.id
  }

  it('rejects the chat routes without a token', async () => {
    expect((await call('/api/chat/threads')).status).toBe(401)
    expect((await call(`/api/chat/threads/${randomUUID()}/messages`)).status).toBe(401)
    expect((await call(`/api/chat/threads/${randomUUID()}`, { method: 'DELETE' })).status).toBe(401)
  })

  it('lists no threads for a fresh account', async () => {
    const response = await authed(await token(), '/api/chat/threads')
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ threads: [] })
  })

  it('creates a thread owned by the caller', async () => {
    const response = await authed(await token(), '/api/chat/threads', {
      method: 'POST',
      body: JSON.stringify({ title: 'First chat' }),
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ thread: { title: 'First chat' } })
    expect(threads).toHaveLength(1)
    expect(threads[0]?.user_id).toBe(USER_ID)
  })

  it('refuses a thread that does not belong to the caller', async () => {
    const response = await authed(await token(), `/api/chat/threads/${randomUUID()}/messages`)
    expect(response.status).toBe(404)
    expect(await response.json()).toMatchObject({ error: 'thread_not_found' })
  })

  it('refuses to delete a thread that does not belong to the caller', async () => {
    const response = await authed(await token(), `/api/chat/threads/${randomUUID()}`, { method: 'DELETE' })
    expect(response.status).toBe(404)
  })

  it('rejects an attachment stored outside the caller folder', async () => {
    const accessToken = await token()
    const threadId = await newThread(accessToken)

    const response = await authed(accessToken, `/api/chat/threads/${threadId}/messages`, {
      method: 'POST',
      body: JSON.stringify({
        content: 'Read this',
        attachments: [
          {
            name: 'secret.png',
            mimeType: 'image/png',
            sizeBytes: 12,
            storagePath: `${OTHER_ID}/batch/secret.png`,
          },
        ],
      }),
    })

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'attachment_path_not_allowed' })
    expect(messages).toHaveLength(0)
  })

  it('rejects an attachment type the assistant cannot read', async () => {
    const accessToken = await token()
    const threadId = await newThread(accessToken)

    const response = await authed(accessToken, `/api/chat/threads/${threadId}/messages`, {
      method: 'POST',
      body: JSON.stringify({
        content: 'Summarise this',
        attachments: [
          {
            name: 'report.pdf',
            mimeType: 'application/pdf',
            sizeBytes: 100,
            storagePath: `${USER_ID}/batch/report.pdf`,
          },
        ],
      }),
    })

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'unsupported_attachment_type' })
  })

  it('rejects more than three attachments', async () => {
    const accessToken = await token()
    const threadId = await newThread(accessToken)
    const attachment = {
      name: 'a.txt',
      mimeType: 'text/plain',
      sizeBytes: 3,
      storagePath: `${USER_ID}/batch/a.txt`,
    }

    const response = await authed(accessToken, `/api/chat/threads/${threadId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: 'Four files', attachments: Array(4).fill(attachment) }),
    })

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'too_many_attachments' })
  })

  it('streams a reply and saves the assistant turn once', async () => {
    const accessToken = await token()
    const threadId = await newThread(accessToken)

    const response = await authed(accessToken, `/api/chat/threads/${threadId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: 'Hello there' }),
    })

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/event-stream')

    const text = await response.text()
    expect(text).toContain('"type":"delta"')
    expect(text).toContain('"type":"done"')
    expect(text).toContain('Hi there')

    expect(messages.filter((row) => row.role === 'user')).toHaveLength(1)
    expect(messages.filter((row) => row.role === 'assistant')).toHaveLength(1)
    expect(messages.find((row) => row.role === 'assistant')?.content).toBe('Hi there')
    expect(messages.find((row) => row.role === 'assistant')?.model).toBe('test-model')
  })

  it('stores uploaded text with the user turn when the caller owns the path', async () => {
    const accessToken = await token()
    const threadId = await newThread(accessToken)

    const response = await authed(accessToken, `/api/chat/threads/${threadId}/messages`, {
      method: 'POST',
      body: JSON.stringify({
        content: 'What does this file say?',
        attachments: [
          {
            name: 'notes.md',
            mimeType: 'text/markdown',
            sizeBytes: 15,
            storagePath: `${USER_ID}/batch/notes.md`,
          },
        ],
      }),
    })

    expect(response.status).toBe(200)
    await response.text()
    expect(attachments).toHaveLength(1)
    expect(attachments[0]?.storage_path).toBe(`${USER_ID}/batch/notes.md`)
  })

  it('answers 502 when the endpoint returns a page instead of a stream', async () => {
    const accessToken = await token()
    const threadId = await newThread(accessToken)
    providerMode = 'page'

    const response = await authed(accessToken, `/api/chat/threads/${threadId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: 'Hello' }),
    })

    // A wrong custom base URL answers 200 with an HTML page; it must not become
    // a saved, empty reply that looks like the assistant never answered.
    expect(response.status).toBe(502)
    expect(await response.json()).toMatchObject({ error: 'model_bad_response' })
    expect(messages.filter((row) => row.role === 'assistant')).toHaveLength(0)
  })

  it('reports an empty stream instead of saving a blank assistant turn', async () => {
    const accessToken = await token()
    const threadId = await newThread(accessToken)
    providerMode = 'empty'

    const response = await authed(accessToken, `/api/chat/threads/${threadId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: 'Hello' }),
    })

    expect(response.status).toBe(200)
    expect(await response.text()).toContain('"type":"error"')
    expect(messages.filter((row) => row.role === 'assistant')).toHaveLength(0)
  })

  it('answers 503 instead of a broken stream when no model key is configured', async () => {
    const accessToken = await token()
    const threadId = await newThread(accessToken)
    const withoutKey: ApiEnv = { ...env(), OPENAI_API_KEY: undefined }

    const response = await authed(
      accessToken,
      `/api/chat/threads/${threadId}/messages`,
      { method: 'POST', body: JSON.stringify({ content: 'Hello' }) },
      withoutKey,
    )

    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ error: 'model_not_configured' })
    expect(messages).toHaveLength(0)
  })
})

describe('model provider keys', () => {
  const KEY = 'sk-test-key-0123456789'

  async function newThread(accessToken: string): Promise<string> {
    const response = await authed(accessToken, '/api/chat/threads', {
      method: 'POST',
      body: JSON.stringify({ title: 'Key chat' }),
    })
    const body = (await response.json()) as { thread: { id: string } }
    return body.thread.id
  }

  async function addKey(
    accessToken: string,
    body: Record<string, unknown> = { provider: 'openai', model: 'my-model', apiKey: KEY },
  ): Promise<{ id: string; active: boolean }> {
    const response = await authed(accessToken, '/api/chat/provider', {
      method: 'POST',
      body: JSON.stringify(body),
    })
    expect(response.status).toBe(200)
    const saved = (await response.json()) as { key: { id: string; active: boolean } }
    return saved.key
  }

  it('reports no keys for a fresh account', async () => {
    const response = await authed(await token(), '/api/chat/provider')
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ keys: [], keyStorageReady: true })
  })

  it('refuses to save a key when the server has no encryption secret', async () => {
    const withoutSecret: ApiEnv = { ...env(), AI_KEY_ENCRYPTION_SECRET: undefined }
    const response = await authed(
      await token(),
      '/api/chat/provider',
      { method: 'POST', body: JSON.stringify({ provider: 'openai', apiKey: KEY }) },
      withoutSecret,
    )

    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ error: 'key_storage_not_configured' })
    expect(providerKeys).toHaveLength(0)
  })

  it('rejects an unknown provider', async () => {
    const response = await authed(await token(), '/api/chat/provider', {
      method: 'POST',
      body: JSON.stringify({ provider: 'acme', apiKey: KEY }),
    })

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'invalid_provider' })
  })

  it('accepts Claude and Gemini keys and stores their catalog provider', async () => {
    const accessToken = await token()

    for (const [provider, model] of [
      ['anthropic', 'claude-sonnet-4-5'],
      ['google', 'gemini-3.8-flash'],
    ] as const) {
      const response = await authed(accessToken, '/api/chat/provider', {
        method: 'POST',
        body: JSON.stringify({ provider, model, apiKey: KEY }),
      })

      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ key: { provider, model } })
    }
  })

  it('rejects a key that contains spaces', async () => {
    const response = await authed(await token(), '/api/chat/provider', {
      method: 'POST',
      body: JSON.stringify({ provider: 'openai', apiKey: 'sk-test key 0123456789' }),
    })

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'invalid_api_key' })
  })

  it('tests a saved key against its endpoint and reports the round trip', async () => {
    const accessToken = await token()
    const saved = await addKey(accessToken)

    const response = await authed(accessToken, `/api/chat/provider/${saved.id}/test`, { method: 'POST' })
    expect(response.status).toBe(200)

    const body = (await response.json()) as Record<string, unknown>
    expect(body).toMatchObject({ ok: true, provider: 'openai', model: 'my-model' })
    expect(typeof body.latencyMs).toBe('number')
    expect(JSON.stringify(body)).not.toContain(KEY)
  })

  it('names an endpoint the provider does not serve instead of calling it a failure', async () => {
    const accessToken = await token()
    const saved = await addKey(accessToken, {
      provider: 'custom',
      model: 'my-model',
      apiKey: KEY,
      baseUrl: `${baseUrl}/missing`,
    })

    const withoutOverride: ApiEnv = { ...env(), OPENAI_BASE_URL: undefined }
    const response = await authed(
      accessToken,
      `/api/chat/provider/${saved.id}/test`,
      { method: 'POST' },
      withoutOverride,
    )

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ ok: false, error: 'model_not_found', status: 404 })
  })

  it('refuses to test a key it cannot decrypt', async () => {
    const accessToken = await token()
    const saved = await addKey(accessToken)

    // A rotated secret makes every key saved under the old one unreadable.
    const rotated: ApiEnv = { ...env(), AI_KEY_ENCRYPTION_SECRET: 'a-different-encryption-secret' }
    const response = await authed(
      accessToken,
      `/api/chat/provider/${saved.id}/test`,
      { method: 'POST' },
      rotated,
    )

    expect(response.status).toBe(502)
    expect(await response.json()).toMatchObject({ error: 'model_key_unreadable' })
  })

  it('stores the first key encrypted, active and never returns it', async () => {
    const accessToken = await token()
    const saved = await addKey(accessToken)

    expect(saved.active).toBe(true)

    const list = (await (await authed(accessToken, '/api/chat/provider')).json()) as {
      keys: Array<Record<string, unknown>>
    }
    expect(list.keys).toHaveLength(1)
    expect(list.keys[0]).toMatchObject({
      provider: 'openai',
      model: 'my-model',
      baseUrl: 'https://api.openai.com/v1',
      hint: '6789',
      active: true,
    })
    expect(JSON.stringify(list)).not.toContain(KEY)

    expect(providerKeys[0]?.key_ciphertext).toBeTruthy()
    expect(providerKeys[0]?.key_ciphertext).not.toContain(KEY)
  })

  it('keeps several keys and answers on the active one', async () => {
    const accessToken = await token()
    const first = await addKey(accessToken, { provider: 'openai', model: 'first-model', apiKey: KEY })
    const second = await addKey(accessToken, {
      provider: 'openai',
      model: 'second-model',
      apiKey: 'sk-second-key-9876543210',
    })

    expect(first.active).toBe(true)
    expect(second.active).toBe(false)

    const activate = await authed(accessToken, `/api/chat/provider/${second.id}/active`, {
      method: 'POST',
    })
    expect(activate.status).toBe(200)
    expect(await activate.json()).toMatchObject({ key: { id: second.id, active: true } })
    expect(providerKeys.filter((key) => key.is_active)).toHaveLength(1)

    const threadId = await newThread(accessToken)
    const response = await authed(accessToken, `/api/chat/threads/${threadId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: 'Hello there' }),
    })

    expect(response.status).toBe(200)
    expect(await response.text()).toContain('Hi there')
    expect(messages.find((row) => row.role === 'assistant')?.model).toBe('second-model')
  })

  it('deletes one key and leaves the rest', async () => {
    const accessToken = await token()
    const first = await addKey(accessToken, { provider: 'freebuff', apiKey: KEY })
    const second = await addKey(accessToken, { provider: 'openai', apiKey: KEY })

    const response = await authed(accessToken, `/api/chat/provider/${first.id}`, { method: 'DELETE' })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ deleted: true, wasActive: true })

    const list = (await (await authed(accessToken, '/api/chat/provider')).json()) as {
      keys: Array<{ id: string }>
    }
    expect(list.keys.map((key) => key.id)).toEqual([second.id])
  })

  it('returns 404 for a key that is not this account', async () => {
    const accessToken = await token()

    const remove = await authed(accessToken, `/api/chat/provider/${randomUUID()}`, {
      method: 'DELETE',
    })
    expect(remove.status).toBe(404)

    const activate = await authed(accessToken, `/api/chat/provider/${randomUUID()}/active`, {
      method: 'POST',
    })
    expect(activate.status).toBe(404)
  })

  it('rejects a custom provider with no endpoint', async () => {
    const response = await authed(await token(), '/api/chat/provider', {
      method: 'POST',
      body: JSON.stringify({ provider: 'custom', model: 'my-model', apiKey: KEY }),
    })

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'invalid_field_value', field: 'baseUrl' })
  })

  it('runs a reply against a custom endpoint', async () => {
    const accessToken = await token()
    const endpoint = `${baseUrl}/model`

    const save = await authed(accessToken, '/api/chat/provider', {
      method: 'POST',
      body: JSON.stringify({
        provider: 'custom',
        model: 'my-model',
        baseUrl: `${endpoint}/`,
        apiKey: KEY,
      }),
    })

    expect(save.status).toBe(200)
    expect(await save.json()).toMatchObject({
      key: { provider: 'custom', baseUrl: endpoint },
    })

    const threadId = await newThread(accessToken)
    const withoutOverride: ApiEnv = { ...env(), OPENAI_BASE_URL: undefined }
    const response = await authed(
      accessToken,
      `/api/chat/threads/${threadId}/messages`,
      { method: 'POST', body: JSON.stringify({ content: 'Hello there' }) },
      withoutOverride,
    )

    expect(response.status).toBe(200)
    expect(await response.text()).toContain('Hi there')
    expect(messages.find((row) => row.role === 'assistant')?.model).toBe('my-model')
  })

  it('rejects the provider route without a token', async () => {
    expect((await call('/api/chat/provider')).status).toBe(401)
  })
})

describe('assistant memory', () => {
  it('rejects a link from a provider it cannot read', async () => {
    const accessToken = await token()

    const response = await authed(accessToken, '/api/storage/memory', {
      method: 'POST',
      body: JSON.stringify({ url: 'https://example.com/notes.txt' }),
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'unsupported_host' })
    expect(memories).toHaveLength(0)
  })

  it('rejects an http link, a client-supplied owner and extra fields', async () => {
    const accessToken = await token()

    const insecure = await authed(accessToken, '/api/storage/memory', {
      method: 'POST',
      body: JSON.stringify({ url: 'http://docs.google.com/document/d/abc1234567890/edit' }),
    })
    expect(insecure.status).toBe(400)
    expect(await insecure.json()).toMatchObject({ error: 'invalid_url' })

    const owned = await authed(accessToken, '/api/storage/memory', {
      method: 'POST',
      body: JSON.stringify({ url: 'https://www.dropbox.com/s/abc/notes.txt', user_id: USER_ID }),
    })
    expect(owned.status).toBe(400)

    const extra = await authed(accessToken, '/api/storage/memory', {
      method: 'POST',
      body: JSON.stringify({ url: 'https://www.dropbox.com/s/abc/notes.txt', label: 'x' }),
    })
    expect(extra.status).toBe(400)
    expect(await extra.json()).toMatchObject({ error: 'unknown_field' })
    expect(memories).toHaveLength(0)
  })

  it('lists and removes only this account’s files', async () => {
    memories.push({
      id: randomUUID(),
      user_id: USER_ID,
      source: 'dropbox',
      name: 'notes.txt',
      source_url: 'https://dl.dropboxusercontent.com/s/abc/notes.txt?dl=1',
      preview: 'Remember this.',
      content: 'Remember this.',
      char_count: 14,
      created_at: nowIso(),
    })

    const accessToken = await token()
    const list = (await (await authed(accessToken, '/api/storage/memory')).json()) as {
      memories: Array<{ id: string; name: string; chars: number; source: string }>
    }
    expect(list.memories.map((row) => row.name)).toEqual(['notes.txt'])
    expect(list.memories[0]?.source).toBe('dropbox')
    expect(list.memories[0]?.chars).toBe(14)
    // The text itself never reaches the browser.
    expect(list.memories[0]).not.toHaveProperty('content')

    const remove = await authed(accessToken, `/api/storage/memory/${list.memories[0]?.id}`, {
      method: 'DELETE',
    })
    expect(remove.status).toBe(200)
    expect(memories).toHaveLength(0)
  })

  it('requires a token', async () => {
    expect((await call('/api/storage/memory')).status).toBe(401)
  })
})
