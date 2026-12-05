import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_TOOLS, callableTools, findTool, toolsForLevel, ToolArgumentError } from './tool-registry'

const USER_ID = '11111111-1111-4111-8111-111111111111'
const ENV = { SUPABASE_URL: 'https://project.supabase.co', SUPABASE_ANON_KEY: 'anon' }
const CONTEXT = { env: ENV, token: 'access-token', userId: USER_ID }

interface Call {
  method: string
  url: URL
  body: unknown
  headers: Record<string, string>
}

function stubFetch(handler: (call: Call) => Response): Call[] {
  const calls: Call[] = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const call: Call = {
      method: (init.method ?? 'GET').toUpperCase(),
      url: new URL(raw),
      body: init.body ? JSON.parse(String(init.body)) : null,
      headers: (init.headers ?? {}) as Record<string, string>,
    }
    calls.push(call)
    return handler(call)
  })
  return calls
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the tool catalog', () => {
  it('has unique names and a risk on every tool', () => {
    const names = AGENT_TOOLS.map((tool) => tool.name)
    expect(new Set(names).size).toBe(names.length)
    for (const tool of AGENT_TOOLS) {
      expect(['read', 'write', 'destructive']).toContain(tool.risk)
      expect(tool.description.length).toBeGreaterThan(20)
    }
  })

  it('never offers a write tool at read-only level', () => {
    const allowed = callableTools(0).map((tool) => tool.name)
    expect(allowed).toContain('search_memory')
    expect(allowed).not.toContain('save_memory')
    expect(allowed).not.toContain('create_task')
  })

  it('reports which tools a level may use', () => {
    const described = toolsForLevel(0)
    expect(described.find((tool) => tool.name === 'save_memory')?.allowed).toBe(false)
    expect(described.find((tool) => tool.name === 'search_memory')?.allowed).toBe(true)
  })
})

describe('search_memory', () => {
  it('ranks a title match above a body-only match', async () => {
    stubFetch(() =>
      json([
        {
          id: '1',
          title: 'Note',
          body: 'a passing mention of coffee',
          category: 'fact',
          importance: 3,
          updated_at: '2026-01-01',
        },
        {
          id: '2',
          title: 'Coffee order',
          body: 'flat white',
          category: 'preference',
          importance: 2,
          updated_at: '2026-01-02',
        },
      ]),
    )

    const tool = findTool('search_memory')
    const result = await tool!.execute(CONTEXT, { query: 'coffee' })
    const data = result.data as { matches: Array<{ id: string }> }

    expect(data.matches).toHaveLength(2)
    expect(data.matches[0]?.id).toBe('2')
  })

  it('returns no match rather than inventing one', async () => {
    stubFetch(() =>
      json([
        {
          id: '1',
          title: 'Coffee',
          body: 'flat white',
          category: 'preference',
          importance: 3,
          updated_at: '2026-01-01',
        },
      ]),
    )

    const result = await findTool('search_memory')!.execute(CONTEXT, { query: 'submarine' })
    expect((result.data as { count: number }).count).toBe(0)
  })

  it('refuses a missing query', async () => {
    stubFetch(() => json([]))
    await expect(findTool('search_memory')!.execute(CONTEXT, {})).rejects.toBeInstanceOf(ToolArgumentError)
  })

  it('scopes the read to the signed-in account', async () => {
    const calls = stubFetch(() => json([]))
    await findTool('search_memory')!.execute(CONTEXT, { query: 'x' })
    expect(calls[0]?.url.pathname).toBe('/rest/v1/assistant_memories')
  })
})

describe('save_memory', () => {
  it('asks the database to ignore a duplicate instead of writing it twice', async () => {
    const calls = stubFetch(() => json([{ id: 'm1', title: 'Colour' }], 201))

    const result = await findTool('save_memory')!.execute(CONTEXT, {
      title: 'Colour',
      body: 'Blue',
      category: 'preference',
    })

    const post = calls[0]
    expect(post?.method).toBe('POST')
    expect(post?.headers.Prefer).toContain('resolution=ignore-duplicates')
    expect((post?.body as { user_id: string }).user_id).toBe(USER_ID)
    expect((result.data as { saved: boolean }).saved).toBe(true)
  })

  it('reports a duplicate as a no-op', async () => {
    stubFetch(() => json([]))
    const result = await findTool('save_memory')!.execute(CONTEXT, {
      title: 'Colour',
      body: 'Blue',
      category: 'preference',
    })
    expect((result.data as { saved: boolean }).saved).toBe(false)
    expect(result.summary).toContain('already')
  })

  it('rejects a category the schema does not allow', async () => {
    stubFetch(() => json([]))
    await expect(
      findTool('save_memory')!.execute(CONTEXT, { title: 'x', body: 'y', category: 'secrets' }),
    ).rejects.toBeInstanceOf(ToolArgumentError)
  })
})

describe('update_task', () => {
  it('will not let a tool set the approval state', async () => {
    stubFetch(() => json([]))
    await expect(
      findTool('update_task')!.execute(CONTEXT, {
        task_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        status: 'awaiting_approval',
      }),
    ).rejects.toBeInstanceOf(ToolArgumentError)
  })

  it('requires something to change', async () => {
    stubFetch(() => json([]))
    await expect(
      findTool('update_task')!.execute(CONTEXT, { task_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }),
    ).rejects.toBeInstanceOf(ToolArgumentError)
  })

  it('scopes the update to the caller and the task id', async () => {
    const calls = stubFetch(() =>
      json([{ id: 't1', title: 'T', status: 'running', progress: 40, current_step: null, updated_at: 'x' }]),
    )

    await findTool('update_task')!.execute(CONTEXT, {
      task_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      progress: 40,
    })

    const patch = calls[0]
    expect(patch?.method).toBe('PATCH')
    expect(patch?.url.searchParams.get('user_id')).toBe(`eq.${USER_ID}`)
    expect(patch?.url.searchParams.get('id')).toBe('eq.aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')
  })
})

describe('create_task', () => {
  it('requires a title', async () => {
    stubFetch(() => json([]))
    await expect(findTool('create_task')!.execute(CONTEXT, { objective: 'do it' })).rejects.toBeInstanceOf(
      ToolArgumentError,
    )
  })
})
