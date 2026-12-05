/**
 * The model providers OmniVault can call, each with the user's own key.
 *
 * `api` says how the provider is spoken to: `openai` sends
 * `POST <baseUrl>/chat/completions` with `Authorization: Bearer <key>`, and
 * `anthropic` sends `POST <baseUrl>/messages` with `x-api-key`. The catalog is
 * shared by the Worker (which calls the provider) and the browser (which lists
 * the choices), so they cannot drift.
 *
 * None of these is an account sign-in. Anthropic does not permit third-party
 * apps to offer Claude.ai login or to route a Free/Pro/Max/Ultra plan's
 * credentials, so Claude is used through a Claude Console API key. A ChatGPT
 * plan works in other apps only through OpenAI's approved "Sign in with
 * ChatGPT" partner program; until OmniVault is accepted into it, ChatGPT is
 * used through a platform API key. Gemini API keys come from Google AI Studio.
 */

export type ModelProviderId = 'freebuff' | 'openai' | 'anthropic' | 'google' | 'openrouter' | 'custom'

/** How requests are shaped for a provider. */
export type ProviderApi = 'openai' | 'anthropic'

export interface ModelProviderOption {
  id: ModelProviderId
  label: string
  baseUrl: string
  defaultModel: string
  /** How the provider is called. */
  api: ProviderApi
  /** Where the user creates a key for this provider. Empty for custom. */
  keyUrl: string
  /** One line on what the key is, shown under the key field. */
  note?: string
  /** True when the caller must supply the base URL themselves. */
  requiresEndpoint?: boolean
}

export const MODEL_PROVIDERS: readonly ModelProviderOption[] = [
  {
    id: 'freebuff',
    label: 'Freebuff',
    baseUrl: 'https://freebuff.com/api/v1/paid',
    defaultModel: 'gpt-4o-mini',
    api: 'openai',
    keyUrl: 'https://freebuff.com/account/api',
    note: 'Your own Freebuff API key, from Account → Developer API.',
  },
  {
    id: 'openai',
    label: 'ChatGPT (OpenAI)',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    api: 'openai',
    keyUrl: 'https://platform.openai.com/api-keys',
    note: 'A ChatGPT Plus or Pro plan is not API access; create a platform API key.',
  },
  {
    id: 'anthropic',
    label: 'Claude (Anthropic)',
    baseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-sonnet-4-5',
    api: 'anthropic',
    keyUrl: 'https://console.anthropic.com/settings/keys',
    note: 'Claude Pro and Max cannot be used by other apps, so this is a Claude Console API key. Max and Ultra include monthly API credits.',
  },
  {
    id: 'google',
    label: 'Gemini (Google)',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-3.8-flash',
    api: 'openai',
    keyUrl: 'https://aistudio.google.com/app/apikey',
    note: 'A Gemini API key from Google AI Studio, used through Gemini’s OpenAI-compatible endpoint.',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'openai/gpt-4o-mini',
    api: 'openai',
    keyUrl: 'https://openrouter.ai/keys',
    note: 'One key for many models; the model name below picks which.',
  },
  {
    id: 'custom',
    label: 'Custom (any OpenAI-compatible API)',
    baseUrl: '',
    defaultModel: '',
    api: 'openai',
    keyUrl: '',
    requiresEndpoint: true,
  },
]

export function findModelProvider(id: string): ModelProviderOption | undefined {
  return MODEL_PROVIDERS.find((entry) => entry.id === id)
}
