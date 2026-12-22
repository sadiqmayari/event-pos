import { useEffect } from 'react'
import { useAuth } from '../auth/AuthProvider'

/** The opening animation lives in index.html (so it shows before JS loads). It plays for 2 s. */
const MIN_MS = 2000

/** Fades out the #splash overlay once the app is ready and the 2-second animation has played. */
export function SplashGate() {
  const { loading } = useAuth()

  useEffect(() => {
    if (loading) return
    const el = document.getElementById('splash')
    if (!el) return
    const wait = Math.max(0, MIN_MS - performance.now())
    let removeTimer: number | undefined
    const fadeTimer = window.setTimeout(() => {
      el.classList.add('out')
      removeTimer = window.setTimeout(() => el.remove(), 320)
    }, wait)
    return () => { window.clearTimeout(fadeTimer); window.clearTimeout(removeTimer) }
  }, [loading])

  return null
}
