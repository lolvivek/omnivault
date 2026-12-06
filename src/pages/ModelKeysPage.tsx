import { useCallback, useEffect, useState, type FormEvent } from 'react'
import type { ProviderKey, ProviderTestResponse } from '../../shared/api-types'
import { MODEL_PROVIDERS, type ModelProviderId } from '../../shared/providers'
import { useAuth } from '../auth/AuthProvider'
import { AppShell } from '../components/AppShell'
import {
  activatePlatformModel,
  activateProviderKey,
  addProviderKey,
  deleteProviderKey,
  listProviderKeys,
  testProviderKey,
} from '../lib/provider'

function providerLabel(key: ProviderKey): string {
  if (key.provider === 'custom') return 'Custom endpoint'
  return MODEL_PROVIDERS.find((entry) => entry.id === key.provider)?.label ?? key.provider
}

/**
 * Every model key this account saved, with the active one marked. Keys are
 * encrypted on the server before storage; only the last four characters of a
 * key ever come back here.
 */
export function ModelKeysPage() {
  const { session } = useAuth()
  const token = session?.access_token

  const [keys, setKeys] = useState<ProviderKey[]>([])
  const [platformModel, setPlatformModel] = useState<string | null>(null)
  const [storageReady, setStorageReady] = useState(true)
  const [loading, setLoading] = useState(true)

  const [provider, setProvider] = useState<ModelProviderId>('freebuff')
  const [model, setModel] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [apiKey, setApiKey] = useState('')

  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [testingId, setTestingId] = useState<string | null>(null)
  const [checks, setChecks] = useState<Record<string, ProviderTestResponse>>({})

  const load = useCallback(async () => {
    if (!token) return
    try {
      const next = await listProviderKeys(token)
      setKeys(next.keys)
      setPlatformModel(next.platformModel)
      setStorageReady(next.keyStorageReady)
      setError(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not load your keys.')
    } finally {
      setLoading(false)
    }
  }, [token])

  useEffect(() => {
    void load()
  }, [load])

  const selected = MODEL_PROVIDERS.find((entry) => entry.id === provider) ?? MODEL_PROVIDERS[0]

  async function run(action: () => Promise<void>, fallback: string) {
    setBusy(true)
    setMessage(null)
    setError(null)
    try {
      await action()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : fallback)
    } finally {
      setBusy(false)
    }
  }

  async function onAdd(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!token) return

    await run(async () => {
      await addProviderKey(token, {
        provider,
        model: model.trim() || selected.defaultModel,
        apiKey,
        ...(provider === 'custom' || baseUrl.trim() ? { baseUrl: baseUrl.trim() } : {}),
      })
      setApiKey('')
      setBaseUrl('')
      setModel('')
      await load()
      setMessage(`${selected.label} key added.`)
    }, 'The key could not be saved.')
  }

  async function onActivate(key: ProviderKey) {
    if (!token) return
    await run(async () => {
      await activateProviderKey(token, key.id)
      await load()
      setMessage(`${providerLabel(key)} is now used for replies.`)
    }, 'That key could not be selected.')
  }

  async function onActivatePlatform() {
    if (!token) return
    await run(async () => {
      await activatePlatformModel(token)
      await load()
      setMessage(`${platformModel ?? 'Platform model'} is now used for replies.`)
    }, 'The platform model could not be selected.')
  }

  // A test is the only way to tell "wrong key" from "no credits" from "wrong
  // model" before a reply fails in the middle of a conversation.
  async function onTest(key: ProviderKey) {
    if (!token) return
    setTestingId(key.id)
    setChecks((current) => {
      const next = { ...current }
      delete next[key.id]
      return next
    })

    try {
      const result = await testProviderKey(token, key.id)
      setChecks((current) => ({ ...current, [key.id]: result }))
    } catch (cause) {
      setChecks((current) => ({
        ...current,
        [key.id]: {
          ok: false,
          provider: key.provider,
          model: key.model,
          latencyMs: null,
          error: 'request_failed',
          message: cause instanceof Error ? cause.message : 'The test could not run.',
        },
      }))
    } finally {
      setTestingId(null)
    }
  }

  async function onDelete(key: ProviderKey) {
    if (!token) return
    if (!window.confirm(`Delete the ${providerLabel(key)} key ending in ${key.hint ?? '••••'}?`)) return

    await run(async () => {
      await deleteProviderKey(token, key.id)
      await load()
      setMessage('The key was deleted.')
    }, 'The key could not be deleted.')
  }

  return (
    <AppShell title="Model provider" back>
      <div className="settings-page">
        <section className="card">
          <p className="eyebrow">Provider → keys</p>
          <h1>Keys on this account</h1>
          <p className="muted">
            Any OpenAI-compatible key. One is in use at a time; the key itself is encrypted before it is
            stored and never shown again.
          </p>

          {loading ? <p className="muted small">Loading…</p> : null}
          {!loading && keys.length === 0 && !platformModel ? (
            <p className="muted small">No keys yet.</p>
          ) : null}

          {platformModel ? (
            <div className="platform-model-row">
              <div className="key-main">
                <span className="key-title">OmniVault platform · {platformModel}</span>
                <span className="meta">Platform</span>
              </div>
              <div className="key-actions">
                {!keys.some((key) => key.active) ? (
                  <span className="pill ok">In use</span>
                ) : (
                  <button type="button" disabled={busy} onClick={() => void onActivatePlatform()}>
                    Use platform
                  </button>
                )}
              </div>
            </div>
          ) : null}

          <ul className="key-list">
            {keys.map((key, index) => (
              <li
                key={key.id}
                className={key.active ? 'key-row active' : 'key-row'}
                style={{ ['--i' as string]: index }}
              >
                <div className="key-main">
                  <span className="key-title">
                    {providerLabel(key)} · {key.model}
                  </span>
                  <span className="meta">
                    ••••{key.hint ?? ''}
                    {key.baseUrl ? ` · ${key.baseUrl}` : ''}
                  </span>
                  {checks[key.id] ? (
                    <span className={checks[key.id].ok ? 'success smaller' : 'error smaller'} role="status">
                      {checks[key.id].ok
                        ? `Connected — ${checks[key.id].model} answered in ${checks[key.id].latencyMs} ms.`
                        : checks[key.id].message}
                    </span>
                  ) : null}
                </div>
                <div className="key-actions">
                  {key.active ? (
                    <span className="pill ok">In use</span>
                  ) : (
                    <button type="button" disabled={busy} onClick={() => void onActivate(key)}>
                      Use
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy || testingId === key.id}
                    onClick={() => void onTest(key)}
                  >
                    {testingId === key.id ? 'Testing…' : 'Test'}
                  </button>
                  <button
                    type="button"
                    className="ghost danger"
                    disabled={busy}
                    onClick={() => void onDelete(key)}
                  >
                    Delete
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>

        <section className="card">
          <h2>Connect an account</h2>
          <p className="muted small">
            Claude, ChatGPT and Gemini do not let other apps sign in with a subscription, so your account is
            connected with a key you create in its own console. The key is encrypted on the server; only its
            last four characters are ever shown.
          </p>
          <form onSubmit={onAdd} className="form" aria-label="Add a model key">
            <label>
              Provider
              <select
                value={provider}
                onChange={(event) => setProvider(event.target.value as ModelProviderId)}
              >
                {MODEL_PROVIDERS.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.label}
                  </option>
                ))}
              </select>
            </label>

            {provider === 'custom' ? (
              <label>
                Endpoint (https, or http on localhost)
                <input
                  value={baseUrl}
                  maxLength={300}
                  spellCheck={false}
                  placeholder="https://api.example.com/v1"
                  onChange={(event) => setBaseUrl(event.target.value)}
                />
              </label>
            ) : null}

            <label>
              Model
              <input
                value={model}
                maxLength={120}
                spellCheck={false}
                placeholder={selected.defaultModel || 'model name'}
                onChange={(event) => setModel(event.target.value)}
              />
            </label>

            <label>
              API key
              <input
                type="password"
                value={apiKey}
                maxLength={400}
                autoComplete="off"
                spellCheck={false}
                placeholder="Paste the key"
                onChange={(event) => setApiKey(event.target.value)}
              />
            </label>

            {selected.note ? <p className="muted smaller">{selected.note}</p> : null}

            {selected.keyUrl ? (
              <p className="smaller">
                <a href={selected.keyUrl} target="_blank" rel="noreferrer">
                  Create a {selected.label} key
                </a>
              </p>
            ) : null}

            {!storageReady ? (
              <p className="error small">
                The server has no AI_KEY_ENCRYPTION_SECRET, so keys cannot be saved yet.
              </p>
            ) : null}

            <div className="actions">
              <button type="submit" className="primary" disabled={busy || !apiKey.trim()}>
                {busy ? 'Saving…' : 'Add key'}
              </button>
              {message ? <span className="muted small">{message}</span> : null}
            </div>
          </form>

          {error ? (
            <p className="error small" role="alert">
              {error}
            </p>
          ) : null}
        </section>
      </div>
    </AppShell>
  )
}
