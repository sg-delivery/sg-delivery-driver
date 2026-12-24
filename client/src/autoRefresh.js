// Available / Recommend refresh cadence (Jayson, 2026-12-24).
// Other signed-in tabs keep the gentler background cadence.
export const JOB_AUTO_REFRESH_MS = 3000
export const BACKGROUND_REFRESH_MS = 20000

export function isJobListView(view) {
  return view === 'pickup' || view === 'recommend'
}

export function refreshIntervalForView(view) {
  return isJobListView(view) ? JOB_AUTO_REFRESH_MS : BACKGROUND_REFRESH_MS
}

export function shouldAutoRefresh({
  signedIn,
  view,
  hidden = false,
  online = true,
  modalOpen = false,
} = {}) {
  if (!signedIn || hidden || !online || modalOpen) return false
  // The 3-second cadence is only for Available / Recommend. Other
  // views still get their existing slower background refresh.
  return Boolean(view)
}

export function shouldFastAutoRefresh(state = {}) {
  return isJobListView(state.view) && shouldAutoRefresh(state)
}

// Keep the previous array reference when a poll returns identical
// orders. React then skips the list/map re-render entirely, so the
// driver's scroll position, expanded card and search stay put and
// nothing flickers every 3 seconds.
export function mergeOrdersIfChanged(previous, next) {
  const prev = Array.isArray(previous) ? previous : []
  const incoming = Array.isArray(next) ? next : []
  if (prev.length !== incoming.length) return incoming
  // Reuse unchanged order objects too: a single changed job should
  // not force every other card to re-render.
  let changed = prev.some((order, index) => order?.id !== incoming[index]?.id)
  const previousById = new Map(prev.map((order) => [order?.id, order]))
  const merged = incoming.map((order) => {
    const old = previousById.get(order?.id)
    if (old && JSON.stringify(old) === JSON.stringify(order)) return old
    changed = true
    return order
  })
  return changed ? merged : prev
}
