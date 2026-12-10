import { isPermissionLevel } from '../shared/agent-types'
import {
  createStructuredMemory,
  deleteStructuredMemory,
  listStructuredMemories,
  setMemoryPaused,
  updateStructuredMemory,
} from './routes/memory'
import { clearNotifications, listNotifications, markAllRead, markRead } from './routes/notifications'
import {
  cancelTask,
  createTask,
  decideTaskApproval,
  deleteTask,
  getTask,
  listTasks,
  pauseTask,
  retryTask,
  runTaskNow,
} from './routes/tasks'
import {
  browseStorageFiles,
  cancelStorageTransfer,
  completeStorageConnection,
  connectStorageProvider,
  copyStorageFile,
  createStorageFolder,
  createStorageTransfer,
  deleteStorageFile,
  disconnectStorageAccount,
  downloadStorageFile,
  listStorageAccounts,
  listStorageProviders,
  listStorageTransfers,
  searchStorage,
  storageAccountUsage,
  syncStorageAccount,
  updateStorageFile,
  uploadStorageFile,
} from './routes/storage'
import { stepBudget } from './security/permissions'
import { StorageError } from './storage/errors'
import type { StorageDbEnv } from './storage/manager'
// One PostgREST path and one error class, shared with every route module, so a
// database failure is recognised by the router's error handling.
import { describePostgrestFailure, PostgrestError, rest } from './services/supabase-rest'
import { toolsForLevel } from './services/tool-registry'
import { verifyAccessToken, type VerifiedUser } from './verify-token'
import { consumeRateLimit } from './security/rate-limit'
import { resolveSupabaseConfig } from '../shared/supabase-config'
import { findModelProvider, MODEL_PROVIDERS } from '../shared/providers'
import { agentAccessInstructions, findAgentSkill, isAgentAccessLevel } from '../shared/agent-skills'
import { decryptApiKey, encryptApiKey } from './key-vault'
import { MemorySourceError, readMemoryDocument } from './memory-source'
import {
  buildChatMessages,
  describeProviderFailure,
  openCompletion,
  ProviderError,
  ProviderTimeoutError,
  resolveProvider,
  streamDeltas,
  testProviderConnection,
  type ChatTurn,
  type StoredProvider,
} from './chat-provider'
import type {
  ChatAttachment,
  ChatMessage,
  ChatStreamEvent,
  ChatThread,
  KaggleQuota,
  MeResponse,
  NewChatAttachment,
  ProbeResponse,
  Project,
  Profile,
  ProfilePatch,
  MemoryDocument,
  ProviderKey,
  ProviderKeysResponse,
  SettingsPatch,
  UserSettings,
} from '../shared/api-types'

export interface ApiEnv {
  SUPABASE_URL?: string
  SUPABASE_ANON_KEY?: string
  /** Server-only model provider credentials; never sent to the browser. */
  OPENAI_API_KEY?: string
  OPENAI_BASE_URL?: string
  CHAT_MODEL?: string
  /** Server-only secret that encrypts keys saved by users. */
  AI_KEY_ENCRYPTION_SECRET?: string
  /**
   * Storage provider OAuth apps, owned by the platform owner. Server-only: a
   * client secret in the bundle would let any visitor impersonate the app.
   */
  APP_ORIGIN?: string
  GOOGLE_CLIENT_ID?: string
  GOOGLE_CLIENT_SECRET?: string
  DROPBOX_CLIENT_ID?: string
  DROPBOX_CLIENT_SECRET?: string
  ONEDRIVE_CLIENT_ID?: string
  ONEDRIVE_CLIENT_SECRET?: string
}

/**
 * The one list of server environment variables, and the only reader of them.
 *
 * The Vite dev server and the Vercel edge function each have a process
 * environment of their own, so this list used to be written out twice and
 * drifted: APP_ORIGIN was set locally and missing in production, which broke
 * every storage callback. Both entry points call `readApiEnv` now, and the
 * check below stops the typecheck when `ApiEnv` gains a key this list lacks.
 */
const API_ENV_KEYS = [
  'SUPABASE_URL',
  'SUPABASE_ANON_KEY',
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'CHAT_MODEL',
  'AI_KEY_ENCRYPTION_SECRET',
  'APP_ORIGIN',
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
  'DROPBOX_CLIENT_ID',
  'DROPBOX_CLIENT_SECRET',
  'ONEDRIVE_CLIENT_ID',
  'ONEDRIVE_CLIENT_SECRET',
] as const satisfies readonly (keyof ApiEnv)[]

type MissingApiEnvKey = Exclude<keyof ApiEnv, (typeof API_ENV_KEYS)[number]>

/** Compiles only while every key of ApiEnv is in API_ENV_KEYS. */
export const API_ENV_KEYS_ARE_COMPLETE: [MissingApiEnvKey] extends [never]
  ? true
  : ['Add this key to API_ENV_KEYS', MissingApiEnvKey] = true

export function readApiEnv(source: Record<string, string | undefined>): ApiEnv {
  const env: Record<string, string | undefined> = {}
  for (const key of API_ENV_KEYS) env[key] = source[key]
  return env as ApiEnv
}

type ConfiguredEnv = {
  SUPABASE_URL: string
  SUPABASE_ANON_KEY: string
  OPENAI_API_KEY?: string
  OPENAI_BASE_URL?: string
  CHAT_MODEL?: string
  AI_KEY_ENCRYPTION_SECRET?: string
}

const PROFILE_COLUMNS = 'id,display_name,avatar_url,created_at,updated_at'
const SETTINGS_COLUMNS =
  'user_id,theme,locale,timezone,default_upload_privacy,notify_on_upload,created_at,updated_at'
const THREAD_COLUMNS = 'id,title,project_id,created_at,updated_at'
const MESSAGE_COLUMNS = 'id,thread_id,role,content,model,created_at'
const ATTACHMENT_COLUMNS = 'id,message_id,name,mime_type,size_bytes,storage_path,created_at'
const PROVIDER_COLUMNS = 'id,provider,model,key_hint,base_url,is_active,updated_at'
const PROVIDER_KEY_COLUMNS = 'provider,model,key_ciphertext,base_url'
const PROJECT_COLUMNS = 'id,name,instructions,created_at,updated_at'
const KAGGLE_CONNECTION_COLUMNS = 'api_token_ciphertext,token_hint'
const MAX_MODEL_LENGTH = 120
const MAX_BASE_URL_LENGTH = 300
const MIN_API_KEY_LENGTH = 8
const MAX_API_KEY_LENGTH = 400
const API_KEY_PATTERN = new RegExp(`^\\S{${MIN_API_KEY_LENGTH},${MAX_API_KEY_LENGTH}}$`)
const SETTING_FIELDS = ['theme', 'locale', 'timezone', 'default_upload_privacy', 'notify_on_upload'] as const
const PROFILE_FIELDS = ['display_name', 'avatar_url'] as const
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_NAME_LENGTH = 120
const MAX_AVATAR_URL_LENGTH = 500
const MAX_LOCALE_LENGTH = 64
const MAX_PROJECT_INSTRUCTIONS = 12000
const KAGGLE_TOKEN_PATTERN = /^\S{16,4096}$/

const CHAT_BUCKET = 'chat-attachments'
const MAX_ATTACHMENTS = 3
const MAX_IMAGE_BYTES = 5 * 1024 * 1024
const MAX_TEXT_BYTES = 200 * 1024
const MAX_CONTENT_LENGTH = 8000
const MAX_REPLY_LENGTH = 24000
const MAX_CONTEXT_MESSAGES = 20
const MAX_CONTEXT_IMAGES = 4
const MAX_CONTEXT_IMAGE_BYTES = 12 * 1024 * 1024
const MAX_CONTEXT_TEXT_CHARS = 40000
const MAX_TEXT_CHARS_PER_FILE = 20000
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

interface ChatMessageRow {
  id: string
  thread_id: string
  role: 'user' | 'assistant'
  content: string
  model: string | null
  created_at: string
}

interface StoredProviderRow {
  id: string
  provider: string
  model: string
  key_ciphertext: string
  key_hint: string
  base_url: string | null
  is_active: boolean
  updated_at?: string
}

interface MemoryRow {
  id: string
  source: string
  name: string
  preview: string
  content?: string
  char_count: number
  created_at: string
}

interface StoredKaggleConnection {
  api_token_ciphertext: string
  token_hint: string
}

/**
 * Headers every API response carries. The Worker answers JSON and SSE only, so
 * a policy of `default-src 'none'` costs nothing and removes the app's API
 * origin as a place to load or frame anything.
 */
const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Content-Security-Policy':
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
}

/** Re-wraps a response so the security headers are added once, in one place. */
function secure(response: Response): Response {
  const headers = new Headers(response.headers)
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) headers.set(name, value)
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  })
}

function unauthorized(reason: string): Response {
  return new Response(
    JSON.stringify({
      error: 'AUTH_REQUIRED',
      reason,
      message: 'A valid Supabase access token is required.',
    }),
    {
      status: 401,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'WWW-Authenticate': 'Bearer',
      },
    },
  )
}

function methodNotAllowed(allowed: string[]): Response {
  return new Response(JSON.stringify({ error: 'method_not_allowed', allowed }), {
    status: 405,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      Allow: allowed.join(', '),
    },
  })
}

function ownerIdNotAccepted(): Response {
  return json(
    {
      error: 'owner_id_not_accepted',
      message: 'The owner is taken from the verified access token. Remove user_id from the request body.',
    },
    400,
  )
}

function invalidField(field: string): Response {
  return json({ error: 'invalid_field_value', field }, 400)
}

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * A model endpoint must be https, except on the loopback host, where a local
 * runner (Ollama, LM Studio) is normally plain http.
 */
function isAllowedEndpoint(value: string): boolean {
  try {
    const url = new URL(value)
    if (url.protocol === 'https:') return true
    if (url.protocol !== 'http:') return false
    return url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]'
  } catch {
    return false
  }
}

