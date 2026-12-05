import type { MemoryDocument, MemoryDocumentResponse, MemoryDocumentsResponse } from '../../shared/api-types'
import { apiRequest } from './api'

/** The files this account keeps as memory; only the text preview comes back. */
export async function listMemory(token: string): Promise<MemoryDocument[]> {
  const body = await apiRequest<MemoryDocumentsResponse>('/api/storage/memory', token)
  return body.memories
}

export async function addMemory(token: string, url: string): Promise<MemoryDocument> {
  const body = await apiRequest<MemoryDocumentResponse>('/api/storage/memory', token, {
    method: 'POST',
    body: JSON.stringify({ url }),
  })
  return body.memory
}

export async function deleteMemory(token: string, id: string): Promise<void> {
  await apiRequest<{ deleted: true }>(`/api/storage/memory/${id}`, token, { method: 'DELETE' })
}
