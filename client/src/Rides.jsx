import { useMemo, useState } from 'react'
import { distanceKm, fmtCents, formatDateTime, googleMapsDirUrl, shortArea } from './utils'

// ---------------------------------------------------------------------------
// GoRide rides tab. Available rides are searching rides whose pickup is
// 3–5 km away (same platform rule as delivery jobs) and whose tier fits
// this driver's vehicle — the server filters on its last saved GPS fix
// and this filter re-runs on the live fix, nearest pickup first. A ride
// whose distance cannot be measured (no GPS fix, no pickup coordinates)
// is still shown. Below the list: the driver's active ride, then past
// rides. Only Car and MPV drivers see rides; 6-seater tiers need an MPV.
// ---------------------------------------------------------------------------

export const RIDE_STATUS_LABELS = {
  searching: 'Finding driver',
  accepted: 'Accepted — go to pickup',
  arrived: 'Arrived at pickup',
  started: 'Trip in progress',
  completed: 'Completed',
  cancelled: 'Cancelled',
}

export function rideStatusLabel(status) {
  return RIDE_STATUS_LABELS[status] || status || '—'
}

export function filterAvailableRides(rides, { gps }) {
  let list = (rides || []).filter((r) => r.status === 'searching')
  if (gps?.lat != null) {
    list = list.filter((r) => {
      const raw = distanceKm(gps.lat, gps.lng, r.pickupLat, r.pickupLng)
      // Rounded to 0.1 km first: a pickup at exactly 5.0 km measures
      // 5.0000000001 in floating point and would otherwise be hidden.
      const d = raw === null ? null : Math.round(raw * 10) / 10
      return d === null || (d >= 3 && d <= 5)
    })
    // Nearest pickup first.
    list = [...list].sort(
      (a, b) =>
        (distanceKm(gps.lat, gps.lng, a.pickupLat, a.pickupLng) ?? 9999) -
        (distanceKm(gps.lat, gps.lng, b.pickupLat, b.pickupLng) ?? 9999),
    )
  }
  return list
}

function fareText(ride) {
  if (ride.pricing === 'metered' || ride.fareCents == null) return 'Metered'
  return fmtCents(ride.fareCents)
}

// ---------------------------------------------------------------------------
// One available ride.
// ---------------------------------------------------------------------------

