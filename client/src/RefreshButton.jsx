import { useEffect, useRef, useState } from 'react'

// Floating Refresh pill, shown on every screen (rendered in main.jsx).
// Tap = reload the page (login persists in localStorage; also picks up
// new app versions). With autoRefresh, the page also reloads itself
// every 60s so lists stay current — but a cycle is skipped (retried
// next minute) while the user is typing, has interacted in the last
// 15s, or the tab is hidden. Driver app: manual only, no auto-reload
// (would interrupt On Duty GPS, job stages and photo capture).
export default function RefreshButton({ autoRefresh = false }) {
  const [spinning, setSpinning] = useState(false)
  const loadTimeRef = useRef(Date.now())
  const lastInteractRef = useRef(0)

  useEffect(() => {
    if (!autoRefresh) return undefined
    const mark = () => { lastInteractRef.current = Date.now() }
    const events = ['pointerdown', 'keydown', 'touchstart', 'scroll']
    events.forEach((e) => window.addEventListener(e, mark, { passive: true, capture: true }))

    const isTyping = () => {
      const el = document.activeElement
      if (!el) return false
      const tag = el.tagName
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable
    }
    const reload = () => window.location.reload()

    const timer = setInterval(() => {
      if (document.hidden) return
      if (isTyping()) return
      if (Date.now() - lastInteractRef.current < 15000) return
      reload()
    }, 60000)

    const onVisible = () => {
      if (document.hidden) return
      if (Date.now() - loadTimeRef.current > 60000 && !isTyping()) reload()
    }
    document.addEventListener('visibilitychange', onVisible)

    return () => {
      clearInterval(timer)
      events.forEach((e) => window.removeEventListener(e, mark, { capture: true }))
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [autoRefresh])

  const onTap = () => {
    if (spinning) return
    setSpinning(true)
    setTimeout(() => window.location.reload(), 350)
  }

  return (
    <>
      <style>{'@keyframes sg-refresh-spin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}'}</style>
      <button
        type="button"
        aria-label="Refresh"
        disabled={spinning}
        onClick={onTap}
        style={{
          position: 'fixed',
          right: 16,
          bottom: 84,
          zIndex: 30,
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          background: '#f97316',
          color: '#fff',
          border: 'none',
          borderRadius: 999,
          padding: '10px 16px',
          fontSize: 14,
          fontWeight: 700,
          boxShadow: '0 4px 14px rgba(0,0,0,0.25)',
          cursor: 'pointer',
          opacity: spinning ? 0.7 : 1,
        }}
      >
        <span
          aria-hidden="true"
          style={{
            display: 'inline-block',
            fontSize: 16,
            lineHeight: 1,
            animation: spinning ? 'sg-refresh-spin 0.7s linear infinite' : 'none',
          }}
        >
          ↻
        </span>
        Refresh
      </button>
    </>
  )
}
