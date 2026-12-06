/**
 * The one place that talks to PostgREST with a caller's token.
 *
 * Row Level Security is only in force when the request carries the user's own
 * access token, so this helper exists to make that the only way to reach the
 * database — there is no service-role path anywhere in this project.
 */

export class PostgrestError extends Error {
  readonly status: number
  readonly detail: string

  constructor(status: number, detail: string) {
    super(`PostgREST responded with ${status}`)
    this.status = status
    this.detail = detail
  }
}

export interface SupabaseEnv {
  SUPABASE_URL: string
  SUPABASE_ANON_KEY: string
}

export async function rest(
  env: SupabaseEnv,
  token: string,
  path: string,
  init: RequestInit = {},
): Promise<unknown> {
  const base = env.SUPABASE_URL.replace(/\/+$/, '')
  const response = await fetch(`${base}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: env.SUPABASE_ANON_KEY,
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers ?? {}),
    },
  })

  if (!response.ok) {
    const detail = await response.text()
    throw new PostgrestError(response.status, detail.slice(0, 500))
  }

  if (response.status === 204) return null
  const text = await response.text()
  if (text.length === 0) return null
  return JSON.parse(text)
}

/** PostgREST returns `[]` when a policy hid the row, so callers check the array. */
export function firstRow<T>(rows: unknown): T | null {
  return Array.isArray(rows) && rows.length > 0 ? (rows[0] as T) : null
}

/**
 * True when PostgREST says a table is not in its schema cache — that is, a
 * migration has not been run yet. Callers answer with an explicit
 * `schemaReady: false` rather than a generic database error, so the UI can say
 * what is actually missing.
 */
export function isMissingSchemaError(cause: unknown): boolean {
  if (!(cause instanceof Error)) return false
  const detail = (cause as { detail?: string }).detail ?? ''
  return (
    detail.includes('does not exist') ||
    detail.includes('Could not find the table') ||
    detail.includes('schema cache')
  )
}
