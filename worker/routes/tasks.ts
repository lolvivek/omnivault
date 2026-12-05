/**
 * The task API: create, inspect, run, approve, cancel, retry, delete.
 *
 * A task is advanced only by an explicit request from its owner. That is the
 * honest design for this stack: nothing runs while the browser is closed, and
 * the API says so with `executor: 'request-driven'` rather than implying a
 * background queue that is not configured.
 */

import { isPermissionLevel, isTaskMode, type AgentTask, type AgentTaskEvent } from '../../shared/agent-types'
import { AGENT_TASK_COLUMNS, pushTaskEvent, runAgentTask, type AgentTaskRow } from '../services/agent-runtime'
import { resolveModelRoute, type ModelRouteEnv } from '../services/model-router'
import { firstRow, rest } from '../services/supabase-rest'
import { invalidField, json, methodNotAllowed, notFound, readJsonObject, rejectsOwnerField } from './http'

const MAX_TITLE = 160
const MAX_OBJECTIVE = 4000
const MAX_EVENTS = 200
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EVENT_COLUMNS = 'id,task_id,seq,kind,message,payload,created_at'

type Env = ModelRouteEnv

function ownedPath(table: string, userId: string): string {
  return `${table}?user_id=eq.${encodeURIComponent(userId)}`
}

async function loadTask(env: Env, token: string, userId: string, id: string): Promise<AgentTaskRow | null> {
  const rows = (await rest(
    env,
    token,
    `${ownedPath('agent_tasks', userId)}&id=eq.${encodeURIComponent(id)}&select=${AGENT_TASK_COLUMNS}`,
  )) as AgentTaskRow[]
  return firstRow<AgentTaskRow>(rows)
}

async function loadEvents(env: Env, token: string, taskId: string): Promise<AgentTaskEvent[]> {
  return (await rest(
    env,
    token,
    `agent_task_events?task_id=eq.${encodeURIComponent(taskId)}&select=${EVENT_COLUMNS}&order=seq.asc&limit=${MAX_EVENTS}`,
  )) as AgentTaskEvent[]
}

async function taskResponse(
  env: Env,
  token: string,
  userId: string,
  id: string,
  status = 200,
): Promise<Response> {
  const task = await loadTask(env, token, userId, id)
  if (!task) return notFound('task_not_found')
  return json({ task, events: await loadEvents(env, token, id) }, status)
}

async function patch(
  env: Env,
  token: string,
  userId: string,
  id: string,
  patchBody: Record<string, unknown>,
): Promise<AgentTaskRow | null> {
  const rows = (await rest(
    env,
    token,
    `${ownedPath('agent_tasks', userId)}&id=eq.${encodeURIComponent(id)}`,
    { method: 'PATCH', body: JSON.stringify(patchBody), headers: { Prefer: 'return=representation' } },
  )) as AgentTaskRow[]
  return firstRow<AgentTaskRow>(rows)
}

/** Refuses a thread or project id that belongs to another account. */
async function ownedOrNull(
  env: Env,
  token: string,
  userId: string,
  table: 'chat_threads' | 'projects',
  id: string,
): Promise<boolean> {
  const rows = (await rest(
    env,
    token,
    `${table}?id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(userId)}&select=id&limit=1`,
  )) as Array<{ id: string }>
  return rows.length > 0
}

export async function listTasks(env: Env, token: string, userId: string): Promise<Response> {
  const rows = (await rest(
    env,
    token,
    `${ownedPath('agent_tasks', userId)}&select=${AGENT_TASK_COLUMNS}&order=created_at.desc&limit=50`,
  )) as AgentTaskRow[]

  return json({
    tasks: rows,
    executor: 'request-driven',
    // A durable queue is not configured in this deployment; say it plainly.
    backgroundExecution: false,
  })
}

