import { AssistantOrb } from '../components/AssistantOrb'

/**
 * Shown when the build has no Supabase project to talk to. The orb is in its
 * error state because that is the truth of the moment: no account, no model,
 * nothing reachable.
 */
export function SetupNotice({ problem = null }: { problem?: string | null }) {
  return (
    <main className="auth">
      <section className="auth-brand">
        <AssistantOrb state="error" />
        <p className="eyebrow">OmniVault</p>
        <h1>Almost there.</h1>
        <p className="auth-tagline">
          The app is running, but it has no Supabase project to authenticate against yet.
        </p>
      </section>

      <section className="auth-panel card" aria-labelledby="setup-heading">
        <p className="eyebrow">Configuration</p>
        <h2 id="setup-heading">Supabase is not configured</h2>

        {problem ? (
          <p className="error small" role="alert">
            {problem}
          </p>
        ) : null}

        <p className="muted small">
          Create a <code>.env</code> file in the project root and set:
        </p>
        <ul className="auth-points">
          <li>
            <code>VITE_SUPABASE_URL</code>
          </li>
          <li>
            <code>VITE_SUPABASE_ANON_KEY</code>
          </li>
        </ul>
        <p className="muted smaller">
          Both are public client values. Never put the service-role key or the Google client secret in this
          file or anywhere in the browser bundle.
        </p>

        <p className="eyebrow">Before the sign-in button works</p>
        <ol>
          <li>Create a Supabase project and run the migrations.</li>
          <li>Create a Google OAuth web client.</li>
          <li>
            Add the Supabase callback URL{' '}
            <code>https://&lt;project-ref&gt;.supabase.co/auth/v1/callback</code> to the Google client.
          </li>
          <li>Enable the Google provider in Supabase Authentication → Providers.</li>
          <li>
            Add this origin to Supabase Authentication → URL Configuration (for local development,{' '}
            <code>http://127.0.0.1:5173</code>).
          </li>
        </ol>
        <p className="muted smaller">Full instructions, including exact console paths, are in README.md.</p>
      </section>
    </main>
  )
}
