import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildChatMessages,
  describeProviderFailure,
  ProviderError,
  ProviderTimeoutError,
  streamDeltas,
  SYSTEM_PROMPT,
  testProviderConnection,
  toAnthropicMessages,
} from './chat-provider'

const OPENAI_CONFIG = {
  ok: true as const,
  apiKey: 'sk-test-key',
  baseUrl: 'https://api.example.com/v1',
  model: 'model-1',
  api: 'openai' as const,
}

describe('describeProviderFailure', () => {
  it('separates a rejected key, an empty balance, a rate limit and a wrong model', () => {
    expect(describeProviderFailure(401)).toMatchObject({ error: 'model_auth_failed', status: 401 })
    expect(describeProviderFailure(403)).toMatchObject({ error: 'model_auth_failed' })
    expect(describeProviderFailure(402)).toMatchObject({ error: 'model_out_of_credits' })
    expect(describeProviderFailure(404)).toMatchObject({ error: 'model_not_found' })
    expect(describeProviderFailure(429)).toMatchObject({ error: 'model_rate_limited' })
    expect(describeProviderFailure(400)).toMatchObject({ error: 'model_bad_request' })
    expect(describeProviderFailure(503)).toMatchObject({ error: 'model_unavailable' })
    expect(describeProviderFailure(418)).toMatchObject({ error: 'model_error', status: 418 })
  })

  it('reads an invalid key even when the provider answers 400', () => {
    // Google's exact answer to a bad key, through its OpenAI-compatible endpoint.
    const google = JSON.stringify([
      { error: { code: 400, message: 'Please pass a valid API key', status: 'INVALID_ARGUMENT' } },
    ])

    expect(describeProviderFailure(400, google)).toMatchObject({ error: 'model_auth_failed', status: 400 })
    expect(describeProviderFailure(400, '{"error":{"message":"Incorrect API key provided"}}')).toMatchObject({
      error: 'model_auth_failed',
    })
  })

  it('keeps a bad request and a missing model apart', () => {
    expect(describeProviderFailure(400, '{"error":"bad json"}')).toMatchObject({
      error: 'model_bad_request',
    })
    expect(
      describeProviderFailure(400, '{"error":{"message":"model gemini-nope is not supported"}}'),
    ).toMatchObject({ error: 'model_not_found' })
  })

  it('treats a quota refusal as an empty balance, not a rejected key', () => {
    expect(
      describeProviderFailure(403, '{"error":{"message":"Quota exceeded for this project"}}'),
    ).toMatchObject({
      error: 'model_out_of_credits',
    })
    expect(describeProviderFailure(403, '{"error":{"message":"permission denied"}}')).toMatchObject({
      error: 'model_auth_failed',
    })
  })

  it('gives every failure a sentence and no request detail', () => {
    for (const status of [400, 401, 402, 404, 429, 500, 418]) {
      const failure = describeProviderFailure(status)
      expect(failure.message.length).toBeGreaterThan(20)
      expect(JSON.stringify(failure)).not.toContain('sk-test-key')
    }
  })
})

describe('testProviderConnection', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('spends one minimal OpenAI-shaped request with a bearer key', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = []
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), init })
      return new Response('{"ok":true}', { status: 200 })
    })

    await testProviderConnection(OPENAI_CONFIG)

    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe('https://api.example.com/v1/chat/completions')
    const headers = calls[0]?.init.headers as Record<string, string>
    expect(headers.Authorization).toBe('Bearer sk-test-key')
    expect(JSON.parse(String(calls[0]?.init.body))).toMatchObject({
      model: 'model-1',
      max_tokens: 1,
      stream: false,
    })
  })

  it('uses the Messages API shape for Claude', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = []
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), init })
      return new Response('{}', { status: 200 })
    })

    await testProviderConnection({
      ...OPENAI_CONFIG,
      baseUrl: 'https://api.anthropic.com/v1',
      api: 'anthropic',
    })

    expect(calls[0]?.url).toBe('https://api.anthropic.com/v1/messages')
    const headers = calls[0]?.init.headers as Record<string, string>
    expect(headers['x-api-key']).toBe('sk-test-key')
    expect(headers['anthropic-version']).toBeTruthy()
    expect(headers.Authorization).toBeUndefined()
  })

  it('raises the provider status so the caller can name the cause', async () => {
    vi.stubGlobal('fetch', async () => new Response('unauthorised', { status: 401 }))

    await expect(testProviderConnection(OPENAI_CONFIG)).rejects.toMatchObject({ status: 401 })
    await expect(testProviderConnection(OPENAI_CONFIG)).rejects.toBeInstanceOf(ProviderError)
  })

  it('reports a silent provider as a timeout, not as a status', async () => {
    vi.stubGlobal('fetch', async () => {
      const error = new Error('The operation timed out')
      error.name = 'TimeoutError'
      throw error
    })

    await expect(testProviderConnection(OPENAI_CONFIG)).rejects.toBeInstanceOf(ProviderTimeoutError)
  })
})

