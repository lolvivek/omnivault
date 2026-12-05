/**
 * Structured memory: the durable facts the assistant keeps about an account.
 *
 * Separate from the file snapshots in `vault_memories` (which keep working as
 * before). Every row is own-row under RLS, so one account can never read or
 * change another's memory.
 */

import { isMemoryCategory, type StructuredMemory } from '../../shared/agent-types'
import { firstRow, rest } from '../services/supabase-rest'
import { invalidField, json, notFound, readJsonObject, rejectsOwnerField } from './http'

const MAX_TITLE = 160
const MAX_BODY = 4000
const MAX_LIST = 100
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const COLUMNS =
  'id,category,title,body,source,source_thread_id,project_id,importance,expires_at,created_at,updated_at'

interface Env {
  SUPABASE_URL: string
  SUPABASE_ANON_KEY: string
}

async function memoryPaused(env: Env, token: string, userId: string): Promise<boolean> {
  const rows = (await rest(
    env,
    token,
    `user_settings?user_id=eq.${encodeURIComponent(userId)}&select=memory_paused&limit=1`,
  )) as Array<{ memory_paused?: boolean }>
  return firstRow<{ memory_paused?: boolean }>(rows)?.memory_paused === true
}

export async function listStructuredMemories(
  env: Env,
  token: string,
  userId: string,
  url: URL,
): Promise<Response> {
  const query = (url.searchParams.get('search') ?? '').trim().slice(0, 120)

  const rows = (await rest(
    env,
    token,
    `assistant_memories?user_id=eq.${encodeURIComponent(userId)}&select=${COLUMNS}&order=importance.desc,updated_at.desc&limit=${MAX_LIST}`,
  )) as StructuredMemory[]

  const memories = query.length === 0 ? rows : filterByQuery(rows, query)

  return json({ memories, paused: await memoryPaused(env, token, userId) })
}

/** Filtering happens here rather than in the query string: one place, no syntax. */
function filterByQuery(rows: StructuredMemory[], query: string): StructuredMemory[] {
  const words = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 1)
  if (words.length === 0) return rows

  return rows.filter((row) => {
    const haystack = `${row.title} ${row.body} ${row.category}`.toLowerCase()
    return words.every((word) => haystack.includes(word))
  })
}

export async function createStructuredMemory(
  env: Env,
  token: string,
  userId: string,
  request: Request,
): Promise<Response> {
  const body = await readJsonObject(request)
  if (body instanceof Response) return body
  if (rejectsOwnerField(body)) return json({ error: 'owner_id_not_accepted' }, 400)

  const allowed = ['category', 'title', 'body', 'importance', 'projectId', 'expiresAt']
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) return json({ error: 'unknown_field', field: key, allowed }, 400)
  }

  if (!isMemoryCategory(body.category)) return invalidField('category')

  const title = typeof body.title === 'string' ? body.title.trim() : ''
  if (title.length === 0 || title.length > MAX_TITLE) return invalidField('title')

  const text = typeof body.body === 'string' ? body.body.trim() : ''
  if (text.length === 0 || text.length > MAX_BODY) return invalidField('body')

  const importance = body.importance === undefined ? 3 : body.importance
  if (typeof importance !== 'number' || !Number.isInteger(importance) || importance < 1 || importance > 5) {
    return invalidField('importance')
  }

  let projectId: string | null = null
  if (body.projectId !== undefined && body.projectId !== null) {
    if (typeof body.projectId !== 'string' || !UUID_PATTERN.test(body.projectId))
      return invalidField('projectId')
    const projects = (await rest(
      env,
      token,
      `projects?id=eq.${encodeURIComponent(body.projectId)}&user_id=eq.${encodeURIComponent(userId)}&select=id&limit=1`,
    )) as Array<{ id: string }>
    if (projects.length === 0) return json({ error: 'project_not_found' }, 404)
    projectId = body.projectId
  }

  let expiresAt: string | null = null
  if (body.expiresAt !== undefined && body.expiresAt !== null) {
    if (typeof body.expiresAt !== 'string') return invalidField('expiresAt')
    const parsed = Date.parse(body.expiresAt)
    if (!Number.isFinite(parsed)) return invalidField('expiresAt')
    expiresAt = new Date(parsed).toISOString()
  }

  const rows = (await rest(env, token, 'assistant_memories', {
    method: 'POST',
    body: JSON.stringify({
      user_id: userId,
      category: body.category,
      title,
      body: text,
      importance,
      project_id: projectId,
      expires_at: expiresAt,
      source: 'manual',
    }),
    // Re-saving the same fact refreshes the existing row instead of duplicating it.
    headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
  })) as StructuredMemory[]

  const memory = firstRow<StructuredMemory>(rows)
  if (!memory) return json({ error: 'memory_not_saved' }, 502)
  return json({ memory }, 201)
}

