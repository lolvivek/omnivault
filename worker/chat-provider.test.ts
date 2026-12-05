import { describe, expect, it } from 'vitest'
import { buildChatMessages, streamDeltas, SYSTEM_PROMPT, toAnthropicMessages } from './chat-provider'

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
})
