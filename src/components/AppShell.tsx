import { useEffect, useRef, useState, type ReactNode } from 'react'
import { goBack, navigate, ROUTES, useRoute } from '../lib/route'
import { AccountMenu } from './AccountMenu'
import { CommandPalette, openCommandPalette } from './CommandPalette'
import { NotificationBell } from './NotificationBell'

type IconName = 'home' | 'chat' | 'tasks' | 'memory' | 'plug' | 'folder' | 'skills' | 'settings'

const ICON_PATHS: Record<IconName, string> = {
  home: 'M4 10.5 12 4l8 6.5M6 9.8V19a1 1 0 0 0 1 1h3.5v-5h3V20H17a1 1 0 0 0 1-1V9.8',
  chat: 'M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v7a2.5 2.5 0 0 1-2.5 2.5H9l-5 4v-4.2A2.5 2.5 0 0 1 4 13.5Z',
  tasks: 'M4 6.5 5.8 8.3 8.6 5.2M4 12.5 5.8 14.3 8.6 11.2M4 18.5 5.8 20.3 8.6 17.2M12 7h8M12 13h8M12 19h5',
  memory: 'M5 4.5h11a3 3 0 0 1 3 3V20H8a3 3 0 0 1-3-3Z M8 20a3 3 0 0 1 0-6h11',
  plug: 'M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-6 6 6 6 0 0 1-6-6Z M12 17v4',
  folder:
    'M3 7.5A1.5 1.5 0 0 1 4.5 6H9l2 2.5h8.5A1.5 1.5 0 0 1 21 10v8.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5Z',
  skills: 'M12 3.5 13.9 9l5.6 1.9-5.6 1.9L12 18.5l-1.9-5.7L4.5 10.9 10.1 9Z',
  settings:
    'M12 15.2a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4Z M19.4 13.5l1.7 1.3-1.8 3.1-2-.8a7.6 7.6 0 0 1-1.9 1.1l-.3 2.1h-3.6l-.3-2.1a7.6 7.6 0 0 1-1.9-1.1l-2 .8-1.8-3.1 1.7-1.3a7.5 7.5 0 0 1 0-2.3L5.5 9.9l1.8-3.1 2 .8A7.6 7.6 0 0 1 11.2 6.5l.3-2.1h3.6l.3 2.1c.7.2 1.3.6 1.9 1.1l2-.8 1.8 3.1-1.7 1.3a7.5 7.5 0 0 1 0 2.3Z',
}

function Icon({ name }: { name: IconName }) {
  return (
    <svg className="nav-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={ICON_PATHS[name]} />
    </svg>
  )
}

interface NavEntry {
  key: string
  label: string
  href: string
  icon: IconName
}

/**
 * The bottom bar keeps four destinations, and Storage takes one of them: it is
 * the product's centre. Memory and Tasks stay in the sidebar list.
 */
const PRIMARY_NAV: NavEntry[] = [
  { key: 'home', label: 'Home', href: ROUTES.home, icon: 'home' },
  { key: 'storage', label: 'Storage', href: ROUTES.storage, icon: 'folder' },
  { key: 'workspace', label: 'Workspace', href: ROUTES.vault, icon: 'chat' },
  { key: 'connectors', label: 'Connectors', href: ROUTES.connectors, icon: 'plug' },
]

const SIDEBAR_NAV: NavEntry[] = [
  { key: 'home', label: 'Home', href: ROUTES.home, icon: 'home' },
  { key: 'storage', label: 'Storage', href: ROUTES.storage, icon: 'folder' },
  { key: 'workspace', label: 'Workspace', href: ROUTES.vault, icon: 'chat' },
  { key: 'tasks', label: 'Tasks', href: ROUTES.tasks, icon: 'tasks' },
  { key: 'memory', label: 'Memory', href: ROUTES.memory, icon: 'memory' },
  { key: 'connectors', label: 'Connectors', href: ROUTES.connectors, icon: 'plug' },
]

