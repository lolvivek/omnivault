/**
 * The agent contract shared by the Worker and the browser.
 *
 * Permission levels are deliberately small and explicit, because the only thing
 * standing between a model and a user's data is this enum plus the checks in
 * `worker/security/permissions.ts`.
 */

/** How much the assistant may do on its own. */
export type PermissionLevel = 0 | 1 | 2 | 3

export const PERMISSION_LABELS: Record<PermissionLevel, string> = {
  0: 'Read only',
  1: 'Ask before every action',
  2: 'Run approved actions',
  3: 'Autonomous within limits',
}

export const PERMISSION_DESCRIPTIONS: Record<PermissionLevel, string> = {
  0: 'The assistant may read your memory, projects and tasks. It cannot change anything.',
  1: 'Every tool call waits for your approval before it runs.',
  2: 'Reading and routine changes run on their own. Destructive actions still ask.',
  3: 'Multi-step work runs without interruption, up to the step limit. Destructive actions still ask.',
}

/** What a tool can do to a user's data. */
export type ToolRisk = 'read' | 'write' | 'destructive'

/** The verdict for one tool call at one permission level. */
export type ToolDecision = 'run' | 'approve' | 'blocked'

export type TaskStatus =
  'queued' | 'running' | 'awaiting_approval' | 'paused' | 'completed' | 'failed' | 'cancelled'

export type TaskMode = 'agent' | 'autonomous'

export type TaskEventKind =
  'log' | 'tool' | 'tool_result' | 'approval_request' | 'approval_decision' | 'status' | 'result' | 'error'

export type MemoryCategory =
  'preference' | 'person' | 'project' | 'goal' | 'instruction' | 'conversation' | 'fact' | 'workflow'

export type NotificationKind =
  'task_completed' | 'task_failed' | 'approval_required' | 'code_run' | 'file_created' | 'mcp_lost' | 'system'

/** A tool call the model asked for, exactly as the provider described it. */
export interface PendingToolCall {
  tool: string
  args: Record<string, unknown>
  risk: ToolRisk
  /** One readable line for the approval card, built from the arguments. */
  summary: string
}

export interface AgentTask {
  id: string
  thread_id: string | null
  project_id: string | null
  title: string
  objective: string
  mode: TaskMode
  status: TaskStatus
  permission_level: PermissionLevel
  progress: number
  current_step: string | null
  result: string | null
  error: string | null
  model: string | null
  step_count: number
  plan: unknown
  pending_call: PendingToolCall | null
  created_at: string
  updated_at: string
  started_at: string | null
  finished_at: string | null
}

export interface AgentTaskEvent {
  id: string
  task_id: string
  seq: number
  kind: TaskEventKind
  message: string
  payload: unknown
  created_at: string
}

export interface TaskWithEvents {
  task: AgentTask
  events: AgentTaskEvent[]
}

export interface TaskListResponse {
  tasks: AgentTask[]
}

export interface TaskResponse {
  task: AgentTask
  events: AgentTaskEvent[]
}

/** The tool catalog as the browser sees it: no implementation, just the contract. */
export interface AgentToolInfo {
  name: string
  description: string
  risk: ToolRisk
  /** False when this permission level cannot use the tool at all. */
  allowed: boolean
}

export interface AgentDescriptionResponse {
  tools: AgentToolInfo[]
  maxSteps: number
  /** True when the server has a model to drive the agent. */
  modelConfigured: boolean
}

export interface StartTaskInput {
  title: string
  objective: string
  threadId?: string | null
  projectId?: string | null
  mode?: TaskMode
  permissionLevel?: PermissionLevel
}

export interface StructuredMemory {
  id: string
  category: MemoryCategory
  title: string
  body: string
  source: 'manual' | 'conversation' | 'tool'
  source_thread_id: string | null
  project_id: string | null
  importance: number
  expires_at: string | null
  created_at: string
  updated_at: string
}

export interface StructuredMemoriesResponse {
  memories: StructuredMemory[]
  /** False when the account paused collection; existing memories are unaffected. */
  paused: boolean
}

export interface StructuredMemoryResponse {
  memory: StructuredMemory
}

export interface SaveStructuredMemoryInput {
  category: MemoryCategory
  title: string
  body: string
  importance?: number
  projectId?: string | null
  expiresAt?: string | null
}

export interface NotificationItem {
  id: string
  kind: NotificationKind
  title: string
  body: string | null
  task_id: string | null
  link: string | null
  read_at: string | null
  created_at: string
}

export interface NotificationsResponse {
  notifications: NotificationItem[]
  unread: number
}

/** Terminal states: no further step will run. */
export const TERMINAL_STATUSES: TaskStatus[] = ['completed', 'failed', 'cancelled']

export function isPermissionLevel(value: unknown): value is PermissionLevel {
  return value === 0 || value === 1 || value === 2 || value === 3
}

export function isTaskMode(value: unknown): value is TaskMode {
  return value === 'agent' || value === 'autonomous'
}

export function isMemoryCategory(value: unknown): value is MemoryCategory {
  return (
    value === 'preference' ||
    value === 'person' ||
    value === 'project' ||
    value === 'goal' ||
    value === 'instruction' ||
    value === 'conversation' ||
    value === 'fact' ||
    value === 'workflow'
  )
}

export function isTerminal(status: TaskStatus): boolean {
  return TERMINAL_STATUSES.includes(status)
}
