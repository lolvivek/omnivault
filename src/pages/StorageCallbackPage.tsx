import { useEffect, useRef, useState } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { AssistantOrb } from '../components/AssistantOrb'
import { completeStorageConnection } from '../lib/storage-engine'
import { ROUTES, resetRoute } from '../lib/route'

/**
 * The address each provider redirects back to (`/storage-callback`).
 *
 * The code is handed to the API together with the signed-in session, so the
 * exchange happens server-side and the refresh token never enters the browser.
 * The provider is carried inside the signed `state`, not assumed from a query
 * parameter.
 */
export function StorageCallbackPage() {
  const { session } = useAuth()
  const token = session?.access_token
  const [error, setError] = useState<string | null>(null)
  const started = useRef(false)

  useEffect(() => {
    if (!token || started.current) return
    started.current = true

    const params = new URLSearchParams(window.location.search)
    const providerError = params.get('error_description') ?? params.get('error')
    const code = params.get('code')
    const state = params.get('state')

    if (providerError) {
      setError(providerError)
      return
    }
    if (!code || !state) {
      setError('The provider did not return a sign-in code.')
      return
    }

    void completeStorageConnection(token, { code, state })
      .then(() => {
        resetRoute(ROUTES.storage)
      })
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : 'The account could not be connected.')
      })
  }, [token])

  return (
    <main className="boot" aria-busy={error === null} aria-live="polite">
      <AssistantOrb state={error ? 'error' : 'thinking'} size={128} />
      {error ? (
        <>
          <p className="error small" role="alert">
            {error}
          </p>
          <button type="button" className="primary" onClick={() => resetRoute(ROUTES.storage)}>
            Back to Storage
          </button>
        </>
      ) : (
        <p className="muted small">Finishing the connection…</p>
      )}
    </main>
  )
}
