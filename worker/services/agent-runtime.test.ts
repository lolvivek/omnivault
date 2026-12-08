import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PermissionLevel } from '../../shared/agent-types'
import { runAgentTask, type AgentTaskRow } from './agent-runtime'

/**
 * These tests drive the real execution loop against a stand-in for PostgREST
 * and for the model provider, so what they prove is the loop's behaviour:
 * which tool runs, when it stops for approval, and what it writes down.
 */

const USER_ID = '11111111-1111-4111-8111-111111111111'
const TASK_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const ENV = { SUPABASE_URL: 'https://project.supabase.co', SUPABASE_ANON_KEY: 'anon' }
const PROVIDER = {
  apiKey: 'model-key',
  baseUrl: 'https://provider.test/v1',
  model: 'test-model',
  api: 'openai' as const,
}

function taskRow(overrides: Partial<AgentTaskRow> = {}): AgentTaskRow {
  return {
    id: TASK_ID,
    user_id: USER_ID,
    thread_id: null,
    project_id: null,
    title: 'Remember a preference',
    objective: 'Remember that my favourite colour is blue',
    mode: 'agent',
    status: 'queued',
    permission_level: 2,
    progress: 0,
    current_step: null,
    result: null,
    error: null,
    model: 'test-model',
    step_count: 0,
    plan: [],
    pending_call: null,
    cancel_requested: false,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    started_at: null,
    finished_at: null,
    ...overrides,
  }
}

interface Harness {
  row: AgentTaskRow
  patches: Array<Record<string, unknown>>
  events: Array<{ kind: string; message: string }>
  notifications: Array<Record<string, unknown>>
  memoryWrites: Array<Record<string, unknown>>
  providerCalls: number
}

type ProviderReply = { status?: number; body: unknown }

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function install(options: {
  replies: ProviderReply[]
  row?: AgentTaskRow
  memories?: unknown[]
  repeatLastReply?: boolean
}): Harness {
  const harness: Harness = {
    row: options.row ?? taskRow(),
    patches: [],
    events: [],
    notifications: [],
    memoryWrites: [],
    providerCalls: 0,
  }

  let replyIndex = 0

  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const url = new URL(raw)
    const method = (init.method ?? 'GET').toUpperCase()
    const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null

    if (url.pathname.endsWith('/chat/completions')) {
      harness.providerCalls += 1
      const chosen = options.replies[Math.min(replyIndex, options.replies.length - 1)] ?? {
        body: { choices: [] },
      }
      if (options.repeatLastReply) replyIndex = Math.max(0, options.replies.length - 1)
      else replyIndex += 1
      return json(chosen.body, chosen.status ?? 200)
    }

    if (url.pathname === '/rest/v1/agent_task_events') {
      if (method === 'GET') return json([])
      harness.events.push({ kind: String(body?.kind ?? ''), message: String(body?.message ?? '') })
      return json([])
    }

    if (url.pathname === '/rest/v1/agent_tasks') {
      if (method === 'PATCH') {
        harness.patches.push(body ?? {})
        harness.row = { ...harness.row, ...(body ?? {}) } as AgentTaskRow
        return json([harness.row])
      }
      return json([])
    }

    if (url.pathname === '/rest/v1/notification_events') {
      harness.notifications.push(body ?? {})
      return json([])
    }

    if (url.pathname === '/rest/v1/assistant_memories') {
      if (method === 'GET') return json(options.memories ?? [])
      harness.memoryWrites.push(body ?? {})
      return json([{ id: 'memory-1', title: body?.title }], 201)
    }

    if (url.pathname === '/rest/v1/projects') return json([])

    throw new Error(`unexpected fetch ${method} ${url.pathname}`)
  })

  return harness
}

