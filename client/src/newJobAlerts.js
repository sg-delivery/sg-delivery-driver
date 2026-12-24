// New-job alert detection (Jayson, 2026-12-24: "Always got new job
// come in, notified must have").
//
// Rules:
// - Only jobs the driver can actually take alert: the caller passes
//   the already-filtered available list (ON job types + Order
//   Preferences + Heading Home, via filterAvailableJobs), so a job
//   outside the driver's types/preferences never beeps.
// - Jobs already waiting when the driver goes On Duty are the
//   baseline and never alert.
// - Each job alerts once only, however many 3-second polls see it.
// - A job that was already searching before a preference/type change
//   revealed it does not alert either: every searching id seen while
//   On Duty is remembered, filtered or not.

export function createAlertTracker() {
  return { baselineReady: false, seen: new Set(), alerted: new Set() }
}

export function resetAlertTracker(tracker) {
  tracker.baselineReady = false
  tracker.seen = new Set()
  tracker.alerted = new Set()
  return tracker
}

// Feed one poll result. `available` = filtered jobs for this driver,
// `allSearchingIds` = every searching job id in the raw list.
// Returns the fresh jobs to alert for (possibly empty).
export function detectNewJobs(tracker, available, allSearchingIds) {
  const jobs = Array.isArray(available) ? available : []
  const searchingIds = Array.isArray(allSearchingIds) ? allSearchingIds : []

  if (!tracker.baselineReady) {
    // First poll after going On Duty: everything already waiting is
    // baseline, no alert.
    tracker.baselineReady = true
    searchingIds.forEach((id) => tracker.seen.add(id))
    jobs.forEach((o) => tracker.seen.add(o.id))
    return []
  }

  const fresh = jobs.filter(
    (o) => o && o.id != null && !tracker.seen.has(o.id) && !tracker.alerted.has(o.id),
  )
  fresh.forEach((o) => tracker.alerted.add(o.id))
  searchingIds.forEach((id) => tracker.seen.add(id))
  jobs.forEach((o) => tracker.seen.add(o.id))
  return fresh
}

// Browser Notification permission state for the Enable button/status.
export function notificationStatus() {
  try {
    if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported'
    return window.Notification.permission // 'default' | 'granted' | 'denied'
  } catch {
    return 'unsupported'
  }
}

export function notificationStatusLabel(status) {
  if (status === 'granted') return 'On'
  if (status === 'denied') return 'Blocked'
  if (status === 'unsupported') return 'Not supported'
  return 'Off'
}
