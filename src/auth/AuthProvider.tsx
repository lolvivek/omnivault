import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { Session } from '@supabase/supabase-js'
import type { MeResponse, ProfilePatch, SettingsPatch } from '../../shared/api-types'
import { ApiError, fetchMe, patchMe, patchSettings } from '../lib/api'
import { applyTheme } from '../lib/theme'
import { supabase, supabaseConfigProblem, supabaseConfigured } from '../lib/supabase'

interface AuthContextValue {
  configured: boolean
  configProblem: string | null
  loading: boolean
  meLoading: boolean
  busy: boolean
  session: Session | null
  me: MeResponse | null
  error: string | null
  signIn: () => Promise<void>
  signOut: () => Promise<void>
  reload: () => Promise<void>
  saveProfile: (patch: ProfilePatch) => Promise<void>
  saveSettings: (patch: SettingsPatch) => Promise<void>
  dismissError: () => void
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext)
  if (!value) throw new Error('useAuth must be used inside <AuthProvider>')
  return value
}

function messageOf(cause: unknown, fallback: string): string {
  if (cause instanceof ApiError) {
    if (cause.status === 401) return 'Your session is no longer valid. Please sign in again.'
    return cause.message
  }
  return cause instanceof Error ? cause.message : fallback
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [me, setMe] = useState<MeResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [meLoading, setMeLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Surface a denied or failed OAuth callback instead of silently landing back
  // on the sign-in screen.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const oauthError = params.get('error')
    const description = params.get('error_description')
    if (!oauthError) return

    setError(description ? `${oauthError}: ${description}` : oauthError)
    for (const key of ['error', 'error_code', 'error_description']) params.delete(key)
    const query = params.toString()
    window.history.replaceState(
      {},
      '',
      `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`,
    )
  }, [])

  useEffect(() => {
    const client = supabase
    if (!client) {
      setLoading(false)
      return
    }

    let active = true

    void client.auth
      .getSession()
      .then(({ data, error: sessionError }) => {
        if (!active) return
        if (sessionError) setError(sessionError.message)
        setSession(data.session)
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    const { data: listener } = client.auth.onAuthStateChange((_event, next) => {
      setSession(next)
      if (!next) setMe(null)
    })

    return () => {
      active = false
      listener.subscription.unsubscribe()
    }
  }, [])

  const accessToken = session?.access_token

  // The saved theme is applied before the page settles: `system` leaves the
  // media query in styles.css in charge, light/dark pin the palette.
  useEffect(() => {
    applyTheme(me?.settings?.theme ?? 'system')
  }, [me?.settings?.theme])

  useEffect(() => {
    if (!accessToken) {
      setMe(null)
      setMeLoading(false)
      return
    }

    let cancelled = false
    setMeLoading(true)

    void (async () => {
      try {
        const next = await fetchMe(accessToken)
        if (cancelled) return
        setMe(next)
        setError(null)
      } catch (cause) {
        if (cancelled) return

        // An expired or revoked token is refreshed once, then the user is sent
        // back to the sign-in screen rather than left on a broken page.
        if (cause instanceof ApiError && cause.status === 401 && supabase) {
          const { data, error: refreshError } = await supabase.auth.refreshSession()
          const fresh = data.session?.access_token
          if (!refreshError && fresh) {
            try {
              const retried = await fetchMe(fresh)
              if (!cancelled) {
                setMe(retried)
                setError(null)
              }
              return
            } catch {
              // fall through to sign-out
            }
          }
          await supabase.auth.signOut()
          if (!cancelled) setError('Your session expired or was revoked. Please sign in again.')
          return
        }

        setError(messageOf(cause, 'Could not load your OmniVault account.'))
      } finally {
        if (!cancelled) setMeLoading(false)
      }
    })()

    return () => {
      cancelled = true
    }
  }, [accessToken])

  const signIn = useCallback(async () => {
    const client = supabase
    if (!client) return
    setBusy(true)
    setError(null)
    try {
      // Only the basic sign-in scopes are requested. Google Drive access is a
      // separate authorization handled by the Storage Hub in a later phase.
      const { error: oauthError } = await client.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: window.location.origin,
          queryParams: { prompt: 'select_account' },
        },
      })
      if (oauthError) setError(oauthError.message)
    } finally {
      setBusy(false)
    }
  }, [])

  const signOut = useCallback(async () => {
    const client = supabase
    if (!client) return
    setBusy(true)
    try {
      const { error: signOutError } = await client.auth.signOut()
      if (signOutError) setError(signOutError.message)
      setMe(null)
    } finally {
      setBusy(false)
    }
  }, [])

  const withToken = useCallback(async <T,>(fn: (token: string) => Promise<T>): Promise<T> => {
    const client = supabase
    if (!client) throw new Error('Supabase is not configured.')
    const { data } = await client.auth.getSession()
    const token = data.session?.access_token
    if (!token) throw new Error('You are not signed in.')

    try {
      return await fn(token)
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 401) {
        const { data: refreshed } = await client.auth.refreshSession()
        const fresh = refreshed.session?.access_token
        if (fresh) return await fn(fresh)
      }
      throw cause
    }
  }, [])

  const reload = useCallback(async () => {
    try {
      const next = await withToken((token) => fetchMe(token))
      setMe(next)
      setError(null)
    } catch (cause) {
      setError(messageOf(cause, 'Could not reload your account.'))
    }
  }, [withToken])

  const saveProfile = useCallback(
    async (patch: ProfilePatch) => {
      setBusy(true)
      try {
        const { profile } = await withToken((token) => patchMe(token, patch))
        setMe((current) => (current ? { ...current, profile } : current))
      } catch (cause) {
        setError(messageOf(cause, 'Could not save your profile.'))
        throw cause
      } finally {
        setBusy(false)
      }
    },
    [withToken],
  )

  const saveSettings = useCallback(
    async (patch: SettingsPatch) => {
      setBusy(true)
      try {
        const { settings } = await withToken((token) => patchSettings(token, patch))
        setMe((current) => (current ? { ...current, settings } : current))
      } catch (cause) {
        setError(messageOf(cause, 'Could not save your settings.'))
        throw cause
      } finally {
        setBusy(false)
      }
    },
    [withToken],
  )

  const dismissError = useCallback(() => setError(null), [])

  const value = useMemo<AuthContextValue>(
    () => ({
      configured: supabaseConfigured,
      configProblem: supabaseConfigProblem,
      loading,
      meLoading,
      busy,
      session,
      me,
      error,
      signIn,
      signOut,
      reload,
      saveProfile,
      saveSettings,
      dismissError,
    }),
    [
      loading,
      meLoading,
      busy,
      session,
      me,
      error,
      signIn,
      signOut,
      reload,
      saveProfile,
      saveSettings,
      dismissError,
    ],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