const SECONDARY_NAV: NavEntry[] = [
  { key: 'projects', label: 'Projects', href: ROUTES.projects, icon: 'folder' },
  { key: 'skills', label: 'Skills', href: ROUTES.skills, icon: 'skills' },
]

const COLLAPSE_KEY = 'omnivault:sidebar'

function routeKey(route: string): string {
  if (route === ROUTES.home) return 'home'
  if (route === ROUTES.tasks) return 'tasks'
  if (route === ROUTES.storage) return 'storage'
  if (route === ROUTES.models) return 'models'
  if (route === ROUTES.memory) return 'memory'
  if (route === ROUTES.connectors) return 'connectors'
  if (route === ROUTES.projects) return 'projects'
  if (route === ROUTES.skills) return 'skills'
  if (route === ROUTES.settings) return 'settings'
  return 'workspace'
}

interface AppShellProps {
  title: string
  /** `workspace` fills the viewport and lets its own content scroll. */
  variant?: 'page' | 'workspace'
  /** Settings pages show a one-step Back control. */
  back?: boolean
  actions?: ReactNode
  /** Chat history, rendered under the navigation. */
  sidebarSlot?: ReactNode
  children: ReactNode
}

/**
 * The single frame every signed-in screen lives in: navigation on the left
 * (desktop), a compact rail (tablet), a top bar plus bottom navigation and an
 * off-canvas sidebar (phone), and the command palette on ⌘K / Ctrl K.
 *
 * There is one navigation DOM tree at every width — the sidebar itself becomes
 * the drawer on phones — so no id or control is ever duplicated.
 */