function RideCard({ ride, disabled, disabledReason, onAccept, highlighted, gps }) {
  const pickupDist =
    gps?.lat != null ? distanceKm(gps.lat, gps.lng, ride.pickupLat, ride.pickupLng) : null
  const shownDist = ride.pickupDistanceKm ?? pickupDist

  return (
    <div
      id={`ride-${ride.id}`}
      className={`rounded-2xl bg-white border p-4 ${highlighted ? 'border-brand-600 ring-2 ring-brand-200' : 'border-gray-200'}`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="rounded-full px-2 py-0.5 text-[11px] font-bold bg-orange-100 text-orange-700">
              {ride.tierLabel || ride.tier || 'Ride'}
            </span>
            <span className="text-xs text-gray-500">{ride.rideNumber}</span>
          </div>
          <div className="mt-2 text-sm font-semibold text-gray-900">
            {shortArea(ride.pickupAddress) || 'Pickup'}
            <span className="text-gray-400 mx-1">→</span>
            {shortArea(ride.dropoffAddress) || 'Drop-off'}
          </div>
          <div className="text-xs text-gray-500 mt-0.5">
            Rider: {ride.riderName || '—'}
            {shownDist !== null && shownDist !== undefined && ` · ~${Number(shownDist).toFixed(1)} km away`}
            {ride.distanceKm !== null && ride.distanceKm !== undefined &&
              ` · ${Number(ride.distanceKm).toFixed(1)} km trip`}
          </div>
        </div>
        <div className="text-right shrink-0">
          <div className="text-lg font-bold text-gray-900">
            {fareText(ride)}
          </div>
          <div className="text-xs text-gray-500 mt-0.5">
            {ride.paymentMethod === 'Card' ? '💳 Card' : '💵 Cash'}
          </div>
        </div>
      </div>

      <button
        type="button"
        onClick={() => onAccept(ride)}
        disabled={disabled}
        className="mt-3 w-full rounded-lg bg-brand-600 py-2.5 text-sm font-semibold text-white hover:bg-brand-700 disabled:bg-gray-300 disabled:text-gray-500"
      >
        {disabled ? disabledReason || 'Accept' : 'Accept ride'}
      </button>
    </div>
  )
}

// ---------------------------------------------------------------------------
// The driver's active ride: rider contact, navigation, stage buttons,
// meter fare on a metered completion, cancel with a reason.
// ---------------------------------------------------------------------------

function ActiveRideCard({ ride, onStatus, onCancel }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [showCancel, setShowCancel] = useState(false)
  const [cancelReason, setCancelReason] = useState('')
  const [meterFare, setMeterFare] = useState('')
  const isMetered = ride.pricing === 'metered' || ride.fareCents == null

  const nextStage =
    ride.status === 'accepted' ? 'arrived'
      : ride.status === 'arrived' ? 'started'
        : ride.status === 'started' ? 'completed'
          : null
  const nextLabel =
    nextStage === 'arrived' ? "I've arrived"
      : nextStage === 'started' ? 'Start trip'
        : nextStage === 'completed' ? 'Complete trip'
          : ''

  const runStage = async () => {
    setError('')
    let meterFareCents
    if (nextStage === 'completed' && isMetered) {
      const dollars = parseFloat(meterFare)
      if (!Number.isFinite(dollars) || dollars <= 0) {
        setError('Enter the meter total for this trip.')
        return
      }
      meterFareCents = Math.round(dollars * 100)
    }
    setBusy(true)
    try {
      await onStatus(ride.id, nextStage, meterFareCents)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const runCancel = async () => {
    if (!cancelReason.trim()) {
      setError('Tell the rider why you are cancelling.')
      return
    }
    setError('')
    setBusy(true)
    try {
      await onCancel(ride.id, cancelReason.trim())
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="rounded-2xl bg-white border border-brand-600 p-4">
      <div className="flex items-center gap-2">
        <span className="rounded-full px-2 py-0.5 text-[11px] font-bold bg-green-100 text-green-700">
          {rideStatusLabel(ride.status)}
        </span>
        <span className="text-xs text-gray-500">{ride.rideNumber}</span>
        <span className="text-xs text-gray-500">{ride.tierLabel || ride.tier || ''}</span>
      </div>
      <div className="mt-2 text-sm font-semibold text-gray-900">
        {shortArea(ride.pickupAddress) || 'Pickup'}
        <span className="text-gray-400 mx-1">→</span>
        {shortArea(ride.dropoffAddress) || 'Drop-off'}
      </div>
      <div className="text-xs text-gray-500 mt-0.5">
        Fare: {fareText(ride)}
        {ride.distanceKm !== null && ride.distanceKm !== undefined &&
          ` · ${Number(ride.distanceKm).toFixed(1)} km trip`}
        {' · '}
        {ride.paymentMethod === 'Card' ? '💳 Card' : '💵 Cash'}
      </div>

      <div className="mt-3 space-y-2 text-sm border-t border-gray-100 pt-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="text-xs font-semibold text-gray-500">Rider</div>
            <div className="font-semibold text-gray-900">{ride.riderName || '—'}</div>
          </div>
          {ride.riderPhone && (
            <a
              href={`tel:${ride.riderPhone}`}
              className="rounded-lg bg-blue-600 px-3 py-2 text-sm font-semibold text-white shrink-0"
            >
              Call rider
            </a>
          )}
        </div>
        <div>
          <div className="text-xs font-semibold text-gray-500">Pickup</div>
          <a
            href={googleMapsDirUrl(ride.pickupAddress)}
            target="_blank"
            rel="noreferrer"
            className="text-brand-700 underline"
          >
            {ride.pickupAddress}
          </a>
        </div>
        <div>
          <div className="text-xs font-semibold text-gray-500">Drop-off</div>
          <a
            href={googleMapsDirUrl(ride.dropoffAddress)}
            target="_blank"
            rel="noreferrer"
            className="text-brand-700 underline"
          >
            {ride.dropoffAddress}
          </a>
        </div>
      </div>

      {error && (
        <div className="mt-3 rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-800">
          {error}
        </div>
      )}

      {nextStage && (
        <>
          {nextStage === 'completed' && isMetered && (
            <div className="mt-3">
              <label className="text-xs font-semibold text-gray-500" htmlFor={`meter-${ride.id}`}>
                Meter total (S$) — what the taxi meter shows
              </label>
              <input
                id={`meter-${ride.id}`}
                type="number"
                inputMode="decimal"
                min="0"
                step="0.10"
                value={meterFare}
                onChange={(e) => setMeterFare(e.target.value)}
                placeholder="e.g. 12.50"
                className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
              />
            </div>
          )}
          <button
            type="button"
            onClick={runStage}
            disabled={busy}
            className="mt-3 w-full rounded-lg bg-brand-600 py-2.5 text-sm font-semibold text-white hover:bg-brand-700 disabled:bg-gray-300 disabled:text-gray-500"
          >
            {busy ? 'Please wait…' : nextLabel}
          </button>
        </>
      )}

      {ride.status !== 'started' && (
        <div className="mt-3 border-t border-gray-100 pt-3">
          {!showCancel ? (
            <button
              type="button"
              onClick={() => setShowCancel(true)}
              disabled={busy}
              className="w-full rounded-lg border border-red-300 py-2.5 text-sm font-semibold text-red-700 disabled:opacity-40"
            >
              Cancel ride
            </button>
          ) : (
            <div className="space-y-2">
              <p className="text-xs text-gray-500">
                The rider will see that you cancelled and why.
              </p>
              <textarea
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder="Reason for cancelling"
                rows={2}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={runCancel}
                  disabled={busy}
                  className="flex-1 rounded-lg bg-red-600 py-2.5 text-sm font-semibold text-white disabled:bg-gray-300"
                >
                  {busy ? 'Cancelling…' : 'Confirm cancel'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowCancel(false)
                    setCancelReason('')
                  }}
                  disabled={busy}
                  className="flex-1 rounded-lg border border-gray-300 py-2.5 text-sm font-semibold text-gray-700"
                >
                  Keep ride
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Rides tab: active ride on top, available rides, past rides at the bottom.
// ---------------------------------------------------------------------------

export default function Rides({
  rides,
  myRides,
  activeRide,
  gps,
  gpsState,
  onDuty,
  isApproved = true,
  isSuspended = false,
  suspendedReason = '',
  hasActiveJob,
  highlightRideId,
  onAccept,
  onStatus,
  onCancel,
  onRefresh,
}) {
  const available = useMemo(
    () => filterAvailableRides(rides, { gps }),
    [rides, gps],
  )
  const pastRides = useMemo(
    () => (myRides || []).filter((r) => ['completed', 'cancelled'].includes(r.status)),
    [myRides],
  )

  if (isSuspended) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-4 pb-24 space-y-3">
        <div className="flex items-center justify-between">
          <h1 className="text-lg font-bold">Rides</h1>
          <button type="button" onClick={onRefresh} className="text-sm font-semibold text-brand-600">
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

  if (!isApproved) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-4 pb-24 space-y-3">
        <div className="flex items-center justify-between">
          <h1 className="text-lg font-bold">Rides</h1>
          <button type="button" onClick={onRefresh} className="text-sm font-semibold text-brand-600">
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
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-bold">Rides</h1>
        <button type="button" onClick={onRefresh} className="text-sm font-semibold text-brand-600">
          Refresh
        </button>
      </div>

      {!onDuty && (
        <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-sm text-amber-800">
          You are offline. Go Online to see and accept rides.
        </div>
      )}

      {hasActiveJob && !activeRide && (
        <div className="rounded-lg bg-orange-50 border border-orange-200 px-3 py-2 text-sm text-orange-800">
          You have a delivery job in progress. Finish your current job first — you can accept a ride once it is complete.
        </div>
      )}

      {gpsState && (
        <div className="rounded-lg bg-gray-50 border border-gray-200 px-3 py-2 text-xs text-gray-600">
          {gpsState}
        </div>
      )}

      {activeRide && (
        <div className="space-y-2">
          <h2 className="text-sm font-bold text-gray-700">Your ride</h2>
          <ActiveRideCard ride={activeRide} onStatus={onStatus} onCancel={onCancel} />
        </div>
      )}

      <h2 className="text-sm font-bold text-gray-700 pt-1">Available rides</h2>

      {onDuty && available.length === 0 && !activeRide && (
        <div className="rounded-2xl bg-white border border-gray-200 p-5 text-center">
          <div className="font-bold">No rides right now</div>
          <p className="text-sm text-gray-500 mt-1">
            Only rides with a pickup 3–5 km away show here, and only for Car and MPV drivers
            (6-seater rides need an MPV). New rides will appear while you are On Duty.
          </p>
        </div>
      )}

      {available.map((r) => (
        <RideCard
          key={r.id}
          ride={r}
          gps={gps}
          disabled={!onDuty || hasActiveJob || Boolean(activeRide)}
          disabledReason={
            !onDuty ? 'Go Online to accept' : hasActiveJob || activeRide ? 'Finish your current job first' : 'Accept ride'
          }
          onAccept={onAccept}
          highlighted={highlightRideId === r.id}
        />
      ))}

      {pastRides.length > 0 && (
        <div className="space-y-2 pt-2">
          <h2 className="text-sm font-bold text-gray-700">Past rides</h2>
          {pastRides.map((r) => (
            <div key={r.id} className="rounded-2xl bg-white border border-gray-200 p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="rounded-full px-2 py-0.5 text-[11px] font-bold bg-gray-100 text-gray-700">
                      {rideStatusLabel(r.status)}
                    </span>
                    <span className="text-xs text-gray-500">{r.rideNumber}</span>
                  </div>
                  <div className="mt-1.5 text-sm font-semibold text-gray-900">
                    {shortArea(r.pickupAddress) || 'Pickup'}
                    <span className="text-gray-400 mx-1">→</span>
                    {shortArea(r.dropoffAddress) || 'Drop-off'}
                  </div>
                  <div className="text-xs text-gray-500 mt-0.5">
                    {r.tierLabel || r.tier || ''} · {formatDateTime(r.createdAt)}
                    {r.status === 'cancelled' && r.cancelReason ? ` · ${r.cancelReason}` : ''}
                  </div>
                </div>
                <div className="text-right shrink-0 text-sm font-bold text-gray-900">
                  {fareText(r)}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
