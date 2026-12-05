import type { KaggleConnectionResponse, KaggleQuota, KaggleQuotaResponse } from '../../shared/api-types'
import { apiRequest } from './api'

export async function getKaggleConnection(token: string): Promise<KaggleConnectionResponse> {
  return apiRequest<KaggleConnectionResponse>('/api/integrations/kaggle', token)
}

export async function getKaggleQuota(token: string): Promise<KaggleQuota> {
  const body = await apiRequest<KaggleQuotaResponse>('/api/integrations/kaggle/quota', token)
  return body.quota
}

export async function connectKaggle(token: string, apiToken: string): Promise<KaggleQuota> {
  const body = await apiRequest<KaggleQuotaResponse>('/api/integrations/kaggle', token, {
    method: 'POST',
    body: JSON.stringify({ apiToken }),
  })
  return body.quota
}

export async function disconnectKaggle(token: string): Promise<void> {
  await apiRequest<{ disconnected: true }>('/api/integrations/kaggle', token, { method: 'DELETE' })
}
