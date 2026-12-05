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
 * Starts a streamed completion. The caller checks the status before streaming
 * anything back to the browser, so a rejected key becomes a clean JSON error
 * instead of a broken stream.
 */
export async function openCompletion(
  config: Extract<ProviderConfig, { ok: true }>,
  messages: ProviderMessage[],
): Promise<Response> {
  if (config.api === 'anthropic') return await openAnthropicCompletion(config, messages)

  const response = await fetch(`${config.baseUrl}/chat/completions`, {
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
  })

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
  const response = await fetch(`${config.baseUrl}/messages`, {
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
  })

  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).slice(0, 500)
    throw new ProviderError(response.status, detail)
  }

  return response
}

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

      buffer += decoder.decode(value, { stream: true })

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
