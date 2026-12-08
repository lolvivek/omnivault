import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { AuthProvider } from './auth/AuthProvider'
import { applyMotionPreference } from './lib/motion'
import './styles.css'
import './brutalist.css'

// The motion preference is a device-level look, so it is mirrored onto <html>
// before the first paint: the stylesheet can then shorten every transition.
applyMotionPreference()

const root = document.getElementById('root')
if (!root) throw new Error('#root element is missing from index.html')

createRoot(root).render(
  <StrictMode>
    <AuthProvider>
      <App />
    </AuthProvider>
  </StrictMode>,
)