describe('buildChatMessages', () => {
  it('sends only the system prompt when there is no memory', () => {
    const messages = buildChatMessages([{ role: 'user', text: 'Hello' }])
    expect(messages[0]).toEqual({ role: 'system', content: SYSTEM_PROMPT })
    expect(messages[1]).toEqual({ role: 'user', content: 'Hello' })
  })

  it('appends saved memory to the system prompt, before the turns', () => {
    const messages = buildChatMessages(
      [{ role: 'user', text: 'What is the launch date?' }],
      '### launch.md\nLaunch is on 14 March.',
    )

    const system = messages[0]
    expect(system?.role).toBe('system')
    expect(String(system?.content)).toContain(SYSTEM_PROMPT)
    expect(String(system?.content)).toContain('Launch is on 14 March.')
    expect(messages).toHaveLength(2)
    expect(messages[1]).toEqual({ role: 'user', content: 'What is the launch date?' })
  })

  it('treats whitespace-only memory as none', () => {
    const messages = buildChatMessages([{ role: 'user', text: 'Hi' }], '   \n  ')
    expect(messages[0]).toEqual({ role: 'system', content: SYSTEM_PROMPT })
  })
})

describe('toAnthropicMessages', () => {
  it('keeps the system prompt out of the turn list', () => {
    const request = toAnthropicMessages([
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: 'Hi' },
    ])

    expect(request.system).toBe('Be brief.')
    expect(request.messages).toEqual([{ role: 'user', content: 'Hi' }])
  })

  it('turns a data-URL image into a base64 block, with text first', () => {
    const request = toAnthropicMessages([
      {
        role: 'user',
        content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } }],
      },
    ])

    expect(request.messages[0]).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: 'Read this image.' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } },
      ],
    })
  })

  it('keeps text and an image in the order they were sent', () => {
    const request = toAnthropicMessages([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'What is in this chart?' },
          { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,QQ==' } },
        ],
      },
    ])

    const [turn] = request.messages
    expect(Array.isArray(turn?.content)).toBe(true)
    expect(turn?.content).toEqual([
      { type: 'text', text: 'What is in this chart?' },
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'QQ==' } },
    ])
  })

  it('drops a turn Claude could not read', () => {
    const request = toAnthropicMessages([
      { role: 'user', content: '' },
      { role: 'assistant', content: [{ type: 'text', text: '   ' }] },
    ])

    expect(request.messages).toEqual([])
  })
})

describe('streamDeltas', () => {
  function frameStream(text: string): ReadableStream<Uint8Array> {
    return new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(text))
        controller.close()
      },
    })
  }

  it('reads OpenAI chat-completion chunks', async () => {
    const body = frameStream(
      'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n' +
        'data: {"choices":[{"delta":{"content":"lo"}}]}\n\n' +
        'data: [DONE]\n\n',
    )

    const parts: string[] = []
    for await (const delta of streamDeltas(body)) parts.push(delta)
    expect(parts.join('')).toBe('Hello')
  })

  it('reads Claude text deltas and stops at message_stop', async () => {
    const body = frameStream(
      [
        'event: content_block_delta',
        'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Cla"}}',
        '',
        'event: content_block_delta',
        'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"ude"}}',
        '',
        'event: message_stop',
        'data: {"type":"message_stop"}',
        '',
      ].join('\n'),
    )

    const parts: string[] = []
    for await (const delta of streamDeltas(body, 'anthropic')) parts.push(delta)
    expect(parts.join('')).toBe('Claude')
  })

  it('ignores Claude frames that carry no text', async () => {
    const body = frameStream(
      [
        'event: message_start',
        'data: {"type":"message_start","message":{"content":[]}}',
        '',
        'event: content_block_start',
        'data: {"type":"content_block_start","index":0}',
        '',
        'event: message_stop',
        'data: {"type":"message_stop"}',
        '',
      ].join('\n'),
    )

    const parts: string[] = []
    for await (const delta of streamDeltas(body, 'anthropic')) parts.push(delta)
    expect(parts).toEqual([])
  })

  it('reads frames that end in CRLF, even across a chunk boundary', async () => {
    // Gateways built on a Node server commonly send \r\n. Splitting the pairs
    // between two chunks is what a real socket does under load.
    const encoder = new TextEncoder()
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"Hel"}}]}\r'))
        controller.enqueue(
          encoder.encode('\n\r\ndata: {"choices":[{"delta":{"content":"lo"}}]}\r\n\r\ndata: [DONE]\r\n\r\n'),
        )
        controller.close()
      },
    })

    const parts: string[] = []
    for await (const delta of streamDeltas(body)) parts.push(delta)
    expect(parts.join('')).toBe('Hello')
  })
})