export async function createTask(
  env: Env,
  token: string,
  userId: string,
  request: Request,
): Promise<Response> {
  const body = await readJsonObject(request)
  if (body instanceof Response) return body
  if (rejectsOwnerField(body)) return json({ error: 'owner_id_not_accepted' }, 400)

  const allowed = ['title', 'objective', 'threadId', 'projectId', 'mode', 'permissionLevel']
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) return json({ error: 'unknown_field', field: key, allowed }, 400)
  }

  const title = typeof body.title === 'string' ? body.title.trim() : ''
  if (title.length === 0 || title.length > MAX_TITLE) return invalidField('title')
  const objective = typeof body.objective === 'string' ? body.objective.trim() : ''
  if (objective.length === 0 || objective.length > MAX_OBJECTIVE) return invalidField('objective')

  const mode = body.mode ?? 'agent'
  if (!isTaskMode(mode)) return invalidField('mode')
  const level = body.permissionLevel ?? 1
  if (!isPermissionLevel(level)) return invalidField('permissionLevel')

  let threadId: string | null = null
  if (body.threadId !== undefined && body.threadId !== null) {
    if (typeof body.threadId !== 'string' || !UUID_PATTERN.test(body.threadId))
      return invalidField('threadId')
    if (!(await ownedOrNull(env, token, userId, 'chat_threads', body.threadId))) {
      return json({ error: 'thread_not_found' }, 404)
    }
    threadId = body.threadId
  }

  let projectId: string | null = null
  if (body.projectId !== undefined && body.projectId !== null) {
    if (typeof body.projectId !== 'string' || !UUID_PATTERN.test(body.projectId))
      return invalidField('projectId')
    if (!(await ownedOrNull(env, token, userId, 'projects', body.projectId))) {
      return json({ error: 'project_not_found' }, 404)
    }
    projectId = body.projectId
  }

  const rows = (await rest(env, token, 'agent_tasks', {
    method: 'POST',
    body: JSON.stringify({
      user_id: userId,
      title,
      objective,
      mode,
      permission_level: level,
      status: 'queued',
      thread_id: threadId,
      project_id: projectId,
    }),
    headers: { Prefer: 'return=representation' },
  })) as AgentTaskRow[]

  const created = firstRow<AgentTaskRow>(rows)
  if (!created) return json({ error: 'task_not_created' }, 502)

  return taskResponse(env, token, userId, created.id, 201)
}

export async function getTask(env: Env, token: string, userId: string, rawId: string): Promise<Response> {
  if (!UUID_PATTERN.test(rawId)) return invalidField('id')
  return taskResponse(env, token, userId, rawId)
}

export async function deleteTask(env: Env, token: string, userId: string, rawId: string): Promise<Response> {
  if (!UUID_PATTERN.test(rawId)) return invalidField('id')
  const rows = (await rest(
    env,
    token,
    `${ownedPath('agent_tasks', userId)}&id=eq.${encodeURIComponent(rawId)}`,
    { method: 'DELETE', headers: { Prefer: 'return=representation' } },
  )) as AgentTaskRow[]

  if (!firstRow<AgentTaskRow>(rows)) return notFound('task_not_found')
  return json({ deleted: true })
}

export async function cancelTask(env: Env, token: string, userId: string, rawId: string): Promise<Response> {
  if (!UUID_PATTERN.test(rawId)) return invalidField('id')

  const task = await loadTask(env, token, userId, rawId)
  if (!task) return notFound('task_not_found')

  const updated = await patch(env, token, userId, rawId, {
    status: 'cancelled',
    cancel_requested: true,
    pending_call: null,
    finished_at: new Date().toISOString(),
    error: null,
    result: task.result,
  })

  await pushTaskEvent(env, token, userId, rawId, 'status', 'The task was cancelled by the user.')
  return json({ task: updated })
}

export async function retryTask(env: Env, token: string, userId: string, rawId: string): Promise<Response> {
  if (!UUID_PATTERN.test(rawId)) return invalidField('id')

  const task = await loadTask(env, token, userId, rawId)
  if (!task) return notFound('task_not_found')

  await patch(env, token, userId, rawId, {
    status: 'queued',
    step_count: 0,
    progress: 0,
    error: null,
    result: null,
    current_step: null,
    pending_call: null,
    cancel_requested: false,
    finished_at: null,
    started_at: null,
  })
  await pushTaskEvent(env, token, userId, rawId, 'status', 'Retrying the task from the beginning.')

  return await runTask(env, token, userId, rawId, { approved: false })
}

