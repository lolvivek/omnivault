import { useEffect, useMemo, useRef, useState } from 'react'
import {
  MOTION_LABELS,
  readMotionPreference,
  saveMotionPreference,
  type MotionPreference,
} from '../lib/motion'
import { navigate, ROUTES } from '../lib/route'

const OPEN_EVENT = 'omnivault:palette'

/** Opens the palette from anywhere (sidebar button, hero, empty state). */
export function openCommandPalette(): void {
  window.dispatchEvent(new Event(OPEN_EVENT))
}

interface Command {
  id: string
  label: string
  hint: string
  keywords: string
  run: () => void
}

/**
 * Ctrl/Cmd + K. Every entry navigates to a real screen or changes a real
 * preference — there are no decorative actions.
 */
export function CommandPalette() {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLUListElement>(null)

  const commands = useMemo<Command[]>(
    () => [
      {
        id: 'home',
        label: 'Go to Home',
        hint: 'Overview',
        keywords: 'home overview dashboard start',
        run: () => navigate(ROUTES.home),
      },
      {
        id: 'chat',
        label: 'Open AI Workspace',
        hint: 'Chat',
        keywords: 'chat workspace conversation ask',
        run: () => navigate(ROUTES.vault),
      },
      {
        id: 'models',
        label: 'Model keys',
        hint: 'Claude, ChatGPT, Gemini',
        keywords: 'model provider key claude chatgpt gemini openai',
        run: () => navigate(ROUTES.models),
      },
      {
        id: 'memory',
        label: 'Memory',
        hint: 'Drive and Dropbox files',
        keywords: 'memory storage drive dropbox file knowledge',
        run: () => navigate(ROUTES.memory),
      },
      {
        id: 'connectors',
        label: 'Connectors',
        hint: 'Kaggle and app adapters',
        keywords: 'connectors kaggle compute gpu integrations',
        run: () => navigate(ROUTES.connectors),
      },
      {
        id: 'projects',
        label: 'Projects',
        hint: 'Reusable instructions',
        keywords: 'projects workspaces instructions',
        run: () => navigate(ROUTES.projects),
      },
      {
        id: 'skills',
        label: 'Skills',
        hint: 'Agent instruction packs',
        keywords: 'skills agent research writing',
        run: () => navigate(ROUTES.skills),
      },
      {
        id: 'settings',
        label: 'Settings',
        hint: 'Profile, theme, motion',
        keywords: 'settings profile theme appearance motion accessibility',
        run: () => navigate(ROUTES.settings),
      },
      {
        id: 'motion',
        label: 'Change motion',
        hint: `Now: ${MOTION_LABELS[readMotionPreference()]}`,
        keywords: 'motion animation reduce accessibility',
        run: () => {
          const order: MotionPreference[] = ['system', 'full', 'reduced']
          const current = readMotionPreference()
          saveMotionPreference(order[(order.indexOf(current) + 1) % order.length] ?? 'system')
        },
      },
    ],
    [],
  )

  const matches = commands.filter((command) => {
    const needle = query.trim().toLowerCase()
    if (!needle) return true
    return `${command.label} ${command.hint} ${command.keywords}`.toLowerCase().includes(needle)
  })

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setOpen((current) => {
          if (!current) setQuery('')
          return !current
        })
        return
      }
      if (event.key === 'Escape') setOpen(false)
    }
    const onOpen = () => {
      setQuery('')
      setOpen(true)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener(OPEN_EVENT, onOpen)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener(OPEN_EVENT, onOpen)
    }
  }, [])

  useEffect(() => {
    if (open) inputRef.current?.focus()
  }, [open])

  useEffect(() => {
    setActive(0)
  }, [query, open])

  useEffect(() => {
    if (!open) return
    const item = listRef.current?.children[active] as HTMLElement | undefined
    item?.scrollIntoView({ block: 'nearest' })
  }, [active, open])

  if (!open) return null

  function run(command: Command | undefined): void {
    if (!command) return
    setOpen(false)
    command.run()
  }

  return (
    <div
      className="palette-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) setOpen(false)
      }}
    >
      <div className="palette" role="dialog" aria-modal="true" aria-label="Command palette">
        <div className="palette-field">
          <span className="palette-glyph" aria-hidden="true">
            ⌘
          </span>
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                setActive((current) => (matches.length === 0 ? 0 : (current + 1) % matches.length))
              } else if (event.key === 'ArrowUp') {
                event.preventDefault()
                setActive((current) =>
                  matches.length === 0 ? 0 : (current - 1 + matches.length) % matches.length,
                )
              } else if (event.key === 'Enter') {
                event.preventDefault()
                run(matches[active])
              }
            }}
            placeholder="Jump to a screen…"
            aria-label="Search commands"
            aria-controls="palette-results"
            aria-activedescendant={matches[active] ? `palette-${matches[active].id}` : undefined}
            autoComplete="off"
            spellCheck={false}
          />
          <kbd className="palette-kbd">esc</kbd>
        </div>

        <ul className="palette-results" id="palette-results" role="listbox" ref={listRef}>
          {matches.map((command, index) => (
            <li key={command.id}>
              <button
                type="button"
                id={`palette-${command.id}`}
                role="option"
                aria-selected={index === active}
                className={index === active ? 'palette-item active' : 'palette-item'}
                onMouseEnter={() => setActive(index)}
                onClick={() => run(command)}
              >
                <span>{command.label}</span>
                <small>{command.hint}</small>
              </button>
            </li>
          ))}
          {matches.length === 0 ? (
            <li>
              <p className="palette-empty muted small">No screen matches “{query}”.</p>
            </li>
          ) : null}
        </ul>
      </div>
    </div>
  )
}
