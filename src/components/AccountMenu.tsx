import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import type { ProfilePatch, Theme } from '../../shared/api-types'
import { APP_VERSION } from '../../shared/version'
import { useAuth } from '../auth/AuthProvider'
import { goBack, navigate, ROUTES, useRoute } from '../lib/route'
import { applyTheme } from '../lib/theme'
import { MOTION_LABELS, useMotionPreference, type MotionPreference } from '../lib/motion'

const THEMES: Theme[] = ['system', 'light', 'dark']

const THEME_LABELS: Record<Theme, string> = {
  system: 'System',
  light: 'Light',
  dark: 'Dark',
}

function GearIcon() {
  return (
    <svg className="gear" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path fill="currentColor" d="M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Zm0 6a2 2 0 1 1 0-4 2 2 0 0 1 0 4Z" />
      <path
        fill="currentColor"
        d="m19.4 13.5 1.7 1.3-1.8 3.1-2-.8a7.6 7.6 0 0 1-1.9 1.1l-.3 2.1h-3.6l-.3-2.1a7.6 7.6 0 0 1-1.9-1.1l-2 .8-1.8-3.1 1.7-1.3a7.5 7.5 0 0 1 0-2.3L5.5 9.9l1.8-3.1 2 .8A7.6 7.6 0 0 1 11.2 6.5l.3-2.1h3.6l.3 2.1c.7.2 1.3.6 1.9 1.1l2-.8 1.8 3.1-1.7 1.3a7.5 7.5 0 0 1 0 2.3Z"
      />
    </svg>
  )
}

/**
 * The header identity (avatar + display name) with one settings button beside
 * it. The dialog is the `#/settings` route, so Escape, the backdrop and the
 * browser's Back button all leave it the same way, and a settings page opens on
 * top of it.
 */
