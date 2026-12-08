/**
 * Vercel Edge Function in front of the existing API handler.
 *
 * The Worker in `worker/app.ts` already speaks the Web-standard request and
 * response objects, so the edge runtime can host it unchanged. Before this file
 * existed the deployment served the static SPA only: `/api/health` and every
 * other route answered Vercel's 404.
 *
 * Environment variables are read from `process.env` inside the handler so a
 * missing value is reported by `/api/health` rather than at import time.
 */

export const config = { runtime: 'edge' }

import { handleRequest, readApiEnv } from '../worker/app'

export default async function handler(request: Request): Promise<Response> {
  return handleRequest(request, readApiEnv(process.env))
}
