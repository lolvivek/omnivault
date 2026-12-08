import { useCallback, useEffect, useState } from 'react'
import type {
  ChatThread,
  KaggleQuota,
  MemoryDocument,
  Project,
  ProviderKeysResponse,
} from '../../shared/api-types'
import { MODEL_PROVIDERS } from '../../shared/providers'
import { useAuth } from '../auth/AuthProvider'
import { AppShell } from '../components/AppShell'
import { AssistantOrb, type OrbState } from '../components/AssistantOrb'
import { openCommandPalette } from '../components/CommandPalette'
import { listThreads } from '../lib/chat'
import { getKaggleConnection, getKaggleQuota } from '../lib/kaggle'
import { listProjects } from '../lib/projects'
import { listProviderKeys } from '../lib/provider'
import { navigate, ROUTES } from '../lib/route'
import { listMemory } from '../lib/storage'

function greeting(): string {
  const hour = new Date().getHours()
  if (hour < 5) return 'Still awake'
  if (hour < 12) return 'Good morning'
  if (hour < 18) return 'Good afternoon'
  return 'Good evening'
}

function shortDate(value: string): string {
  return new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

interface Overview {
  threads: ChatThread[]
  projects: Project[]
  memories: MemoryDocument[]
  providers: ProviderKeysResponse
  quota: KaggleQuota | null
  kaggleConnected: boolean
}

const EMPTY: Overview = {
  threads: [],
  projects: [],
  memories: [],
  providers: { keys: [], keyStorageReady: true, platformModel: null },
  quota: null,
  kaggleConnected: false,
}

/**
 * The overview is built only from data the account already owns: its chats,
 * projects, memory files, saved model keys and Kaggle quota. Nothing here is
 * sample data, and a section that has nothing to show says so.
 */
export function HomePage() {
  const { me, session } = useAuth()
  const token = session?.access_token
  const [data, setData] = useState<Overview>(EMPTY)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (!token) return
    const [threads, projects, memories, providers, connection] = await Promise.allSettled([
      listThreads(token),
      listProjects(token),
      listMemory(token),
      listProviderKeys(token),
      getKaggleConnection(token),
    ])

    const failures = [threads, projects, memories, providers, connection].filter(
      (result) => result.status === 'rejected',
    )
    if (failures.length > 0) {
      const first = failures[0] as PromiseRejectedResult
      setError(
        first.reason instanceof Error ? first.reason.message : 'Some of your data could not be loaded.',
      )
    } else {
      setError(null)
    }

    let quota: KaggleQuota | null = null
    const connected = connection.status === 'fulfilled' && connection.value.connected
    if (connected) quota = await getKaggleQuota(token).catch(() => null)

    setData({
      threads: threads.status === 'fulfilled' ? threads.value : [],
      projects: projects.status === 'fulfilled' ? projects.value : [],
      memories: memories.status === 'fulfilled' ? memories.value : [],
      providers: providers.status === 'fulfilled' ? providers.value : EMPTY.providers,
      quota,
      kaggleConnected: connected,
    })
    setLoading(false)
  }, [token])

  useEffect(() => {
    void load()
  }, [load])

  const name = me?.profile?.display_name ?? me?.user.email?.split('@')[0] ?? 'there'
  const activeKey = data.providers.keys.find((key) => key.active) ?? null
  const activeModel = activeKey?.model ?? data.providers.platformModel
  const activeLabel = activeKey
    ? (MODEL_PROVIDERS.find((provider) => provider.id === activeKey.provider)?.label ?? activeKey.provider)
    : data.providers.platformModel
      ? 'OmniVault platform'
      : null
  const orbState: OrbState = !loading && !activeModel ? 'error' : 'idle'
  const recent = data.threads.slice(0, 5)

  function openThread(threadId: string): void {
    sessionStorage.setItem('omnivault:open-thread', threadId)
    navigate(ROUTES.vault)
  }

  return (
    <AppShell title="Home">
      <div className="home">
        <section className="hero panel" aria-labelledby="home-greeting">
          <div className="hero-copy">
            <p className="eyebrow">{greeting()}</p>
            <h2 id="home-greeting" className="hero-title">
              {name}
            </h2>
            <p className="hero-lead">
              Your assistant, your models, your files and your compute, all in one quiet place. Start a
              conversation, or press <kbd>⌘K</kbd> to go anywhere.
            </p>
            <div className="hero-actions">
              <button type="button" className="primary" onClick={() => navigate(ROUTES.vault)}>
                Start a conversation
              </button>
              <button type="button" className="secondary" onClick={openCommandPalette}>
                Command palette <kbd>⌘K</kbd>
              </button>
            </div>
            <p className={activeModel ? 'hero-status' : 'hero-status warn'} role="status">
              <span className="status-dot" aria-hidden="true" />
              {loading
                ? 'Checking your connections…'
                : activeModel
                  ? `${activeLabel} · ${activeModel}`
                  : 'No model is connected yet. Add a key to start replies.'}
            </p>
          </div>
          <div className="hero-visual">
            <AssistantOrb state={orbState} className="hero-orb" />
            <p className="orb-caption">
              {orbState === 'error' ? 'Waiting for a model connection' : 'OmniVault assistant'}
            </p>
          </div>
        </section>

        {error ? (
          <p className="error small" role="alert">
            {error}
          </p>
        ) : null}

        <section className="stat-grid" aria-label="Account overview">
          {[
            {
              label: 'Conversations',
              value: loading ? '—' : String(data.threads.length),
              note: 'saved chats',
            },
            {
              label: 'Projects',
              value: loading ? '—' : String(data.projects.length),
              note: 'with instructions',
            },
            { label: 'Memory', value: loading ? '—' : String(data.memories.length), note: 'files readable' },
            {
              label: 'Model keys',
              value: loading
                ? '—'
                : String(data.providers.keys.length + (data.providers.platformModel ? 1 : 0)),
              note: activeModel ?? 'none connected',
            },
            {
              label: 'GPU quota',
              value: data.quota ? `${data.quota.gpuRemainingHours.toFixed(1)}h` : '—',
              note: data.kaggleConnected ? 'Kaggle remaining' : 'Kaggle not connected',
            },
          ].map((stat) => (
            <article className="stat panel" key={stat.label}>
              <p className="eyebrow">{stat.label}</p>
              <strong className="stat-value">{stat.value}</strong>
              <span className="stat-note">{stat.note}</span>
            </article>
          ))}
        </section>

        <div className="home-columns">
          <section className="panel" aria-labelledby="recent-heading">
            <div className="panel-head">
              <h2 id="recent-heading">Recent activity</h2>
              <button type="button" className="link" onClick={() => navigate(ROUTES.vault)}>
                Open workspace
              </button>
            </div>

            {loading ? (
              <ul className="skeleton-list" aria-hidden="true">
                <li className="skeleton" />
                <li className="skeleton" />
                <li className="skeleton" />
              </ul>
            ) : recent.length === 0 ? (
              <div className="empty-block">
                <p className="muted small">No conversations yet. Your first chat will appear here.</p>
                <button type="button" className="secondary" onClick={() => navigate(ROUTES.vault)}>
                  Start chatting
                </button>
              </div>
            ) : (
              <ul className="activity-list">
                {recent.map((thread) => (
                  <li key={thread.id}>
                    <button type="button" className="activity-row" onClick={() => openThread(thread.id)}>
                      <span className="activity-title">{thread.title}</span>
                      <span className="activity-date">{shortDate(thread.updated_at)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="panel" aria-labelledby="status-heading">
            <div className="panel-head">
              <h2 id="status-heading">Connections</h2>
              <button type="button" className="link" onClick={() => navigate(ROUTES.connectors)}>
                All connectors
              </button>
            </div>

            <ul className="status-list">
              <li>
                <div>
                  <span className="status-name">Model provider</span>
                  <span className="muted smaller">
                    {activeModel ? `${activeLabel} · ${activeModel}` : 'Add a key in Model keys'}
                  </span>
                </div>
                <span className={activeModel ? 'pill ok' : 'pill'}>{activeModel ? 'Ready' : 'Not set'}</span>
              </li>
              <li>
                <div>
                  <span className="status-name">Memory</span>
                  <span className="muted smaller">
                    {data.memories.length} file{data.memories.length === 1 ? '' : 's'} readable in every reply
                  </span>
                </div>
                <span className={data.memories.length > 0 ? 'pill ok' : 'pill'}>
                  {data.memories.length > 0 ? 'Active' : 'Empty'}
                </span>
              </li>
              <li>
                <div>
                  <span className="status-name">Kaggle compute</span>
                  <span className="muted smaller">
                    {data.kaggleConnected ? 'GPU quota is read from Kaggle' : 'No Kaggle token saved'}
                  </span>
                </div>
                <span className={data.kaggleConnected ? 'pill ok' : 'pill'}>
                  {data.kaggleConnected ? 'Connected' : 'Not connected'}
                </span>
              </li>
            </ul>

            <div className="panel-actions">
              <button type="button" className="secondary" onClick={() => navigate(ROUTES.models)}>
                Model keys
              </button>
              <button type="button" className="secondary" onClick={() => navigate(ROUTES.memory)}>
                Memory
              </button>
            </div>
          </section>
        </div>
      </div>
    </AppShell>
  )
}