export function AccountMenu() {
  const { me, busy, signOut, saveProfile, saveSettings } = useAuth()
  const route = useRoute()
  const open = route === ROUTES.settings

  const [displayName, setDisplayName] = useState('')
  const [message, setMessage] = useState<string | null>(null)
  const [motion, setMotion] = useMotionPreference()
  const dialogRef = useRef<HTMLDivElement>(null)

  const profile = me?.profile ?? null
  const settings = me?.settings ?? null
  const label = profile?.display_name ?? me?.user.email ?? 'Account'
  const theme = settings?.theme ?? 'system'
  const savedName = profile?.display_name ?? ''
  // Nothing to save until the field differs from what is stored.
  const nameChanged = displayName.trim() !== savedName

  const close = () => goBack(ROUTES.vault)

  useEffect(() => {
    setDisplayName(profile?.display_name ?? '')
  }, [profile?.display_name])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  // While the dialog is open the page behind it is inert, so Tab cannot land on
  // a chat button hidden under the overlay and no background control can be
  // triggered. The dialog is portalled to <body>, outside this subtree.
  useEffect(() => {
    if (!open) return
    const root = document.getElementById('root') as (HTMLElement & { inert: boolean }) | null
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (root) root.inert = true
    dialogRef.current?.focus()
    return () => {
      if (root) root.inert = false
      previous?.focus()
    }
  }, [open])

  async function onSaveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setMessage(null)

    const patch: ProfilePatch = {
      display_name: displayName.trim() === '' ? null : displayName.trim(),
    }

    try {
      await saveProfile(patch)
      setMessage('Display name saved.')
    } catch {
      // The auth provider surfaces the error banner.
    }
  }

  async function onPickTheme(next: Theme) {
    setMessage(null)
    // Repaint at once; the saved value is what survives a reload.
    applyTheme(next)
    try {
      await saveSettings({ theme: next })
      setMessage(`${THEME_LABELS[next]} theme saved.`)
    } catch {
      applyTheme(settings?.theme ?? 'system')
    }
  }

  return (
    <>
      <div className="topbar-actions">
        <div className="who">
          {profile?.avatar_url ? (
            <img className="avatar" src={profile.avatar_url} alt="" referrerPolicy="no-referrer" />
          ) : (
            <span className="avatar placeholder" aria-hidden="true">
              {label.slice(0, 1).toUpperCase()}
            </span>
          )}
          <span className="account-name">{label}</span>
        </div>
        <button
          type="button"
          className="icon-button"
          onClick={() => navigate(ROUTES.settings)}
          aria-label="Settings"
          aria-haspopup="dialog"
          aria-expanded={open}
          title="Settings"
        >
          <GearIcon />
        </button>
      </div>

      {open
        ? createPortal(
            <div
              className="dialog-backdrop"
              role="presentation"
              onClick={(event) => {
                if (event.target === event.currentTarget) close()
              }}
            >
              <div
                className="dialog"
                role="dialog"
                aria-modal="true"
                aria-label="Settings"
                ref={dialogRef}
                tabIndex={-1}
              >
                <div className="dialog-head">
                  <h2>Settings</h2>
                  <button type="button" className="ghost close" onClick={close} aria-label="Close settings">
                    ✕
                  </button>
                </div>

                <form onSubmit={onSaveProfile} className="form">
                  <p className="eyebrow">Profile</p>
                  <label>
                    Display name
                    <input
                      value={displayName}
                      onChange={(event) => setDisplayName(event.target.value)}
                      maxLength={120}
                      placeholder="Your name"
                    />
                  </label>
                  <div className="actions">
                    {nameChanged ? (
                      <button type="submit" className="primary" disabled={busy}>
                        Save name
                      </button>
                    ) : null}
                    {message ? <span className="muted small">{message}</span> : null}
                  </div>
                </form>

                <div className="form">
                  <p className="eyebrow">Theme</p>
                  <select
                    className="setting-select"
                    aria-label="Theme"
                    value={theme}
                    disabled={busy || !settings}
                    onChange={(event) => void onPickTheme(event.target.value as Theme)}
                  >
                    {THEMES.map((option) => (
                      <option key={option} value={option}>
                        {THEME_LABELS[option]}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="form">
                  <p className="eyebrow">Animation</p>
                  <select
                    className="setting-select"
                    aria-label="Animation"
                    value={motion}
                    onChange={(event) => setMotion(event.target.value as MotionPreference)}
                  >
                    {(Object.keys(MOTION_LABELS) as MotionPreference[]).map((option) => (
                      <option key={option} value={option}>
                        {MOTION_LABELS[option]}
                      </option>
                    ))}
                  </select>
                  <p className="muted smaller">
                    Reduced motion holds the orb still and shortens every transition.
                  </p>
                </div>

                <div className="form">
                  <p className="eyebrow">Connections</p>

                  <button type="button" className="setting-row" onClick={() => navigate(ROUTES.models)}>
                    <span className="setting-row-text">
                      <span>Model provider</span>
                      <span className="muted small">Several API keys, one in use</span>
                    </span>
                    <span className="chev" aria-hidden="true">
                      ›
                    </span>
                  </button>

                  <button type="button" className="setting-row" onClick={() => navigate(ROUTES.memory)}>
                    <span className="setting-row-text">
                      <span>Memory</span>
                      <span className="muted small">Drive and Dropbox files the assistant can read</span>
                    </span>
                    <span className="chev" aria-hidden="true">
                      ›
                    </span>
                  </button>

                  <button type="button" className="setting-row" onClick={() => navigate(ROUTES.connectors)}>
                    <span className="setting-row-text">
                      <span>Connectors</span>
                      <span className="muted small">Models, knowledge sources, and Kaggle quota</span>
                    </span>
                    <span className="chev" aria-hidden="true">
                      ›
                    </span>
                  </button>

                  <button type="button" className="setting-row" onClick={() => navigate(ROUTES.projects)}>
                    <span className="setting-row-text">
                      <span>Projects</span>
                      <span className="muted small">Chats with reusable project instructions</span>
                    </span>
                    <span className="chev" aria-hidden="true">
                      ›
                    </span>
                  </button>
                </div>

                <div className="dialog-foot">
                  <span className="muted smaller">OmniVault v{APP_VERSION}</span>
                  <button type="button" className="secondary" onClick={() => void signOut()} disabled={busy}>
                    Sign out
                  </button>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  )
}
