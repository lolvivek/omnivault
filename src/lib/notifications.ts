import type { NotificationItem, NotificationsResponse } from '../../shared/agent-types'
import { apiRequest } from './api'

export function listNotifications(token: string): Promise<NotificationsResponse> {
  return apiRequest<NotificationsResponse>('/api/notifications', token)
}

export function markNotificationRead(token: string, id: string): Promise<{ notification: NotificationItem }> {
  return apiRequest<{ notification: NotificationItem }>(`/api/notifications/${id}/read`, token, {
    method: 'POST',
  })
}

export function markAllNotificationsRead(token: string): Promise<{ marked: number }> {
  return apiRequest<{ marked: number }>('/api/notifications/read-all', token, { method: 'POST' })
}

export function clearNotifications(token: string): Promise<{ cleared: number }> {
  return apiRequest<{ cleared: number }>('/api/notifications', token, { method: 'DELETE' })
}
