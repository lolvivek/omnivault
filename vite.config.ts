import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { handleRequest, type ApiEnv } from './worker/app'

/**
 * Runs the real API handler (worker/app.ts) inside the Vite dev server so that
 * `bun run dev` provides both the SPA and the authenticated backend on one
 * origin. The same handler is bundled for Cloudflare Workers by
 * `bun run build:worker`.
 *
 * The response body is piped rather than buffered, so the chat's SSE stream
 * arrives token by token in development exactly as it does in production.
 */
function devApi(env: ApiEnv): Plugin {
  return {
    name: 'omnivault-dev-api',
    configureServer(server) {
      server.middlewares.use('/api', async (req, res, next) => {
        try {
          const url = new URL(req.originalUrl ?? req.url ?? '/', 'http://localhost')

          const headers = new Headers()
          for (const [key, value] of Object.entries(req.headers)) {
            if (typeof value === 'string') headers.set(key, value)
            else if (Array.isArray(value)) headers.set(key, value.join(', '))
          }

          const method = req.method ?? 'GET'
          let body: ArrayBuffer | undefined
          if (method !== 'GET' && method !== 'HEAD') {
            const chunks: Buffer[] = []
            for await (const chunk of req) chunks.push(chunk as Buffer)
            if (chunks.length > 0) {
              const merged = Buffer.concat(chunks)
              if (merged.length > 0) {
                const bytes = new Uint8Array(merged.length)
                bytes.set(merged)
                body = bytes.buffer
              }
            }
          }

          const request = new Request(url, { method, headers, body })
          const response = await handleRequest(request, env)

          res.statusCode = response.status
          response.headers.forEach((value, key) => res.setHeader(key, value))
          if (!response.body) {
            res.end()
            return
          }

          res.flushHeaders()
          const reader = response.body.getReader()
          try {
            for (;;) {
              const { done, value } = await reader.read()
              if (done) break
              if (value && value.length > 0) res.write(Buffer.from(value))
            }
          } finally {
            res.end()
          }
        } catch (cause) {
          next(cause)
        }
      })
    },
  }
}

/**
 * The production build carries a Content-Security-Policy. It is added at build
 * time only: the dev server injects inline scripts for hot reload, which a
 * strict policy would block. React needs `style-src 'unsafe-inline'` because
 * the components set inline styles; scripts never may.
 */
function contentSecurityPolicy(supabaseUrl?: string): Plugin {
  const connect = new Set(["'self'", 'https://*.supabase.co'])
  try {
    if (supabaseUrl) connect.add(new URL(supabaseUrl).origin)
  } catch {
    // A malformed value is reported by resolveSupabaseConfig; the default
    // policy below still applies.
  }

  const policy = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    `connect-src ${[...connect].join(' ')}`,
    "media-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-src 'none'",
  ].join('; ')

  return {
    name: 'omnivault-content-security-policy',
    apply: 'build',
    transformIndexHtml() {
      return [
        {
          tag: 'meta',
          attrs: { 'http-equiv': 'Content-Security-Policy', content: policy },
          injectTo: 'head-prepend' as const,
        },
      ]
    },
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')

  // The anon/publishable key is safe for both the browser and the server: it is
  // not a secret and it never bypasses Row Level Security. No service-role key
  // is read anywhere in this project.
  const apiEnv: ApiEnv = {
    SUPABASE_URL: env.SUPABASE_URL ?? env.VITE_SUPABASE_URL,
    SUPABASE_ANON_KEY: env.SUPABASE_ANON_KEY ?? env.VITE_SUPABASE_ANON_KEY,
    // Server-only: Vite exposes only VITE_-prefixed variables to the browser.
    OPENAI_API_KEY: env.OPENAI_API_KEY,
    OPENAI_BASE_URL: env.OPENAI_BASE_URL,
    CHAT_MODEL: env.CHAT_MODEL,
    // Server-only: encrypts keys users save in Model provider, and the
    // provider tokens saved by Storage.
    AI_KEY_ENCRYPTION_SECRET: env.AI_KEY_ENCRYPTION_SECRET,
    // Storage provider OAuth apps. Never exposed to the browser: Vite only
    // inlines VITE_-prefixed variables, and none of these are prefixed.
    APP_ORIGIN: env.APP_ORIGIN ?? 'http://127.0.0.1:5173',
    GOOGLE_CLIENT_ID: env.GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: env.GOOGLE_CLIENT_SECRET,
    DROPBOX_CLIENT_ID: env.DROPBOX_CLIENT_ID,
    DROPBOX_CLIENT_SECRET: env.DROPBOX_CLIENT_SECRET,
    ONEDRIVE_CLIENT_ID: env.ONEDRIVE_CLIENT_ID,
    ONEDRIVE_CLIENT_SECRET: env.ONEDRIVE_CLIENT_SECRET,
  }

  return {
    plugins: [react(), devApi(apiEnv), contentSecurityPolicy(env.VITE_SUPABASE_URL ?? env.SUPABASE_URL)],
    server: { host: '127.0.0.1', port: 5173 },
  }
})
