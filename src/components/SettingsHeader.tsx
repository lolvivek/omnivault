import { goBack, ROUTES } from '../lib/route'
import { AccountMenu } from './AccountMenu'

/**
 * Shared top bar for the settings pages. Back is one history step, so it returns
 * to the settings dialog the page was opened from — not straight to the chat.
 */
export function SettingsHeader({ title }: { title: string }) {
  return (
    <header className="topbar appbar">
      <button type="button" className="link back" onClick={() => goBack(ROUTES.vault)}>
        <span aria-hidden="true">←</span> Back
      </button>
      <span className="brand">{title}</span>
      <AccountMenu />
    </header>
  )
}
