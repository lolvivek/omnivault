import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentTaskRow } from './agent-runtime'
import { cancelTask, decideTaskApproval, runTaskNow } from '../routes/tasks'

const USER_ID = '11111111-1111-4111-8111-111111111111'
const TASK_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const TOKEN = 'user-access-token'
const ENV = {
  SUPABASE_URL: 'https://project.supabase.co',
  SUPABASE_ANON_KEY: 'public-anon-key',
  OPENAI_API_KEY: 'fake-provider-key',
  OPENAI_BASE_URL: 'https://provider.test/v1',
  CHAT_MODEL: 'integration-test-model',
}

type Row = Record<string, unknown>
type ProviderReply = { status?: number; body: unknown }
type FetchRecord = { url: URL; method: string; headers: Headers; body: unknown }

interface Harness {
  tables: Map<string, Row[]>
  requests: FetchRecord[]
  providerCalls: Array<{ body: Row }>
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
    model: 'integration-test-model',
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

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function selectRows(url: URL, rows: Row[]): Row[] {
  let selected = rows.filter((row) =>
    [...url.searchParams.entries()]
      .filter(([, value]) => value.startsWith('eq.'))
      .every(([key, value]) => String(row[key] ?? '') === value.slice(3)),
  )

  const order = url.searchParams.get('order')
  if (order) {
    const fields = order.split(',').map((part) => {
      const [field, direction] = part.trim().split('.')
      return { field, direction }
    })
    selected = [...selected].sort((left, right) => {
      for (const { field, direction } of fields) {
        const a = left[field]
        const b = right[field]
        const comparison =
          typeof a === 'number' && typeof b === 'number'
            ? a - b
            : String(a ?? '').localeCompare(String(b ?? ''))
        if (comparison !== 0) return direction === 'desc' ? -comparison : comparison
      }
      return 0
    })
  }

  const rawLimit = url.searchParams.get('limit')
  const limit = rawLimit === null ? null : Number(rawLimit)
  if (limit !== null && Number.isFinite(limit) && limit >= 0) selected = selected.slice(0, limit)

  const columns = url.searchParams.get('select')
  if (!columns || columns === '*') return selected.map((row) => ({ ...row }))
  const names = columns.split(',').map((column) => column.trim())
  return selected.map((row) =>
    Object.fromEntries(names.filter((name) => name in row).map((name) => [name, row[name]])),
  )
}

function install(options: {
  replies: ProviderReply[]
  task?: AgentTaskRow
  projects?: Row[]
  onProviderCall?: (harness: Harness) => Promise<void>
}): Harness {
  const harness: Harness = {
    tables: new Map([
      ['agent_tasks', [(options.task ?? taskRow()) as unknown as Row]],
      ['agent_task_events', []],
      ['assistant_memories', []],
      ['notification_events', []],
      ['projects', options.projects ?? []],
      ['user_ai_keys', []],
    ]),
    requests: [],
    providerCalls: [],
  }
  let replyIndex = 0

  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const url = new URL(raw)
    const method = (init.method ?? 'GET').toUpperCase()
    const headers = new Headers(init.headers)
    const body = init.body ? (JSON.parse(String(init.body)) as unknown) : null
    harness.requests.push({ url, method, headers, body })

    if (url.hostname === 'provider.test') {
      if (method !== 'POST' || !url.pathname.endsWith('/chat/completions')) {
        throw new Error(`unexpected provider request ${method} ${url.pathname}`)
      }
      harness.providerCalls.push({ body: body as Row })
      await options.onProviderCall?.(harness)
      const reply = options.replies[replyIndex++]
      if (!reply) throw new Error(`fake provider has no reply ${replyIndex}`)
      return json(reply.body, reply.status ?? 200)
    }

    if (url.origin !== ENV.SUPABASE_URL || !url.pathname.startsWith('/rest/v1/')) {
      throw new Error(`unexpected fetch ${method} ${url}`)
    }

    const table = url.pathname.slice('/rest/v1/'.length)
    const rows = harness.tables.get(table)
    if (!rows) throw new Error(`unexpected PostgREST table ${table}`)

    if (
      headers.get('authorization') !== `Bearer ${TOKEN}` ||
      headers.get('apikey') !== ENV.SUPABASE_ANON_KEY
    ) {
      return json({ message: 'invalid caller credentials' }, 401)
    }

    // Model the owner-row policy for tables carrying user_id. Tables without
    // that column (for example, the provider key lookup) remain token-gated.
    const visibleRows = rows.filter((row) => !('user_id' in row) || row.user_id === USER_ID)

    if (method === 'GET') return json(selectRows(url, visibleRows))

    const matches = visibleRows.filter((row) =>
      [...url.searchParams.entries()]
        .filter(([, value]) => value.startsWith('eq.'))
        .every(([key, value]) => String(row[key] ?? '') === value.slice(3)),
    )

    if (method === 'POST') {
      const incoming = Array.isArray(body) ? body : [body]
      const inserted: Row[] = incoming.map((value) => {
        const entry = value as Row
        return {
          ...entry,
          id: entry.id ?? `${table}-${rows.length + 1}`,
          created_at: entry.created_at ?? '2026-01-01T00:00:00.000Z',
        }
      })
      if (inserted.some((entry) => 'user_id' in entry && entry.user_id !== USER_ID)) {
        return json({ message: 'row owner does not match caller' }, 403)
      }
      if (
        table === 'agent_task_events' &&
        inserted.some((entry) =>
          rows.some((existing) => existing.task_id === entry.task_id && existing.seq === entry.seq),
        )
      ) {
        return json({ message: 'duplicate task event sequence' }, 409)
      }
      rows.push(...inserted)
      return headers.get('Prefer')?.includes('return=minimal') ? json([]) : json(inserted)
    }

    if (method === 'PATCH') {
      const patch = body as Row
      for (const row of matches) Object.assign(row, patch)
      return json(matches.map((row) => ({ ...row })))
    }

    if (method === 'DELETE') {
      const deleted = [...matches]
      harness.tables.set(
        table,
        rows.filter((row) => !matches.includes(row)),
      )
      return json(deleted)
    }

    throw new Error(`unexpected PostgREST method ${method} ${table}`)
  })

  return harness
}

