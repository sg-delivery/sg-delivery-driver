import { useMemo, useState } from 'react'
import { distanceKm, fmtCents, googleMapsDirUrl, shortArea, vehicleLabel } from './utils'
import PromotionCard from './PromotionCard'

// ---------------------------------------------------------------------------
// Available-job filtering. Applied in this order:
// ON job types → Order Preferences (service type, pickup time, total
// distance, location) → Platform pickup rule: pickup 3–5 km away →
// Heading home (drop-off within 5 km, nearest first). A filter that
// cannot be evaluated (no GPS fix, no coordinates on the order) does
// not hide the job — it is shown and the reason is noted.
// ---------------------------------------------------------------------------

export function filterAvailableJobs(orders, opts) {
  const {
    enabledJobTypes = [],
    preferences = null,
    distancePick = 'any',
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

  // Platform rule (2026-12-07, Jayson): drivers only see jobs whose
  // pickup is 3–5 km away. This replaces the driver's own distance
  // to pick-up preference and the Distance sidebar pick — a driver
  // cannot widen or narrow it. A job whose distance cannot be
  // measured (no GPS fix, no pickup coordinates) is still shown.
  if (gps?.lat != null) {
    list = list.filter((o) => {
      const raw = distanceKm(gps.lat, gps.lng, o.pickupLat, o.pickupLng)
      // Round to 0.1 km first: a pickup at exactly 5.0 km can measure
      // 5.0000000001 in floating point and would wrongly be hidden.
      const d = raw === null ? null : Math.round(raw * 10) / 10
      return d === null || (d >= 3 && d <= 5)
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
  } else if (gps?.lat != null && prefs.locationFrom === 'current') {
    // Sort nearest pickup first when filtering from the current location.
    list = [...list].sort(
      (a, b) =>
        (distanceKm(gps.lat, gps.lng, a.pickupLat, a.pickupLng) ?? 9999) -
        (distanceKm(gps.lat, gps.lng, b.pickupLat, b.pickupLng) ?? 9999),
    )
  }

  return list
}

// ---------------------------------------------------------------------------
// One available job, Lalamove on-duty style.
// ---------------------------------------------------------------------------

function JobCard({ order, disabled, disabledReason, onAccept, highlighted, gps }) {
  const [expanded, setExpanded] = useState(false)
  const pickupDist =
    gps?.lat != null ? distanceKm(gps.lat, gps.lng, order.pickupLat, order.pickupLng) : null
  const isPriority = order.speed === 'priority'
  const stopCount = order.stopCount || (order.stops ? order.stops.length : 0)

  return (
    <div
      id={`job-${order.id}`}
      className={`rounded-2xl bg-white border p-4 ${
        highlighted ? 'border-brand-600 ring-2 ring-brand-500' : 'border-gray-200'
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span
              className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
                isPriority
                  ? 'bg-red-100 text-red-700'
                  : order.speed === 'pooling'
                    ? 'bg-blue-100 text-blue-700'
                    : 'bg-gray-100 text-gray-700'
              }`}
            >
              {order.speed === 'priority' ? 'Priority' : order.speed === 'pooling' ? 'Pooling' : 'Regular'}
            </span>
            <span className="text-xs text-gray-500">{order.sgNumber}</span>
          </div>
          <div className="mt-2 text-sm font-semibold text-gray-900">
            {shortArea(order.pickupAddress) || 'Pickup'}
            <span className="text-gray-400 mx-1">→</span>
            {shortArea(order.dropoffAddress) || 'Drop-off'}
          </div>
          <div className="text-xs text-gray-500 mt-0.5">
            {stopCount > 0 ? `${stopCount} stop${stopCount > 1 ? 's' : ''} · ` : ''}
            {vehicleLabel(order.vehicle)}
            {pickupDist !== null && ` · ~${pickupDist.toFixed(1)} km away`}
            {order.distanceKm !== null && order.distanceKm !== undefined &&
              ` · ${Number(order.distanceKm).toFixed(1)} km total`}
          </div>
        </div>
        <div className="text-right shrink-0">
          <div className="text-lg font-bold text-gray-900 flex items-center justify-end gap-0.5">
            {isPriority && <span className="text-green-600 text-base">↑</span>}
            {fmtCents(order.fareCents)}
          </div>
          <div className="text-xs text-gray-500 mt-0.5">
            {order.paymentMethod === 'Card' ? '💳 Card' : order.paymentMethod === 'Wallet' ? '👛 Wallet' : '💵 Cash'}
          </div>
        </div>
      </div>

      <button
        type="button"
        onClick={() => setExpanded((e) => !e)}
        className="mt-2 text-sm font-semibold text-brand-600"
      >
        {expanded ? 'Hide job details' : 'Job details'}
      </button>

      {expanded && (
        <div className="mt-2 space-y-2 text-sm border-t border-gray-100 pt-2">
          <div>
            <div className="text-xs font-semibold text-gray-500">Pickup</div>
            <a
              href={googleMapsDirUrl(order.pickupAddress)}
              target="_blank"
              rel="noreferrer"
              className="text-brand-700 underline"
            >
              {order.pickupAddress}
            </a>
          </div>
          <div>
            <div className="text-xs font-semibold text-gray-500">Drop-off</div>
            <a
              href={googleMapsDirUrl(order.dropoffAddress)}
              target="_blank"
              rel="noreferrer"
              className="text-brand-700 underline"
            >
              {order.dropoffAddress}
            </a>
          </div>
          <div className="grid grid-cols-2 gap-2 text-xs text-gray-600">
            <div>Vehicle: <span className="font-semibold text-gray-900">{vehicleLabel(order.vehicle)}</span></div>
            <div>Payment: <span className="font-semibold text-gray-900">{order.paymentMethod || '—'}</span></div>
            <div>Sender: <span className="font-semibold text-gray-900">{order.senderName || '—'}</span></div>
            <div>Recipient: <span className="font-semibold text-gray-900">{order.recipientName || '—'}</span></div>
            {order.distanceKm !== null && order.distanceKm !== undefined && (
              <div>Distance: <span className="font-semibold text-gray-900">{Number(order.distanceKm).toFixed(1)} km</span></div>
            )}
            {pickupDist !== null && (
              <div>To pickup: <span className="font-semibold text-gray-900">~{pickupDist.toFixed(1)} km</span></div>
            )}
          </div>
        </div>
      )}

      <button
        type="button"
        onClick={() => onAccept(order)}
        disabled={disabled}
        className="mt-3 w-full rounded-lg bg-brand-600 py-2.5 text-sm font-semibold text-white hover:bg-brand-700 disabled:bg-gray-300 disabled:text-gray-500"
      >
        {disabled ? disabledReason || 'Accept' : 'Accept job'}
      </button>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Pickup tab: only Available (untaken, status searching) jobs, one list.
// ---------------------------------------------------------------------------

export default function Pickup({
  orders,
  enabledJobTypes,
  preferences,
  distancePick,
  headingHome,
  gps,
  gpsState,
  onDuty,
  isApproved = true,
  isSuspended = false,
  suspendedReason = '',
  hasActiveJob,
  highlightJobId,
  onAccept,
  onRefresh,
}) {
  const available = useMemo(
    () =>
      filterAvailableJobs(orders, {
        enabledJobTypes,
        preferences,
        distancePick,
        headingHome,
        gps,
      }),
    [orders, enabledJobTypes, preferences, distancePick, headingHome, gps],
  )

  // Staff suspension: while the account is suspended there is no job
  // list and no way to go online — the header Go Online button is
  // disabled in App.jsx.
  if (isSuspended) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-4 pb-24 space-y-3">
        <div className="flex items-center justify-between">
          <h1 className="text-lg font-bold">Available jobs</h1>
          <button
            type="button"
            onClick={onRefresh}
            className="text-sm font-semibold text-brand-600"
          >
            Refresh
          </button>
        </div>
        <div className="rounded-2xl bg-white border border-gray-200 p-5 text-center">
          <div className="font-bold">Your account is suspended</div>
          <p className="text-sm text-gray-500 mt-1">
            Your account is suspended.
            {suspendedReason
              ? ` ${suspendedReason}`
              : ' Please contact our staff for help.'}
          </p>
        </div>
      </div>
    )
  }

  // Staff approval gate: while the account waits for approval there is
  // no job list and no way to go online — the header Go Online button
  // is disabled in App.jsx.
  if (!isApproved) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-4 pb-24 space-y-3">
        <div className="flex items-center justify-between">
          <h1 className="text-lg font-bold">Available jobs</h1>
          <button
            type="button"
            onClick={onRefresh}
            className="text-sm font-semibold text-brand-600"
          >
            Refresh
          </button>
        </div>
        <div className="rounded-2xl bg-white border border-gray-200 p-5 text-center">
          <div className="font-bold">Waiting for approval</div>
          <p className="text-sm text-gray-500 mt-1">
            Your account is waiting for approval from our staff. You&apos;ll be able to go on duty once approved.
          </p>
        </div>
      </div>
    )
  }

  return (
    <div className="max-w-2xl mx-auto px-4 py-4 pb-24 space-y-3">
      <PromotionCard />

      <div className="flex items-center justify-between">
        <h1 className="text-lg font-bold">Available jobs</h1>
        <button
          type="button"
          onClick={onRefresh}
          className="text-sm font-semibold text-brand-600"
        >
          Refresh
        </button>
      </div>

      {!onDuty && (
        <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-sm text-amber-800">
          You are offline. Go Online to see and accept jobs.
        </div>
      )}

      {hasActiveJob && (
        <div className="rounded-lg bg-orange-50 border border-orange-200 px-3 py-2 text-sm text-orange-800">
          You have a job in progress. Finish your current job first — you can accept another
          job once it is complete. See Record → Ongoing.
        </div>
      )}

      {gpsState && (
        <div className="rounded-lg bg-gray-50 border border-gray-200 px-3 py-2 text-xs text-gray-600">
          {gpsState}
        </div>
      )}

      {onDuty && available.length === 0 && (
        <div className="rounded-2xl bg-white border border-gray-200 p-5 text-center">
          <div className="font-bold">No jobs right now</div>
          <p className="text-sm text-gray-500 mt-1">
            New jobs for your ON vehicle types will appear here while you are On Duty.
            Check your My Job Types and filters if you expect to see more.
          </p>
        </div>
      )}

      {available.map((o) => (
        <JobCard
          key={o.id}
          order={o}
          gps={gps}
          disabled={!onDuty || hasActiveJob}
          disabledReason={
            !onDuty ? 'Go Online to accept' : hasActiveJob ? 'Finish your current job first' : 'Accept job'
          }
          onAccept={onAccept}
          highlighted={highlightJobId === o.id}
        />
      ))}
    </div>
  )
}
