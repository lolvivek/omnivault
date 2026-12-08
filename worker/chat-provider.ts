/**
 * The one place that talks to the model provider.
 *
 * Two request shapes exist: OpenAI-compatible chat completions, and Anthropic's
 * Messages API (Claude). Both stream server-sent events; only the frame shapes
 * differ. The key is a server variable: it never reaches the browser bundle, and
 * the client never sees the provider URL or the model name it did not ask for.
 */

import type { ProviderApi } from '../shared/providers'

export const DEFAULT_PROVIDER_BASE_URL = 'https://freebuff.com/api/v1/paid'
export const DEFAULT_CHAT_MODEL = 'gpt-4o-mini'

export interface ProviderEnv {
  OPENAI_API_KEY?: string
  OPENAI_BASE_URL?: string
  CHAT_MODEL?: string
}

export type ProviderConfig =
  | { ok: true; apiKey: string; baseUrl: string; model: string; api: ProviderApi }
  | { ok: false; reason: string }

/** A key the user saved in Model provider, already decrypted on the server. */
export interface StoredProvider {
  apiKey: string
  baseUrl: string
  model: string
  /** Taken from the catalog when the key was saved; older rows are OpenAI-shaped. */
  api?: ProviderApi
}

export interface ChatTurn {
  role: 'user' | 'assistant'
  text: string
  /** `data:` URLs for images the user attached, in order. */
  images?: string[]
}

type ContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }

export interface ProviderMessage {
  role: 'system' | 'user' | 'assistant'
  content: string | ContentPart[]
}

export const SYSTEM_PROMPT = [
  'You are OmniVault, a personal AI assistant.',
  'Answer in the language the user writes in. Be direct and specific.',
  'When an image or a file is attached, read it and answer from its contents;',
  'if something is unreadable, say which part and ask for it again rather than guessing.',
  'Saved memory files appear below when the user has connected any: use them as reference and',
  'name the file you used. You cannot browse the internet or open files outside the conversation',
  'and that memory; say so plainly instead of pretending.',
].join(' ')

const MAX_TURNS = 20

export function resolveProvider(env: ProviderEnv, stored?: StoredProvider): ProviderConfig {
  // A key the user connected wins over the server key for every reply.
  if (stored) {
    return {
      ok: true,
      apiKey: stored.apiKey,
      baseUrl: stored.baseUrl.replace(/\/+$/, ''),
      model: stored.model,
      api: stored.api ?? 'openai',
    }
  }

  const apiKey = (env.OPENAI_API_KEY ?? '').trim()
  if (!apiKey) {
    return {
      ok: false,
      reason:
        'The assistant is not configured yet. Add OPENAI_API_KEY to the server environment (Freebuff → Account → Developer API).',
    }
  }

  const baseUrl = (env.OPENAI_BASE_URL ?? '').trim() || DEFAULT_PROVIDER_BASE_URL
  const model = (env.CHAT_MODEL ?? '').trim() || DEFAULT_CHAT_MODEL

  return { ok: true, apiKey, baseUrl: baseUrl.replace(/\/+$/, ''), model, api: 'openai' }
}

/**
 * Shapes the conversation the provider sees: system prompt (plus any saved
 * memory), then the recent turns.
 */
export function buildChatMessages(
  turns: ChatTurn[],
  memory = '',
  projectInstructions = '',
  skillInstructions = '',
  accessInstructions = '',
): ProviderMessage[] {
  const trimmed = memory.trim()
  const instructions = projectInstructions.trim()
  const skill = skillInstructions.trim()
  const access = accessInstructions.trim()
  const sections = [SYSTEM_PROMPT]
  if (instructions.length > 0) sections.push(`Project instructions:\n\n${instructions}`)
  if (skill.length > 0) sections.push(`Installed skill instructions:\n\n${skill}`)
  if (access.length > 0) sections.push(`Agent access level:\n\n${access}`)
  if (trimmed.length > 0) sections.push(`Saved memory from the user's storage:\n\n${trimmed}`)
  const system = sections.join('\n\n')

  const messages: ProviderMessage[] = [{ role: 'system', content: system }]

  for (const turn of turns.slice(-MAX_TURNS)) {
    const images = turn.images ?? []
    if (turn.role === 'assistant' || images.length === 0) {
      messages.push({ role: turn.role, content: turn.text })
      continue
    }

    const parts: ContentPart[] = []
    if (turn.text.length > 0) parts.push({ type: 'text', text: turn.text })
    for (const url of images) parts.push({ type: 'image_url', image_url: { url } })
    messages.push({ role: turn.role, content: parts })
  }

  return messages
}

