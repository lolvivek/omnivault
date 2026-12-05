/**
 * Provider-specific tool calling.
 *
 * OpenAI-compatible endpoints and Anthropic's Messages API describe tools and
 * return tool calls differently, so each protocol is handled here and nowhere
 * else. The agent runtime only ever sees `ToolTurn`, which keeps the loop free
 * of provider branching.
 */

import type { ProviderApi } from '../../shared/providers'
import { ProviderError } from '../chat-provider'
import type { ToolDefinition } from '../services/tool-registry'

export interface ToolTurn {
  /** Caller-supplied id; provider ids are opaque strings. */
  id: string
  name: string
  args: Record<string, unknown>
}

export type ToolModelReply =
  | { kind: 'text'; text: string }
  | { kind: 'tool'; turn: ToolTurn; /** provider-native assistant turn, replayed verbatim */ raw: unknown }

/**
 * A conversation kept in the provider's own message shape, so a tool result can
 * be handed back in the form the protocol expects (a `tool` message for OpenAI,
 * a `tool_result` block for Anthropic).
 */
export interface ToolConversation {
  api: ProviderApi
  system: string
  messages: unknown[]
}

const MAX_TOKENS = 900
const ANTHROPIC_VERSION = '2023-06-01'

export function createConversation(api: ProviderApi, system: string): ToolConversation {
  return { api, system, messages: [] }
}

export function appendUserText(conversation: ToolConversation, text: string): void {
  if (conversation.api === 'anthropic') {
    conversation.messages.push({ role: 'user', content: [{ type: 'text', text }] })
    return
  }
  conversation.messages.push({ role: 'user', content: text })
}

interface ProviderCallConfig {
  apiKey: string
  baseUrl: string
  model: string
}

function toolSchemas(tools: ToolDefinition[]): unknown[] {
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  }))
}

function anthropicTools(tools: ToolDefinition[]): unknown[] {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.parameters,
  }))
}

/** One model round trip. Throws `ProviderError` on a rejected request. */
export async function requestToolDecision(
  conversation: ToolConversation,
  tools: ToolDefinition[],
  config: ProviderCallConfig,
): Promise<ToolModelReply> {
  if (conversation.api === 'anthropic') return await requestAnthropic(conversation, tools, config)
  return await requestOpenAI(conversation, tools, config)
}

async function requestOpenAI(
  conversation: ToolConversation,
  tools: ToolDefinition[],
  config: ProviderCallConfig,
): Promise<ToolModelReply> {
  const response = await fetch(`${config.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      model: config.model,
      stream: false,
      max_tokens: MAX_TOKENS,
      messages: [{ role: 'system', content: conversation.system }, ...conversation.messages],
      tools: toolSchemas(tools),
      tool_choice: 'auto',
    }),
  })

  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).slice(0, 500)
    throw new ProviderError(response.status, detail)
  }

  const payload = (await response.json()) as {
    choices?: Array<{
      message?: {
        content?: unknown
        tool_calls?: Array<{ id?: unknown; function?: { name?: unknown; arguments?: unknown } }>
      }
    }>
  }

  const message = payload.choices?.[0]?.message
  const call = message?.tool_calls?.[0]
  const name = call?.function?.name
  const rawArgs = call?.function?.arguments

  if (typeof name === 'string' && name.length > 0) {
    return {
      kind: 'tool',
      turn: {
        id: typeof call?.id === 'string' && call.id.length > 0 ? call.id : `call_${name}`,
        name,
        args: parseArgs(rawArgs),
      },
      raw: message,
    }
  }

  const text = typeof message?.content === 'string' ? message.content.trim() : ''
  return { kind: 'text', text }
}

async function requestAnthropic(
  conversation: ToolConversation,
  tools: ToolDefinition[],
  config: ProviderCallConfig,
): Promise<ToolModelReply> {
  const response = await fetch(`${config.baseUrl.replace(/\/+$/, '')}/messages`, {
    method: 'POST',
    headers: {
      'x-api-key': config.apiKey,
      'anthropic-version': ANTHROPIC_VERSION,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      model: config.model,
      max_tokens: MAX_TOKENS,
      system: conversation.system,
      messages: conversation.messages,
      tools: anthropicTools(tools),
    }),
  })

  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).slice(0, 500)
    throw new ProviderError(response.status, detail)
  }

  const payload = (await response.json()) as {
    content?: Array<{ type?: string; text?: unknown; id?: unknown; name?: unknown; input?: unknown }>
  }

  const blocks = Array.isArray(payload.content) ? payload.content : []
  const toolBlock = blocks.find((block) => block.type === 'tool_use')

  if (toolBlock && typeof toolBlock.name === 'string') {
    return {
      kind: 'tool',
      turn: {
        id:
          typeof toolBlock.id === 'string' && toolBlock.id.length > 0
            ? toolBlock.id
            : `call_${toolBlock.name}`,
        name: toolBlock.name,
        args:
          toolBlock.input && typeof toolBlock.input === 'object' && !Array.isArray(toolBlock.input)
            ? (toolBlock.input as Record<string, unknown>)
            : {},
      },
      raw: { role: 'assistant', content: blocks },
    }
  }

  const text = blocks
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text as string)
    .join('')
    .trim()

  return { kind: 'text', text }
}

function parseArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>
  if (typeof raw !== 'string' || raw.trim().length === 0) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

/**
 * Records the assistant's tool call and the tool's result in the provider's own
 * shape, so the next round trip is a valid conversation.
 */
export function appendToolResult(
  conversation: ToolConversation,
  reply: Extract<ToolModelReply, { kind: 'tool' }>,
  resultText: string,
): void {
  if (conversation.api === 'anthropic') {
    conversation.messages.push(reply.raw)
    conversation.messages.push({
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: reply.turn.id, content: resultText }],
    })
    return
  }

  conversation.messages.push(reply.raw)
  conversation.messages.push({
    role: 'tool',
    tool_call_id: reply.turn.id,
    content: resultText,
  })
}

/** Rejects a tool call the model invented, before anything runs. */
export function knownToolName(tools: ToolDefinition[], name: string): boolean {
  return tools.some((tool) => tool.name === name)
}
