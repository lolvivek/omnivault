/**
 * Decides which model a request uses: the account's saved key first, then the
 * server's own key. Shared by chat and the agent runtime so both agree.
 *
 * A saved key is decrypted here and nowhere else; the plaintext never leaves
 * this function.
 */

import { findModelProvider, type ProviderApi } from '../../shared/providers'
import { decryptApiKey } from '../key-vault'
import { resolveProvider, type StoredProvider } from '../chat-provider'
import { firstRow, rest, type SupabaseEnv } from './supabase-rest'

export interface ModelRouteEnv extends SupabaseEnv {
  OPENAI_API_KEY?: string
  OPENAI_BASE_URL?: string
  CHAT_MODEL?: string
  AI_KEY_ENCRYPTION_SECRET?: string
}

export type ModelRoute =
  | { ok: true; apiKey: string; baseUrl: string; model: string; api: ProviderApi }
  | { ok: false; status: number; error: string; message: string }

interface StoredProviderRow {
  provider: string
  model: string
  key_ciphertext: string
  base_url: string | null
}

const PROVIDER_KEY_COLUMNS = 'provider,model,key_ciphertext,base_url'

export async function resolveModelRoute(
  env: ModelRouteEnv,
  token: string,
  userId: string,
): Promise<ModelRoute> {
  const rows = (await rest(
    env,
    token,
    `user_ai_keys?user_id=eq.${encodeURIComponent(userId)}&is_active=eq.true&select=${PROVIDER_KEY_COLUMNS}&limit=1`,
  )) as StoredProviderRow[]

  const saved = firstRow<StoredProviderRow>(rows)

  let storedKey: StoredProvider | undefined
  if (saved) {
    const secret = (env.AI_KEY_ENCRYPTION_SECRET ?? '').trim()
    if (secret.length === 0) {
      return {
        ok: false,
        status: 503,
        error: 'key_storage_not_configured',
        message: 'Add AI_KEY_ENCRYPTION_SECRET to the server to read a saved model key.',
      }
    }

    const option = findModelProvider(saved.provider)
    const apiKey = await decryptApiKey(saved.key_ciphertext, secret)
    if (!option || !apiKey) {
      return {
        ok: false,
        status: 502,
        error: 'model_key_unreadable',
        message: 'Your saved model key can no longer be read. Delete and reconnect it in Model provider.',
      }
    }

    // OPENAI_BASE_URL stays the development override for every provider; then
    // the endpoint stored with the key, then the catalog URL.
    const baseUrl = (env.OPENAI_BASE_URL ?? '').trim() || (saved.base_url ?? '').trim() || option.baseUrl
    if (baseUrl.length === 0) {
      return {
        ok: false,
        status: 502,
        error: 'model_key_unreadable',
        message: 'Your saved key has no endpoint. Delete and reconnect it in Settings → Model provider.',
      }
    }

    storedKey = { apiKey, baseUrl, model: saved.model || option.defaultModel, api: option.api }
  }

  const provider = resolveProvider(env, storedKey)
  if (!provider.ok) {
    return {
      ok: false,
      status: 503,
      error: 'model_not_configured',
      message: `${provider.reason} Or connect your own key in Model provider.`,
    }
  }

  return {
    ok: true,
    apiKey: provider.apiKey,
    baseUrl: provider.baseUrl,
    model: provider.model,
    api: provider.api,
  }
}
