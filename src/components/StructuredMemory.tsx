import { useCallback, useEffect, useState, type FormEvent } from 'react'
import type { MemoryCategory, StructuredMemory as MemoryRecord } from '../../shared/agent-types'
import { useAuth } from '../auth/AuthProvider'
import { ApiError } from '../lib/api'
import {
  createStructuredMemory,
  deleteStructuredMemory,
  exportMemories,
  listStructuredMemories,
  setMemoryPaused,
} from '../lib/memory-records'

const CATEGORIES: Array<{ id: MemoryCategory; label: string }> = [
  { id: 'preference', label: 'Preference' },
  { id: 'person', label: 'About me' },
  { id: 'project', label: 'Project' },
  { id: 'goal', label: 'Goal' },
  { id: 'instruction', label: 'Instruction' },
  { id: 'workflow', label: 'How I work' },
  { id: 'fact', label: 'Fact' },
  { id: 'conversation', label: 'Conversation' },
]

function messageOf(cause: unknown, fallback: string): string {
  return cause instanceof ApiError || cause instanceof Error ? cause.message : fallback
}

/**
 * What the assistant keeps about this account, and what it is not allowed to
 * keep. Every row here is read back into the reply prompt, so this page is the
 * real controls for that behaviour rather than a catalogue of it.
 */
export function StructuredMemorySection() {
  const { session } = useAuth()
  const token = session?.access_token

  const [records, setRecords] = useState<MemoryRecord[]>([])
  const [paused, setPaused] = useState(false)
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [category, setCategory] = useState<MemoryCategory>('preference')
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')

  const load = useCallback(
    async (query: string) => {
      if (!token) return
      try {
        const payload = await listStructuredMemories(token, query)
        setRecords(payload.memories)
        setPaused(payload.paused)
        setError(null)
      } catch (cause) {
        setError(messageOf(cause, 'Could not load saved memories.'))
      } finally {
        setLoading(false)
      }
    },
    [token],
  )

  useEffect(() => {
    void load('')
  }, [load])

  async function onSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setLoading(true)
    await load(search)
  }

  async function onAdd(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!token || title.trim().length === 0 || body.trim().length === 0) return

    setBusy(true)
    setError(null)
    try {
      await createStructuredMemory(token, {
        category,
        title: title.trim(),
        body: body.trim(),
        importance: 3,
      })
      setTitle('')
      setBody('')
      await load(search)
    } catch (cause) {
      setError(messageOf(cause, 'That memory could not be saved.'))
    } finally {
      setBusy(false)
    }
  }

  async function onDelete(record: MemoryRecord) {
    if (!token) return
    if (!window.confirm(`Forget “${record.title}”?`)) return
    setBusy(true)
    try {
      await deleteStructuredMemory(token, record.id)
      await load(search)
    } catch (cause) {
      setError(messageOf(cause, 'That memory could not be removed.'))
    } finally {
      setBusy(false)
    }
  }

  async function onTogglePause() {
    if (!token) return
    setBusy(true)
    try {
      const next = await setMemoryPaused(token, !paused)
      setPaused(next.paused)
    } catch (cause) {
      setError(messageOf(cause, 'That setting could not be saved.'))
    } finally {
      setBusy(false)
    }
  }

  async function onClearAll() {
    if (!token || records.length === 0) return
    if (!window.confirm(`Delete all ${records.length} saved memories? This cannot be undone.`)) return
    setBusy(true)
    try {
      for (const record of records) await deleteStructuredMemory(token, record.id)
      await load(search)
    } catch (cause) {
      setError(messageOf(cause, 'Some memories could not be removed.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card">
      <p className="eyebrow">Intelligence → memory</p>
      <h1>What the assistant remembers</h1>
      <p className="muted">
        These are facts, preferences and instructions you approved. They are read into every reply, so editing
        them changes how the assistant answers.
      </p>

      <div className="row-between memory-toolbar">
        <form className="memory-search" onSubmit={onSearch} aria-label="Search memories">
          <label className="visually-hidden" htmlFor="memory-search-input">
            Search memories
          </label>
          <input
            id="memory-search-input"
            type="search"
            value={search}
            placeholder="Search memories"
            onChange={(event) => setSearch(event.target.value)}
          />
          <button type="submit" className="ghost" disabled={busy}>
            Search
          </button>
        </form>
        <div className="actions">
          <button
            type="button"
            className="ghost"
            onClick={() => exportMemories(records)}
            disabled={records.length === 0}
          >
            Export
          </button>
          <button type="button" className="ghost" onClick={() => void onTogglePause()} disabled={busy}>
            {paused ? 'Resume collection' : 'Pause collection'}
          </button>
          <button
            type="button"
            className="ghost danger"
            onClick={() => void onClearAll()}
            disabled={busy || records.length === 0}
          >
            Clear all
          </button>
        </div>
      </div>

      <p className="muted small">
        {paused
          ? 'Collection is paused: no new memory is saved, existing ones are still used.'
          : `${records.length} saved memor${records.length === 1 ? 'y' : 'ies'} · collection is on.`}
      </p>

      {error ? (
        <p className="error small" role="alert">
          {error}
        </p>
      ) : null}
      {loading ? <p className="muted small">Loading…</p> : null}
      {!loading && records.length === 0 ? (
        <p className="muted small">
          Nothing saved yet. Add one below, or let the assistant save one in a task.
        </p>
      ) : null}

      <ul className="memory-list">
        {records.map((record, index) => (
          <li key={record.id} className="memory-row" style={{ ['--i' as string]: index }}>
            <div className="memory-main">
              <span className="memory-name">{record.title}</span>
              <span className="meta">
                {CATEGORIES.find((entry) => entry.id === record.category)?.label ?? record.category} ·
                importance {record.importance} · {record.source}
              </span>
              <span className="memory-preview">{record.body}</span>
            </div>
            <button
              type="button"
              className="ghost danger"
              disabled={busy}
              onClick={() => void onDelete(record)}
            >
              Forget
            </button>
          </li>
        ))}
      </ul>

      <form className="form" onSubmit={onAdd} aria-label="Add a memory">
        <label>
          Title
          <input
            type="text"
            value={title}
            maxLength={160}
            placeholder="Prefers short answers in the morning"
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>
        <label>
          Detail
          <textarea
            value={body}
            rows={3}
            maxLength={4000}
            placeholder="I like one-line summaries before 10am, detail after that."
            onChange={(event) => setBody(event.target.value)}
          />
        </label>
        <label>
          Category
          <select value={category} onChange={(event) => setCategory(event.target.value as MemoryCategory)}>
            {CATEGORIES.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.label}
              </option>
            ))}
          </select>
        </label>
        <div className="actions">
          <button type="submit" className="primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save memory'}
          </button>
        </div>
      </form>
    </section>
  )
}
