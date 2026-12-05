import type { Theme } from '../../shared/api-types'

/**
 * `system` removes the override so the media query in styles.css decides;
 * `light` and `dark` pin the palette even when the OS prefers the other one.
 */
export function applyTheme(theme: Theme): void {
  const root = document.documentElement
  if (theme === 'system') delete root.dataset.theme
  else root.dataset.theme = theme
}
