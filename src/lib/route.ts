import { useEffect, useState } from 'react'

/**
 * The app has one route per screen, and settings are a layer above the chat:
 *
 *   #/home                    overview dashboard
 *   #/app                     chat workspace
 *   #/tasks                   agent tasks and their execution logs
 *   #/settings                chat, with the settings dialog open
 *   #/settings/models         model keys page
 *   #/settings/memory         memory page
 *
 * Every move is a real history entry, so the browser's Back button — and the
 * ← Back button on a settings page — returns one layer at a time instead of
 * jumping straight to the chat.
 */

export const ROUTES = {
  signIn: '#/signin',
  home: '#/home',
  vault: '#/app',
  tasks: '#/tasks',
  storage: '#/storage',
  settings: '#/settings',
  models: '#/settings/models',
  memory: '#/settings/memory',
  projects: '#/settings/projects',
  connectors: '#/settings/connectors',
  skills: '#/settings/skills',
} as const

const ROUTE_EVENT = 'omnivault:route'

export function currentRoute(): string {
  return window.location.hash || ROUTES.home
}

function announce(): void {
  window.dispatchEvent(new Event(ROUTE_EVENT))
}

/** Goes forward: adds an entry, so Back comes back here. */
export function navigate(hash: string): void {
  if (window.location.hash === hash) return
  window.history.pushState({ omnivault: true }, '', hash)
  announce()
}

/** Corrects the current entry (a redirect), leaving no trail behind it. */
export function replaceRoute(hash: string): void {
  if (window.location.hash === hash) return
  window.history.replaceState({ omnivault: true }, '', hash)
  announce()
}

/**
 * Replaces the entry and always announces it — used after an OAuth callback,
 * where the address bar and the router can otherwise disagree.
 */
export function resetRoute(hash: string): void {
  // The leading slash matters: an OAuth callback lands on a real path
  // (`/storage-callback`), and only the address `/` plus the hash leaves it.
  window.history.replaceState({ omnivault: true }, '', `/${hash}`)
  announce()
}

/**
 * One step back. A page opened directly (a bookmark, a reload on a deep link)
 * has no in-app entry behind it, so it falls back to `fallback` instead of
 * leaving the app.
 */
export function goBack(fallback: string = ROUTES.vault): void {
  const state = window.history.state as { omnivault?: boolean } | null
  if (state?.omnivault) window.history.back()
  else replaceRoute(fallback)
}

/** Subscribes a component to the current route. */
export function useRoute(): string {
  const [route, setRoute] = useState(currentRoute)

  useEffect(() => {
    const update = () => setRoute(currentRoute())
    window.addEventListener('popstate', update)
    window.addEventListener('hashchange', update)
    window.addEventListener(ROUTE_EVENT, update)
    return () => {
      window.removeEventListener('popstate', update)
      window.removeEventListener('hashchange', update)
      window.removeEventListener(ROUTE_EVENT, update)
    }
  }, [])

  return route
}
