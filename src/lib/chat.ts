import type {
  ChatMessage,
  ChatStreamEvent,
  ChatThread,
  ChatThreadResponse,
  ChatThreadsResponse,
  NewChatAttachment,
} from '../../shared/api-types'
import type { AgentAccessLevel, AgentSkillId } from '../../shared/agent-skills'
import { apiRequest, ApiError } from './api'
import { supabase } from './supabase'

/** Object key: `<user id>/<upload id>/<file name>`, matching the storage policy. */
export const CHAT_BUCKET = 'chat-attachments'

export const MAX_ATTACHMENTS = 3
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024
export const MAX_TEXT_BYTES = 200 * 1024

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']

const MIME_BY_EXTENSION: Record<string, string> = {
  md: 'text/markdown',
  markdown: 'text/markdown',
  txt: 'text/plain',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  json: 'application/json',
  log: 'text/plain',
  yml: 'text/yaml',
  yaml: 'text/yaml',
  toml: 'text/plain',
  ini: 'text/plain',
  sql: 'text/plain',
  ts: 'text/plain',
  tsx: 'text/plain',
  js: 'text/plain',
  jsx: 'text/plain',
  py: 'text/plain',
  rb: 'text/plain',
  go: 'text/plain',
  rs: 'text/plain',
  java: 'text/plain',
  c: 'text/plain',
  h: 'text/plain',
  cpp: 'text/plain',
  cs: 'text/plain',
  php: 'text/plain',
  sh: 'text/plain',
  css: 'text/plain',
  html: 'text/plain',
  xml: 'text/plain',
}

/**
 * Browsers often leave `File.type` empty (a `.log` or `.ts` file), so the
 * extension decides when there is no type. The server checks the same allowlist.
 */
export function mimeTypeOf(file: File): string {
  if (file.type) return file.type
  const extension = file.name.split('.').pop()?.toLowerCase() ?? ''
  return MIME_BY_EXTENSION[extension] ?? 'application/octet-stream'
}

export function attachmentProblem(file: File): string | null {
  const mimeType = mimeTypeOf(file)
  if (IMAGE_TYPES.includes(mimeType)) {
    return file.size > MAX_IMAGE_BYTES ? `${file.name} is larger than 5 MB.` : null
  }
  if (mimeType.startsWith('text/') || mimeType === 'application/json') {
    return file.size > MAX_TEXT_BYTES ? `${file.name} is larger than 200 KB.` : null
  }
  return `${file.name}: only images and text files can be attached right now.`
}

/** Uploads the bytes with the user's own session, so storage RLS applies. */
export async function uploadChatAttachment(userId: string, file: File): Promise<NewChatAttachment> {
  const client = supabase
  if (!client) throw new Error('Supabase is not configured.')

  const safeName = file.name.replace(/[^A-Za-z0-9._-]+/g, '_').slice(-120) || 'file'
  const storagePath = `${userId}/${crypto.randomUUID()}/${safeName}`

  const { error } = await client.storage
    .from(CHAT_BUCKET)
    .upload(storagePath, file, { contentType: mimeTypeOf(file), upsert: false })

  if (error) throw new Error(`Upload failed: ${error.message}`)

  return {
    name: file.name.slice(0, 200),
    mimeType: mimeTypeOf(file),
    sizeBytes: file.size,
    storagePath,
  }
}

export async function listThreads(token: string): Promise<ChatThread[]> {
  const body = await apiRequest<ChatThreadsResponse>('/api/chat/threads', token)
  return body.threads
}

export async function createThread(
  token: string,
  title?: string,
  projectId?: string | null,
): Promise<ChatThread> {
  const body = await apiRequest<ChatThreadResponse>('/api/chat/threads', token, {
    method: 'POST',
    body: JSON.stringify({
      ...(title ? { title } : {}),
      ...(projectId ? { projectId } : {}),
    }),
  })
  return body.thread
}

export async function deleteThread(token: string, threadId: string): Promise<void> {
  await apiRequest<{ deleted: true }>(`/api/chat/threads/${threadId}`, token, { method: 'DELETE' })
}

export async function listMessages(token: string, threadId: string): Promise<ChatMessage[]> {
  const body = await apiRequest<{ messages: ChatMessage[] }>(`/api/chat/threads/${threadId}/messages`, token)
  return body.messages
}

interface StreamReplyOptions {
  token: string
  threadId: string
  content: string
  attachments: NewChatAttachment[]
  skillId: AgentSkillId | null
  accessLevel: AgentAccessLevel
  onEvent: (event: ChatStreamEvent) => void
}

/**
 * Sends a turn and reads the reply as it arrives. Errors raised before the
 * stream starts (401, 503 for a missing model key, …) are returned as JSON, so
 * they surface as a normal `ApiError` instead of a half-read body.
 */
export async function streamReply(options: StreamReplyOptions): Promise<void> {
  const response = await fetch(`/api/chat/threads/${options.threadId}/messages`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${options.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      content: options.content,
      attachments: options.attachments,
      skillId: options.skillId,
      accessLevel: options.accessLevel,
    }),
  })

  if (!response.ok) {
    let code = 'request_failed'
    let message = 'The assistant could not answer.'
    try {
      const body = (await response.json()) as { error?: string; message?: string }
      code = body.error ?? code
      message = body.message ?? message
    } catch {
      // A non-JSON error body keeps the default message.
    }
    throw new ApiError(response.status, code, message)
  }

  if (!response.body) throw new Error('The assistant returned no response stream.')

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  const handleFrame = (frame: string): void => {
    const data = frame
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice('data:'.length).trim())
      .join('')

    if (data.length === 0) return
    try {
      options.onEvent(JSON.parse(data) as ChatStreamEvent)
    } catch {
      // An unreadable frame is skipped; the stream continues.
    }
  }

  for (;;) {
    const { done, value } = await reader.read()
    if (done) break

    buffer += decoder.decode(value, { stream: true })
    let boundary = buffer.indexOf('\n\n')
    while (boundary !== -1) {
      handleFrame(buffer.slice(0, boundary))
      buffer = buffer.slice(boundary + 2)
      boundary = buffer.indexOf('\n\n')
    }
  }

  if (buffer.trim().length > 0) handleFrame(buffer)
}
