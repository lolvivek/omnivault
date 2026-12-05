/**
 * The tools the assistant may actually run.
 *
 * Every tool is a real database operation executed with the caller's token, so
 * Row Level Security applies to each one: a tool cannot reach another account's
 * rows even if the model asks for them. Nothing in this file simulates work —
 * a tool either changes or reads the database and reports what happened.
 */

import { isMemoryCategory, isTerminal, type PermissionLevel, type ToolRisk } from '../../shared/agent-types'
import { isToolAllowed } from '../security/permissions'
import { firstRow, rest, type SupabaseEnv } from './supabase-rest'

export interface ToolContext {
  env: SupabaseEnv
  token: string
  userId: string
}

export interface ToolResult {
  /** One line for the execution log. Never contains a secret. */
  summary: string
  /** What the model reads back. Small on purpose. */
  data: unknown
}

export interface JsonSchemaProperty {
  type: 'string' | 'number' | 'boolean'
  description: string
  enum?: string[]
}

export interface ToolDefinition {
  name: string
  description: string
  risk: ToolRisk
  parameters: {
    type: 'object'
    properties: Record<string, JsonSchemaProperty>
    required: string[]
    additionalProperties: false
  }
  execute(context: ToolContext, args: Record<string, unknown>): Promise<ToolResult>
}

export class ToolArgumentError extends Error {}

function requiredString(args: Record<string, unknown>, key: string, max = 4000): string {
  const value = args[key]
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new ToolArgumentError(`\`${key}\` must be a non-empty string.`)
  }
  if (value.length > max) throw new ToolArgumentError(`\`${key}\` is longer than ${max} characters.`)
  return value.trim()
}

function optionalString(args: Record<string, unknown>, key: string, max = 4000): string | null {
  const value = args[key]
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string') throw new ToolArgumentError(`\`${key}\` must be a string.`)
  if (value.length > max) throw new ToolArgumentError(`\`${key}\` is longer than ${max} characters.`)
  return value.trim()
}

function optionalInteger(
  args: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
): number | null {
  const value = args[key]
  if (value === undefined || value === null) return null
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new ToolArgumentError(`\`${key}\` must be a whole number between ${min} and ${max}.`)
  }
  return parsed
}

interface MemoryRow {
  id: string
  title: string
  body: string
  category: string
  importance: number
  updated_at: string
}

interface TaskRow {
  id: string
  title: string
  status: string
  progress: number
  current_step: string | null
  updated_at: string
}

interface ProjectRow {
  id: string
  name: string
  instructions: string | null
}

const MAX_MEMORY_SCAN = 200
const MAX_MATCHES = 20
const MAX_TOOL_TEXT = 700

/**
 * Lexical ranking over the account's own memories. Deliberately not described
 * as semantic search: it scores word overlap and importance, so what it returns
 * is explainable.
 */
function rankMemories(rows: MemoryRow[], query: string): Array<MemoryRow & { score: number }> {
  const words = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 2)

  if (words.length === 0) {
    return rows.slice(0, 5).map((row) => ({ ...row, score: row.importance }))
  }

  return rows
    .map((row) => {
      const title = row.title.toLowerCase()
      const body = row.body.toLowerCase()
      let score = 0
      for (const word of words) {
        if (title.includes(word)) score += 3
        if (body.includes(word)) score += 1
      }
      return { ...row, score: score === 0 ? 0 : score + row.importance / 10 }
    })
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score)
}

