import type {
  ApiErrorBody,
  MeResponse,
  ProbeResponse,
  Profile,
  ProfilePatch,
  SettingsPatch,
  UserSettings,
} from '../../shared/api-types'

export class ApiError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message?: string) {
    super(message ?? code)
    this.status = status
    this.code = code
  }
}

/**
 * The one authenticated JSON request helper. Chat streaming lives in
 * `src/lib/chat.ts` because it reads an SSE body instead of JSON.
 */
export async function apiRequest<T>(path: string, token: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers ?? {}),
    },
  })

  const text = await response.text()
  let body: unknown = null
  if (text.length > 0) {
    try {
      body = JSON.parse(text)
    } catch {
      body = null
    }
  }

  if (!response.ok) {
    const error = (body ?? {}) as ApiErrorBody
    throw new ApiError(response.status, error.error ?? 'request_failed', error.message)
  }
  return body as T
}

export function fetchMe(token: string): Promise<MeResponse> {
  return apiRequest<MeResponse>('/api/me', token)
}

export function patchMe(token: string, patch: ProfilePatch): Promise<{ profile: Profile | null }> {
  return apiRequest<{ profile: Profile | null }>('/api/me', token, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  })
}

export function fetchSettings(token: string): Promise<{ settings: UserSettings | null }> {
  return apiRequest<{ settings: UserSettings | null }>('/api/settings', token)
}

export function patchSettings(
  token: string,
  patch: SettingsPatch,
): Promise<{ settings: UserSettings | null }> {
  return apiRequest<{ settings: UserSettings | null }>('/api/settings', token, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  })
}

export function probeProfile(token: string, id: string): Promise<ProbeResponse> {
  return apiRequest<ProbeResponse>(`/api/probe/profile?id=${encodeURIComponent(id)}`, token)
}