export async function updateStructuredMemory(
  env: Env,
  token: string,
  userId: string,
  rawId: string,
  request: Request,
): Promise<Response> {
  if (!UUID_PATTERN.test(rawId)) return invalidField('id')

  const body = await readJsonObject(request)
  if (body instanceof Response) return body
  if (rejectsOwnerField(body)) return json({ error: 'owner_id_not_accepted' }, 400)

  const allowed = ['category', 'title', 'body', 'importance', 'expiresAt']
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) return json({ error: 'unknown_field', field: key, allowed }, 400)
  }

  const patch: Record<string, unknown> = {}

  if ('category' in body) {
    if (!isMemoryCategory(body.category)) return invalidField('category')
    patch.category = body.category
  }
  if ('title' in body) {
    const title = typeof body.title === 'string' ? body.title.trim() : ''
    if (title.length === 0 || title.length > MAX_TITLE) return invalidField('title')
    patch.title = title
  }
  if ('body' in body) {
    const text = typeof body.body === 'string' ? body.body.trim() : ''
    if (text.length === 0 || text.length > MAX_BODY) return invalidField('body')
    patch.body = text
  }
  if ('importance' in body) {
    const importance = body.importance
    if (typeof importance !== 'number' || !Number.isInteger(importance) || importance < 1 || importance > 5) {
      return invalidField('importance')
    }
    patch.importance = importance
  }
  if ('expiresAt' in body) {
    if (body.expiresAt === null) {
      patch.expires_at = null
    } else if (typeof body.expiresAt === 'string' && Number.isFinite(Date.parse(body.expiresAt))) {
      patch.expires_at = new Date(Date.parse(body.expiresAt)).toISOString()
    } else {
      return invalidField('expiresAt')
    }
  }

  if (Object.keys(patch).length === 0) return json({ error: 'no_valid_fields' }, 400)

  const rows = (await rest(
    env,
    token,
    `assistant_memories?id=eq.${encodeURIComponent(rawId)}&user_id=eq.${encodeURIComponent(userId)}`,
    { method: 'PATCH', body: JSON.stringify(patch), headers: { Prefer: 'return=representation' } },
  )) as StructuredMemory[]

  const memory = firstRow<StructuredMemory>(rows)
  if (!memory) return notFound('memory_not_found')
  return json({ memory })
}

export async function deleteStructuredMemory(
  env: Env,
  token: string,
  userId: string,
  rawId: string,
): Promise<Response> {
  if (!UUID_PATTERN.test(rawId)) return invalidField('id')

  const rows = (await rest(
    env,
    token,
    `assistant_memories?id=eq.${encodeURIComponent(rawId)}&user_id=eq.${encodeURIComponent(userId)}`,
    { method: 'DELETE', headers: { Prefer: 'return=representation' } },
  )) as StructuredMemory[]

  if (!firstRow<StructuredMemory>(rows)) return notFound('memory_not_found')
  return json({ deleted: true })
}

/** Pausing stops new memories being written; existing ones stay readable. */
export async function setMemoryPaused(
  env: Env,
  token: string,
  userId: string,
  request: Request,
): Promise<Response> {
  const body = await readJsonObject(request)
  if (body instanceof Response) return body
  if (typeof body.paused !== 'boolean') return invalidField('paused')

  const rows = (await rest(env, token, `user_settings?user_id=eq.${encodeURIComponent(userId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ memory_paused: body.paused }),
    headers: { Prefer: 'return=representation' },
  })) as Array<{ memory_paused?: boolean }>

  const row = firstRow<{ memory_paused?: boolean }>(rows)
  return json({ paused: row?.memory_paused === true })
}