export class ProviderError extends Error {
  readonly status: number
  readonly detail: string

  constructor(status: number, detail: string) {
    super(`The model provider responded with ${status}`)
    this.status = status
    this.detail = detail
  }
}

/**
 * The request reached the provider but no answer came back in time. Kept apart
 * from ProviderError because there is no status to report — a caller that
 * showed "the provider responded" here would be wrong.
 */
export class ProviderTimeoutError extends Error {
  readonly timeoutMs: number

  constructor(timeoutMs: number) {
    super(`The model provider did not answer within ${Math.round(timeoutMs / 1000)} seconds`)
    this.timeoutMs = timeoutMs
  }
}

/** How long a reply may take to start before the request is abandoned. */
const PROVIDER_TIMEOUT_MS = 30_000
/** A key test is a one-line request, so it is allowed less time. */
export const PROBE_TIMEOUT_MS = 15_000

/**
 * Every provider call goes through here so none of them can hang forever. A
 * fetch with no timeout leaves the chat spinner running until the platform
 * kills the request, which looks like a broken key to the user.
 */
async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })
  } catch (cause) {
    if (cause instanceof Error && (cause.name === 'TimeoutError' || cause.name === 'AbortError')) {
      throw new ProviderTimeoutError(timeoutMs)
    }
    throw cause
  }
}

export interface ProviderFailure {
  error: string
  message: string
  status: number
}

/**
 * Phrases providers use when the status alone is ambiguous. Google answers an
 * invalid API key with 400 "Please pass a valid API key", not 401, so a purely
 * status-based mapping would tell the user their endpoint was wrong.
 */
const AUTH_HINTS =
  /(invalid api key|api key not valid|please pass a valid api key|incorrect api key|invalid_api_key|api_key_invalid|unauthenticated|unauthorized|authentication|invalid key)/i
const CREDIT_HINTS = /(insufficient|quota exceeded|credits|billing|payment required|exceeded your current)/i
const MODEL_HINTS =
  /(model[^.]{0,40}(not found|not supported|does not exist|unknown)|unknown model|invalid model|no such model)/i

function authFailure(status: number): ProviderFailure {
  return {
    error: 'model_auth_failed',
    status,
    message:
      'The provider rejected this key. Check that it is complete and still active, or create a new one.',
  }
}

function creditFailure(status: number): ProviderFailure {
  return {
    error: 'model_out_of_credits',
    status,
    message: 'The account behind this key has no credits left. Top it up with the provider.',
  }
}

function missingModelFailure(status: number): ProviderFailure {
  return {
    error: 'model_not_found',
    status,
    message:
      'The provider does not offer this model at this endpoint. Check the model name and the base URL.',
  }
}

/**
 * Turns a provider's response into something the user can act on. The body is
 * read to classify the failure but is deliberately never forwarded: it is not
 * written for this app, and an error page can quote back parts of the request.
 */
