import type {
  AgentDescriptionResponse,
  AgentTask,
  AgentTaskEvent,
  PermissionLevel,
  StartTaskInput,
  TaskListResponse,
  TaskResponse,
} from '../../shared/agent-types'
import { apiRequest } from './api'

/**
 * Tasks are advanced by an explicit request, so the client says so: the list
 * response reports whether this deployment has a background executor at all.
 */
export interface TaskListPayload extends TaskListResponse {
  executor: 'request-driven'
  backgroundExecution: boolean
}

export type TaskPayload = TaskResponse

export function listTasks(token: string): Promise<TaskListPayload> {
  return apiRequest<TaskListPayload>('/api/tasks', token)
}

export function createTask(token: string, input: StartTaskInput): Promise<TaskPayload> {
  return apiRequest<TaskPayload>('/api/tasks', token, {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export function getTask(token: string, id: string): Promise<TaskPayload> {
  return apiRequest<TaskPayload>(`/api/tasks/${id}`, token)
}

export function runTask(token: string, id: string): Promise<TaskPayload> {
  return apiRequest<TaskPayload>(`/api/tasks/${id}/run`, token, { method: 'POST' })
}

export function pauseTask(token: string, id: string): Promise<{ task: AgentTask }> {
  return apiRequest<{ task: AgentTask }>(`/api/tasks/${id}/pause`, token, { method: 'POST' })
}

export function cancelTask(token: string, id: string): Promise<{ task: AgentTask }> {
  return apiRequest<{ task: AgentTask }>(`/api/tasks/${id}/cancel`, token, { method: 'POST' })
}

export function retryTask(token: string, id: string): Promise<TaskPayload> {
  return apiRequest<TaskPayload>(`/api/tasks/${id}/retry`, token, { method: 'POST' })
}

export function decideApproval(
  token: string,
  id: string,
  decision: 'approve' | 'reject',
): Promise<TaskPayload> {
  return apiRequest<TaskPayload>(`/api/tasks/${id}/approval`, token, {
    method: 'POST',
    body: JSON.stringify({ decision }),
  })
}

export function deleteTask(token: string, id: string): Promise<{ deleted: true }> {
  return apiRequest<{ deleted: true }>(`/api/tasks/${id}`, token, { method: 'DELETE' })
}

export function describeAgent(token: string, level: PermissionLevel): Promise<AgentDescriptionResponse> {
  return apiRequest<AgentDescriptionResponse>(`/api/agent?level=${level}`, token)
}

export type { AgentTask, AgentTaskEvent }