interface RunOptions {
  approved: boolean
}

/** Shared by run, retry and approve. */
async function runTask(
  env: Env,
  token: string,
  userId: string,
  rawId: string,
  options: RunOptions,
): Promise<Response> {
  const task = await loadTask(env, token, userId, rawId)
  if (!task) return notFound('task_not_found')

  if (task.status === 'cancelled') {
    return json({ error: 'task_cancelled', message: 'A cancelled task cannot run. Retry it instead.' }, 409)
  }
  if (options.approved && !task.pending_call) {
    return json({ error: 'no_pending_action', message: 'There is nothing waiting for approval.' }, 409)
  }
  if (!options.approved && task.status === 'awaiting_approval') {
    return json({ error: 'approval_required', message: 'Approve or reject the waiting action first.' }, 409)
  }

  const route = await resolveModelRoute(env, token, userId)
  if (!route.ok) {
    await patch(env, token, userId, rawId, { status: 'paused', error: route.message })
    await pushTaskEvent(env, token, userId, rawId, 'error', route.message)
    return json({ error: route.error, message: route.message }, route.status)
  }

  let outcome
  try {
    outcome = await runAgentTask({ env, token, userId, task, provider: route, approved: options.approved })
  } catch {
    await patch(env, token, userId, rawId, {
      status: 'failed',
      error: 'The task stopped because of an unexpected server error.',
      finished_at: new Date().toISOString(),
    })
    await pushTaskEvent(
      env,
      token,
      userId,
      rawId,
      'error',
      'The task stopped because of an unexpected server error.',
    )
    return json({ error: 'task_failed' }, 502)
  }

  const response = await taskResponse(env, token, userId, outcome.task.id)
  return response
}

export async function runTaskNow(env: Env, token: string, userId: string, rawId: string): Promise<Response> {
  if (!UUID_PATTERN.test(rawId)) return invalidField('id')
  return await runTask(env, token, userId, rawId, { approved: false })
}

export async function decideTaskApproval(
  env: Env,
  token: string,
  userId: string,
  rawId: string,
  request: Request,
): Promise<Response> {
  if (!UUID_PATTERN.test(rawId)) return invalidField('id')

  const body = await readJsonObject(request)
  if (body instanceof Response) return body
  const decision = body.decision
  if (decision !== 'approve' && decision !== 'reject') return invalidField('decision')

  const task = await loadTask(env, token, userId, rawId)
  if (!task) return notFound('task_not_found')
  if (!task.pending_call) return json({ error: 'no_pending_action' }, 409)

  if (decision === 'reject') {
    await pushTaskEvent(
      env,
      token,
      userId,
      rawId,
      'approval_decision',
      `Rejected: ${task.pending_call.summary}`,
      { tool: task.pending_call.tool },
    )
    const updated = await patch(env, token, userId, rawId, {
      pending_call: null,
      status: 'paused',
      error: 'You rejected the action. Adjust the objective or permission level, then resume.',
    })
    return json({ task: updated, events: await loadEvents(env, token, rawId) })
  }

  return await runTask(env, token, userId, rawId, { approved: true })
}

/** Pause and resume are state changes only; a paused task resumes by running. */
export async function pauseTask(env: Env, token: string, userId: string, rawId: string): Promise<Response> {
  if (!UUID_PATTERN.test(rawId)) return invalidField('id')
  const task = await loadTask(env, token, userId, rawId)
  if (!task) return notFound('task_not_found')
  if (task.status === 'completed' || task.status === 'failed' || task.status === 'cancelled') {
    return json({ error: 'task_finished' }, 409)
  }
  const updated = await patch(env, token, userId, rawId, { status: 'paused' })
  await pushTaskEvent(env, token, userId, rawId, 'status', 'Paused by the user.')
  return json({ task: updated })
}

export function taskMethodNotAllowed(allowed: string[]): Response {
  return methodNotAllowed(allowed)
}

export type { AgentTask }
