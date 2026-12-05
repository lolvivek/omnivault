import { useCallback, useEffect, useState, type FormEvent } from 'react'
import type { Project } from '../../shared/api-types'
import { useAuth } from '../auth/AuthProvider'
import { AppShell } from '../components/AppShell'
import { deleteProject, listProjects, saveProject } from '../lib/projects'
import { navigate, ROUTES } from '../lib/route'

export function ProjectsPage() {
  const { session } = useAuth()
  const token = session?.access_token
  const [projects, setProjects] = useState<Project[]>([])
  const [editingId, setEditingId] = useState<string | undefined>()
  const [name, setName] = useState('')
  const [instructions, setInstructions] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (!token) return
    try {
      setProjects(await listProjects(token))
      setError(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not load projects.')
    } finally {
      setLoading(false)
    }
  }, [token])

  useEffect(() => {
    void load()
  }, [load])

  function edit(project: Project): void {
    setEditingId(project.id)
    setName(project.name)
    setInstructions(project.instructions)
    setMessage(null)
  }

  function resetForm(): void {
    setEditingId(undefined)
    setName('')
    setInstructions('')
  }

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (!token || !name.trim()) return
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      const project = await saveProject(token, { name: name.trim(), instructions }, editingId)
      setProjects((current) => [project, ...current.filter((entry) => entry.id !== project.id)])
      resetForm()
      setMessage(`“${project.name}” saved. New chats in this project will use its instructions.`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The project could not be saved.')
    } finally {
      setBusy(false)
    }
  }

  async function remove(project: Project): Promise<void> {
    if (!token || !window.confirm(`Delete “${project.name}”? Its chats will remain in All chats.`)) return
    setBusy(true)
    setError(null)
    try {
      await deleteProject(token, project.id)
      setProjects((current) => current.filter((entry) => entry.id !== project.id))
      if (editingId === project.id) resetForm()
      setMessage(`“${project.name}” deleted. Its chats were kept.`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The project could not be deleted.')
    } finally {
      setBusy(false)
    }
  }

  function useProject(project: Project): void {
    sessionStorage.setItem('omnivault:active-project', project.id)
    navigate(ROUTES.vault)
  }

  return (
    <AppShell title="Projects" back>
      <div className="settings-page">
        <section>
          <p className="eyebrow">Project workspaces</p>
          <h1>Give a project its own context</h1>
          <p className="muted">
            Each project keeps chats together and adds your instructions to every reply in those chats.
          </p>
        </section>

        <section className="card project-form-card">
          <h2>{editingId ? 'Edit project' : 'Create a project'}</h2>
          <form className="form" onSubmit={(event) => void submit(event)}>
            <label>
              Project name
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={120}
                required
                placeholder="Research, product launch, study plan…"
              />
            </label>
            <label>
              Project instructions
              <textarea
                className="project-instructions"
                value={instructions}
                onChange={(event) => setInstructions(event.target.value)}
                maxLength={12000}
                placeholder="Describe the goal, useful context, preferred format, and constraints. These instructions are sent with each chat in this project."
                rows={7}
              />
            </label>
            <div className="actions">
              <button type="submit" className="primary" disabled={busy || !name.trim()}>
                {busy ? 'Saving…' : editingId ? 'Save changes' : 'Create project'}
              </button>
              {editingId ? (
                <button type="button" className="secondary" onClick={resetForm} disabled={busy}>
                  Cancel edit
                </button>
              ) : null}
              <span className="muted smaller">
                {instructions.length.toLocaleString()} / 12,000 characters
              </span>
            </div>
          </form>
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

        <section className="project-list-section">
          <div className="card-head">
            <h2>Your projects</h2>
            <span className="muted smaller">{projects.length} saved</span>
          </div>
          {loading ? <p className="muted small">Loading projects…</p> : null}
          {!loading && projects.length === 0 ? (
            <p className="muted small">
              No projects yet. Create one above to set context for a group of chats.
            </p>
          ) : null}
          <ul className="project-list">
            {projects.map((project) => (
              <li className="project-item" key={project.id}>
                <div className="project-item-copy">
                  <strong>{project.name}</strong>
                  <p className="muted small">
                    {project.instructions.trim() || 'No project instructions yet.'}
                  </p>
                </div>
                <div className="project-actions">
                  <button type="button" className="primary" onClick={() => useProject(project)}>
                    Open in chat
                  </button>
                  <button type="button" className="secondary" onClick={() => edit(project)} disabled={busy}>
                    Edit
                  </button>
                  <button
                    type="button"
                    className="ghost danger"
                    onClick={() => void remove(project)}
                    disabled={busy}
                  >
                    Delete
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </AppShell>
  )
}
