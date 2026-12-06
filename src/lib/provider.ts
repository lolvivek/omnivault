import type {
  ProviderKey,
  ProviderKeyResponse,
  ProviderKeysResponse,
  ProviderSaveInput,
  ProviderTestResponse,
} from '../../shared/api-types'
import { apiRequest } from './api'

/** Every saved key for this account; the keys themselves are never returned. */
export function listProviderKeys(token: string): Promise<ProviderKeysResponse> {
  return apiRequest<ProviderKeysResponse>('/api/chat/provider', token)
}

export function addProviderKey(token: string, input: ProviderSaveInput): Promise<ProviderKeyResponse> {
  return apiRequest<ProviderKeyResponse>('/api/chat/provider', token, {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export function activateProviderKey(token: string, keyId: string): Promise<ProviderKeyResponse> {
  return apiRequest<ProviderKeyResponse>(`/api/chat/provider/${keyId}/active`, token, {
    method: 'POST',
  })
}

export function activatePlatformModel(token: string): Promise<{ platformModel: string }> {
  return apiRequest<{ platformModel: string }>('/api/chat/provider/platform/active', token, {
    method: 'POST',
  })
}

/**
 * Spends one tiny provider request to prove the saved key, model and endpoint
 * work together. A bad key comes back as `ok: false` with the reason, not as a
 * thrown error.
 */
export function testProviderKey(token: string, keyId: string): Promise<ProviderTestResponse> {
  return apiRequest<ProviderTestResponse>(`/api/chat/provider/${keyId}/test`, token, {
    method: 'POST',
  })
}

export async function deleteProviderKey(token: string, keyId: string): Promise<void> {
  await apiRequest<{ deleted: true }>(`/api/chat/provider/${keyId}`, token, { method: 'DELETE' })
}

export type { ProviderKey }
