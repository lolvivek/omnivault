import { useMemo, useState } from 'react'
import type { ChatThread, Project } from '../../shared/api-types'

interface ChatSidebarProps {
  onOpenSkills: () => void
  threads: ChatThread[]
  activeId: string | null
  onSelect: (threadId: string) => void
  onNew: () => void
  onDelete: (threadId: string) => void
  projects: Project[]
  selectedProjectId: string | null
  onSelectProject: (projectId: string | null) => void
  onManageProjects: () => void
}

/**
 * The workspace rail: new chat, a real filter over this account's threads, the
 * project filter, and the history list. It lives inside the shell's sidebar at
 * every width — on a phone the sidebar itself slides in — so there is only one
 * copy of every control and one `id` per input.
 */
export function ChatSidebar({
  onOpenSkills,
  threads,
  activeId,
  onSelect,
  onNew,
  onDelete,
  projects,
  selectedProjectId,
  onSelectProject,
  onManageProjects,
}: ChatSidebarProps) {
  const [query, setQuery] = useState('')

  const visibleThreads = useMemo(() => {
    const scoped = selectedProjectId
      ? threads.filter((thread) => thread.project_id === selectedProjectId)
      : threads
    const term = query.trim().toLowerCase()
    return term ? scoped.filter((thread) => thread.title.toLowerCase().includes(term)) : scoped
  }, [query, selectedProjectId, threads])

  return (
    <div className="chat-rail">
      <button type="button" className="primary new-chat" onClick={onNew}>
        <span aria-hidden="true">＋</span> New chat
      </button>

      <div className="rail-search" role="search">
        <label className="sr-only" htmlFor="chat-search">
          Search chats
        </label>
        <input
          id="chat-search"
          type="search"
          value={query}
          placeholder="Search chats"
          autoComplete="off"
          onChange={(event) => setQuery(event.target.value)}
        />
        {query.length > 0 ? (
          <button
            type="button"
            className="ghost rail-search-clear"
            onClick={() => setQuery('')}
            aria-label="Clear search"
          >
            ✕
          </button>
        ) : null}
      </div>

      <div className="project-rail">
        <label className="eyebrow" htmlFor="project-filter">
          Project
        </label>
        <select
          id="project-filter"
          value={selectedProjectId ?? ''}
          onChange={(event) => onSelectProject(event.target.value || null)}
        >
          <option value="">All chats</option>
          {projects.map((project) => (
            <option value={project.id} key={project.id}>
              {project.name}
            </option>
          ))}
        </select>
        <button type="button" className="link" onClick={onManageProjects}>
          Manage projects
        </button>
      </div>

      <button type="button" className="drawer-skill-link" onClick={onOpenSkills}>
        <span>Skills</span>
        <small>Install and choose agent skills</small>
        <span className="chev" aria-hidden="true">
          ›
        </span>
      </button>

      <div className="chat-drawer-history-head">
        <p className="eyebrow">{query.trim() ? 'Matches' : 'Chat history'}</p>
        <span className="muted smaller">{visibleThreads.length}</span>
      </div>

      {visibleThreads.length === 0 ? (
        <p className="muted small rail-empty">
          {query.trim()
            ? `No chat matches “${query.trim()}”.`
            : selectedProjectId
              ? 'No chats in this project yet.'
              : 'No chats yet.'}
        </p>
      ) : (
        <ul className="thread-list">
          {visibleThreads.map((thread) => (
            <li key={thread.id} className={thread.id === activeId ? 'thread-item active' : 'thread-item'}>
              <button
                type="button"
                className="thread-open"
                onClick={() => onSelect(thread.id)}
                title={thread.title}
                aria-current={thread.id === activeId ? 'true' : undefined}
              >
                <span className="thread-title">{thread.title}</span>
                <span className="thread-date">
                  {new Date(thread.updated_at).toLocaleDateString(undefined, {
                    month: 'short',
                    day: 'numeric',
                  })}
                </span>
              </button>
              <button
                type="button"
                className="ghost thread-delete"
                onClick={() => onDelete(thread.id)}
                aria-label={`Delete ${thread.title}`}
                title="Delete chat"
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