function toolCall(name: string, args: Record<string, unknown>): ProviderReply {
  return {
    body: {
      choices: [
        {
          message: {
            content: null,
            tool_calls: [
              { id: `call_${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } },
            ],
          },
        },
      ],
    },
  }
}

function text(content: string): ProviderReply {
  return { body: { choices: [{ message: { content } }] } }
}

const SAVE = toolCall('save_memory', { title: 'Favourite colour', body: 'Blue', category: 'preference' })

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('runAgentTask', () => {
  it('runs an approved-class tool without asking at level 2 and records every step', async () => {
    const harness = install({ replies: [SAVE, text('Saved your favourite colour.')] })

    const outcome = await runAgentTask({
      env: ENV,
      token: 'token',
      userId: USER_ID,
      task: taskRow({ permission_level: 2 }),
      provider: PROVIDER,
    })

    expect(outcome.task.status).toBe('completed')
    expect(outcome.task.result).toBe('Saved your favourite colour.')
    expect(outcome.awaitingApproval).toBe(false)

    expect(harness.memoryWrites).toHaveLength(1)
    expect(harness.memoryWrites[0]).toMatchObject({ title: 'Favourite colour', user_id: USER_ID })

    const kinds = harness.events.map((event) => event.kind)
    expect(kinds).toContain('tool')
    expect(kinds).toContain('tool_result')
    expect(kinds).toContain('result')

    expect(harness.notifications.at(-1)).toMatchObject({ kind: 'task_completed', task_id: TASK_ID })
    expect(harness.row.progress).toBe(100)
    expect(harness.row.finished_at).not.toBeNull()
  })

  it('stops and asks at level 1, storing exactly what it wants to run', async () => {
    const harness = install({ replies: [SAVE, text('unused')] })

    const outcome = await runAgentTask({
      env: ENV,
      token: 'token',
      userId: USER_ID,
      task: taskRow({ permission_level: 1 }),
      provider: PROVIDER,
    })

    expect(outcome.task.status).toBe('awaiting_approval')
    expect(outcome.awaitingApproval).toBe(true)
    expect(outcome.task.pending_call).toMatchObject({ tool: 'save_memory', risk: 'write' })

    expect(harness.memoryWrites).toHaveLength(0)
    expect(harness.events.map((event) => event.kind)).toContain('approval_request')
    expect(harness.notifications.at(-1)).toMatchObject({ kind: 'approval_required' })
  })

  it('refuses a write at level 0 and tells the model, without touching the database', async () => {
    const harness = install({
      replies: [SAVE, text('I cannot save that with read-only permission.')],
    })

    const outcome = await runAgentTask({
      env: ENV,
      token: 'token',
      userId: USER_ID,
      task: taskRow({ permission_level: 0 }),
      provider: PROVIDER,
    })

    expect(outcome.task.status).toBe('completed')
    expect(harness.memoryWrites).toHaveLength(0)
    expect(harness.events.some((event) => event.message.includes('does not allow write'))).toBe(true)
  })

  it('fails the task when the provider rejects the request', async () => {
    const harness = install({ replies: [{ status: 500, body: { error: 'boom' } }] })

    const outcome = await runAgentTask({
      env: ENV,
      token: 'token',
      userId: USER_ID,
      task: taskRow(),
      provider: PROVIDER,
    })

    expect(outcome.task.status).toBe('failed')
    expect(outcome.task.error).toContain('model request failed')
    expect(harness.notifications.at(-1)).toMatchObject({ kind: 'task_failed' })
  })

  it('pauses at the step budget instead of looping forever', async () => {
    const loop: PermissionLevel = 0
    const harness = install({
      replies: [toolCall('list_tasks', {})],
      repeatLastReply: true,
      row: taskRow({ permission_level: 0 }),
    })

    const outcome = await runAgentTask({
      env: ENV,
      token: 'token',
      userId: USER_ID,
      task: taskRow({ permission_level: loop }),
      provider: PROVIDER,
    })

    expect(outcome.task.status).toBe('paused')
    expect(outcome.task.error).toContain('step limit')
    expect(harness.providerCalls).toBe(4)
    expect(harness.row.step_count).toBe(4)
  })

  it('runs an approved action before planning the next step', async () => {
    const pending = {
      tool: 'save_memory',
      args: { title: 'Favourite colour', body: 'Blue', category: 'preference' },
      risk: 'write' as const,
      summary: 'Run save_memory · title: Favourite colour',
    }
    const harness = install({
      replies: [text('Saved it.')],
      row: taskRow({ status: 'awaiting_approval', permission_level: 1, pending_call: pending }),
    })

    const outcome = await runAgentTask({
      env: ENV,
      token: 'token',
      userId: USER_ID,
      task: harness.row,
      provider: PROVIDER,
      approved: true,
    })

    expect(harness.memoryWrites).toHaveLength(1)
    expect(harness.events.map((event) => event.kind)).toContain('approval_decision')
    expect(outcome.task.pending_call).toBeNull()
    expect(outcome.task.status).toBe('completed')
  })

  it('honours a cancellation request before the next model call', async () => {
    const harness = install({ replies: [text('unused')], row: taskRow({ cancel_requested: true }) })

    const outcome = await runAgentTask({
      env: ENV,
      token: 'token',
      userId: USER_ID,
      task: harness.row,
      provider: PROVIDER,
    })

    expect(outcome.task.status).toBe('cancelled')
    expect(harness.providerCalls).toBe(0)
  })
})
