/**
 * Single place that decides whether the Supabase project configuration is real.
 *
 * The project URL and the anon/publishable key are public client values, but an
 * untouched copy of the example values is not a configuration: sending a user to
 * `https://your-project-ref.supabase.co` produces a dead Google sign-in rather
 * than a useful message. Both the browser client and the API handler use this
 * function, so they always agree on what "configured" means.
 *
 * No secret is handled here: the service-role key and the Google client secret
 * are deliberately absent from this project.
 */

export interface SupabaseConfig {
  /** Normalised project origin, e.g. `https://abcdefghijklmnop.supabase.co`. */
  url: string
  anonKey: string
}

export type SupabaseConfigResult =
  | { ok: true; config: SupabaseConfig }
  /** `problem` is null when nothing at all is configured (the setup checklist is enough). */
  | { ok: false; problem: string | null }

/** Fragments that only ever appear in documentation or example values. */
const PLACEHOLDER_FRAGMENTS = [
  'your-project-ref',
  'your-anon-or-publishable-key',
  'project-ref',
  'xyzcompany',
  'example.com',
  '<',
  '>',
]

const MISSING_URL =
  'VITE_SUPABASE_URL is missing. Add your project URL from Supabase → Project Settings → API.'
const MISSING_KEY =
  'VITE_SUPABASE_ANON_KEY is missing. Add the anon/publishable key from Supabase → Project Settings → API.'

function looksLikePlaceholder(value: string): boolean {
  const lower = value.toLowerCase()
  return PLACEHOLDER_FRAGMENTS.some((fragment) => lower.includes(fragment))
}

function isLoopback(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]'
}

export function resolveSupabaseConfig(rawUrl?: string, rawAnonKey?: string): SupabaseConfigResult {
  const url = (rawUrl ?? '').trim()
  const anonKey = (rawAnonKey ?? '').trim()

  if (!url && !anonKey) return { ok: false, problem: null }
  if (!url) return { ok: false, problem: MISSING_URL }
  if (!anonKey) return { ok: false, problem: MISSING_KEY }

  if (looksLikePlaceholder(url)) {
    return {
      ok: false,
      problem:
        'VITE_SUPABASE_URL still holds the example value. Replace it with your own project URL (https://<project-ref>.supabase.co).',
    }
  }

  if (looksLikePlaceholder(anonKey)) {
    return {
      ok: false,
      problem:
        'VITE_SUPABASE_ANON_KEY still holds the example value. Replace it with your project’s anon/publishable key.',
    }
  }

  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return { ok: false, problem: 'VITE_SUPABASE_URL is not a valid absolute URL.' }
  }

  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback(parsed.hostname))) {
    return {
      ok: false,
      problem: 'VITE_SUPABASE_URL must use https:// (http:// is allowed only for localhost).',
    }
  }

  if (parsed.pathname !== '/' && parsed.pathname !== '') {
    return {
      ok: false,
      problem:
        'VITE_SUPABASE_URL must be the project origin only, with no path — for example https://abcdefgh.supabase.co.',
    }
  }

  // Google sign-in is redirected through this origin (`<url>/auth/v1/authorize`),
  // so only a validated origin is handed to the client.
  return { ok: true, config: { url: parsed.origin, anonKey } }
}
