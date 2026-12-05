import { createRemoteJWKSet, jwtVerify } from 'jose'

export interface VerifiedUser {
  /** Trusted user id taken from verified credentials, never from request input. */
  id: string
  email?: string
}

export interface VerifyEnv {
  supabaseUrl: string
  anonKey: string
}

const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>()

function issuerFor(supabaseUrl: string): string {
  return `${supabaseUrl.replace(/\/+$/, '')}/auth/v1`
}

function jwksFor(issuer: string) {
  let jwks = jwksCache.get(issuer)
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`))
    jwksCache.set(issuer, jwks)
  }
  return jwks
}

/**
 * Verifies a Supabase access token and returns the trusted identity.
 *
 * Primary path: verify the signature locally with the project's published JWKS
 * (asymmetric signing keys), checking issuer and audience.
 * Fallback: ask Supabase Auth who the token belongs to. This also covers
 * projects still using a legacy shared HS256 JWT secret.
 *
 * Returns null for missing, malformed, forged or expired tokens.
 */
export async function verifyAccessToken(token: string, env: VerifyEnv): Promise<VerifiedUser | null> {
  const issuer = issuerFor(env.supabaseUrl)

  try {
    const { payload } = await jwtVerify(token, jwksFor(issuer), {
      issuer,
      audience: 'authenticated',
    })
    if (!payload.sub) return null
    return {
      id: payload.sub,
      email: typeof payload.email === 'string' ? payload.email : undefined,
    }
  } catch {
    // Signature/claims verification failed or the project has no JWKS; fall
    // through to authoritative introspection below.
  }

  try {
    const response = await fetch(`${issuer}/user`, {
      headers: { apikey: env.anonKey, Authorization: `Bearer ${token}` },
    })
    if (!response.ok) return null
    const user = (await response.json()) as { id?: unknown; email?: unknown }
    if (typeof user.id !== 'string' || user.id.length === 0) return null
    return { id: user.id, email: typeof user.email === 'string' ? user.email : undefined }
  } catch {
    return null
  }
}