export const AGENT_TOOLS: ToolDefinition[] = [
  {
    name: 'search_memory',
    description:
      "Search the user's saved memories (preferences, facts, goals, projects) by keyword. Use it before asking the user to repeat something they may have already told you.",
    risk: 'read',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Keywords to look for in titles and memory text.' },
        limit: { type: 'number', description: 'How many memories to return (1–20, default 8).' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    async execute({ env, token }, args) {
      const query = requiredString(args, 'query', 200)
      const limit = optionalInteger(args, 'limit', 1, MAX_MATCHES) ?? 8

      const rows = (await rest(
        env,
        token,
        `assistant_memories?select=id,title,body,category,importance,updated_at&order=importance.desc,updated_at.desc&limit=${MAX_MEMORY_SCAN}`,
      )) as MemoryRow[]

      const matches = rankMemories(rows, query).slice(0, limit)

      return {
        summary: matches.length > 0 ? `Found ${matches.length} memory match(es).` : 'No memory matched.',
        data: {
          count: matches.length,
          matches: matches.map((row) => ({
            id: row.id,
            title: row.title,
            category: row.category,
            body: row.body.slice(0, MAX_TOOL_TEXT),
          })),
        },
      }
    },
  },
  {
    name: 'save_memory',
    description:
      'Save one durable fact about the user (a preference, a detail about them, a goal, a working instruction). Only save something worth remembering later. Saving the same fact twice is a no-op.',
    risk: 'write',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short label, up to 160 characters.' },
        body: { type: 'string', description: 'The fact itself, in one or two sentences.' },
        category: {
          type: 'string',
          description: 'Which kind of memory this is.',
          enum: [
            'preference',
            'person',
            'project',
            'goal',
            'instruction',
            'conversation',
            'fact',
            'workflow',
          ],
        },
        importance: { type: 'number', description: '1 (low) to 5 (high). Default 3.' },
      },
      required: ['title', 'body', 'category'],
      additionalProperties: false,
    },
    async execute({ env, token, userId }, args) {
      const title = requiredString(args, 'title', 160)
      const body = requiredString(args, 'body', 4000)
      const category = args.category
      if (!isMemoryCategory(category)) {
        throw new ToolArgumentError('`category` is not one of the allowed memory categories.')
      }
      const importance = optionalInteger(args, 'importance', 1, 5) ?? 3

      const rows = (await rest(env, token, 'assistant_memories', {
        method: 'POST',
        body: JSON.stringify({ user_id: userId, category, title, body, importance, source: 'tool' }),
        headers: { Prefer: 'resolution=ignore-duplicates,return=representation' },
      })) as Array<{ id: string; title: string }>

      const saved = firstRow<{ id: string; title: string }>(rows)
      return {
        summary: saved ? `Saved a ${category} memory: “${saved.title}”.` : 'That memory already existed.',
        data: { saved: Boolean(saved), id: saved?.id ?? null },
      }
    },
  },
  {
    name: 'list_projects',
    description: "List the user's project workspaces with a summary of each project's instructions.",
    risk: 'read',
    parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
    async execute({ env, token }) {
      const rows = (await rest(
        env,
        token,
        'projects?select=id,name,instructions&order=updated_at.desc&limit=20',
      )) as ProjectRow[]

      return {
        summary: `Read ${rows.length} project(s).`,
        data: {
          projects: rows.map((row) => ({
            id: row.id,
            name: row.name,
            instructions: (row.instructions ?? '').slice(0, 400),
          })),
        },
      }
    },
  },
  {
    name: 'list_tasks',
    description: "List the user's recent agent tasks and their current status.",
    risk: 'read',
    parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
    async execute({ env, token }) {
      const rows = (await rest(
        env,
        token,
        'agent_tasks?select=id,title,status,progress,current_step,updated_at&order=created_at.desc&limit=10',
      )) as TaskRow[]

      return {
        summary: `Read ${rows.length} task(s).`,
        data: {
          tasks: rows.map((row) => ({
            id: row.id,
            title: row.title,
            status: row.status,
            progress: row.progress,
            current_step: row.current_step,
          })),
        },
      }
    },
  },
  {
    name: 'create_task',
    description:
      'Create a tracked task for multi-step work so the user can follow its progress from the Tasks page.',
    risk: 'write',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short task title.' },
        objective: {
          type: 'string',
          description: 'What finishing this task means, in one or two sentences.',
        },
      },
      required: ['title', 'objective'],
      additionalProperties: false,
    },
    async execute({ env, token, userId }, args) {
      const title = requiredString(args, 'title', 160)
      const objective = requiredString(args, 'objective', 4000)

      const rows = (await rest(env, token, 'agent_tasks', {
        method: 'POST',
        body: JSON.stringify({ user_id: userId, title, objective, mode: 'agent', status: 'queued' }),
        headers: { Prefer: 'return=representation' },
      })) as Array<{ id: string; title: string }>

      const created = firstRow<{ id: string; title: string }>(rows)
      if (!created) throw new Error('The task could not be created.')

      return {
        summary: `Created task “${created.title}”.`,
        data: { id: created.id, title: created.title },
      }
    },
  },
  {
    name: 'update_task',
    description:
      "Record progress on one of the user's tasks: set the current step, a progress percentage, and optionally a final result.",
    risk: 'write',
    parameters: {
      type: 'object',
      properties: {
        task_id: { type: 'string', description: 'The task id returned by create_task or list_tasks.' },
        current_step: { type: 'string', description: 'What is happening now.' },
        progress: { type: 'number', description: 'Percentage complete, 0–100.' },
        status: {
          type: 'string',
          description: 'New status. Omit to leave it unchanged.',
          enum: ['running', 'paused', 'completed', 'failed', 'cancelled'],
        },
        result: { type: 'string', description: 'Final result text when the task is completed.' },
      },
      required: ['task_id'],
      additionalProperties: false,
    },
    async execute({ env, token, userId }, args) {
      const taskId = requiredString(args, 'task_id', 64)
      const patch: Record<string, unknown> = {}

      const step = optionalString(args, 'current_step', 200)
      if (step) patch.current_step = step
      const progress = optionalInteger(args, 'progress', 0, 100)
      if (progress !== null) patch.progress = progress
      const result = optionalString(args, 'result', 4000)
      if (result) patch.result = result

      const status = optionalString(args, 'status', 32)
      if (status) {
        if (!['running', 'paused', 'completed', 'failed', 'cancelled'].includes(status)) {
          throw new ToolArgumentError('`status` is not a status a tool may set.')
        }
        patch.status = status
        if (status === 'completed' || status === 'failed' || status === 'cancelled') {
          patch.finished_at = new Date().toISOString()
        }
      }

      if (Object.keys(patch).length === 0) {
        throw new ToolArgumentError('Nothing to update: pass a step, progress, status or result.')
      }

      const rows = (await rest(
        env,
        token,
        `agent_tasks?id=eq.${encodeURIComponent(taskId)}&user_id=eq.${encodeURIComponent(userId)}`,
        { method: 'PATCH', body: JSON.stringify(patch), headers: { Prefer: 'return=representation' } },
      )) as TaskRow[]

      const updated = firstRow<TaskRow>(rows)
      if (!updated) return { summary: 'That task was not found.', data: { updated: false } }

      return {
        summary: `Updated “${updated.title}” to ${updated.status} (${updated.progress}%).`,
        data: { updated: true, id: updated.id, status: updated.status, progress: updated.progress },
      }
    },
  },
]

export function findTool(name: string): ToolDefinition | undefined {
  return AGENT_TOOLS.find((tool) => tool.name === name)
}

/** The catalog as the browser sees it: contract only, no implementation. */
export function toolsForLevel(level: PermissionLevel): Array<{
  name: string
  description: string
  risk: ToolRisk
  allowed: boolean
}> {
  return AGENT_TOOLS.map((tool) => ({
    name: tool.name,
    description: tool.description,
    risk: tool.risk,
    allowed: isToolAllowed(level, tool.risk),
  }))
}

/** Only the tools this level may use at all; blocked tools are never offered. */
export function callableTools(level: PermissionLevel): ToolDefinition[] {
  return AGENT_TOOLS.filter((tool) => isToolAllowed(level, tool.risk))
}

export function isTerminalStatus(status: string): boolean {
  return isTerminal(status as never)
}
