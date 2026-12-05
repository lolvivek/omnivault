import { useCallback, useEffect, useState, type FormEvent } from 'react'
import {
  PERMISSION_DESCRIPTIONS,
  PERMISSION_LABELS,
  type AgentTask,
  type AgentTaskEvent,
  type PermissionLevel,
  type TaskStatus,
} from '../../shared/agent-types'
import { useAuth } from '../auth/AuthProvider'
import { AppShell } from '../components/AppShell'
import { ApiError } from '../lib/api'
import {
  cancelTask,
  createTask,
  decideApproval,
  deleteTask,
  getTask,
  listTasks,
  pauseTask,
  retryTask,
  runTask,
  type TaskListPayload,
  type TaskPayload,
} from '../lib/tasks'

const STATUS_LABELS: Record<TaskStatus, string> = {
  queued: 'Queued',
  running: 'Running',
  awaiting_approval: 'Awaiting approval',
  paused: 'Paused',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
}

const LEVELS: PermissionLevel[] = [0, 1, 2, 3]

function when(iso: string): string {
  const then = Date.parse(iso)
  if (!Number.isFinite(then)) return ''
  const seconds = Math.round((Date.now() - then) / 1000)
  if (seconds < 60) return 'just now'
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`
  if (seconds < 86_400) return `${Math.round(seconds / 3600)} h ago`
  return `${Math.round(seconds / 86_400)} d ago`
}

function messageOf(cause: unknown, fallback: string): string {
  if (cause instanceof ApiError) return cause.message
  return cause instanceof Error ? cause.message : fallback
}

/**
 * Tasks are the agent's durable record: each one keeps its own status, step and
 * log. They advance when this page (or a retry) asks them to — the banner says
 * so, because this deployment has no background queue.
 */
export function TasksPage() {
  const { session } = useAuth()
  const token = session?.access_token

  const [payload, setPayload] = useState<TaskListPayload | null>(null)
  const [selected, setSelected] = useState<TaskPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const [title, setTitle] = useState('')
  const [objective, setObjective] = useState('')
  const [level, setLevel] = useState<PermissionLevel>(1)

  const load = useCallback(async () => {
    if (!token) return
    try {
      const next = await listTasks(token)
      setPayload(next)
      setError(null)
    } catch (cause) {
      setError(messageOf(cause, 'Could not load your tasks.'))
    } finally {
      setLoading(false)
    }
  }, [token])

  useEffect(() => {
    void load()
  }, [load])

  async function onCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!token) return
    if (title.trim().length === 0 || objective.trim().length === 0) {
      setError('A task needs a title and a description of what finishing looks like.')
      return
    }

    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const created = await createTask(token, {
        title: title.trim(),
        objective: objective.trim(),
        permissionLevel: level,
      })
      setTitle('')
      setObjective('')
      setSelected(created)
      setNotice('Task created. Press Run to let the assistant start.')
      await load()
    } catch (cause) {
      setError(messageOf(cause, 'That task could not be created.'))
    } finally {
      setBusy(false)
    }
  }

  async function open(id: string) {
    if (!token) return
    setBusy(true)
    setError(null)
    try {
      setSelected(await getTask(token, id))
    } catch (cause) {
      setError(messageOf(cause, 'That task could not be opened.'))
    } finally {
      setBusy(false)
    }
  }

  async function apply(action: 'run' | 'pause' | 'cancel' | 'retry') {
    if (!token || !selected) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const runners: Record<
        'run' | 'pause' | 'cancel' | 'retry',
        (accessToken: string, id: string) => Promise<TaskPayload | { task: AgentTask }>
      > = { run: runTask, pause: pauseTask, cancel: cancelTask, retry: retryTask }
      const result = await runners[action](token, selected.task.id)
      if ('events' in result) setSelected(result)
      else setSelected((current) => (current ? { ...current, task: result.task } : current))
      await load()
    } catch (cause) {
      setError(messageOf(cause, 'That action could not be completed.'))
    } finally {
      setBusy(false)
    }
  }

  async function decide(decision: 'approve' | 'reject') {
    if (!token || !selected) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const result = await decideApproval(token, selected.task.id, decision)
      setSelected(result)
      await load()
    } catch (cause) {
      setError(messageOf(cause, 'That decision could not be saved.'))
    } finally {
      setBusy(false)
    }
  }

  async function remove() {
    if (!token || !selected) return
    if (!window.confirm(`Delete “${selected.task.title}” and its log?`)) return
    setBusy(true)
    try {
      await deleteTask(token, selected.task.id)
      setSelected(null)
      await load()
    } catch (cause) {
      setError(messageOf(cause, 'That task could not be deleted.'))
    } finally {
      setBusy(false)
    }
  }

  const tasks: AgentTask[] = payload?.tasks ?? []
  const background = payload?.backgroundExecution === true

  return (
    <AppShell title="Tasks">
      <div className="tasks-page">
        <section className="card">
          <p className="eyebrow">Agent → tasks</p>
          <h1>Work the assistant can carry out</h1>
          <p className="muted">
            A task is a goal plus a permission level. The assistant plans it one step at a time, uses its
            tools, and writes every step to the log below.
          </p>
          <p className="muted small">
            {background
              ? 'A background executor is configured, so tasks continue without this page.'
              : 'This deployment has no background queue: a task advances only while you press Run or approve a step, and it will not continue while the tab is closed.'}
          </p>

          {error ? (
            <p className="error small" role="alert">
              {error}
            </p>
          ) : null}
          {notice ? <p className="muted small">{notice}</p> : null}

          <form className="form" onSubmit={onCreate} aria-label="Create a task">
            <label>
              Title
              <input
                type="text"
                value={title}
                maxLength={160}
                placeholder="Summarise this week's saved notes"
                onChange={(event) => setTitle(event.target.value)}
              />
            </label>
            <label>
              What finishing looks like
              <textarea
                value={objective}
                rows={3}
                maxLength={4000}
                placeholder="Read my saved memories, then write a short weekly summary and save it as a memory."
                onChange={(event) => setObjective(event.target.value)}
              />
            </label>
            <label>
              Permission
              <select
                value={level}
                onChange={(event) => setLevel(Number(event.target.value) as PermissionLevel)}
              >
                {LEVELS.map((value) => (
                  <option key={value} value={value}>
                    {value} — {PERMISSION_LABELS[value]}
                  </option>
                ))}
              </select>
            </label>
            <p className="muted smaller">{PERMISSION_DESCRIPTIONS[level]}</p>
            <div className="actions">
              <button type="submit" className="primary" disabled={busy}>
                {busy ? 'Working…' : 'Create task'}
              </button>
            </div>
          </form>
        </section>

        <section className="card">
          <div className="row-between">
            <h2>Your tasks</h2>
            <button type="button" className="ghost" onClick={() => void load()} disabled={busy}>
              Refresh
            </button>
          </div>

          {loading ? <p className="muted small">Loading…</p> : null}
          {!loading && tasks.length === 0 ? <p className="muted small">No tasks yet.</p> : null}

          <ul className="task-list">
            {tasks.map((task) => (
              <li key={task.id}>
                <button
                  type="button"
                  className={selected?.task.id === task.id ? 'task-row selected' : 'task-row'}
                  onClick={() => void open(task.id)}
                  aria-current={selected?.task.id === task.id ? 'true' : undefined}
                >
                  <span className="task-row-head">
                    <span className="task-title">{task.title}</span>
                    <span className={`task-status is-${task.status}`}>{STATUS_LABELS[task.status]}</span>
                  </span>
                  <span className="meta">
                    {task.progress}% · updated {when(task.updated_at)}
                    {task.current_step ? ` · ${task.current_step}` : ''}
                  </span>
                  <span className="progress-bar" aria-hidden="true">
                    <span style={{ width: `${task.progress}%` }} />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>

        {selected ? (
          <section className="card task-detail" aria-label="Task details">
            <div className="row-between">
              <h2>{selected.task.title}</h2>
              <button type="button" className="ghost" onClick={() => setSelected(null)}>
                Close
              </button>
            </div>
            <p className="muted">{selected.task.objective}</p>
            <p className="meta">
              {STATUS_LABELS[selected.task.status]} · {selected.task.progress}% · permission{' '}
              {selected.task.permission_level} ({PERMISSION_LABELS[selected.task.permission_level]}) ·{' '}
              {selected.task.step_count} step{selected.task.step_count === 1 ? '' : 's'}
            </p>

            {selected.task.pending_call ? (
              <div className="approval-card" role="group" aria-label="Approval required">
                <p className="eyebrow">Approval required</p>
                <p>{selected.task.pending_call.summary}</p>
                <pre className="approval-args">
                  {JSON.stringify(selected.task.pending_call.args, null, 2)}
                </pre>
                <div className="actions">
                  <button
                    type="button"
                    className="primary"
                    disabled={busy}
                    onClick={() => void decide('approve')}
                  >
                    Approve and run
                  </button>
                  <button
                    type="button"
                    className="ghost danger"
                    disabled={busy}
                    onClick={() => void decide('reject')}
                  >
                    Reject
                  </button>
                </div>
              </div>
            ) : null}

            {selected.task.error ? (
              <p className="error small" role="alert">
                {selected.task.error}
              </p>
            ) : null}

            {selected.task.result ? (
              <>
                <h3>Result</h3>
                <p className="task-result">{selected.task.result}</p>
              </>
            ) : null}

            <h3>Execution log</h3>
            {selected.events.length === 0 ? (
              <p className="muted small">Nothing has run yet.</p>
            ) : (
              <ol className="event-log">
                {selected.events.map((entry: AgentTaskEvent) => (
                  <li key={entry.id} className={`event is-${entry.kind}`}>
                    <span className="event-seq">{entry.seq}</span>
                    <span className="event-kind">{entry.kind.replace('_', ' ')}</span>
                    <span className="event-text">{entry.message}</span>
                  </li>
                ))}
              </ol>
            )}

            <div className="actions task-controls">
              <button type="button" className="primary" disabled={busy} onClick={() => void apply('run')}>
                Run
              </button>
              <button type="button" className="ghost" disabled={busy} onClick={() => void apply('pause')}>
                Pause
              </button>
              <button type="button" className="ghost" disabled={busy} onClick={() => void apply('cancel')}>
                Cancel
              </button>
              <button type="button" className="ghost" disabled={busy} onClick={() => void apply('retry')}>
                Retry
              </button>
              <button type="button" className="ghost danger" disabled={busy} onClick={() => void remove()}>
                Delete
              </button>
            </div>
          </section>
        ) : null}
      </div>
    </AppShell>
  )
}
