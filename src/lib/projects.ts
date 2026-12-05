import type { Project, ProjectResponse, ProjectsResponse } from '../../shared/api-types'
import { apiRequest } from './api'

export interface ProjectInput {
  name: string
  instructions: string
}

export async function listProjects(token: string): Promise<Project[]> {
  const body = await apiRequest<ProjectsResponse>('/api/projects', token)
  return body.projects
}

export async function saveProject(token: string, input: ProjectInput, id?: string): Promise<Project> {
  const body = await apiRequest<ProjectResponse>(id ? `/api/projects/${id}` : '/api/projects', token, {
    method: id ? 'PATCH' : 'POST',
    body: JSON.stringify(input),
  })
  return body.project
}

export async function deleteProject(token: string, id: string): Promise<void> {
  await apiRequest<{ deleted: true }>(`/api/projects/${id}`, token, { method: 'DELETE' })
}