function isTextMime(mimeType: string): boolean {
  return mimeType.startsWith('text/') || mimeType === 'application/json'
}

async function readJsonObject(request: Request): Promise<Record<string, unknown> | Response> {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return json({ error: 'invalid_json' }, 400)
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return json({ error: 'invalid_body' }, 400)
  }
  return body as Record<string, unknown>
}

async function getMe(env: ConfiguredEnv, token: string, user: VerifiedUser): Promise<Response> {
  const id = encodeURIComponent(user.id)
  const profiles = (await rest(env, token, `profiles?id=eq.${id}&select=${PROFILE_COLUMNS}`)) as Profile[]
  const settings = (await rest(
    env,
    token,
    `user_settings?user_id=eq.${id}&select=${SETTINGS_COLUMNS}`,
  )) as UserSettings[]

  const payload: MeResponse = {
    user: { id: user.id, email: user.email ?? null },
    profile: profiles[0] ?? null,
    settings: settings[0] ?? null,
    serverVerified: true,
  }
  return json(payload)
}

async function updateMe(
  env: ConfiguredEnv,
  token: string,
  user: VerifiedUser,
  request: Request,
): Promise<Response> {
  const body = await readJsonObject(request)
  if (body instanceof Response) return body
  if ('user_id' in body || 'userId' in body || 'id' in body) return ownerIdNotAccepted()

  for (const key of Object.keys(body)) {
    if (!(PROFILE_FIELDS as readonly string[]).includes(key)) {
      return json({ error: 'unknown_field', field: key, allowed: PROFILE_FIELDS }, 400)
    }
  }

  const patch: ProfilePatch = {}

  if ('display_name' in body) {
    const value = body.display_name
    if (value === null) {
      patch.display_name = null
    } else if (typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed.length === 0 || trimmed.length > MAX_NAME_LENGTH) return invalidField('display_name')
      patch.display_name = trimmed
    } else {
      return invalidField('display_name')
    }
  }

  if ('avatar_url' in body) {
    const value = body.avatar_url
    if (value === null) {
      patch.avatar_url = null
    } else if (typeof value === 'string' && value.length <= MAX_AVATAR_URL_LENGTH && isHttpsUrl(value)) {
      patch.avatar_url = value
    } else {
      return invalidField('avatar_url')
    }
  }

  if (Object.keys(patch).length === 0) {
    return json({ error: 'no_valid_fields', allowed: PROFILE_FIELDS }, 400)
  }

  const rows = (await rest(env, token, `profiles?id=eq.${encodeURIComponent(user.id)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
    headers: { Prefer: 'return=representation' },
  })) as Profile[]

  return json({ profile: rows[0] ?? null })
}

async function getSettings(env: ConfiguredEnv, token: string, user: VerifiedUser): Promise<Response> {
  const rows = (await rest(
    env,
    token,
    `user_settings?user_id=eq.${encodeURIComponent(user.id)}&select=${SETTINGS_COLUMNS}`,
  )) as UserSettings[]
  return json({ settings: rows[0] ?? null })
}

function pickSettingsPatch(body: Record<string, unknown>): {
  patch: SettingsPatch
  invalid?: string
} {
  const patch: Record<string, unknown> = {}

  for (const field of SETTING_FIELDS) {
    if (!(field in body)) continue
    const value = body[field]

    switch (field) {
      case 'theme':
        if (value !== 'system' && value !== 'light' && value !== 'dark') return { patch: {}, invalid: field }
        break
      case 'default_upload_privacy':
        if (value !== 'private' && value !== 'unlisted') return { patch: {}, invalid: field }
        break
      case 'notify_on_upload':
        if (typeof value !== 'boolean') return { patch: {}, invalid: field }
        break
      default:
        if (typeof value !== 'string' || value.trim().length === 0 || value.length > MAX_LOCALE_LENGTH) {
          return { patch: {}, invalid: field }
        }
    }

    patch[field] = value
  }

  return { patch: patch as SettingsPatch }
}

async function updateSettings(
  env: ConfiguredEnv,
  token: string,
  user: VerifiedUser,
  request: Request,
): Promise<Response> {
  const body = await readJsonObject(request)
  if (body instanceof Response) return body
  if ('user_id' in body || 'userId' in body || 'id' in body) return ownerIdNotAccepted()

  for (const key of Object.keys(body)) {
    if (!(SETTING_FIELDS as readonly string[]).includes(key)) {
      return json({ error: 'unknown_field', field: key, allowed: SETTING_FIELDS }, 400)
    }
  }

  const { patch, invalid } = pickSettingsPatch(body)
  if (invalid) return invalidField(invalid)
  if (Object.keys(patch).length === 0) {
    return json({ error: 'no_valid_fields', allowed: SETTING_FIELDS }, 400)
  }

  const rows = (await rest(env, token, `user_settings?user_id=eq.${encodeURIComponent(user.id)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
    headers: { Prefer: 'return=representation' },
  })) as UserSettings[]

  return json({ settings: rows[0] ?? null })
}

/**
 * Developer check used by the Phase 1 verification tooling: asks the database for
 * a profile row the caller does not own. RLS must return zero rows.
 */
async function probeProfile(
  env: ConfiguredEnv,
  token: string,
  user: VerifiedUser,
  targetId: string | null,
): Promise<Response> {
  if (!targetId) return json({ error: 'missing_id' }, 400)
  if (!UUID_PATTERN.test(targetId)) return json({ error: 'invalid_id' }, 400)

  const rows = (await rest(
    env,
    token,
    `profiles?id=eq.${encodeURIComponent(targetId)}&select=id,display_name`,
  )) as Array<{ id: string; display_name: string | null }>

  const payload: ProbeResponse = {
    requestedId: targetId,
    callerId: user.id,
    isSelf: targetId === user.id,
    rowCount: rows.length,
    rows,
    enforcedBy: 'row_level_security',
  }
  return json(payload)
}

// ---------------------------------------------------------------------------
// Model provider key (user-owned)
// ---------------------------------------------------------------------------

function providerKeyView(row: StoredProviderRow): ProviderKey {
  return {
    id: row.id,
    provider: row.provider as ProviderKey['provider'],
    model: row.model,
    baseUrl: row.base_url ?? null,
    hint: row.key_hint ?? null,
    active: row.is_active === true,
    updatedAt: row.updated_at ?? null,
  }
}

async function listProviderKeys(env: ConfiguredEnv, token: string, user: VerifiedUser): Promise<Response> {
  const rows = (await rest(
    env,
    token,
    `user_ai_keys?user_id=eq.${encodeURIComponent(user.id)}&select=${PROVIDER_COLUMNS}&order=updated_at.desc`,
  )) as StoredProviderRow[]

  const payload: ProviderKeysResponse = {
    keys: rows.map((row) => providerKeyView(row)),
    keyStorageReady: (env.AI_KEY_ENCRYPTION_SECRET ?? '').trim().length > 0,
    platformModel: (env.OPENAI_API_KEY ?? '').trim() ? (env.CHAT_MODEL ?? '').trim() || 'gpt-4o-mini' : null,
  }
  return json(payload)
}