export function AppShell({ title, variant = 'page', back, actions, sidebarSlot, children }: AppShellProps) {
  const route = useRoute()
  const active = routeKey(route)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(COLLAPSE_KEY) === '1'
    } catch {
      return false
    }
  })
  const closeRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    setDrawerOpen(false)
  }, [route])

  useEffect(() => {
    if (!drawerOpen) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setDrawerOpen(false)
    }
    window.addEventListener('keydown', onKey)
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    closeRef.current?.focus()
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = overflow
    }
  }, [drawerOpen])

  function toggleCollapsed(): void {
    setCollapsed((current) => {
      const next = !current
      try {
        localStorage.setItem(COLLAPSE_KEY, next ? '1' : '0')
      } catch {
        // The rail still works for this session.
      }
      return next
    })
  }

  function go(href: string): void {
    setDrawerOpen(false)
    navigate(href)
  }

  const nav = (
    <nav className="shell-nav" aria-label="Primary">
      <ul>
        {SIDEBAR_NAV.map((entry) => (
          <li key={entry.key}>
            <button
              type="button"
              className={active === entry.key ? 'nav-item active' : 'nav-item'}
              aria-current={active === entry.key ? 'page' : undefined}
              title={collapsed ? entry.label : undefined}
              onClick={() => go(entry.href)}
            >
              <Icon name={entry.icon} />
              <span className="nav-label">{entry.label}</span>
            </button>
          </li>
        ))}
      </ul>
      <p className="nav-group">Library</p>
      <ul>
        {SECONDARY_NAV.map((entry) => (
          <li key={entry.key}>
            <button
              type="button"
              className={active === entry.key ? 'nav-item active' : 'nav-item'}
              aria-current={active === entry.key ? 'page' : undefined}
              title={collapsed ? entry.label : undefined}
              onClick={() => go(entry.href)}
            >
              <Icon name={entry.icon} />
              <span className="nav-label">{entry.label}</span>
            </button>
          </li>
        ))}
        <li>
          <button
            type="button"
            className="nav-item"
            title={collapsed ? 'Settings' : undefined}
            onClick={() => go(ROUTES.settings)}
          >
            <Icon name="settings" />
            <span className="nav-label">Settings</span>
          </button>
        </li>
      </ul>
    </nav>
  )

  return (
    <div
      className={collapsed ? 'shell collapsed' : 'shell'}
      data-variant={variant}
      data-drawer={drawerOpen ? 'open' : 'closed'}
    >
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>

      <aside className="shell-sidebar" aria-label="Workspace navigation">
        <div className="shell-sidebar-head">
          <button
            type="button"
            className="shell-brand"
            onClick={() => go(ROUTES.home)}
            aria-label="OmniVault home"
          >
            <span className="brand-mark" aria-hidden="true" />
            <span className="brand-word">OmniVault</span>
          </button>
          <button
            type="button"
            className="collapse-btn"
            onClick={toggleCollapsed}
            aria-label={collapsed ? 'Expand navigation' : 'Collapse navigation'}
            title={collapsed ? 'Expand navigation' : 'Collapse navigation'}
          >
            <span aria-hidden="true">{collapsed ? '»' : '«'}</span>
          </button>
          <button
            ref={closeRef}
            type="button"
            className="drawer-close icon-button"
            onClick={() => setDrawerOpen(false)}
            aria-label="Close menu"
          >
            <span aria-hidden="true">✕</span>
          </button>
        </div>

        {nav}

        {sidebarSlot ? (
          <div className="shell-rail" onClick={() => setDrawerOpen(false)}>
            {sidebarSlot}
          </div>
        ) : null}

        <div className="shell-sidebar-foot">
          <button type="button" className="palette-trigger" onClick={openCommandPalette}>
            <span>Command</span>
            <kbd>⌘K</kbd>
          </button>
        </div>
      </aside>

      {drawerOpen ? (
        <div
          className="drawer-backdrop"
          role="presentation"
          onClick={() => setDrawerOpen(false)}
          aria-hidden="true"
        />
      ) : null}

      <div className="shell-body">
        <header className="shell-topbar">
          <button
            type="button"
            className="icon-button drawer-toggle"
            onClick={() => setDrawerOpen(true)}
            aria-label="Open menu"
            aria-expanded={drawerOpen}
          >
            <svg className="menu-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path d="M4 7h16M4 12h16M4 17h16" />
            </svg>
          </button>

          {back ? (
            <button type="button" className="back-btn" onClick={() => goBack(ROUTES.home)} aria-label="Back">
              <span aria-hidden="true">‹</span> Back
            </button>
          ) : null}

          <h1 className="shell-title">{title}</h1>

          <div className="shell-actions">
            {actions}
            <NotificationBell />
            <button
              type="button"
              className="icon-button palette-toggle"
              onClick={openCommandPalette}
              aria-label="Open command palette"
              title="Command palette (Ctrl or ⌘ + K)"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                <path d="M9 4.5a2.5 2.5 0 1 0 0 5h6a2.5 2.5 0 1 0 0-5v5m0 6a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5H9a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Z" />
              </svg>
            </button>
            <AccountMenu />
          </div>
        </header>

        <main id="main-content" className="shell-main" tabIndex={-1}>
          {children}
        </main>
      </div>

      <nav className="bottom-nav" aria-label="Quick navigation">
        {PRIMARY_NAV.map((entry) => (
          <button
            type="button"
            key={entry.key}
            className={active === entry.key ? 'bottom-nav-item active' : 'bottom-nav-item'}
            aria-current={active === entry.key ? 'page' : undefined}
            onClick={() => go(entry.href)}
          >
            <Icon name={entry.icon} />
            <span>{entry.label}</span>
          </button>
        ))}
        <button
          type="button"
          className="bottom-nav-item"
          onClick={() => setDrawerOpen(true)}
          aria-expanded={drawerOpen}
        >
          <svg className="nav-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <path d="M5 12h.01M12 12h.01M19 12h.01" />
          </svg>
          <span>More</span>
        </button>
      </nav>

      <CommandPalette />
    </div>
  )
}
