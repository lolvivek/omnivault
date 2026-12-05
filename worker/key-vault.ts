/**
 * Encrypts a user's model API key before it is written to Postgres.
 *
 * The AES-GCM key is derived from AI_KEY_ENCRYPTION_SECRET, a server-only
 * variable. A database dump, a leaked PostgREST response or a browser XSS can
 * then read the ciphertext but not the key it protects. Rotating the secret
 * makes every saved key unreadable, which the API reports as
 * `model_key_unreadable` instead of failing silently.
 */

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const PREFIX = 'v1'

async function aesKey(secret: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(secret))
  return crypto.subtle.importKey('raw', digest, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

function toBase64(bytes: Uint8Array<ArrayBufferLike>): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value)
  // An explicit ArrayBuffer keeps the value acceptable to WebCrypto.
  const bytes = new Uint8Array(new ArrayBuffer(binary.length))
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

/** Returns `v1.<iv>.<ciphertext>`, both parts base64. */
export async function encryptApiKey(apiKey: string, secret: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    await aesKey(secret),
    encoder.encode(apiKey),
  )
  return `${PREFIX}.${toBase64(iv)}.${toBase64(new Uint8Array(ciphertext))}`
}

/** Returns `null` when the payload cannot be read with this secret. */
export async function decryptApiKey(payload: string, secret: string): Promise<string | null> {
  const [version, iv, ciphertext] = payload.split('.')
  if (version !== PREFIX || !iv || !ciphertext) return null

  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64(iv) },
      await aesKey(secret),
      fromBase64(ciphertext),
    )
    return decoder.decode(plain)
  } catch {
    return null
  }
}