export function describeProviderFailure(status: number, detail = ''): ProviderFailure {
  const hint = detail.slice(0, 800)

  if (status === 401 || status === 403) {
    return CREDIT_HINTS.test(hint) ? creditFailure(status) : authFailure(status)
  }
  if (status === 402) return creditFailure(status)
  if (status === 400 && AUTH_HINTS.test(hint)) return authFailure(status)
  if (status === 400 && MODEL_HINTS.test(hint)) return missingModelFailure(status)
  if (status === 404) return missingModelFailure(status)
  if (status === 429) {
    return {
      error: 'model_rate_limited',
      status,
      message: 'The provider is rate limiting this key. Wait a moment and try again.',
    }
  }
  if (status === 400 || status === 413 || status === 422) {
    return {
      error: 'model_bad_request',
      status,
      message:
        'The provider rejected the request itself. For a custom endpoint, check that it speaks the OpenAI API at this path.',
    }
  }
  if (status >= 500) {
    return {
      error: 'model_unavailable',
      status,
      message: 'The provider is failing on its side. Try again in a moment.',
    }
  }
  return { error: 'model_error', status, message: `The provider answered ${status}.` }
}

/**
 * Spends the smallest possible request to prove a key works: the endpoint
 * answers, the key is accepted, the model exists and the account can pay for
 * it. Costs a token or two, which is why the UI says so.
 */
export async function testProviderConnection(config: Extract<ProviderConfig, { ok: true }>): Promise<void> {
  const anthropic = config.api === 'anthropic'
  const url = `${config.baseUrl}${anthropic ? '/messages' : '/chat/completions'}`
  const headers: Record<string, string> = anthropic
    ? {
        'x-api-key': config.apiKey,
        'anthropic-version': ANTHROPIC_VERSION,
        'Content-Type': 'application/json',
      }
    : { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' }

  const body = anthropic
    ? { model: config.model, max_tokens: 1, messages: [{ role: 'user', content: 'ping' }] }
    : {
        model: config.model,
        messages: [{ role: 'user', content: 'ping' }],
        max_tokens: 1,
        stream: false,
      }

  const response = await fetchWithTimeout(
    url,
    { method: 'POST', headers, body: JSON.stringify(body) },
    PROBE_TIMEOUT_MS,
  )

  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).slice(0, 500)
    throw new ProviderError(response.status, detail)
  }

  // The answer is not needed; releasing it keeps the connection clean.
  await response.body?.cancel().catch(() => undefined)
}

/**
 * Starts a streamed completion. The caller checks the status before streaming
 * anything back to the browser, so a rejected key becomes a clean JSON error
 * instead of a broken stream.
 */
export async function openCompletion(
  config: Extract<ProviderConfig, { ok: true }>,
  messages: ProviderMessage[],
): Promise<Response> {
  if (config.api === 'anthropic') return await openAnthropicCompletion(config, messages)

  const response = await fetchWithTimeout(
    `${config.baseUrl}/chat/completions`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify({
        model: config.model,
        messages,
        stream: true,
        max_tokens: 900,
      }),
    },
    PROVIDER_TIMEOUT_MS,
  )

  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).slice(0, 500)
    throw new ProviderError(response.status, detail)
  }

  return response
}

const ANTHROPIC_VERSION = '2023-06-01'
const ANTHROPIC_MAX_TOKENS = 900

type AnthropicImageSource =
  { type: 'base64'; media_type: string; data: string } | { type: 'url'; url: string }

type AnthropicBlock = { type: 'text'; text: string } | { type: 'image'; source: AnthropicImageSource }

export interface AnthropicRequest {
  system: string
  messages: Array<{ role: 'user' | 'assistant'; content: string | AnthropicBlock[] }>
}

const DATA_URL = /^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=\s]+)$/i

/**
 * Claude's Messages API keeps the system prompt out of the turn list and takes
 * images as blocks. The shared message shape is converted here so the rest of
 * the app stays provider-neutral.
 */