async function saveProvider(
  env: ConfiguredEnv,
  token: string,
  user: VerifiedUser,
  request: Request,
): Promise<Response> {
  const secret = (env.AI_KEY_ENCRYPTION_SECRET ?? '').trim()
  if (secret.length === 0) {
    return json(
      {
        error: 'key_storage_not_configured',
        message: 'Add AI_KEY_ENCRYPTION_SECRET to the server environment to save a model key.',
      },
      503,
    )
  }

  const body = await readJsonObject(request)
  if (body instanceof Response) return body

  for (const key of Object.keys(body)) {
    if (key !== 'provider' && key !== 'model' && key !== 'apiKey' && key !== 'baseUrl') {
      return json(
        { error: 'unknown_field', field: key, allowed: ['provider', 'model', 'apiKey', 'baseUrl'] },
        400,
      )
    }
  }

  const option = typeof body.provider === 'string' ? findModelProvider(body.provider) : undefined
  if (!option) {
    return json({ error: 'invalid_provider', allowed: MODEL_PROVIDERS.map((entry) => entry.id) }, 400)
  }

  // The custom provider supplies its own endpoint; a built-in provider may
  // still be pointed at a mirror. Either way the URL is stored with the key, so
  // a reply never depends on the catalog staying identical.
  const endpointInput = typeof body.baseUrl === 'string' ? body.baseUrl.trim().replace(/\/+$/, '') : ''
  const baseUrl = endpointInput || option.baseUrl
  if (baseUrl.length === 0) return invalidField('baseUrl')
  if (endpointInput.length > 0 || option.requiresEndpoint) {
    if (!isAllowedEndpoint(baseUrl) || baseUrl.length > MAX_BASE_URL_LENGTH) {
      return invalidField('baseUrl')
    }
  }

  const model = (typeof body.model === 'string' ? body.model.trim() : '') || option.defaultModel
  if (model.length === 0 || model.length > MAX_MODEL_LENGTH) return invalidField('model')

  const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : ''
  if (!API_KEY_PATTERN.test(apiKey)) {
    return json(
      {
        error: 'invalid_api_key',
        message: `The key must be ${MIN_API_KEY_LENGTH} to ${MAX_API_KEY_LENGTH} characters with no spaces.`,
      },
      400,
    )
  }

  // Only the last four characters survive in the clear, as a hint.
  const hint = apiKey.slice(-4)
  const rows = (await rest(env, token, 'user_ai_keys', {
    method: 'POST',
    body: JSON.stringify({
      user_id: user.id,
      provider: option.id,
      model,
      base_url: baseUrl,
      key_ciphertext: await encryptApiKey(apiKey, secret),
      key_hint: hint,
    }),
    headers: { Prefer: 'return=representation' },
  })) as StoredProviderRow[]

  const created = rows[0]
  if (!created) return json({ error: 'key_not_saved' }, 502)

  // The first key becomes the one replies use; later keys wait to be picked.
  const activeRows = (await rest(
    env,
    token,
    `user_ai_keys?user_id=eq.${encodeURIComponent(user.id)}&is_active=eq.true&select=id&limit=1`,
  )) as Array<{ id: string }>

  if (activeRows.length > 0) return json({ key: providerKeyView(created) })

  const activated = (await rest(env, token, `user_ai_keys?id=eq.${encodeURIComponent(created.id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ is_active: true }),
    headers: { Prefer: 'return=representation' },
  })) as StoredProviderRow[]

  return json({ key: providerKeyView(activated[0] ?? { ...created, is_active: true }) })
}

async function activateProviderKey(
  env: ConfiguredEnv,
  token: string,
  user: VerifiedUser,
  keyId: string,
): Promise<Response> {
  // One active key per account: clear the flag, then set it on this row.
  await rest(env, token, `user_ai_keys?user_id=eq.${encodeURIComponent(user.id)}&is_active=eq.true`, {
    method: 'PATCH',
    body: JSON.stringify({ is_active: false }),
    headers: { Prefer: 'return=minimal' },
  })

  const rows = (await rest(
    env,
    token,
    `user_ai_keys?id=eq.${encodeURIComponent(keyId)}&user_id=eq.${encodeURIComponent(user.id)}`,
    {
      method: 'PATCH',
      body: JSON.stringify({ is_active: true }),
      headers: { Prefer: 'return=representation' },
    },
  )) as StoredProviderRow[]

  if (!rows[0]) return json({ error: 'key_not_found' }, 404)
  return json({ key: providerKeyView(rows[0]) })
}

async function activatePlatformModel(
  env: ConfiguredEnv,
  token: string,
  user: VerifiedUser,
): Promise<Response> {
  if (!(env.OPENAI_API_KEY ?? '').trim()) {
    return json({ error: 'platform_model_unavailable', message: 'No platform model is configured.' }, 409)
  }

  await rest(env, token, `user_ai_keys?user_id=eq.${encodeURIComponent(user.id)}&is_active=eq.true`, {
    method: 'PATCH',
    body: JSON.stringify({ is_active: false }),
    headers: { Prefer: 'return=minimal' },
  })

  return json({ platformModel: (env.CHAT_MODEL ?? '').trim() || 'gpt-4o-mini' })
}

async function deleteProviderKey(
  env: ConfiguredEnv,
  token: string,
  user: VerifiedUser,
  keyId: string,
): Promise<Response> {
  const rows = (await rest(
    env,
    token,
    `user_ai_keys?id=eq.${encodeURIComponent(keyId)}&user_id=eq.${encodeURIComponent(user.id)}`,
    { method: 'DELETE', headers: { Prefer: 'return=representation' } },
  )) as StoredProviderRow[]

  if (!rows[0]) return json({ error: 'key_not_found' }, 404)
  return json({ deleted: true, wasActive: rows[0].is_active === true })
}

/**
 * Proves one saved key works before the user finds out mid-conversation. Each
 * answer names the single thing to change: a rejected key, an empty balance, a
 * model or endpoint the provider does not offer, a rate limit, or no answer at
 * all. A failed test is still a successful API call, so it returns 200.
 */
async function testProviderKey(
  env: ConfiguredEnv,
  token: string,
  user: VerifiedUser,
  keyId: string,
): Promise<Response> {
  // A test spends the user's provider credits, so it is metered per account.
  if (!consumeRateLimit(`provider-test:${user.id}`, 12, 60_000)) {
    return json({ error: 'rate_limited', message: 'Too many key tests. Wait a minute and try again.' }, 429)
  }

  const secret = (env.AI_KEY_ENCRYPTION_SECRET ?? '').trim()
  if (secret.length === 0) {
    return json(
      {
        error: 'key_storage_not_configured',
        message: 'Add AI_KEY_ENCRYPTION_SECRET to the server to test a saved key.',
      },
      503,
    )
  }

  const rows = (await rest(
    env,
    token,
    `user_ai_keys?id=eq.${encodeURIComponent(keyId)}&user_id=eq.${encodeURIComponent(
      user.id,
    )}&select=${PROVIDER_KEY_COLUMNS}&limit=1`,
  )) as StoredProviderRow[]

  const row = rows[0]
  if (!row) return json({ error: 'key_not_found' }, 404)

  const option = findModelProvider(row.provider)
  const apiKey = await decryptApiKey(row.key_ciphertext, secret)
  if (!option || !apiKey) {
    return json(
      {
        error: 'model_key_unreadable',
        message: 'This key can no longer be read. Delete it and add it again.',
      },
      502,
    )
  }

  const baseUrl = (
    (env.OPENAI_BASE_URL ?? '').trim() ||
    (row.base_url ?? '').trim() ||
    option.baseUrl
  ).replace(/\/+$/, '')
  const model = row.model || option.defaultModel
  const startedAt = Date.now()
  const answer = (extra: Record<string, unknown>): Response => json({ provider: option.id, model, ...extra })

  try {
    await testProviderConnection({ ok: true, apiKey, baseUrl, model, api: option.api })
    return answer({ ok: true, latencyMs: Date.now() - startedAt })
  } catch (cause) {
    if (cause instanceof ProviderTimeoutError) {
      return answer({
        ok: false,
        latencyMs: null,
        error: 'model_timeout',
        message: 'The provider did not answer within 15 seconds. Check the endpoint saved with this key.',
      })
    }
    if (cause instanceof ProviderError) {
      const failure = describeProviderFailure(cause.status, cause.detail)
      return answer({
        ok: false,
        latencyMs: null,
        error: failure.error,
        message: failure.message,
        status: failure.status,
      })
    }
    return answer({
      ok: false,
      latencyMs: null,
      error: 'model_unreachable',
      message: 'The endpoint could not be reached. Check the base URL and your network, then try again.',
    })
  }
}

// ---------------------------------------------------------------------------
// Projects: a project's instructions are applied to every thread created in it.
// ---------------------------------------------------------------------------

function projectView(row: Project): Project {
  return {
    id: row.id,
    name: row.name,
    instructions: row.instructions ?? '',
    created_at: row.created_at,
    updated_at: row.updated_at,
  }
}

async function listProjects(env: ConfiguredEnv, token: string, user: VerifiedUser): Promise<Response> {
  const projects = (await rest(
    env,
    token,
    `projects?user_id=eq.${encodeURIComponent(user.id)}&select=${PROJECT_COLUMNS}&order=updated_at.desc`,
  )) as Project[]
  return json({ projects: projects.map(projectView) })
}

function projectInput(
  body: Record<string, unknown>,
  partial: boolean,
): { name?: string; instructions?: string } | Response {
  if ('user_id' in body || 'userId' in body || 'id' in body) return ownerIdNotAccepted()
  for (const key of Object.keys(body)) {
    if (key !== 'name' && key !== 'instructions') {
      return json({ error: 'unknown_field', field: key, allowed: ['name', 'instructions'] }, 400)
    }
  }

  const result: { name?: string; instructions?: string } = {}
  if ('name' in body) {
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    if (name.length < 1 || name.length > MAX_NAME_LENGTH) return invalidField('name')
    result.name = name
  } else if (!partial) {
    return invalidField('name')
  }

  if ('instructions' in body) {
    if (typeof body.instructions !== 'string' || body.instructions.length > MAX_PROJECT_INSTRUCTIONS) {
      return invalidField('instructions')
    }
    result.instructions = body.instructions.trim()
  }
  if (partial && Object.keys(result).length === 0) return json({ error: 'empty_project_update' }, 400)
  return result
}

async function saveProject(
  env: ConfiguredEnv,
  token: string,
  user: VerifiedUser,
  request: Request,
  projectId?: string,
): Promise<Response> {
  const body = await readJsonObject(request)
  if (body instanceof Response) return body
  const input = projectInput(body, Boolean(projectId))
  if (input instanceof Response) return input

  const rows = (await rest(
    env,
    token,
    projectId
      ? `projects?id=eq.${encodeURIComponent(projectId)}&user_id=eq.${encodeURIComponent(user.id)}`
      : 'projects',
    {
      method: projectId ? 'PATCH' : 'POST',
      body: JSON.stringify(projectId ? input : { ...input, user_id: user.id }),
      headers: { Prefer: 'return=representation' },
    },
  )) as Project[]

  if (!rows[0]) return json({ error: 'project_not_found' }, projectId ? 404 : 502)
  return json({ project: projectView(rows[0]) }, projectId ? 200 : 201)
}

async function deleteProject(env: ConfiguredEnv, token: string, user: VerifiedUser, projectId: string) {
  const rows = (await rest(
    env,
    token,
    `projects?id=eq.${encodeURIComponent(projectId)}&user_id=eq.${encodeURIComponent(user.id)}&select=id`,
    { method: 'DELETE', headers: { Prefer: 'return=representation' } },
  )) as Array<{ id: string }>
  if (!rows[0]) return json({ error: 'project_not_found' }, 404)
  return json({ deleted: true })
}

// ---------------------------------------------------------------------------
// Kaggle: encrypted API token, and quota read through Kaggle's official CLI API.
// ---------------------------------------------------------------------------

const KAGGLE_QUOTA_URL = 'https://api.kaggle.com/v1/kernels.KernelsApiService/GetAcceleratorQuotaStatistics'

function durationSeconds(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value !== 'string') return null
  const parts = [...value.matchAll(/(-?\d+(?:\.\d+)?)(ns|us|µs|ms|s|m|h)/g)]
  if (parts.length === 0) return null
  const scales: Record<string, number> = {
    ns: 1e-9,
    us: 1e-6,
    µs: 1e-6,
    ms: 1e-3,
    s: 1,
    m: 60,
    h: 3600,
  }
  return parts.reduce((total, match) => total + Number(match[1]) * (scales[match[2] ?? 's'] ?? 1), 0)
}

async function fetchKaggleQuota(apiToken: string): Promise<KaggleQuota> {
  const response = await fetch(KAGGLE_QUOTA_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'User-Agent': 'OmniVault/0.4',
    },
    body: '{}',
    redirect: 'error',
    signal: AbortSignal.timeout(12_000),
  })
  if (!response.ok)
    throw new Error(response.status === 401 || response.status === 403 ? 'auth' : 'unavailable')

  const payload = (await response.json()) as {
    gpuQuota?: { timeUsed?: unknown; timeReserved?: unknown; totalTimeAllowed?: unknown }
    quotaRefreshTime?: unknown
  }
  const used = durationSeconds(payload.gpuQuota?.timeUsed)
  const reserved = durationSeconds(payload.gpuQuota?.timeReserved) ?? 0
  const total = durationSeconds(payload.gpuQuota?.totalTimeAllowed)
  if (used === null || total === null) throw new Error('unavailable')

  return {
    gpuUsedHours: Number((used / 3600).toFixed(2)),
    gpuReservedHours: Number((reserved / 3600).toFixed(2)),
    gpuTotalHours: Number((total / 3600).toFixed(2)),
    gpuRemainingHours: Number((Math.max(0, total - used - reserved) / 3600).toFixed(2)),
    refreshAt: typeof payload.quotaRefreshTime === 'string' ? payload.quotaRefreshTime : null,
    fetchedAt: new Date().toISOString(),
  }
}

async function kaggleConnectionRow(
  env: ConfiguredEnv,
  token: string,
  user: VerifiedUser,
): Promise<StoredKaggleConnection | null> {
  const rows = (await rest(
    env,
    token,
    `user_kaggle_connections?user_id=eq.${encodeURIComponent(user.id)}&select=${KAGGLE_CONNECTION_COLUMNS}&limit=1`,
  )) as StoredKaggleConnection[]
  return rows[0] ?? null
}

async function kaggleConnectionStatus(
  env: ConfiguredEnv,
  token: string,
  user: VerifiedUser,
): Promise<Response> {
  const connection = await kaggleConnectionRow(env, token, user)
  return json({ connected: Boolean(connection), tokenHint: connection?.token_hint ?? null })
}

async function kaggleQuota(env: ConfiguredEnv, token: string, user: VerifiedUser): Promise<Response> {
  const connection = await kaggleConnectionRow(env, token, user)
  if (!connection) return json({ error: 'kaggle_not_connected' }, 404)

  const secret = (env.AI_KEY_ENCRYPTION_SECRET ?? '').trim()
  if (!secret) return json({ error: 'key_storage_not_configured' }, 503)
  const apiToken = await decryptApiKey(connection.api_token_ciphertext, secret)
  if (!apiToken) return json({ error: 'kaggle_token_unreadable' }, 502)

  try {
    return json({ quota: await fetchKaggleQuota(apiToken) })
  } catch (cause) {
    if (cause instanceof Error && cause.message === 'auth') {
      return json(
        { error: 'kaggle_auth_failed', message: 'Kaggle rejected the saved token. Reconnect it.' },
        502,
      )
    }
    return json(
      { error: 'kaggle_quota_unavailable', message: 'Kaggle quota could not be read right now.' },
      502,
    )
  }
}

async function connectKaggle(
  env: ConfiguredEnv,
  token: string,
  user: VerifiedUser,
  request: Request,
): Promise<Response> {
  const body = await readJsonObject(request)
  if (body instanceof Response) return body
  if (Object.keys(body).some((key) => key !== 'apiToken')) {
    return json({ error: 'unknown_field', allowed: ['apiToken'] }, 400)
  }
  const apiToken = typeof body.apiToken === 'string' ? body.apiToken.trim() : ''
  if (!KAGGLE_TOKEN_PATTERN.test(apiToken)) return invalidField('apiToken')

  const secret = (env.AI_KEY_ENCRYPTION_SECRET ?? '').trim()
  if (!secret) return json({ error: 'key_storage_not_configured' }, 503)

  let quota: KaggleQuota
  try {
    quota = await fetchKaggleQuota(apiToken)
  } catch (cause) {
    if (cause instanceof Error && cause.message === 'auth') {
      return json({ error: 'kaggle_auth_failed', message: 'Kaggle rejected this API token.' }, 400)
    }
    return json(
      { error: 'kaggle_quota_unavailable', message: 'Could not verify the Kaggle token right now.' },
      502,
    )
  }

  const rows = await rest(env, token, 'user_kaggle_connections', {
    method: 'POST',
    body: JSON.stringify({
      user_id: user.id,
      api_token_ciphertext: await encryptApiKey(apiToken, secret),
      token_hint: apiToken.slice(-4),
    }),
    headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
  })
  if (!Array.isArray(rows) || rows.length === 0) return json({ error: 'kaggle_connection_not_saved' }, 502)
  return json({ connected: true, tokenHint: apiToken.slice(-4), quota }, 201)
}

async function disconnectKaggle(env: ConfiguredEnv, token: string, user: VerifiedUser): Promise<Response> {
  await rest(env, token, `user_kaggle_connections?user_id=eq.${encodeURIComponent(user.id)}`, {
    method: 'DELETE',
    headers: { Prefer: 'return=minimal' },
  })
  return json({ disconnected: true })
}

// ---------------------------------------------------------------------------
// Assistant memory
//
// A saved memory is a text snapshot of one file the user shared from Drive or
// Dropbox. The chat reads these rows and puts them in the system prompt, so the
// text really is available to every reply. No mounted drive, no token vault.
// ---------------------------------------------------------------------------

const MEMORY_COLUMNS = 'id,source,name,preview,char_count,created_at'
const MAX_MEMORIES = 20
/** Total characters of memory one reply may carry. */
const MAX_MEMORY_PROMPT_CHARS = 6_000
const MEMORY_PROMPT_FILES = 8

function memoryView(row: MemoryRow): MemoryDocument {
  return {
    id: row.id,
    source: row.source === 'dropbox' ? 'dropbox' : 'google_drive',
    name: row.name,
    chars: row.char_count,
    preview: row.preview,
    createdAt: row.created_at,
  }
}

async function listMemory(env: ConfiguredEnv, token: string, user: VerifiedUser): Promise<Response> {
  const rows = (await rest(
    env,
    token,
    `vault_memories?user_id=eq.${encodeURIComponent(user.id)}&select=${MEMORY_COLUMNS}&order=created_at.desc&limit=${MAX_MEMORIES}`,
  )) as MemoryRow[]

  return json({ memories: rows.map(memoryView) })
}

async function addMemory(
  env: ConfiguredEnv,
  token: string,
  user: VerifiedUser,
  request: Request,
): Promise<Response> {
  const body = await readJsonObject(request)
  if (body instanceof Response) return body
  if ('user_id' in body || 'userId' in body || 'id' in body) return ownerIdNotAccepted()

  for (const key of Object.keys(body)) {
    if (key !== 'url') return json({ error: 'unknown_field', field: key, allowed: ['url'] }, 400)
  }

  const url = typeof body.url === 'string' ? body.url.trim() : ''
  if (url.length === 0 || url.length > 2000) return invalidField('url')

  let document
  try {
    document = await readMemoryDocument(url)
  } catch (cause) {
    if (cause instanceof MemorySourceError) {
      return json({ error: cause.code, message: cause.message }, 400)
    }
    throw cause
  }

  // Re-adding the same link refreshes the snapshot instead of duplicating it.
  await rest(
    env,
    token,
    `vault_memories?user_id=eq.${encodeURIComponent(user.id)}&source_url=eq.${encodeURIComponent(document.sourceUrl)}`,
    { method: 'DELETE' },
  )

  const existing = (await rest(
    env,
    token,
    `vault_memories?user_id=eq.${encodeURIComponent(user.id)}&select=id&limit=${MAX_MEMORIES}`,
  )) as Array<{ id: string }>
  if (existing.length >= MAX_MEMORIES) {
    return json(
      { error: 'too_many_memories', message: `Remove a file first. ${MAX_MEMORIES} is the limit.` },
      400,
    )
  }

  const rows = (await rest(env, token, 'vault_memories', {
    method: 'POST',
    body: JSON.stringify({
      user_id: user.id,
      source: document.source,
      name: document.name,
      source_url: document.sourceUrl,
      preview: document.text.slice(0, 160),
      content: document.text,
      char_count: document.text.length,
    }),
    headers: { Prefer: 'return=representation' },
  })) as MemoryRow[]

  if (!rows[0]) return json({ error: 'memory_not_saved' }, 502)
  return json({ memory: memoryView(rows[0]) })
}

async function deleteMemory(
  env: ConfiguredEnv,
  token: string,
  user: VerifiedUser,
  memoryId: string,
): Promise<Response> {
  const rows = (await rest(
    env,
    token,
    `vault_memories?id=eq.${encodeURIComponent(memoryId)}&user_id=eq.${encodeURIComponent(user.id)}`,
    { method: 'DELETE', headers: { Prefer: 'return=representation' } },
  )) as MemoryRow[]

  if (!rows[0]) return json({ error: 'memory_not_found' }, 404)
  return json({ deleted: true })
}

/** The newest files, capped so memory can never crowd out the conversation. */
async function memoryForPrompt(env: ConfiguredEnv, token: string, user: VerifiedUser): Promise<string> {
  const rows = (await rest(
    env,
    token,
    `vault_memories?user_id=eq.${encodeURIComponent(user.id)}&select=name,content&order=created_at.desc&limit=${MEMORY_PROMPT_FILES}`,
  )) as MemoryRow[]

  const parts: string[] = []
  let budget = MAX_MEMORY_PROMPT_CHARS

  for (const row of rows) {
    if (budget <= 0) break
    const body = (row.content ?? '').slice(0, budget)
    if (body.trim().length === 0) continue
    budget -= body.length
    parts.push(`### ${row.name}\n${body}`)
  }

  return parts.join('\n\n')
}

/**
 * The durable facts saved on the Memory page, added to the system prompt.
 * Expired rows are dropped and the whole block is capped, so memory can never
 * crowd out the conversation.
 */
async function structuredMemoryForPrompt(
  env: ConfiguredEnv,
  token: string,
  user: VerifiedUser,
): Promise<string> {
  const rows = (await rest(
    env,
    token,
    `assistant_memories?user_id=eq.${encodeURIComponent(user.id)}&select=title,body,category,expires_at&order=importance.desc,updated_at.desc&limit=20`,
  )) as Array<{ title: string; body: string; category: string; expires_at: string | null }>

  const now = Date.now()
  return rows
    .filter((row) => !row.expires_at || Date.parse(row.expires_at) > now)
    .slice(0, 10)
    .map((row) => `- [${row.category}] ${row.title}: ${row.body.slice(0, 400)}`)
    .join('\n')
    .slice(0, 3000)
}

// ---------------------------------------------------------------------------
// Chat
// ---------------------------------------------------------------------------

function threadNotFound(): Response {
  return json({ error: 'thread_not_found', message: 'That chat does not exist for this account.' }, 404)
}

function validateAttachments(
  input: unknown,
  userId: string,
): { attachments: NewChatAttachment[] } | Response {
  if (input === undefined || input === null) return { attachments: [] }
  if (!Array.isArray(input)) return json({ error: 'invalid_attachments' }, 400)
  if (input.length > MAX_ATTACHMENTS) {
    return json({ error: 'too_many_attachments', max: MAX_ATTACHMENTS }, 400)
  }

  const attachments: NewChatAttachment[] = []

  for (const item of input) {
    if (!item || typeof item !== 'object' || Array.isArray(item))
      return json({ error: 'invalid_attachments' }, 400)
    const row = item as Record<string, unknown>

    const { name, mimeType, sizeBytes, storagePath } = row
    if (typeof name !== 'string' || name.trim().length === 0 || name.length > 200) {
      return json({ error: 'invalid_attachment_name' }, 400)
    }
    if (typeof mimeType !== 'string' || (!IMAGE_TYPES.has(mimeType) && !isTextMime(mimeType))) {
      return json({ error: 'unsupported_attachment_type', name }, 400)
    }
    if (typeof sizeBytes !== 'number' || !Number.isInteger(sizeBytes) || sizeBytes < 0) {
      return json({ error: 'invalid_attachment_size', name }, 400)
    }
    const limit = IMAGE_TYPES.has(mimeType) ? MAX_IMAGE_BYTES : MAX_TEXT_BYTES
    if (sizeBytes > limit) return json({ error: 'attachment_too_large', name, max: limit }, 400)

    // The object must live in the caller's own folder of the private bucket.
    if (
      typeof storagePath !== 'string' ||
      storagePath.length === 0 ||
      storagePath.length > 400 ||
      storagePath.includes('..') ||
      storagePath.includes('\\') ||
      !storagePath.startsWith(`${userId}/`)
    ) {
      return json({ error: 'attachment_path_not_allowed' }, 400)
    }

    attachments.push({ name: name.trim(), mimeType, sizeBytes, storagePath })
  }

  return { attachments }
}

async function findThread(env: ConfiguredEnv, token: string, threadId: string): Promise<ChatThread | null> {
  const rows = (await rest(
    env,
    token,
    `chat_threads?id=eq.${encodeURIComponent(threadId)}&select=${THREAD_COLUMNS}`,
  )) as ChatThread[]
  return rows[0] ?? null
}

async function listThreads(env: ConfiguredEnv, token: string): Promise<Response> {
  const threads = (await rest(
    env,
    token,
    `chat_threads?select=${THREAD_COLUMNS}&order=updated_at.desc&limit=50`,
  )) as ChatThread[]
  return json({ threads })
}

async function createThread(env: ConfiguredEnv, token: string, user: VerifiedUser, request: Request) {
  const body = await readJsonObject(request)
  if (body instanceof Response) return body
  if ('user_id' in body || 'userId' in body || 'id' in body) return ownerIdNotAccepted()
  for (const key of Object.keys(body)) {
    if (key !== 'title' && key !== 'projectId') {
      return json({ error: 'unknown_field', field: key, allowed: ['title', 'projectId'] }, 400)
    }
  }

  const projectId = body.projectId === undefined || body.projectId === null ? null : body.projectId
  if (projectId !== null) {
    if (typeof projectId !== 'string' || !UUID_PATTERN.test(projectId)) return invalidField('projectId')
    const projects = (await rest(
      env,
      token,
      `projects?id=eq.${encodeURIComponent(projectId)}&user_id=eq.${encodeURIComponent(user.id)}&select=id&limit=1`,
    )) as Array<{ id: string }>
    if (!projects[0]) return json({ error: 'project_not_found' }, 404)
  }

  const title = typeof body.title === 'string' ? body.title.trim().slice(0, MAX_NAME_LENGTH) : ''
  const payload: Record<string, unknown> = { user_id: user.id }
  if (title.length > 0) payload.title = title
  if (typeof projectId === 'string') payload.project_id = projectId

  const rows = (await rest(env, token, 'chat_threads', {
    method: 'POST',
    body: JSON.stringify(payload),
    headers: { Prefer: 'return=representation' },
  })) as ChatThread[]

  if (!rows[0]) return json({ error: 'thread_not_created' }, 502)
  return json({ thread: rows[0] })
}

async function deleteThread(env: ConfiguredEnv, token: string, threadId: string): Promise<Response> {
  const rows = (await rest(env, token, `chat_threads?id=eq.${encodeURIComponent(threadId)}`, {
    method: 'DELETE',
    headers: { Prefer: 'return=representation' },
  })) as ChatThread[]

  if (!rows || rows.length === 0) return threadNotFound()
  return json({ deleted: true })
}

async function listMessages(env: ConfiguredEnv, token: string, threadId: string): Promise<Response> {
  if (!(await findThread(env, token, threadId))) return threadNotFound()

  const rows = (await rest(
    env,
    token,
    `chat_messages?thread_id=eq.${encodeURIComponent(threadId)}&select=${MESSAGE_COLUMNS}&order=created_at.asc&limit=200`,
  )) as ChatMessageRow[]

  const attachments = await attachmentsFor(
    env,
    token,
    rows.map((row) => row.id),
  )
  const messages: ChatMessage[] = rows.map((row) => ({ ...row, attachments: attachments.get(row.id) ?? [] }))
  return json({ messages })
}

async function attachmentsFor(
  env: ConfiguredEnv,
  token: string,
  messageIds: string[],
): Promise<Map<string, ChatAttachment[]>> {
  const grouped = new Map<string, ChatAttachment[]>()
  if (messageIds.length === 0) return grouped

  const rows = (await rest(
    env,
    token,
    `chat_attachments?message_id=in.(${messageIds.join(',')})&select=${ATTACHMENT_COLUMNS}&order=created_at.asc`,
  )) as ChatAttachment[]

  for (const row of rows) {
    const list = grouped.get(row.message_id) ?? []
    list.push(row)
    grouped.set(row.message_id, list)
  }
  return grouped
}

function toBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk))
  }
  return btoa(binary)
}

