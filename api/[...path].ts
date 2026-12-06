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

import { handleRequest, type ApiEnv } from '../worker/app'

export default async function handler(request: Request): Promise<Response> {
  const env: ApiEnv = {
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY,
    AI_KEY_ENCRYPTION_SECRET: process.env.AI_KEY_ENCRYPTION_SECRET,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    OPENAI_BASE_URL: process.env.OPENAI_BASE_URL,
    CHAT_MODEL: process.env.CHAT_MODEL,
    APP_ORIGIN: process.env.APP_ORIGIN,
    GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET,
    DROPBOX_CLIENT_ID: process.env.DROPBOX_CLIENT_ID,
    DROPBOX_CLIENT_SECRET: process.env.DROPBOX_CLIENT_SECRET,
    ONEDRIVE_CLIENT_ID: process.env.ONEDRIVE_CLIENT_ID,
    ONEDRIVE_CLIENT_SECRET: process.env.ONEDRIVE_CLIENT_SECRET,
  }

  return handleRequest(request, env)
}
