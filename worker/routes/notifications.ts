/**
 * In-app notifications.
 *
 * These are written by the server when something actually happened (a task
 * finished, an approval is waiting). Web Push is not implemented: it needs VAPID
 * keys and a subscription this project does not have, so the UI does not pretend
 * to offer it.
 */

import type { NotificationItem } from '../../shared/agent-types'
import { firstRow, rest } from '../services/supabase-rest'
import { invalidField, json } from './http'

const COLUMNS = 'id,kind,title,body,task_id,link,read_at,created_at'
const MAX_ITEMS = 50
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

interface Env {
  SUPABASE_URL: string
  SUPABASE_ANON_KEY: string
}

export async function listNotifications(env: Env, token: string, userId: string): Promise<Response> {
  const rows = (await rest(
    env,
    token,
    `notification_events?user_id=eq.${encodeURIComponent(userId)}&select=${COLUMNS}&order=created_at.desc&limit=${MAX_ITEMS}`,
  )) as NotificationItem[]

  return json({
    notifications: rows,
    unread: rows.filter((row) => row.read_at === null).length,
  })
}

export async function markAllRead(env: Env, token: string, userId: string): Promise<Response> {
  const rows = (await rest(
    env,
    token,
    `notification_events?user_id=eq.${encodeURIComponent(userId)}&read_at=is.null`,
    {
      method: 'PATCH',
      body: JSON.stringify({ read_at: new Date().toISOString() }),
      headers: { Prefer: 'return=representation' },
    },
  )) as NotificationItem[]

  return json({ marked: Array.isArray(rows) ? rows.length : 0 })
}

export async function markRead(env: Env, token: string, userId: string, rawId: string): Promise<Response> {
  if (!UUID_PATTERN.test(rawId)) return invalidField('id')

  const rows = (await rest(
    env,
    token,
    `notification_events?id=eq.${encodeURIComponent(rawId)}&user_id=eq.${encodeURIComponent(userId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify({ read_at: new Date().toISOString() }),
      headers: { Prefer: 'return=representation' },
    },
  )) as NotificationItem[]

  const item = firstRow<NotificationItem>(rows)
  if (!item) return json({ error: 'notification_not_found' }, 404)
  return json({ notification: item })
}

export async function clearNotifications(env: Env, token: string, userId: string): Promise<Response> {
  const rows = (await rest(env, token, `notification_events?user_id=eq.${encodeURIComponent(userId)}`, {
    method: 'DELETE',
    headers: { Prefer: 'return=representation' },
  })) as NotificationItem[]

  return json({ cleared: Array.isArray(rows) ? rows.length : 0 })
}
