import { useCallback, useEffect, useState, type FormEvent } from 'react'
import type { KaggleConnectionResponse, KaggleQuota } from '../../shared/api-types'
import { MODEL_PROVIDERS } from '../../shared/providers'
import { useAuth } from '../auth/AuthProvider'
import { AppShell } from '../components/AppShell'
import { connectKaggle, disconnectKaggle, getKaggleConnection, getKaggleQuota } from '../lib/kaggle'
import { listMemory } from '../lib/storage'
import { navigate, ROUTES } from '../lib/route'
import { listProviderKeys } from '../lib/provider'

const PLANNED_CONNECTORS = [
  { name: 'GitHub', group: 'Code' },
  { name: 'Slack', group: 'Communication' },
  { name: 'Notion', group: 'Knowledge' },
  { name: 'Gmail', group: 'Communication' },
  { name: 'Google Calendar', group: 'Productivity' },
]

export function ConnectorsPage() {
  const { session } = useAuth()
  const token = session?.access_token
  const [modelKeyCount, setModelKeyCount] = useState(0)
  const [memoryCount, setMemoryCount] = useState(0)
  const [kaggle, setKaggle] = useState<KaggleConnectionResponse>({ connected: false, tokenHint: null })
  const [quota, setQuota] = useState<KaggleQuota | null>(null)
  const [apiToken, setApiToken] = useState('')
  const [loading, setLoading] = useState(true)
  const [quotaLoading, setQuotaLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const refreshQuota = useCallback(async () => {
    if (!token) return
    setQuotaLoading(true)
    try {
      const next = await getKaggleQuota(token)
      setQuota(next)
      setError(null)
    } catch (cause) {
      setQuota(null)
      setError(cause instanceof Error ? cause.message : 'Kaggle quota could not be read.')
    } finally {
      setQuotaLoading(false)
    }
  }, [token])

  const load = useCallback(async () => {
    if (!token) return
    setLoading(true)
    const [models, memories, connection] = await Promise.allSettled([
      listProviderKeys(token),
      listMemory(token),
      getKaggleConnection(token),
    ])
    if (models.status === 'fulfilled') setModelKeyCount(models.value.keys.length)
    if (memories.status === 'fulfilled') setMemoryCount(memories.value.length)
    if (connection.status === 'fulfilled') setKaggle(connection.value)
    else
      setError(
        connection.reason instanceof Error ? connection.reason.message : 'Connectors could not be loaded.',
      )
    setLoading(false)
  }, [token])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (kaggle.connected) void refreshQuota()
    else setQuota(null)
  }, [kaggle.connected, refreshQuota])

  async function onConnect(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (!token || apiToken.trim().length === 0) return
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      const nextQuota = await connectKaggle(token, apiToken.trim())
      setApiToken('')
      setKaggle({ connected: true, tokenHint: apiToken.slice(-4) })
      setQuota(nextQuota)
      setMessage('Kaggle connected. GPU quota refreshes from Kaggle when this page opens.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Kaggle could not be connected.')
    } finally {
      setBusy(false)
    }
  }

  async function onDisconnect(): Promise<void> {
    if (!token || !window.confirm('Disconnect Kaggle and remove its encrypted API token?')) return
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      await disconnectKaggle(token)
      setKaggle({ connected: false, tokenHint: null })
      setQuota(null)
      setMessage('Kaggle disconnected. Its encrypted token was removed.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Kaggle could not be disconnected.')
    } finally {
      setBusy(false)
    }
  }

  const quotaPercent = quota?.gpuTotalHours
    ? Math.min(100, Math.max(0, (quota.gpuRemainingHours / quota.gpuTotalHours) * 100))
    : 0

  return (
    <AppShell title="Connectors" back>
      <div className="settings-page connector-page">
        <section>
          <p className="eyebrow">Integrations</p>
          <h1>Connect the tools you use</h1>
          <p className="muted">
            Each connector states what it can actually do. Connected credentials are handled by the Worker;
            the browser never receives saved secrets.
          </p>
        </section>

        {message ? (
          <p className="success small" role="status">
            {message}
          </p>
        ) : null}
        {error ? (
          <p className="error small" role="alert">
            {error}
          </p>
        ) : null}

        <section className="connector-grid" aria-label="Available connectors">
          <article className="card connector-card">
            <div className="connector-title">
              <span className="connector-mark">AI</span>
              <div>
                <h2>Model providers</h2>
                <p className="muted small">Claude, ChatGPT, Gemini and any OpenAI-compatible API</p>
              </div>
            </div>
            <div className="connector-badges">
              {MODEL_PROVIDERS.map((provider) => (
                <span className="pill" key={provider.id}>
                  {provider.label}
                </span>
              ))}
            </div>
            <p className="muted small">
              {loading
                ? 'Checking saved keys…'
                : `${modelKeyCount} API key${modelKeyCount === 1 ? '' : 's'} saved`}
            </p>
            <button type="button" className="secondary" onClick={() => navigate(ROUTES.models)}>
              Manage model keys
            </button>
          </article>

          <article className="card connector-card">
            <div className="connector-title">
              <span className="connector-mark">KB</span>
              <div>
                <h2>Knowledge sources</h2>
                <p className="muted small">Google Drive / Docs and Dropbox</p>
              </div>
            </div>
            <p className="muted small">
              {loading
                ? 'Checking saved sources…'
                : `${memoryCount} saved text snapshot${memoryCount === 1 ? '' : 's'}`}
            </p>
            <p className="connector-note">
              Shared links are copied once into memory; this is not live drive sync.
            </p>
            <button type="button" className="secondary" onClick={() => navigate(ROUTES.memory)}>
              Manage knowledge sources
            </button>
          </article>

          <article className="card connector-card kaggle-card">
            <div className="connector-title">
              <span className="connector-mark">KG</span>
              <div>
                <h2>Kaggle</h2>
                <p className="muted small">Account GPU quota</p>
              </div>
              <span className={kaggle.connected ? 'pill ok' : 'pill'}>
                {kaggle.connected ? 'Connected' : 'Not connected'}
              </span>
            </div>

            {kaggle.connected ? (
              <>
                {quota ? (
                  <div className="quota-meter">
                    <div className="quota-heading">
                      <strong>{quota.gpuRemainingHours.toFixed(2)} h left</strong>
                      <span className="muted smaller">of {quota.gpuTotalHours.toFixed(2)} h GPU quota</span>
                    </div>
                    <div
                      className="quota-track"
                      role="progressbar"
                      aria-valuenow={quotaPercent}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-label="Kaggle GPU hours remaining"
                    >
                      <span style={{ width: `${quotaPercent}%` }} />
                    </div>
                    <p className="muted smaller">
                      {quota.gpuUsedHours.toFixed(2)} h used · {quota.gpuReservedHours.toFixed(2)} h reserved
                      {quota.refreshAt ? ` · resets ${new Date(quota.refreshAt).toLocaleString()}` : ''}
                    </p>
                  </div>
                ) : (
                  <p className="muted small">
                    {quotaLoading ? 'Reading quota from Kaggle…' : 'Quota unavailable.'}
                  </p>
                )}
                <div className="actions">
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => void refreshQuota()}
                    disabled={quotaLoading}
                  >
                    {quotaLoading ? 'Refreshing…' : 'Refresh quota'}
                  </button>
                  <span className="muted smaller">Token ending {kaggle.tokenHint ?? '••••'}</span>
                  <button
                    type="button"
                    className="ghost danger"
                    onClick={() => void onDisconnect()}
                    disabled={busy}
                  >
                    Disconnect
                  </button>
                </div>
              </>
            ) : (
              <form className="form" onSubmit={(event) => void onConnect(event)}>
                <p className="connector-note">
                  The Worker checks quota through Kaggle's official API and encrypts the token at rest.
                </p>
                <label>
                  Kaggle API token
                  <input
                    type="password"
                    value={apiToken}
                    onChange={(event) => setApiToken(event.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={4096}
                    placeholder="Paste a Kaggle API token"
                  />
                </label>
                <div className="actions">
                  <button type="submit" className="primary" disabled={busy || apiToken.trim().length < 16}>
                    {busy ? 'Connecting…' : 'Connect Kaggle'}
                  </button>
                  <a href="https://www.kaggle.com/settings/account" target="_blank" rel="noreferrer">
                    Create a token
                  </a>
                </div>
              </form>
            )}
          </article>
        </section>

        <section className="card">
          <p className="eyebrow">Connector catalog</p>
          <h2>More app connectors</h2>
          <p className="muted small">
            These need individual OAuth/API adapters before OmniVault can access their data. They are listed
            here as planned; no account access is claimed yet.
          </p>
          <ul className="planned-connectors">
            {PLANNED_CONNECTORS.map((item) => (
              <li key={item.name}>
                <span>
                  <strong>{item.name}</strong>
                  <small>{item.group}</small>
                </span>
                <span className="pill">Adapter needed</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </AppShell>
  )
}
