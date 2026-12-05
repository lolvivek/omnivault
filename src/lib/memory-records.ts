import type {
  SaveStructuredMemoryInput,
  StructuredMemory,
  StructuredMemoryResponse,
  StructuredMemoriesResponse,
} from '../../shared/agent-types'
import { apiRequest } from './api'

/** The durable facts, as opposed to the file snapshots in `storage.ts`. */
export function listStructuredMemories(token: string, search = ''): Promise<StructuredMemoriesResponse> {
  const query = search.trim().length > 0 ? `?search=${encodeURIComponent(search.trim())}` : ''
  return apiRequest<StructuredMemoriesResponse>(`/api/memory/records${query}`, token)
}

export function createStructuredMemory(
  token: string,
  input: SaveStructuredMemoryInput,
): Promise<StructuredMemoryResponse> {
  return apiRequest<StructuredMemoryResponse>('/api/memory/records', token, {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export function updateStructuredMemory(
  token: string,
  id: string,
  patch: Partial<SaveStructuredMemoryInput>,
): Promise<StructuredMemoryResponse> {
  return apiRequest<StructuredMemoryResponse>(`/api/memory/records/${id}`, token, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  })
}

export function deleteStructuredMemory(token: string, id: string): Promise<{ deleted: true }> {
  return apiRequest<{ deleted: true }>(`/api/memory/records/${id}`, token, { method: 'DELETE' })
}

export function setMemoryPaused(token: string, paused: boolean): Promise<{ paused: boolean }> {
  return apiRequest<{ paused: boolean }>('/api/memory/paused', token, {
    method: 'POST',
    body: JSON.stringify({ paused }),
  })
}

/** A plain JSON file the user owns; no request leaves the browser. */
export function exportMemories(memories: StructuredMemory[]): void {
  const payload = {
    exportedAt: new Date().toISOString(),
    count: memories.length,
    memories,
  }
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `omnivault-memories-${new Date().toISOString().slice(0, 10)}.json`
  document.body.append(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}
