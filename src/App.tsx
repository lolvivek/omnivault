import { lazy, Suspense, useEffect } from 'react'
import { useAuth } from './auth/AuthProvider'
import { AssistantOrb } from './components/AssistantOrb'
import { SetupNotice } from './pages/SetupNotice'
import { SignInPage } from './pages/SignInPage'
import { VaultPage } from './pages/VaultPage'
import { replaceRoute, ROUTES, useRoute } from './lib/route'

const StorageCallbackPage = lazy(() =>
  import('./pages/StorageCallbackPage').then((module) => ({ default: module.StorageCallbackPage })),
)

const HomePage = lazy(() => import('./pages/HomePage').then((module) => ({ default: module.HomePage })))
const MemoryPage = lazy(() => import('./pages/MemoryPage').then((module) => ({ default: module.MemoryPage })))
const ModelKeysPage = lazy(() =>
  import('./pages/ModelKeysPage').then((module) => ({ default: module.ModelKeysPage })),
)
const ProjectsPage = lazy(() =>
  import('./pages/ProjectsPage').then((module) => ({ default: module.ProjectsPage })),
)
const ConnectorsPage = lazy(() =>
  import('./pages/ConnectorsPage').then((module) => ({ default: module.ConnectorsPage })),
)
const SkillsPage = lazy(() => import('./pages/SkillsPage').then((module) => ({ default: module.SkillsPage })))
const TasksPage = lazy(() => import('./pages/TasksPage').then((module) => ({ default: module.TasksPage })))
const StoragePage = lazy(() =>
  import('./pages/StoragePage').then((module) => ({ default: module.StoragePage })),
)

/** Routes that need a session. `#/settings` is the chat with its dialog open. */
const SIGNED_IN_ROUTES: string[] = [
  ROUTES.home,
  ROUTES.vault,
  ROUTES.tasks,
  ROUTES.storage,
  ROUTES.settings,
  ROUTES.models,
  ROUTES.memory,
  ROUTES.projects,
  ROUTES.connectors,
  ROUTES.skills,
]

/**
 * Boot and lazy-load fallback. The orb is the product's identity, so it is the
 * thing on screen while a screen's code is fetched, not a blank page.
 */
function BootScreen({ label }: { label: string }) {
  return (
    <main className="boot" aria-busy="true" aria-live="polite">
      <AssistantOrb state="thinking" size={128} />
      <p className="muted small">{label}</p>
    </main>
  )
}

/** Which full screen is showing. The settings dialog does not change it, so
 *  opening and closing it never remounts the chat. */
function screenFor(route: string): string {
  if (route === ROUTES.home) return 'home'
  if (route === ROUTES.tasks) return 'tasks'
  if (route === ROUTES.storage) return 'storage'
  if (route === ROUTES.models) return 'models'
  if (route === ROUTES.memory) return 'memory'
  if (route === ROUTES.projects) return 'projects'
  if (route === ROUTES.connectors) return 'connectors'
  if (route === ROUTES.skills) return 'skills'
  return 'vault'
}

export function App() {
  const { configured, configProblem, loading, meLoading, me, session } = useAuth()
  const route = useRoute()

  // Client-side route guard. This is a usability layer only: the API and the
  // database still enforce authentication on every request. A redirect replaces
  // the current entry, so pressing Back never lands on a guarded screen.
  //
  // While the session is still being read, the answer is unknown, so nothing is
  // redirected: redirecting here would turn every deep link into `#/home`.
  useEffect(() => {
    if (!configured || loading) return
    const signedIn = Boolean(session)
    if (!signedIn && route !== ROUTES.signIn) replaceRoute(ROUTES.signIn)
    else if (signedIn && !SIGNED_IN_ROUTES.includes(route)) replaceRoute(ROUTES.home)
  }, [configured, loading, route, session])

  if (!configured) return <SetupNotice problem={configProblem} />
  if (loading) return <BootScreen label="Checking your session…" />
  if (!session) return <SignInPage />
  if (meLoading && !me) return <BootScreen label="Loading your OmniVault account…" />

  // A provider redirects back to a real path (`/storage-callback`), not a hash
  // route, because Google and Microsoft reject fragments in redirect_uri. The
  // screen finishes the exchange, then replaces the address with #/storage.
  if (window.location.pathname === '/storage-callback') {
    return (
      <Suspense fallback={<BootScreen label="Finishing the connection…" />}>
        <StorageCallbackPage />
      </Suspense>
    )
  }

  const screen = screenFor(route)

  return (
    <div className="route" key={screen}>
      {screen === 'home' ? (
        <Suspense fallback={<BootScreen label="Opening your overview…" />}>
          <HomePage />
        </Suspense>
      ) : null}
      {screen === 'tasks' ? (
        <Suspense fallback={<BootScreen label="Loading your tasks…" />}>
          <TasksPage />
        </Suspense>
      ) : null}
      {screen === 'storage' ? (
        <Suspense fallback={<BootScreen label="Opening your storage…" />}>
          <StoragePage />
        </Suspense>
      ) : null}
      {screen === 'models' ? (
        <Suspense fallback={<BootScreen label="Loading model settings…" />}>
          <ModelKeysPage />
        </Suspense>
      ) : null}
      {screen === 'memory' ? (
        <Suspense fallback={<BootScreen label="Loading memory…" />}>
          <MemoryPage />
        </Suspense>
      ) : null}
      {screen === 'projects' ? (
        <Suspense fallback={<BootScreen label="Loading projects…" />}>
          <ProjectsPage />
        </Suspense>
      ) : null}
      {screen === 'connectors' ? (
        <Suspense fallback={<BootScreen label="Loading connectors…" />}>
          <ConnectorsPage />
        </Suspense>
      ) : null}
      {screen === 'skills' ? (
        <Suspense fallback={<BootScreen label="Loading skills…" />}>
          <SkillsPage />
        </Suspense>
      ) : null}
      {screen === 'vault' ? <VaultPage /> : null}
    </div>
  )
}