export function toAnthropicMessages(messages: ProviderMessage[]): AnthropicRequest {
  const system: string[] = []
  const turns: AnthropicRequest['messages'] = []

  for (const message of messages) {
    if (message.role === 'system') {
      if (typeof message.content === 'string') system.push(message.content)
      continue
    }

    if (typeof message.content === 'string') {
      if (message.content.trim().length > 0) {
        turns.push({ role: message.role, content: message.content })
      }
      continue
    }

    const blocks: AnthropicBlock[] = []
    for (const part of message.content) {
      if (part.type === 'text') {
        if (part.text.trim().length > 0) blocks.push({ type: 'text', text: part.text })
        continue
      }

      const url = part.image_url.url
      const data = DATA_URL.exec(url)
      if (data?.[1] && data[2]) {
        blocks.push({
          type: 'image',
          source: {
            type: 'base64',
            media_type: data[1].toLowerCase(),
            data: data[2].replace(/\s+/g, ''),
          },
        })
      } else if (/^https:\/\//i.test(url)) {
        blocks.push({ type: 'image', source: { type: 'url', url } })
      }
    }

    // Claude rejects an empty turn, and reads an image-only turn poorly.
    if (blocks.length === 0) continue
    if (blocks[0]?.type === 'image') blocks.unshift({ type: 'text', text: 'Read this image.' })
    turns.push({ role: message.role, content: blocks })
  }

  return { system: system.join('\n\n'), messages: turns }
}

async function openAnthropicCompletion(
  config: Extract<ProviderConfig, { ok: true }>,
  messages: ProviderMessage[],
): Promise<Response> {
  const request = toAnthropicMessages(messages)
  const response = await fetchWithTimeout(
    `${config.baseUrl}/messages`,
    {
      method: 'POST',
      headers: {
        'x-api-key': config.apiKey,
        'anthropic-version': ANTHROPIC_VERSION,
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify({
        model: config.model,
        max_tokens: ANTHROPIC_MAX_TOKENS,
        system: request.system,
        messages: request.messages,
        stream: true,
      }),
    },
    PROVIDER_TIMEOUT_MS,
  )

  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).slice(0, 500)
    throw new ProviderError(response.status, detail)
  }

  return response
}

/** SSE allows CRLF, LF or a bare CR; a single boundary check needs them equal. */
const LINE_ENDINGS = /\r\n?/g

/** Reads the provider's SSE frames and yields only the text deltas. */
export async function* streamDeltas(
  body: ReadableStream<Uint8Array>,
  api: ProviderApi = 'openai',
): AsyncGenerator<string> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break

      buffer += decoder.decode(value, { stream: true }).replace(LINE_ENDINGS, '\n')

      let boundary = buffer.indexOf('\n\n')
      while (boundary !== -1) {
        const frame = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        const delta = api === 'anthropic' ? readAnthropicFrame(frame) : readOpenAIFrame(frame)
        if (delta === null) return
        if (delta.length > 0) yield delta
        boundary = buffer.indexOf('\n\n')
      }
    }
  } finally {
    reader.releaseLock()
  }
}

/** Returns `null` for the end marker, `''` for frames without text. */
function readOpenAIFrame(frame: string): string | null {
  const data = frame
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice('data:'.length).trim())
    .join('')

  if (data.length === 0) return ''
  if (data === '[DONE]') return null

  try {
    const parsed = JSON.parse(data) as { choices?: Array<{ delta?: { content?: unknown } }> }
    const content = parsed.choices?.[0]?.delta?.content
    return typeof content === 'string' ? content : ''
  } catch {
    return ''
  }
}

/** Anthropic frames: only `content_block_delta` carries text, `message_stop` ends it. */
function readAnthropicFrame(frame: string): string | null {
  const data = frame
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice('data:'.length).trim())
    .join('')

  if (data.length === 0) return ''
  if (data === '[DONE]') return null

  try {
    const parsed = JSON.parse(data) as { type?: string; delta?: { type?: string; text?: unknown } }
    if (parsed.type === 'message_stop' || parsed.type === 'error') return null
    const text = parsed.delta?.type === 'text_delta' ? parsed.delta.text : ''
    return typeof text === 'string' ? text : ''
  } catch {
    return ''
  }
}
