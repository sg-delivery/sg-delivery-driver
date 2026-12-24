import { distanceKm } from './utils.js'

// Available-job filtering. Applied in this order:
// ON job types → Order Preferences (service type, pickup time, total
// distance, location) → Heading home (drop-off within 5 km, nearest
// first). There is no pickup-distance cutoff: drivers see matching
// jobs across Singapore. When GPS is available and Heading Home is
// not active, jobs are sorted by nearest pickup first. A filter that
// cannot be evaluated (for example, no coordinates on the order)
// does not hide the job.

export function filterAvailableJobs(orders, opts) {
  const {
    enabledJobTypes = [],
    preferences = null,
    headingHome = null,
    gps = null,
  } = opts || {}

  const prefs = preferences || {}
  let list = (orders || []).filter((o) => o.status === 'searching')

  // ON job types only.
  if (Array.isArray(enabledJobTypes)) {
    list = list.filter((o) => enabledJobTypes.includes(o.vehicle))
  }

  // Order Preferences — service type.
  if (Array.isArray(prefs.serviceTypes) && prefs.serviceTypes.length > 0) {
    list = list.filter((o) => prefs.serviceTypes.includes(o.vehicle))
  }

  // Order Preferences — pickup time.
  if (prefs.pickupTime && prefs.pickupTime !== 'any') {
    const now = new Date()
    const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59)
    const in30 = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000)
    list = list.filter((o) => {
      const sched = o.scheduledAt ? new Date(o.scheduledAt) : null
      if (prefs.pickupTime === 'now') return !sched || sched <= now
      if (prefs.pickupTime === 'later_today') return sched && sched > now && sched <= todayEnd
      if (prefs.pickupTime === 'next_30_days') return sched && sched > now && sched <= in30
      return true
    })
  }

  // Order Preferences — total distance.
  if (prefs.totalDistance && prefs.totalDistance !== 'any') {
    const max = Number(prefs.totalDistance)
    list = list.filter((o) => o.distanceKm === null || o.distanceKm === undefined || o.distanceKm <= max)
  }

  // Order Preferences — location: Immediate (unscheduled) vs Scheduled.
  if (prefs.locationMode === 'immediate') {
    list = list.filter((o) => !o.scheduledAt)
  } else if (prefs.locationMode === 'scheduled') {
    list = list.filter((o) => Boolean(o.scheduledAt))
  }

  // Heading home: drop-off within 5 km of the destination, nearest first.
  if (headingHome?.lat != null && headingHome?.lng != null) {
    list = list
      .map((o) => ({
        o,
        d: distanceKm(headingHome.lat, headingHome.lng, o.dropoffLat, o.dropoffLng),
      }))
      .filter(({ d }) => d === null || d <= 5)
      .sort((a, b) => (a.d ?? 9999) - (b.d ?? 9999))
      .map(({ o }) => o)
  } else if (gps?.lat != null && gps?.lng != null) {
    // All Singapore jobs stay visible; GPS only controls ordering.
    // Jobs without pickup coordinates go last rather than disappearing.
    list = [...list].sort(
      (a, b) =>
        (distanceKm(gps.lat, gps.lng, a.pickupLat, a.pickupLng) ?? 9999) -
        (distanceKm(gps.lat, gps.lng, b.pickupLat, b.pickupLng) ?? 9999),
    )
  }

  return list
}
