import { useEffect, useState } from 'react'

/**
 * Motion is an account-level look, not a security boundary: it only decides
 * whether decorative animation runs. `system` follows the operating system's
 * reduce-motion setting, which the stylesheet already honours.
 */
export type MotionPreference = 'system' | 'full' | 'reduced'

const STORAGE_KEY = 'omnivault:motion'
const MOTION_EVENT = 'omnivault:motion'

export const MOTION_LABELS: Record<MotionPreference, string> = {
  system: 'Follow system',
  full: 'Full animation',
  reduced: 'Reduced motion',
}

export function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

export function readMotionPreference(): MotionPreference {
  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    if (stored === 'full' || stored === 'reduced' || stored === 'system') return stored
  } catch {
    // Private mode or a blocked storage partition: fall back to the OS setting.
  }
  return 'system'
}

/** True when decorative animation and audio-reactive visuals may run. */
export function motionAllowed(preference: MotionPreference = readMotionPreference()): boolean {
  if (preference === 'reduced') return false
  if (preference === 'full') return true
  return !prefersReducedMotion()
}

/**
 * Mirrors the preference onto <html data-motion> so CSS can shorten transitions
 * even for components that never read this module.
 */
export function applyMotionPreference(preference: MotionPreference = readMotionPreference()): void {
  const root = document.documentElement
  if (preference === 'system') delete root.dataset.motion
  else root.dataset.motion = preference
}

export function saveMotionPreference(preference: MotionPreference): void {
  try {
    localStorage.setItem(STORAGE_KEY, preference)
  } catch {
    // The choice still applies for this tab through the event below.
  }
  applyMotionPreference(preference)
  window.dispatchEvent(new Event(MOTION_EVENT))
}

/** Reads the preference and re-renders when it, or the OS setting, changes. */
export function useMotionPreference(): [MotionPreference, (next: MotionPreference) => void] {
  const [preference, setPreference] = useState<MotionPreference>(readMotionPreference)

  useEffect(() => {
    const update = () => setPreference(readMotionPreference())
    const query = window.matchMedia('(prefers-reduced-motion: reduce)')
    window.addEventListener(MOTION_EVENT, update)
    window.addEventListener('storage', update)
    query.addEventListener('change', update)
    return () => {
      window.removeEventListener(MOTION_EVENT, update)
      window.removeEventListener('storage', update)
      query.removeEventListener('change', update)
    }
  }, [])

  return [preference, saveMotionPreference]
}

/** One shared subscription for canvas components that must stop their loop. */
export function onMotionChange(listener: () => void): () => void {
  const query = window.matchMedia('(prefers-reduced-motion: reduce)')
  window.addEventListener(MOTION_EVENT, listener)
  window.addEventListener('storage', listener)
  query.addEventListener('change', listener)
  return () => {
    window.removeEventListener(MOTION_EVENT, listener)
    window.removeEventListener('storage', listener)
    query.removeEventListener('change', listener)
  }
}
