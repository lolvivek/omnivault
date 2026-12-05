import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { resolveSupabaseConfig } from '../../shared/supabase-config'

// The only source of configuration: the two public VITE_ variables loaded from
// `.env` by Vite. No project URL or key is written into the source, and a
// placeholder left over from the example config is rejected instead of being used.
const resolved = resolveSupabaseConfig(
  import.meta.env.VITE_SUPABASE_URL as string | undefined,
  import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined,
)

/**
 * True only when both public Supabase values are present and real. The app shows
 * setup instructions instead of a broken sign-in button when this is false.
 */
export const supabaseConfigured = resolved.ok

/** Why the client is unavailable, for the setup screen (null when configured). */
export const supabaseConfigProblem: string | null = resolved.ok ? null : resolved.problem

/**
 * The anon/publishable key is not a secret: it is safe in the browser and it
 * never bypasses Row Level Security. No service-role key exists in this app.
 *
 * Google sign-in is sent to `<url>/auth/v1/authorize`, so the URL here is the
 * validated project origin from the environment.
 */
export const supabase: SupabaseClient | null = resolved.ok
  ? createClient(resolved.config.url, resolved.config.anonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        flowType: 'pkce',
      },
    })
  : null
