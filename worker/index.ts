import { handleRequest, type ApiEnv } from './app'

/**
 * Worker entry point for the authenticated API.
 *
 * Bind these on the server only (Worker secrets / variables):
 *   SUPABASE_URL       - https://<project-ref>.supabase.co
 *   SUPABASE_ANON_KEY  - the anon/publishable key (not a secret, but keep it server-side)
 *
 * A service-role key is deliberately never read by this project.
 */
export default {
  async fetch(request: Request, env: ApiEnv): Promise<Response> {
    return handleRequest(request, env)
  },
}
