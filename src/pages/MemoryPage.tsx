import { useCallback, useEffect, useState, type FormEvent } from 'react'
import type { MemoryDocument, MemorySource } from '../../shared/api-types'
import { useAuth } from '../auth/AuthProvider'
import { AppShell } from '../components/AppShell'
import { StructuredMemorySection } from '../components/StructuredMemory'
import { addMemory, deleteMemory, listMemory } from '../lib/storage'

const SOURCE_LABELS: Record<MemorySource, string> = {
  google_drive: 'Google Drive',
  dropbox: 'Dropbox',
}

/**
 * Files the assistant can read in every chat. A link is fetched once, on the
 * server, and the text is kept here; the chat sends that text with each reply,
 * so nothing on this page claims a live connection it does not have.
 */
export function MemoryPage() {
  const { session } = useAuth()
  const token = session?.access_token

  const [memories, setMemories] = useState<MemoryDocument[]>([])
  const [loading, setLoading] = useState(true)
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (!token) return
    try {
      setMemories(await listMemory(token))
      setError(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not load your memory files.')
    } finally {
      setLoading(false)
    }
  }, [token])

  useEffect(() => {
    void load()
  }, [load])

  async function onAdd(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!token || url.trim().length === 0) return

    setBusy(true)
    setMessage(null)
    setError(null)
    try {
      const memory = await addMemory(token, url.trim())
      setUrl('')
      await load()
      setMessage(`“${memory.name}” is now part of the assistant's memory.`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'That link could not be read.')
    } finally {
      setBusy(false)
    }
  }

  async function onDelete(memory: MemoryDocument) {
    if (!token) return
    if (!window.confirm(`Remove “${memory.name}” from the assistant's memory?`)) return

    setBusy(true)
    setMessage(null)
    try {
      await deleteMemory(token, memory.id)
      await load()
      setMessage('The memory file was removed.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'That memory file could not be removed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <AppShell title="Memory" back>
      <div className="settings-page">
        <StructuredMemorySection />

        <section className="card">
          <p className="eyebrow">Storage → memory</p>
          <h1>Files the assistant reads</h1>
          <p className="muted">
            Paste a share link from Google Drive, Google Docs or Dropbox. The text is copied once and used in
            every reply, so the assistant can quote it.
          </p>

          {loading ? <p className="muted small">Loading…</p> : null}
          {!loading && memories.length === 0 ? <p className="muted small">Nothing saved yet.</p> : null}

          <ul className="memory-list">
            {memories.map((memory, index) => (
              <li key={memory.id} className="memory-row" style={{ ['--i' as string]: index }}>
                <div className="memory-main">
                  <span className="memory-name">{memory.name}</span>
                  <span className="meta">
                    {SOURCE_LABELS[memory.source]} · {memory.chars.toLocaleString()} characters
                  </span>
                  <span className="memory-preview">{memory.preview}…</span>
                </div>
                <button
                  type="button"
                  className="ghost danger"
                  disabled={busy}
                  onClick={() => void onDelete(memory)}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        </section>

        <section className="card">
          <h2>Add a file</h2>
          <form onSubmit={onAdd} className="form" aria-label="Add a memory file">
            <label>
              Share link
              <input
                value={url}
                maxLength={2000}
                spellCheck={false}
                autoComplete="off"
                placeholder="https://docs.google.com/document/d/…"
                onChange={(event) => setUrl(event.target.value)}
              />
            </label>
            <p className="muted smaller">
              In Drive, Docs or Dropbox use Share → Anyone with the link → Copy link. Google Docs and plain
              text files work best; images and spreadsheets cannot be read.
            </p>
            <div className="actions">
              <button type="submit" className="primary" disabled={busy || url.trim().length === 0}>
                {busy ? 'Reading…' : 'Save memory'}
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
