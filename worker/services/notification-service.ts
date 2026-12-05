/**
 * Writes one in-app notification.
 *
 * Best effort on purpose: a notification failing must never fail the task that
 * produced it, and the title/body are written by code here — never by model
 * output — so a notification can not be used to inject anything into the UI.
 */

import type { NotificationKind } from '../../shared/agent-types'
import { rest, type SupabaseEnv } from './supabase-rest'

export interface NotificationInput {
  kind: NotificationKind
  title: string
  body?: string | null
  taskId?: string | null
  link?: string | null
}

export async function notify(
  env: SupabaseEnv,
  token: string,
  userId: string,
  input: NotificationInput,
): Promise<void> {
  try {
    await rest(env, token, 'notification_events', {
      method: 'POST',
      body: JSON.stringify({
        user_id: userId,
        kind: input.kind,
        title: input.title.slice(0, 160),
        body: input.body ? input.body.slice(0, 2000) : null,
        task_id: input.taskId ?? null,
        link: input.link ?? null,
      }),
      headers: { Prefer: 'return=minimal' },
    })
  } catch {
    // A missing notification is not worth failing a finished task over.
  }
}
