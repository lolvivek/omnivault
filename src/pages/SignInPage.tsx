import { useAuth } from '../auth/AuthProvider'
import { AssistantOrb } from '../components/AssistantOrb'

/**
 * The first screen of the product, so it carries the identity: the assistant
 * orb on one side, one unambiguous sign-in action on the other. Nothing on this
 * page talks to anything except Supabase's Google provider.
 */
export function SignInPage() {
  const { signIn, busy, error, dismissError } = useAuth()

  return (
    <main className="auth">
      <section className="auth-brand">
        <AssistantOrb state="idle" />
        <p className="eyebrow">OmniVault</p>
        <h1>One quiet place for your AI work.</h1>
        <p className="auth-tagline">
          Your assistant, the models you connect, the files it may read and the compute you already own —
          together, on every screen you use.
        </p>
        <ul className="auth-points">
          <li>Replies from the model key you add</li>
          <li>Memory files read into every answer</li>
          <li>Projects, skills and Kaggle GPU quota</li>
        </ul>
      </section>

      <section className="auth-panel card" aria-labelledby="signin-heading">
        <p className="eyebrow">Welcome</p>
        <h2 id="signin-heading">Sign in</h2>
        <p className="muted small">
          OmniVault uses your Google account only to identify you. No Drive or Gmail access is requested here.
        </p>

        {error ? (
          <p className="error small" role="alert">
            {error}{' '}
            <button type="button" className="link" onClick={dismissError}>
              Dismiss
            </button>
          </p>
        ) : null}

        <button type="button" className="primary auth-submit" onClick={() => void signIn()} disabled={busy}>
          {busy ? 'Redirecting to Google…' : 'Continue with Google'}
        </button>

        <p className="muted smaller">
          You are redirected to Google and straight back. A profile is created once, on your first sign-in.
        </p>
        <p className="muted smaller">
          Every API route is verified with your Supabase access token, independently of this screen.
        </p>
      </section>
    </main>
  )
}
