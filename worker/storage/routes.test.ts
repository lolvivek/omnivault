import { describe, expect, it } from 'vitest'
import { handleRequest, type ApiEnv } from '../app'

/**
 * Dispatch-level checks. These prove two things the pages depend on:
 *   1. every storage route is actually registered in the router (a missing
 *      branch answers 404, which is how the deployed build failed once);
 *   2. none of them can be reached without a verified session — including the
 *      OAuth callback, which must never exchange a code anonymously.
 *
 * They do not touch the database: a request without a token is rejected before
 * any query is made.
 */

const env: ApiEnv = {
  SUPABASE_URL: 'https://project.supabase.co',
  SUPABASE_ANON_KEY: 'public-anon-key',
}

const ACCOUNT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const TRANSFER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

const STORAGE_ROUTES = [
  '/api/storage/providers',
  '/api/storage/connect',
  '/api/storage/callback',
  '/api/storage/accounts',
  `/api/storage/accounts/${ACCOUNT}`,
  `/api/storage/accounts/${ACCOUNT}/usage`,
  `/api/storage/accounts/${ACCOUNT}/sync`,
  '/api/storage/files',
  '/api/storage/files/copy',
  '/api/storage/files/folder',
  '/api/storage/download',
  '/api/storage/index',
  '/api/storage/transfers',
  `/api/storage/transfers/${TRANSFER}/cancel`,
]

describe('storage routes', () => {
  it('is registered and requires a token on every path', async () => {
    for (const path of STORAGE_ROUTES) {
      const response = await handleRequest(
        new Request(`https://omnivault.example${path}`, { method: 'POST' }),
        env,
      )

      expect(response.status, `${path} should require authentication`).toBe(401)
      expect(response.headers.get('WWW-Authenticate')).toBe('Bearer')
    }
  })

  it('rejects an anonymous OAuth callback instead of exchanging the code', async () => {
    const response = await handleRequest(
      new Request('https://omnivault.example/api/storage/callback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'google-drive', code: 'c', state: 's' }),
      }),
      env,
    )

    expect(response.status).toBe(401)
    const body = (await response.json()) as { error?: string }
    expect(body.error).toBe('AUTH_REQUIRED')
  })

  it('still answers 404 for an unregistered storage path', async () => {
    const response = await handleRequest(
      new Request('https://omnivault.example/api/storage/not-a-route'),
      env,
    )
    expect(response.status).toBe(404)
  })

  it('keeps the health check public and honest about configuration', async () => {
    const response = await handleRequest(new Request('https://omnivault.example/api/health'), env)

    expect(response.status).toBe(200)
    const body = (await response.json()) as {
      ok: boolean
      serviceRoleKeyUsed: boolean
      supabaseConfigured: boolean
    }
    expect(body.ok).toBe(true)
    expect(body.supabaseConfigured).toBe(true)
    expect(body.serviceRoleKeyUsed).toBe(false)
  })
})
