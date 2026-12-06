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

export interface PostgrestFailure {
  /** The Postgres SQLSTATE, when the response carried one. */
  code: string | null
  /** A sentence naming what was refused and what to do about it. */
  message: string
}

interface PostgrestBody {
  code?: unknown
  message?: unknown
  details?: unknown
  hint?: unknown
}

function constraintName(message: string, details: string): string | null {
  const match = /constraint "([^"]+)"/i.exec(`${message} ${details}`)
  return match?.[1] ?? null
}

/**
 * Names what the database refused. A constraint violation used to arrive as
 * "The database rejected the request", which told nobody anything — a provider
 * missing from a CHECK constraint looked exactly like a broken key. Only the
 * SQLSTATE and a sentence derived from it are used; the raw PostgREST body is
 * never forwarded, because it can quote the row that was being written.
 */
export function describePostgrestFailure(status: number, detail: string): PostgrestFailure {
  let body: PostgrestBody = {}
  try {
    const parsed = JSON.parse(detail) as unknown
    if (parsed && typeof parsed === 'object') body = parsed as PostgrestBody
  } catch {
    // Not JSON: fall through to the status-based answer below.
  }

  const code = typeof body.code === 'string' ? body.code : null
  const message = typeof body.message === 'string' ? body.message : ''
  const details = typeof body.details === 'string' ? body.details : ''
  const constraint = constraintName(message, details)

  if (status === 404 || code === '42P01' || code === 'PGRST205') {
    return {
      code,
      message: 'The tables are missing. Run the files in supabase/migrations/ in filename order.',
    }
  }

  if (code === '23514') {
    if (constraint === 'user_ai_keys_provider_check') {
      return {
        code,
        message:
          'This model provider is not enabled in the database yet. Run the migrations in supabase/migrations/ in filename order, then try again.',
      }
    }
    return {
      code,
      message: constraint
        ? `A database rule rejected this value (${constraint}). Nothing was saved.`
        : 'A database rule rejected this value. Nothing was saved.',
    }
  }

  if (code === '23505') {
    return { code, message: 'That record already exists for this account.' }
  }

  if (code === '23503') {
    return {
      code,
      message: 'This record points at something that no longer exists. Reload and try again.',
    }
  }

  if (code === '23502') {
    return { code, message: 'A required field was missing, so nothing was saved.' }
  }

  if (code === '22001') {
    return { code, message: 'One of the values was too long to save.' }
  }

  if (code === '42501') {
    return { code, message: 'The database refused this change for this account.' }
  }

  // A Postgres message that is short and does not quote row data is more useful
  // than a status number, so it is kept when its SQLSTATE is known.
  if (code && message.length > 0 && message.length <= 200) {
    return { code, message: `The database refused this change: ${message}` }
  }

  return { code, message: `The database refused this change (status ${status}).` }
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