async function downloadAttachment(
  env: ConfiguredEnv,
  token: string,
  storagePath: string,
): Promise<Uint8Array> {
  const base = env.SUPABASE_URL.replace(/\/+$/, '')
  const encoded = storagePath.split('/').map(encodeURIComponent).join('/')
  const response = await fetch(`${base}/storage/v1/object/authenticated/${CHAT_BUCKET}/${encoded}`, {
    headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` },
  })
  if (!response.ok) throw new Error(`storage responded with ${response.status}`)
  return new Uint8Array(await response.arrayBuffer())
}

/**
 * Builds what the model reads: the recent turns, with attached images inlined as
 * data URLs and text files inlined as fenced text, inside fixed budgets so one
 * message cannot blow up the request.
 */
async function buildTurns(env: ConfiguredEnv, token: string, threadId: string): Promise<ChatTurn[]> {
  const rows = (await rest(
    env,
    token,
    `chat_messages?thread_id=eq.${encodeURIComponent(threadId)}&select=${MESSAGE_COLUMNS}&order=created_at.desc&limit=${MAX_CONTEXT_MESSAGES}`,
  )) as ChatMessageRow[]

  rows.reverse()
  const grouped = await attachmentsFor(
    env,
    token,
    rows.map((row) => row.id),
  )

  const turns: ChatTurn[] = []
  let imageBudget = MAX_CONTEXT_IMAGES
  let imageBytes = 0
  let textBudget = MAX_CONTEXT_TEXT_CHARS

  for (const row of rows) {
    const files = grouped.get(row.id) ?? []

    if (row.role === 'assistant' || files.length === 0) {
      turns.push({ role: row.role, text: row.content })
      continue
    }

    const images: string[] = []
    let text = row.content

    for (const file of files) {
      if (IMAGE_TYPES.has(file.mime_type)) {
        if (imageBudget <= 0 || imageBytes + file.size_bytes > MAX_CONTEXT_IMAGE_BYTES) continue
        try {
          const bytes = await downloadAttachment(env, token, file.storage_path)
          imageBytes += bytes.byteLength
          imageBudget -= 1
          images.push(`data:${file.mime_type};base64,${toBase64(bytes)}`)
        } catch {
          // An unreadable attachment is skipped rather than failing the whole turn.
        }
        continue
      }

      if (!isTextMime(file.mime_type) || textBudget <= 0) continue
      try {
        const bytes = await downloadAttachment(env, token, file.storage_path)
        const body = new TextDecoder().decode(bytes).slice(0, Math.min(textBudget, MAX_TEXT_CHARS_PER_FILE))
        textBudget -= body.length
        text += `\n\nFile: ${file.name}\n\`\`\`\n${body}\n\`\`\``
      } catch {
        // Same here: skip a file that cannot be read.
      }
    }

    turns.push({ role: row.role, text: text.trim(), images })
  }

  return turns
}

