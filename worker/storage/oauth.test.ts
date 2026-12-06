import { describe, expect, it } from 'vitest'
import {
  authorizeUrl,
  challengeFor,
  createVerifier,
  providerCredentials,
  redirectUri,
  signState,
  stateHash,
  verifyState,
  type StatePayload,
} from './oauth'

const SECRET = 'test-secret-value-long-enough'

function payload(overrides: Partial<StatePayload> = {}): StatePayload {
  return {
    v: 1,
    userId: '11111111-1111-4111-8111-111111111111',
    provider: 'google-drive',
    nonce: 'nonce-1',
    exp: Math.floor(Date.now() / 1000) + 600,
    ...overrides,
  }
}

describe('PKCE', () => {
  it('derives the S256 challenge from the RFC 7636 test vector', async () => {
    // The verifier and challenge are the published example from RFC 7636
    // appendix B, so this checks the digest and base64url encoding together.
    const challenge = await challengeFor('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')
    expect(challenge).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')
  })

  it('creates verifiers that are long, unique and url-safe', () => {
    const first = createVerifier()
    const second = createVerifier()

    expect(first).not.toBe(second)
    expect(first.length).toBeGreaterThanOrEqual(43)
    expect(first.length).toBeLessThanOrEqual(128)
    expect(first).toMatch(/^[A-Za-z0-9_-]+$/)
  })
})

describe('signed OAuth state', () => {
  it('round-trips the payload it was given', async () => {
    const state = await signState(payload(), SECRET)
    const result = await verifyState(state, SECRET)

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.payload.userId).toBe('11111111-1111-4111-8111-111111111111')
    expect(result.payload.provider).toBe('google-drive')
    expect(result.payload.nonce).toBe('nonce-1')
  })

  it('rejects a state signed with a different secret', async () => {
    const state = await signState(payload(), SECRET)
    const result = await verifyState(state, 'a-different-secret-entirely')

    expect(result).toEqual({ ok: false, reason: 'invalid_state' })
  })

  it('rejects a state whose payload was edited to another user', async () => {
    const state = await signState(payload(), SECRET)
    const [body, signature] = state.split('.')
    const decoded = JSON.parse(Buffer.from(body, 'base64url').toString()) as StatePayload
    const forged = Buffer.from(
      JSON.stringify({ ...decoded, userId: '22222222-2222-4222-8222-222222222222' }),
    ).toString('base64url')

    const result = await verifyState(`${forged}.${signature}`, SECRET)
    expect(result).toEqual({ ok: false, reason: 'invalid_state' })
  })

  it('rejects an expired state even when the signature is valid', async () => {
    const state = await signState(payload({ exp: Math.floor(Date.now() / 1000) - 1 }), SECRET)
    const result = await verifyState(state, SECRET)

    expect(result).toEqual({ ok: false, reason: 'state_expired' })
  })

  it('rejects a malformed state instead of throwing', async () => {
    expect(await verifyState('not-a-state', SECRET)).toEqual({
      ok: false,
      reason: 'invalid_state',
    })
    expect(await verifyState('', SECRET)).toEqual({ ok: false, reason: 'invalid_state' })
  })

  it('hashes the state so the database never holds a usable link', async () => {
    const state = await signState(payload(), SECRET)
    const hash = await stateHash(state)

    expect(hash).toMatch(/^[0-9a-f]{64}$/)
    expect(hash).not.toContain(state)
    expect(await stateHash(state)).toBe(hash)
  })
})

describe('authorize URL', () => {
  const credentials = { clientId: 'client-id-123456', clientSecret: 'super-secret-value' }

  it('carries PKCE, the exact redirect and the state', async () => {
    const state = await signState(payload(), SECRET)
    const challenge = await challengeFor(createVerifier())
    const url = new URL(
      authorizeUrl('google-drive', {
        origin: 'https://omnivault.example/storage-callback',
        state,
        challenge,
        credentials,
      }),
    )

    expect(url.origin).toBe('https://accounts.google.com')
    expect(url.searchParams.get('client_id')).toBe(credentials.clientId)
    expect(url.searchParams.get('redirect_uri')).toBe('https://omnivault.example/storage-callback')
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('code_challenge')).toBe(challenge)
    expect(url.searchParams.get('state')).toBe(state)
    expect(url.searchParams.get('access_type')).toBe('offline')
    expect(url.searchParams.get('scope')).toContain('auth/drive')
  })

  it('never includes the client secret in a URL the browser sees', async () => {
    for (const provider of ['google-drive', 'dropbox', 'onedrive'] as const) {
      const url = authorizeUrl(provider, {
        origin: 'https://omnivault.example/storage-callback',
        state: 'state',
        challenge: 'challenge',
        credentials,
      })
      expect(url).not.toContain(credentials.clientSecret)
      expect(url).not.toContain('super-secret')
    }
  })

  it('asks Dropbox for offline access so a refresh token is issued', async () => {
    const url = new URL(
      authorizeUrl('dropbox', {
        origin: 'https://omnivault.example/storage-callback',
        state: 'state',
        challenge: 'challenge',
        credentials,
      }),
    )
    expect(url.searchParams.get('token_access_type')).toBe('offline')
    expect(url.searchParams.get('redirect_uri')).toBe('https://omnivault.example/storage-callback')
  })
})

describe('provider configuration', () => {
  it('reports an unconfigured provider instead of inventing credentials', () => {
    expect(providerCredentials({}, 'google-drive')).toBeNull()
    expect(
      providerCredentials(
        { GOOGLE_CLIENT_ID: 'your-google-client-id', GOOGLE_CLIENT_SECRET: 'your-secret' },
        'google-drive',
      ),
    ).toBeNull()
    expect(
      providerCredentials({ GOOGLE_CLIENT_ID: 'short', GOOGLE_CLIENT_SECRET: 'short' }, 'google-drive'),
    ).toBeNull()
  })

  it('accepts a real-looking pair', () => {
    const credentials = providerCredentials(
      {
        GOOGLE_CLIENT_ID: '1234567890-abcdef.apps.googleusercontent.com',
        GOOGLE_CLIENT_SECRET: 'GOCSPX-something-real',
      },
      'google-drive',
    )
    expect(credentials?.clientId).toContain('apps.googleusercontent.com')
  })

  it('builds the redirect only from a configured https origin', () => {
    expect(redirectUri({})).toBeNull()
    expect(redirectUri({ APP_ORIGIN: 'not a url' })).toBeNull()
    expect(redirectUri({ APP_ORIGIN: 'http://example.com' })).toBeNull()
    expect(redirectUri({ APP_ORIGIN: 'https://omnivault.example/' })).toBe(
      'https://omnivault.example/storage-callback',
    )
    // Loopback is allowed so OAuth can be exercised in development.
    expect(redirectUri({ APP_ORIGIN: 'http://127.0.0.1:5173' })).toBe(
      'http://127.0.0.1:5173/storage-callback',
    )
  })
})
