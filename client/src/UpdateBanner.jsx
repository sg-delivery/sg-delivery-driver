import { useEffect, useRef, useState } from 'react'

// "New version available" banner.
//
// The phone's copy of the app can go stale: the page stays loaded in
// memory, so a new deploy does not reach it until the app is closed
// and reopened. This banner checks the live index.html (never cached)
// when the app opens and every 5 minutes, and compares the script hash
// the server is serving with the one this page loaded with. When they
// differ, it offers a Reload tap. It never reloads on its own, so it
// cannot interrupt a job. Dismiss hides it until the app is opened
// again.
function loadedHash() {
  const el = document.querySelector('script[src*="/assets/index-"]')
  const m = el ? el.src.match(/index-([A-Za-z0-9_-]+)\.js/) : null
  return m ? m[1] : null
}

export default function UpdateBanner() {
  const [show, setShow] = useState(false)
  const dismissedRef = useRef(false)

  useEffect(() => {
    let alive = true
    const check = async () => {
      try {
        const mine = loadedHash()
        if (!mine) return
        const res = await fetch('/index.html', { cache: 'no-store' })
        if (!res.ok) return
        const html = await res.text()
        const m = html.match(/\/assets\/index-([A-Za-z0-9_-]+)\.js/)
        if (alive && m && m[1] !== mine && !dismissedRef.current) setShow(true)
      } catch {
        // Offline or unreachable — try again at the next check.
      }
    }
    check()
    const t = setInterval(check, 5 * 60 * 1000)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [])

  if (!show) return null
  return (
    <div className="fixed top-0 inset-x-0 z-50 flex items-center gap-3 bg-brand-600 px-4 py-2.5 text-sm text-white shadow-lg">
      <span className="flex-1 font-medium">A new version is available.</span>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="rounded-lg bg-white px-3 py-1.5 font-semibold text-orange-700"
      >
        Reload
      </button>
      <button
        type="button"
        aria-label="Dismiss"
        onClick={() => {
          dismissedRef.current = true
          setShow(false)
        }}
        className="rounded-lg px-2 py-1.5 text-lg leading-none text-white/80"
      >
        ×
      </button>
    </div>
  )
}