function sseHeaders(): HeadersInit {
  return {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  }
}

async function sendChatMessage(
  env: ConfiguredEnv,
  token: string,
  user: VerifiedUser,
  threadId: string,
  request: Request,
): Promise<Response> {
  const body = await readJsonObject(request)
  if (body instanceof Response) return body
  if ('user_id' in body || 'userId' in body || 'id' in body) return ownerIdNotAccepted()

  for (const key of Object.keys(body)) {
    if (key !== 'content' && key !== 'attachments' && key !== 'skillId' && key !== 'accessLevel') {
      return json(
        { error: 'unknown_field', field: key, allowed: ['content', 'attachments', 'skillId', 'accessLevel'] },
        400,
      )
    }
  }

  const skillId = body.skillId ?? null
  if (skillId !== null && typeof skillId !== 'string') return invalidField('skillId')
  const skill = skillId === null ? undefined : findAgentSkill(skillId)
  if (skillId !== null && !skill) return json({ error: 'unknown_skill' }, 400)

  const accessLevel = body.accessLevel ?? 'chat_only'
  if (!isAgentAccessLevel(accessLevel)) return invalidField('accessLevel')

  const content = typeof body.content === 'string' ? body.content.trim() : ''
  if (content.length > MAX_CONTENT_LENGTH) {
    return json({ error: 'content_too_long', max: MAX_CONTENT_LENGTH }, 400)
  }

  const parsed = validateAttachments(body.attachments, user.id)
  if (parsed instanceof Response) return parsed
  const attachments = parsed.attachments
  if (content.length === 0 && attachments.length === 0) return json({ error: 'empty_message' }, 400)

  // The wait a person feels ends at the first token. Every step before it is
  // timed, and `phase` returns the milliseconds since the last call.
  const startedAt = performance.now()
  let checkpoint = startedAt
  const phase = (): number => {
    const now = performance.now()
    const elapsed = Math.round(now - checkpoint)
    checkpoint = now
    return elapsed
  }

  // A key the user saved in Model provider wins over the server key; it is
  // decrypted only here, on the server, and never written to a response.
  // The key and the thread are independent reads, so they run together.
  const [savedRows, thread] = (await Promise.all([
    rest(
      env,
      token,
      `user_ai_keys?user_id=eq.${encodeURIComponent(user.id)}&is_active=eq.true&select=${PROVIDER_KEY_COLUMNS}&limit=1`,
    ),
    findThread(env, token, threadId),
  ])) as [StoredProviderRow[], ChatThread | null]
  const lookupMs = phase()
  const saved = savedRows[0]

  let storedKey: StoredProvider | undefined
  if (saved) {
    const secret = (env.AI_KEY_ENCRYPTION_SECRET ?? '').trim()
    if (secret.length === 0) {
      return json(
        {
          error: 'key_storage_not_configured',
          message: 'Add AI_KEY_ENCRYPTION_SECRET to the server to read a saved model key.',
        },
        503,
      )
    }

    const option = findModelProvider(saved.provider)
    const apiKey = await decryptApiKey(saved.key_ciphertext, secret)
    if (!option || !apiKey) {
      return json(
        {
          error: 'model_key_unreadable',
          message: 'Your saved model key can no longer be read. Delete and reconnect it in Model provider.',
        },
        502,
      )
    }

    // OPENAI_BASE_URL stays the development override for every provider; then
    // the endpoint stored with the key, then the catalog URL.
    const baseUrl = (env.OPENAI_BASE_URL ?? '').trim() || (saved.base_url ?? '').trim() || option.baseUrl
    if (baseUrl.length === 0) {
      return json(
        {
          error: 'model_key_unreadable',
          message: 'Your saved key has no endpoint. Delete and reconnect it in Settings → Model provider.',
        },
        502,
      )
    }

    storedKey = { apiKey, baseUrl, model: saved.model || option.defaultModel, api: option.api }
  }

  const provider = resolveProvider(env, storedKey)
  if (!provider.ok) {
    return json(
      {
        error: 'model_not_configured',
        message: `${provider.reason} Or connect your own key in Model provider.`,
      },
      503,
    )
  }

  if (!thread) return threadNotFound()

  const inserted = (await rest(env, token, 'chat_messages', {
    method: 'POST',
    body: JSON.stringify({ user_id: user.id, thread_id: threadId, role: 'user', content }),
    headers: { Prefer: 'return=representation' },
  })) as ChatMessageRow[]

  const userMessage = inserted[0]
  if (!userMessage) return json({ error: 'message_not_saved' }, 502)

  if (attachments.length > 0) {
    await rest(env, token, 'chat_attachments', {
      method: 'POST',
      body: JSON.stringify(
        attachments.map((attachment) => ({
          user_id: user.id,
          message_id: userMessage.id,
          name: attachment.name,
          mime_type: attachment.mimeType,
          size_bytes: attachment.sizeBytes,
          storage_path: attachment.storagePath,
        })),
      ),
      headers: { Prefer: 'return=representation' },
    })
  }
  const insertMs = phase()

  // The turns, both memory blocks and the project brief do not depend on each
  // other, so they are read together instead of one after another.
  const projectInstructions = thread.project_id
    ? rest(
        env,
        token,
        `projects?id=eq.${encodeURIComponent(thread.project_id)}&user_id=eq.${encodeURIComponent(user.id)}&select=instructions&limit=1`,
      ).then((rows) => (rows as Array<{ instructions: string }>)[0]?.instructions ?? '')
    : Promise.resolve('')

  let contextMs = 0
  let modelMs = 0
  let completion: Response
  try {
    const [turns, memory, structured, projectBrief] = await Promise.all([
      buildTurns(env, token, threadId),
      // Memory is additive: if the table is missing or unreadable, the chat still runs.
      memoryForPrompt(env, token, user).catch(() => ''),
      structuredMemoryForPrompt(env, token, user).catch(() => ''),
      projectInstructions,
    ])
    contextMs = phase()
    // Facts the account chose to keep sit in front of the file snapshots.
    const combinedMemory = [structured, memory].filter((part) => part.length > 0).join('\n\n')
    completion = await openCompletion(
      provider,
      buildChatMessages(
        turns,
        combinedMemory,
        projectBrief,
        skill?.instructions,
        agentAccessInstructions(accessLevel),
      ),
    )
    modelMs = phase()
  } catch (cause) {
    if (cause instanceof ProviderTimeoutError) {
      return json(
        {
          error: 'model_timeout',
          message:
            'The assistant did not answer in time. Try again, or check the endpoint saved with this key.',
        },
        504,
      )
    }
    if (cause instanceof ProviderError) {
      const failure = describeProviderFailure(cause.status, cause.detail)
      return json(
        { error: failure.error, status: failure.status, message: failure.message },
        failure.error === 'model_rate_limited' ? 429 : 502,
      )
    }
    throw cause
  }

  // A 200 is not proof of a reply. A custom base URL that is missing its API
  // prefix answers with an HTML page, which the SSE reader would silently turn
  // into an empty message.
  const contentType = completion.headers.get('content-type') ?? ''
  if (!contentType.toLowerCase().includes('text/event-stream')) {
    await completion.body?.cancel().catch(() => undefined)
    return json(
      {
        error: 'model_bad_response',
        message:
          'The model endpoint answered, but not with a text stream. A custom base URL usually needs the API prefix from its documentation, for example https://example.com/v1.',
      },
      502,
    )
  }

  if (!completion.body) return json({ error: 'model_error', message: 'No response stream.' }, 502)

  const encoder = new TextEncoder()
  const model = provider.model

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false
      const emit = (event: ChatStreamEvent): void => {
        if (closed) return
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`))
        } catch {
          closed = true
        }
      }

      let text = ''
      let firstToken = true

      try {
        for await (const delta of streamDeltas(completion.body as ReadableStream<Uint8Array>, provider.api)) {
          if (firstToken) {
            firstToken = false
            console.info(
              `chat first token after ${Math.round(performance.now() - startedAt)} ms ` +
                `(lookup ${lookupMs}, insert ${insertMs}, context ${contextMs}, model ${modelMs})`,
            )
          }
          text += delta
          emit({ type: 'delta', text: delta })
          if (text.length >= MAX_REPLY_LENGTH) break
        }

        // Saving "" here would look like a reply that never arrived.
        if (text.trim().length === 0) {
          emit({
            type: 'error',
            message:
              'The model endpoint returned no text. Check the model name and the base URL saved with this key.',
          })
          return
        }

        const saved = (await rest(env, token, 'chat_messages', {
          method: 'POST',
          body: JSON.stringify({
            user_id: user.id,
            thread_id: threadId,
            role: 'assistant',
            content: text.trim(),
            model,
          }),
          headers: { Prefer: 'return=representation' },
        })) as ChatMessageRow[]

        if (saved[0]) {
          emit({ type: 'done', message: { ...saved[0], attachments: [] } })
        } else {
          emit({ type: 'error', message: 'The reply could not be saved.' })
        }
      } catch {
        emit({ type: 'error', message: 'The reply stopped before it finished.' })
      } finally {
        closed = true
        try {
          controller.close()
        } catch {
          // The browser already went away.
        }
      }
    },
    cancel() {
      void completion.body?.cancel()
    },
  })

  const timing = `lookup;dur=${lookupMs}, insert;dur=${insertMs}, context;dur=${contextMs}, model;dur=${modelMs}`
  return new Response(stream, { headers: { ...sseHeaders(), 'Server-Timing': timing } })
}

const CHAT_ROUTE = /^\/api\/chat\/threads\/([0-9a-fA-F-]{36})(\/messages)?$/
const PROVIDER_KEY_ROUTE = /^\/api\/chat\/provider\/([0-9a-fA-F-]{36})(\/active|\/test)?$/
const MEMORY_ROUTE = /^\/api\/storage\/memory\/([0-9a-fA-F-]{36})$/
const PROJECT_ROUTE = /^\/api\/projects\/([0-9a-fA-F-]{36})$/
const PLATFORM_MODEL_ROUTE = '/api/chat/provider/platform/active'
const KAGGLE_QUOTA_ROUTE = '/api/integrations/kaggle/quota'

/** Agent, task, memory and notification surfaces added in 2.0. */
const TASK_ROUTE = /^\/api\/tasks\/([0-9a-fA-F-]{36})(?:\/(run|approval|cancel|pause|retry))?$/
const MEMORY_RECORD_ROUTE = /^\/api\/memory\/records\/([0-9a-fA-F-]{36})$/
const NOTIFICATION_READ_ROUTE = /^\/api\/notifications\/([0-9a-fA-F-]{36})\/read$/

/** Unified storage: the user's own Drive, Dropbox and OneDrive accounts. */
const STORAGE_ACCOUNT_ROUTE = /^\/api\/storage\/accounts\/([0-9a-fA-F-]{36})(?:\/(usage|sync))?$/
const STORAGE_TRANSFER_CANCEL_ROUTE = /^\/api\/storage\/transfers\/([0-9a-fA-F-]{36})\/cancel$/

/** Everything a handler needs, resolved once per request. */
interface RouteContext {
  env: ApiEnv
  request: Request
  url: URL
  method: string
  configured: ConfiguredEnv
  storageEnv: StorageDbEnv
  token: string
  user: VerifiedUser
  /** Captured path groups, in the order the expression names them. */
  params: string[]
}

type RouteHandler = (context: RouteContext) => Promise<Response>

interface Route {
  /** Captured groups for this path, or null when the path is not this route. */
  match: (pathname: string) => string[] | null
  handle: RouteHandler
}

function exact(path: string, handle: RouteHandler): Route {
  return { match: (pathname) => (pathname === path ? [] : null), handle }
}

function pattern(expression: RegExp, handle: RouteHandler): Route {
  return {
    match: (pathname) => {
      const found = expression.exec(pathname)
      return found ? found.slice(1) : null
    },
    handle,
  }
}

/**
 * Every path the API serves, and where each one goes.
 *
 * This used to be two lists: one that decided which paths need a session, and a
 * separate chain that decided which handler ran. A path added to the first and
 * forgotten in the second was accepted and then answered by the chain's default
 * branch, a profile lookup. The storage API shipped through that gap, and
 * production answered 404 for routes the pages were already calling.
 *
 * One entry now registers a path and runs it, so the two cannot disagree, and a
 * path that is not here can only produce 404. The client contract test in
 * `worker/route-table.test.ts` compares this table with the paths the pages
 * request.
 */
const ROUTES: readonly Route[] = [
  // ---------------------------------------------------------------------
  // Chat, threads and provider keys
  // ---------------------------------------------------------------------

  exact('/api/chat/threads', async ({ method, configured, token, user, request }) => {
    if (method === 'GET') return await listThreads(configured, token)
    if (method === 'POST') return await createThread(configured, token, user, request)
    return methodNotAllowed(['GET', 'POST'])
  }),

  pattern(CHAT_ROUTE, async ({ params, method, configured, token, user, request }) => {
    const [threadId, messageRoute] = params
    if (messageRoute) {
      if (method === 'GET') return await listMessages(configured, token, threadId)
      if (method === 'POST') return await sendChatMessage(configured, token, user, threadId, request)
      return methodNotAllowed(['GET', 'POST'])
    }
    if (method === 'DELETE') return await deleteThread(configured, token, threadId)
    return methodNotAllowed(['DELETE'])
  }),

  exact('/api/chat/provider', async ({ method, configured, token, user, request }) => {
    if (method === 'GET') return await listProviderKeys(configured, token, user)
    if (method === 'POST') return await saveProvider(configured, token, user, request)
    return methodNotAllowed(['GET', 'POST'])
  }),

  pattern(PROVIDER_KEY_ROUTE, async ({ params, method, configured, token, user }) => {
    const [keyId, action] = params
    if (action === '/test') {
      if (method === 'POST') return await testProviderKey(configured, token, user, keyId)
      return methodNotAllowed(['POST'])
    }
    if (action === '/active') {
      if (method === 'POST') return await activateProviderKey(configured, token, user, keyId)
      return methodNotAllowed(['POST'])
    }
    if (method === 'DELETE') return await deleteProviderKey(configured, token, user, keyId)
    return methodNotAllowed(['DELETE'])
  }),

  exact(PLATFORM_MODEL_ROUTE, async ({ method, configured, token, user }) => {
    if (method === 'POST') return await activatePlatformModel(configured, token, user)
    return methodNotAllowed(['POST'])
  }),

  // ---------------------------------------------------------------------
  // Profile, settings and projects
  // ---------------------------------------------------------------------

  exact('/api/me', async ({ method, configured, token, user, request }) => {
    if (method === 'GET') return await getMe(configured, token, user)
    if (method === 'PATCH') return await updateMe(configured, token, user, request)
    return methodNotAllowed(['GET', 'PATCH'])
  }),

  exact('/api/settings', async ({ method, configured, token, user, request }) => {
    if (method === 'GET') return await getSettings(configured, token, user)
    if (method === 'PATCH') return await updateSettings(configured, token, user, request)
    return methodNotAllowed(['GET', 'PATCH'])
  }),

  exact('/api/probe/profile', async ({ url, method, configured, token, user }) => {
    if (method !== 'GET') return methodNotAllowed(['GET'])
    return await probeProfile(configured, token, user, url.searchParams.get('id'))
  }),

  exact('/api/projects', async ({ method, configured, token, user, request }) => {
    if (method === 'GET') return await listProjects(configured, token, user)
    if (method === 'POST') return await saveProject(configured, token, user, request)
    return methodNotAllowed(['GET', 'POST'])
  }),

  pattern(PROJECT_ROUTE, async ({ params, method, configured, token, user, request }) => {
    const projectId = params[0]
    if (method === 'PATCH') return await saveProject(configured, token, user, request, projectId)
    if (method === 'DELETE') return await deleteProject(configured, token, user, projectId)
    return methodNotAllowed(['PATCH', 'DELETE'])
  }),

  // ---------------------------------------------------------------------
  // Agent mode, tasks, memory and notifications
  // ---------------------------------------------------------------------

  exact('/api/agent', async ({ env, url, method, configured, token, user }) => {
    if (method !== 'GET') return methodNotAllowed(['GET'])
    const requested = Number(url.searchParams.get('level') ?? '1')
    const level = isPermissionLevel(requested) ? requested : 1
    const savedKeys = (await rest(
      configured,
      token,
      `user_ai_keys?user_id=eq.${encodeURIComponent(user.id)}&select=id&limit=1`,
    )) as Array<{ id: string }>

    return json({
      tools: toolsForLevel(level),
      maxSteps: stepBudget(level),
      modelConfigured: Boolean((env.OPENAI_API_KEY ?? '').trim()) || savedKeys.length > 0,
    })
  }),

  exact('/api/tasks', async ({ method, configured, token, user, request }) => {
    if (method === 'GET') return await listTasks(configured, token, user.id)
    if (method === 'POST') return await createTask(configured, token, user.id, request)
    return methodNotAllowed(['GET', 'POST'])
  }),

  pattern(TASK_ROUTE, async ({ params, method, configured, token, user, request }) => {
    const [taskId, action] = params

    if (!action) {
      if (method === 'GET') return await getTask(configured, token, user.id, taskId)
      if (method === 'DELETE') return await deleteTask(configured, token, user.id, taskId)
      return methodNotAllowed(['GET', 'DELETE'])
    }

    if (method !== 'POST') return methodNotAllowed(['POST'])
    if (action === 'run') return await runTaskNow(configured, token, user.id, taskId)
    if (action === 'approval') {
      return await decideTaskApproval(configured, token, user.id, taskId, request)
    }
    if (action === 'cancel') return await cancelTask(configured, token, user.id, taskId)
    if (action === 'pause') return await pauseTask(configured, token, user.id, taskId)
    return await retryTask(configured, token, user.id, taskId)
  }),

  exact('/api/memory/records', async ({ url, method, configured, token, user, request }) => {
    if (method === 'GET') return await listStructuredMemories(configured, token, user.id, url)
    if (method === 'POST') return await createStructuredMemory(configured, token, user.id, request)
    return methodNotAllowed(['GET', 'POST'])
  }),

  exact('/api/memory/paused', async ({ method, configured, token, user, request }) => {
    if (method === 'POST') return await setMemoryPaused(configured, token, user.id, request)
    return methodNotAllowed(['POST'])
  }),

  pattern(MEMORY_RECORD_ROUTE, async ({ params, method, configured, token, user, request }) => {
    const memoryId = params[0]
    if (method === 'PATCH') return await updateStructuredMemory(configured, token, user.id, memoryId, request)
    if (method === 'DELETE') return await deleteStructuredMemory(configured, token, user.id, memoryId)
    return methodNotAllowed(['PATCH', 'DELETE'])
  }),

  exact('/api/notifications', async ({ method, configured, token, user }) => {
    if (method === 'GET') return await listNotifications(configured, token, user.id)
    if (method === 'DELETE') return await clearNotifications(configured, token, user.id)
    return methodNotAllowed(['GET', 'DELETE'])
  }),

  exact('/api/notifications/read-all', async ({ method, configured, token, user }) => {
    if (method === 'POST') return await markAllRead(configured, token, user.id)
    return methodNotAllowed(['POST'])
  }),

  pattern(NOTIFICATION_READ_ROUTE, async ({ params, method, configured, token, user }) => {
    if (method === 'POST') return await markRead(configured, token, user.id, params[0])
    return methodNotAllowed(['POST'])
  }),

  // ---------------------------------------------------------------------
  // Unified storage
  // ---------------------------------------------------------------------

  exact('/api/storage/providers', async ({ method, storageEnv }) => {
    if (method !== 'GET') return methodNotAllowed(['GET'])
    return await listStorageProviders(storageEnv)
  }),

  exact('/api/storage/connect', async ({ method, storageEnv, token, user, request }) => {
    if (method !== 'POST') return methodNotAllowed(['POST'])
    return await connectStorageProvider(storageEnv, token, user.id, request)
  }),

  exact('/api/storage/callback', async ({ method, storageEnv, token, user, request }) => {
    if (method !== 'POST') return methodNotAllowed(['POST'])
    return await completeStorageConnection(storageEnv, token, user.id, request)
  }),

  exact('/api/storage/accounts', async ({ method, storageEnv, token, user }) => {
    if (method !== 'GET') return methodNotAllowed(['GET'])
    return await listStorageAccounts(storageEnv, token, user.id)
  }),

  pattern(STORAGE_ACCOUNT_ROUTE, async ({ params, method, storageEnv, token, user }) => {
    const [connectionId, action] = params

    if (action === 'usage') {
      if (method !== 'GET') return methodNotAllowed(['GET'])
      return await storageAccountUsage(storageEnv, token, user.id, connectionId)
    }
    if (action === 'sync') {
      if (method !== 'POST') return methodNotAllowed(['POST'])
      return await syncStorageAccount(storageEnv, token, user.id, connectionId)
    }
    if (method !== 'DELETE') return methodNotAllowed(['DELETE'])
    return await disconnectStorageAccount(storageEnv, token, user.id, connectionId)
  }),

  exact('/api/storage/index', async ({ url, method, storageEnv, token, user }) => {
    if (method !== 'GET') return methodNotAllowed(['GET'])
    return await searchStorage(storageEnv, token, user.id, url)
  }),

  exact('/api/storage/download', async ({ url, method, storageEnv, token, user }) => {
    if (method !== 'GET') return methodNotAllowed(['GET'])
    return await downloadStorageFile(storageEnv, token, user.id, url)
  }),

  exact('/api/storage/files/copy', async ({ method, storageEnv, token, user, request }) => {
    if (method !== 'POST') return methodNotAllowed(['POST'])
    return await copyStorageFile(storageEnv, token, user.id, request)
  }),

  exact('/api/storage/files/folder', async ({ method, storageEnv, token, user, request }) => {
    if (method !== 'POST') return methodNotAllowed(['POST'])
    return await createStorageFolder(storageEnv, token, user.id, request)
  }),

  exact('/api/storage/files', async ({ url, method, storageEnv, token, user, request }) => {
    if (method === 'GET') return await browseStorageFiles(storageEnv, token, user.id, url)
    if (method === 'POST') return await uploadStorageFile(storageEnv, token, user.id, url, request)
    if (method === 'PATCH') return await updateStorageFile(storageEnv, token, user.id, url, request)
    if (method === 'DELETE') return await deleteStorageFile(storageEnv, token, user.id, url)
    return methodNotAllowed(['GET', 'POST', 'PATCH', 'DELETE'])
  }),

  exact('/api/storage/transfers', async ({ method, storageEnv, token, user, request }) => {
    if (method === 'GET') return await listStorageTransfers(storageEnv, token, user.id)
    if (method === 'POST') return await createStorageTransfer(storageEnv, token, user.id, request)
    return methodNotAllowed(['GET', 'POST'])
  }),

  pattern(STORAGE_TRANSFER_CANCEL_ROUTE, async ({ params, method, storageEnv, token, user }) => {
    if (method !== 'POST') return methodNotAllowed(['POST'])
    return await cancelStorageTransfer(storageEnv, token, user.id, params[0])
  }),

  exact('/api/storage/memory', async ({ method, configured, token, user, request }) => {
    if (method === 'GET') return await listMemory(configured, token, user)
    if (method === 'POST') return await addMemory(configured, token, user, request)
    return methodNotAllowed(['GET', 'POST'])
  }),

  pattern(MEMORY_ROUTE, async ({ params, method, configured, token, user }) => {
    if (method !== 'DELETE') return methodNotAllowed(['DELETE'])
    return await deleteMemory(configured, token, user, params[0])
  }),

  // ---------------------------------------------------------------------
  // Integrations
  // ---------------------------------------------------------------------

  exact('/api/integrations/kaggle', async ({ method, configured, token, user, request }) => {
    if (method === 'GET') return await kaggleConnectionStatus(configured, token, user)
    if (method === 'POST') return await connectKaggle(configured, token, user, request)
    if (method === 'DELETE') return await disconnectKaggle(configured, token, user)
    return methodNotAllowed(['GET', 'POST', 'DELETE'])
  }),

  exact(KAGGLE_QUOTA_ROUTE, async ({ method, configured, token, user }) => {
    if (method !== 'GET') return methodNotAllowed(['GET'])
    return await kaggleQuota(configured, token, user)
  }),
]

interface MatchedRoute {
  handle: RouteHandler
  params: string[]
}

/** The one lookup: it decides whether a path exists and who answers it. */
function matchRoute(pathname: string): MatchedRoute | null {
  for (const route of ROUTES) {
    const params = route.match(pathname)
    if (params) return { handle: route.handle, params }
  }
  return null
}

/** True when the API serves this path. The client contract test uses it. */
export function isRegisteredRoute(pathname: string): boolean {
  return matchRoute(pathname) !== null
}

/**
 * Public entry point: routes the request, then stamps the security headers on
 * whatever the route produced (JSON, SSE stream or an error).
 */
export async function handleRequest(request: Request, env: ApiEnv): Promise<Response> {
  return secure(await handleRoute(request, env))
}

async function handleRoute(request: Request, env: ApiEnv): Promise<Response> {
  const url = new URL(request.url)
  const { pathname } = url
  const method = request.method

  // A half-filled configuration (example placeholder values, a malformed URL) is
  // not a configuration: report it as unconfigured instead of forwarding callers
  // to a project that does not exist.
  const resolved = resolveSupabaseConfig(env.SUPABASE_URL, env.SUPABASE_ANON_KEY)

  if (pathname === '/api/health') {
    return json({
      ok: true,
      supabaseConfigured: resolved.ok,
      serviceRoleKeyUsed: false,
      modelConfigured: Boolean((env.OPENAI_API_KEY ?? '').trim()),
      keyStorageConfigured: Boolean((env.AI_KEY_ENCRYPTION_SECRET ?? '').trim()),
    })
  }

  const matched = matchRoute(pathname)
  if (!matched) return json({ error: 'not_found' }, 404)

  if (!resolved.ok) {
    return json(
      {
        error: 'server_not_configured',
        message: resolved.problem ?? 'SUPABASE_URL and SUPABASE_ANON_KEY must be set on the server.',
      },
      503,
    )
  }
  const configured: ConfiguredEnv = {
    SUPABASE_URL: resolved.config.url,
    SUPABASE_ANON_KEY: resolved.config.anonKey,
    OPENAI_API_KEY: env.OPENAI_API_KEY,
    OPENAI_BASE_URL: env.OPENAI_BASE_URL,
    CHAT_MODEL: env.CHAT_MODEL,
    AI_KEY_ENCRYPTION_SECRET: env.AI_KEY_ENCRYPTION_SECRET,
  }

  // Storage needs the database plus its own OAuth apps; it never reads a model
  // key, so the two environments are kept separate on purpose.
  const storageEnv: StorageDbEnv = {
    SUPABASE_URL: resolved.config.url,
    SUPABASE_ANON_KEY: resolved.config.anonKey,
    AI_KEY_ENCRYPTION_SECRET: env.AI_KEY_ENCRYPTION_SECRET,
    APP_ORIGIN: env.APP_ORIGIN,
    GOOGLE_CLIENT_ID: env.GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: env.GOOGLE_CLIENT_SECRET,
    DROPBOX_CLIENT_ID: env.DROPBOX_CLIENT_ID,
    DROPBOX_CLIENT_SECRET: env.DROPBOX_CLIENT_SECRET,
    ONEDRIVE_CLIENT_ID: env.ONEDRIVE_CLIENT_ID,
    ONEDRIVE_CLIENT_SECRET: env.ONEDRIVE_CLIENT_SECRET,
  }

  const header = request.headers.get('Authorization') ?? ''
  const token = header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : ''
  if (!token) return unauthorized('missing_token')

  const user = await verifyAccessToken(token, {
    supabaseUrl: configured.SUPABASE_URL,
    anonKey: configured.SUPABASE_ANON_KEY,
  })
  if (!user) return unauthorized('invalid_or_expired_token')

  try {
    return await matched.handle({
      env,
      request,
      url,
      method,
      configured,
      storageEnv,
      token,
      user,
      params: matched.params,
    })
  } catch (cause) {
    if (cause instanceof StorageError) {
      return json(cause.toBody(), cause.status)
    }
    if (cause instanceof PostgrestError) {
      if (cause.status === 401 || cause.status === 403) {
        return json(
          { error: 'ACCESS_DENIED', message: 'The database refused this request for this account.' },
          403,
        )
      }
      // The SQLSTATE and a sentence built from it, never the raw PostgREST body:
      // a generic "the database rejected it" is what hid an unapplied migration.
      const failure = describePostgrestFailure(cause.status, cause.detail)
      return json(
        {
          error: 'database_error',
          status: cause.status,
          code: failure.code,
          message: failure.message,
        },
        502,
      )
    }
    return json({ error: 'internal_error' }, 500)
  }
}