function toolCall(name: string, args: Row): ProviderReply {
  return {
    body: {
      id: 'chatcmpl-integration',
      choices: [
        {
          finish_reason: 'tool_calls',
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                id: `call_${name}`,
                type: 'function',
                function: { name, arguments: JSON.stringify(args) },
              },
            ],
          },
        },
      ],
    },
  }
}

function finalText(content: string): ProviderReply {
  return {
    body: {
      id: 'chatcmpl-integration',
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }],
    },
  }
}

function events(harness: Harness): Row[] {
  return harness.tables.get('agent_task_events') ?? []
}

describe('agent task execution integration', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('runs a provider tool call through the real registry and records the result', async () => {
    const harness = install({
      replies: [toolCall('list_projects', {}), finalText('I found the project.')],
      projects: [{ id: 'project-1', user_id: USER_ID, name: 'Orchid', instructions: 'Keep notes tidy.' }],
    })

    const response = await runTaskNow(ENV, TOKEN, USER_ID, TASK_ID)
    const result = (await response.json()) as { task: AgentTaskRow }

    expect(response.status).toBe(200)
    expect(result.task.status).toBe('completed')
    expect(result.task.result).toBe('I found the project.')
    expect(harness.providerCalls).toHaveLength(2)
    expect(harness.providerCalls[0]?.body.tools).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ function: expect.objectContaining({ name: 'list_projects' }) }),
      ]),
    )
    expect(harness.providerCalls[1]?.body.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: 'tool', content: expect.stringContaining('Orchid') }),
      ]),
    )
    expect(events(harness).map((event) => event.kind)).toEqual(
      expect.arrayContaining(['tool', 'tool_result', 'result']),
    )
    expect(events(harness).map((event) => event.seq)).toEqual([1, 2, 3, 4])
  })

  it('persists an approval before the write and executes it exactly once after approval', async () => {
    const harness = install({
      task: taskRow({ permission_level: 1 }),
      replies: [
        toolCall('save_memory', { title: 'Favourite colour', body: 'Blue', category: 'preference' }),
        finalText('Saved your preference.'),
      ],
    })

    const first = await runTaskNow(ENV, TOKEN, USER_ID, TASK_ID)
    const waiting = (await first.json()) as { task: AgentTaskRow }
    expect(waiting.task.status).toBe('awaiting_approval')
    expect(harness.tables.get('assistant_memories')).toHaveLength(0)
    expect(events(harness).some((event) => event.kind === 'approval_request')).toBe(true)

    const approved = await decideTaskApproval(
      ENV,
      TOKEN,
      USER_ID,
      TASK_ID,
      new Request('https://app.test/api/tasks/approve', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ decision: 'approve' }),
      }),
    )
    const completed = (await approved.json()) as { task: AgentTaskRow }

    expect(approved.status).toBe(200)
    expect(completed.task.status).toBe('completed')
    expect(harness.tables.get('assistant_memories')).toHaveLength(1)
    expect(harness.tables.get('assistant_memories')?.[0]).toMatchObject({
      user_id: USER_ID,
      title: 'Favourite colour',
    })
    expect(events(harness).some((event) => event.kind === 'approval_decision')).toBe(true)
  })

  it('resumes from persisted events after a provider interruption without repeating the tool', async () => {
    const harness = install({
      replies: [
        toolCall('list_projects', {}),
        { status: 503, body: { error: { message: 'temporary outage' } } },
        finalText('The project is Orchid.'),
      ],
      projects: [{ id: 'project-1', user_id: USER_ID, name: 'Orchid', instructions: null }],
    })

    const interrupted = await runTaskNow(ENV, TOKEN, USER_ID, TASK_ID)
    const failed = (await interrupted.json()) as { task: AgentTaskRow }
    expect(failed.task.status).toBe('failed')
    expect(failed.task.step_count).toBe(1)

    const resumed = await runTaskNow(ENV, TOKEN, USER_ID, TASK_ID)
    const completed = (await resumed.json()) as { task: AgentTaskRow }
    expect(completed.task.status).toBe('completed')
    expect(completed.task.result).toBe('The project is Orchid.')
    expect(harness.providerCalls).toHaveLength(3)

    const resumeMessages = harness.providerCalls[2]?.body.messages as Array<Row>
    expect(
      resumeMessages?.some(
        (message) =>
          message.role === 'user' &&
          typeof message.content === 'string' &&
          message.content.includes('Work already done') &&
          message.content.includes('Read 1 project(s).'),
      ),
    ).toBe(true)
    expect(
      harness.requests.filter(
        (request) => request.url.pathname === '/rest/v1/projects' && request.method === 'GET',
      ),
    ).toHaveLength(1)
    expect(events(harness).map((event) => event.seq)).toEqual(
      [...events(harness)].map((event) => event.seq).sort((a, b) => Number(a) - Number(b)),
    )
  })

  it('rejects a pending write without calling its PostgREST endpoint', async () => {
    const harness = install({
      task: taskRow({ permission_level: 1 }),
      replies: [toolCall('save_memory', { title: 'Favourite colour', body: 'Blue', category: 'preference' })],
    })

    await runTaskNow(ENV, TOKEN, USER_ID, TASK_ID)
    const response = await decideTaskApproval(
      ENV,
      TOKEN,
      USER_ID,
      TASK_ID,
      new Request('https://app.test/api/tasks/approve', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ decision: 'reject' }),
      }),
    )
    const rejected = (await response.json()) as { task: AgentTaskRow }

    expect(rejected.task.status).toBe('paused')
    expect(rejected.task.pending_call).toBeNull()
    expect(harness.tables.get('assistant_memories')).toHaveLength(0)
    expect(harness.providerCalls).toHaveLength(1)
    expect(events(harness).some((event) => String(event.message).startsWith('Rejected:'))).toBe(true)
  })

  it('stops an in-flight model response before it can execute a newly requested cancellation', async () => {
    let cancellationSent = false
    const harness = install({
      replies: [toolCall('save_memory', { title: 'Favourite colour', body: 'Blue', category: 'preference' })],
      onProviderCall: async () => {
        if (cancellationSent) return
        cancellationSent = true
        await cancelTask(ENV, TOKEN, USER_ID, TASK_ID)
      },
    })

    const response = await runTaskNow(ENV, TOKEN, USER_ID, TASK_ID)
    const cancelled = (await response.json()) as { task: AgentTaskRow }

    expect(cancelled.task.status).toBe('cancelled')
    expect(cancelled.task.cancel_requested).toBe(true)
    expect(harness.providerCalls).toHaveLength(1)
    expect(harness.tables.get('assistant_memories')).toHaveLength(0)
    expect(
      harness.requests.some(
        (request) => request.url.pathname === '/rest/v1/assistant_memories' && request.method === 'POST',
      ),
    ).toBe(false)
  })

  it('uses the caller session token for database requests', async () => {
    const harness = install({ replies: [finalText('Nothing to change.')] })
    await runTaskNow(ENV, TOKEN, USER_ID, TASK_ID)

    const databaseRequests = harness.requests.filter(
      (request) => request.url.hostname === 'project.supabase.co',
    )
    expect(databaseRequests.length).toBeGreaterThan(0)
    expect(
      databaseRequests.every((request) => request.headers.get('authorization') === `Bearer ${TOKEN}`),
    ).toBe(true)
    expect(databaseRequests.every((request) => request.headers.get('apikey') === ENV.SUPABASE_ANON_KEY)).toBe(
      true,
    )
  })
})
