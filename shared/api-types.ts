/**
 * Shapes returned by the OmniVault API.
 *
 * Kept in one place so the browser app, the Worker and the SQL migration
 * cannot drift apart. Only types live here: this file is erased at build time
 * and is imported with `import type` on both sides.
 */

import type { ModelProviderId } from './providers'

export type Theme = 'system' | 'light' | 'dark'
export type UploadPrivacy = 'private' | 'unlisted'
export type ChatRole = 'user' | 'assistant'

/**
 * A `public.profiles` row, exactly as the live database defines it. The email
 * address and the account itself live in `auth.users`, never in this table.
 */
export interface Profile {
  /** Matches the Supabase Auth user id. */
  id: string
  display_name: string | null
  avatar_url: string | null
  created_at: string
  updated_at: string
}

export interface UserSettings {
  user_id: string
  theme: Theme
  locale: string
  timezone: string
  default_upload_privacy: UploadPrivacy
  notify_on_upload: boolean
  created_at: string
  updated_at: string
}

export interface ProfilePatch {
  display_name?: string | null
  avatar_url?: string | null
}

export interface SettingsPatch {
  theme?: Theme
  locale?: string
  timezone?: string
  default_upload_privacy?: UploadPrivacy
  notify_on_upload?: boolean
}

export interface MeResponse {
  /** Identity taken from the verified access token, never from request input. */
  user: { id: string; email: string | null }
  profile: Profile | null
  settings: UserSettings | null
  /** Always true: the server verified the token before building this response. */
  serverVerified: true
}

export interface ProbeResponse {
  requestedId: string
  callerId: string
  isSelf: boolean
  rowCount: number
  rows: Array<{ id: string; display_name: string | null }>
  enforcedBy: 'row_level_security'
}

export interface HealthResponse {
  ok: true
  supabaseConfigured: boolean
  serviceRoleKeyUsed: false
  modelConfigured: boolean
  /** False when the server cannot encrypt keys saved by users. */
  keyStorageConfigured: boolean
}

/**
 * One saved model key. The key and its ciphertext are never part of this
 * shape, only the last four characters as a hint.
 */
export interface ProviderKey {
  id: string
  provider: ModelProviderId
  model: string
  /** Where this key is sent; the user's own URL for the custom provider. */
  baseUrl: string | null
  hint: string | null
  /** At most one key per account is active, and the chat uses it. */
  active: boolean
  updatedAt: string | null
}

export interface ProviderKeysResponse {
  keys: ProviderKey[]
  /** False when the server cannot encrypt keys, so saving is refused. */
  keyStorageReady: boolean
  /** Server-configured model, available when the account's platform key is set. */
  platformModel: string | null
}

export interface ProviderKeyResponse {
  key: ProviderKey
}

/**
 * The result of testing one saved key against its provider. A failed test is a
 * normal answer (HTTP 200 with `ok: false`), because the reason is what the
 * user came for.
 */
export interface ProviderTestResponse {
  ok: boolean
  provider: ModelProviderId
  model: string
  /** Round trip in milliseconds, when the provider answered. */
  latencyMs: number | null
  /** Machine-readable failure, absent when ok. */
  error?: string
  /** One sentence naming the action that fixes it. */
  message?: string
  /** The provider's own status, when it responded at all. */
  status?: number
}

export interface ProviderSaveInput {
  provider: ModelProviderId
  model: string
  apiKey: string
  /** Required for the custom provider; ignored for the built-in ones. */
  baseUrl?: string
}

// ---------------------------------------------------------------------------
// Assistant memory
// ---------------------------------------------------------------------------

/** The providers a memory file can be read from. */
export type MemorySource = 'google_drive' | 'dropbox'

/**
 * One file the user connected as memory. The text itself stays on the server:
 * the browser only gets the preview and the size.
 */
export interface MemoryDocument {
  id: string
  source: MemorySource
  name: string
  chars: number
  preview: string
  createdAt: string
}

export interface MemoryDocumentsResponse {
  memories: MemoryDocument[]
}

export interface MemoryDocumentResponse {
  memory: MemoryDocument
}

// ---------------------------------------------------------------------------
// Projects and app connectors
// ---------------------------------------------------------------------------

export interface Project {
  id: string
  name: string
  instructions: string
  created_at: string
  updated_at: string
}

export interface ProjectsResponse {
  projects: Project[]
}

export interface ProjectResponse {
  project: Project
}

export interface KaggleConnectionResponse {
  connected: boolean
  tokenHint: string | null
}

export interface KaggleQuota {
  gpuUsedHours: number
  gpuReservedHours: number
  gpuTotalHours: number
  gpuRemainingHours: number
  refreshAt: string | null
  fetchedAt: string
}

export interface KaggleQuotaResponse {
  quota: KaggleQuota
}

// ---------------------------------------------------------------------------
// Chat
// ---------------------------------------------------------------------------

export interface ChatThread {
  id: string
  title: string
  project_id: string | null
  created_at: string
  updated_at: string
}

export interface ChatAttachment {
  id: string
  message_id: string
  name: string
  mime_type: string
  size_bytes: number
  storage_path: string
  created_at: string
}

export interface ChatMessage {
  id: string
  thread_id: string
  role: ChatRole
  content: string
  model: string | null
  created_at: string
  attachments: ChatAttachment[]
}

/** An attachment as the browser describes it after uploading the object. */
export interface NewChatAttachment {
  name: string
  mimeType: string
  sizeBytes: number
  storagePath: string
}

export interface ChatThreadsResponse {
  threads: ChatThread[]
}

export interface ChatThreadResponse {
  thread: ChatThread
}

export interface ChatMessagesResponse {
  messages: ChatMessage[]
}

/** Frames the server sends while a reply is generated. */
export type ChatStreamEvent =
  | { type: 'delta'; text: string }
  | { type: 'done'; message: ChatMessage }
  | { type: 'error'; message: string }

export interface ApiErrorBody {
  error: string
  message?: string
  field?: string
  allowed?: readonly string[]
}
