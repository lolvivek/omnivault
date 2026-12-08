import { useCallback, useEffect, useRef, useState } from 'react'
import type { NotificationItem } from '../../shared/agent-types'
import { useAuth } from '../auth/AuthProvider'
import {
  clearNotifications,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from '../lib/notifications'
import { navigate } from '../lib/route'

/**
 * The notification centre. Everything here comes from the server's
 * `notification_events` rows, which are written when something actually
 * happened, so an empty bell means nothing happened, not that a widget failed
 * to load.
 */
export function NotificationBell() {
  const { session } = useAuth()
  const token = session?.access_token

  const [open, setOpen] = useState(false)
  const [items, setItems] = useState<NotificationItem[]>([])
  const [unread, setUnread] = useState(0)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)

  const load = useCallback(async () => {
    if (!token) return
    try {
      const payload = await listNotifications(token)
      setItems(payload.notifications)
      setUnread(payload.unread)
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }, [token])

  useEffect(() => {
    void load()
  }, [load])

  // Refresh when the window regains focus, which is when a finished task is
  // most likely to be waiting. It is cheaper and quieter than a polling loop.
  useEffect(() => {
    const onFocus = () => void load()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [load])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    const onPointer = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mousedown', onPointer)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mousedown', onPointer)
    }
  }, [open])

  async function openItem(item: NotificationItem) {
    if (!token) return
    if (item.read_at === null) {
      try {
        await markNotificationRead(token, item.id)
        await load()
      } catch {
        setFailed(true)
      }
    }
    // Only in-app destinations are followed; a stored link is never trusted as
    // an external address.
    if (item.link && item.link.startsWith('#/')) {
      setOpen(false)
      navigate(item.link)
    }
  }

  async function readAll() {
    if (!token) return
    setBusy(true)
    try {
      await markAllNotificationsRead(token)
      await load()
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  async function clearAll() {
    if (!token) return
    setBusy(true)
    try {
      await clearNotifications(token)
      await load()
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="notif" ref={wrapRef}>
      <button
        type="button"
        className="icon-button notif-btn"
        aria-label={unread > 0 ? `Notifications, ${unread} unread` : 'Notifications'}
        aria-expanded={open}
        onClick={() => {
          setOpen((current) => !current)
          if (!open) void load()
        }}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M12 4a5 5 0 0 1 5 5v3.5l1.8 3.2a.8.8 0 0 1-.7 1.3H5.9a.8.8 0 0 1-.7-1.3L7 12.5V9a5 5 0 0 1 5-5Zm-2 13a2 2 0 0 0 4 0" />
        </svg>
        {unread > 0 ? <span className="notif-badge">{unread > 9 ? '9+' : unread}</span> : null}
      </button>

      {open ? (
        <div className="notif-panel" role="dialog" aria-label="Notifications">
          <div className="notif-head">
            <p className="eyebrow">Notifications</p>
            <div className="notif-head-actions">
              <button
                type="button"
                className="link"
                onClick={() => void readAll()}
                disabled={busy || unread === 0}
              >
                Mark all read
              </button>
              <button
                type="button"
                className="link"
                onClick={() => void clearAll()}
                disabled={busy || items.length === 0}
              >
                Clear
              </button>
            </div>
          </div>

          {failed ? (
            <p className="error small" role="alert">
              Notifications could not be loaded.
            </p>
          ) : null}

          {items.length === 0 ? (
            <p className="muted small">Nothing yet. Finished tasks and approval requests appear here.</p>
          ) : (
            <ul className="notif-list">
              {items.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    className={item.read_at === null ? 'notif-item unread' : 'notif-item'}
                    onClick={() => void openItem(item)}
                  >
                    <span className="notif-title">{item.title}</span>
                    {item.body ? <span className="notif-body">{item.body}</span> : null}
                    <span className="meta">{new Date(item.created_at).toLocaleString()}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  )
}
