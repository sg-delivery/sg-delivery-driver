import { distanceKm, fmtCents, googleMapsDirUrl, vehicleLabel, wazeDirUrl } from './utils'

// Optimize tab (2026-12-23, Jayson screenshot): the current job's
// route in order — pickup first, then drop-off (and any stops) —
// with one-tap Google Maps directions for the next leg. One active
// job at a time is the platform rule, so there is no multi-job
// route to optimise; this shows the real next step, nothing fake.

export default function Optimize({ orders, gps, onGoAvailable, onGoMyJobs }) {
  const active = (orders || []).find((o) =>
    ['accepted', 'arrived', 'picked_up'].includes(o.status),
  )

  if (!active) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-4 pb-24 space-y-3">
        <h1 className="text-lg font-bold">Optimize</h1>
        <div className="rounded-2xl bg-white border border-gray-200 p-5 text-center">
          <div className="text-3xl">📍</div>
          <div className="font-bold mt-2">No job in progress</div>
          <p className="text-sm text-gray-500 mt-1">
            Accept a job first — your route (pickup → drop-off) with map
            directions will show here.
          </p>
          <button
            type="button"
            onClick={onGoAvailable}
            className="mt-3 rounded-lg bg-amber-400 px-4 py-2.5 text-sm font-bold text-gray-900"
          >
            See Available Jobs
          </button>
        </div>
      </div>
    )
  }

  const pickedUp = active.status === 'picked_up'
  const stops = Array.isArray(active.stops) ? active.stops : []
  const toPickup =
    gps?.lat != null ? distanceKm(gps.lat, gps.lng, active.pickupLat, active.pickupLng) : null

  const legs = [
    {
      key: 'pickup',
      label: '1 · Pickup',
      address: active.pickupAddress,
      lat: active.pickupLat,
      lng: active.pickupLng,
      done: pickedUp,
      next: !pickedUp,
      sub: [
        active.senderName,
        !pickedUp && toPickup !== null ? `~${toPickup.toFixed(1)} km from you` : '',
      ]
        .filter(Boolean)
        .join(' · '),
    },
    ...stops.map((s, i) => ({
      key: `stop-${i}`,
      label: `${i + 2} · Stop`,
      address: s.address,
      lat: s.lat ?? s.latitude ?? null,
      lng: s.lng ?? s.longitude ?? null,
      done: false,
      next: false,
      sub: s.unit || '',
    })),
    {
      key: 'dropoff',
      label: `${stops.length + 2} · Drop-off`,
      address: active.dropoffAddress,
      lat: active.dropoffLat,
      lng: active.dropoffLng,
      done: false,
      next: pickedUp,
      sub: [
        active.recipientName,
        active.distanceKm !== null && active.distanceKm !== undefined
          ? `${Number(active.distanceKm).toFixed(1)} km total`
          : '',
      ]
        .filter(Boolean)
        .join(' · '),
    },
  ]

  return (
    <div className="max-w-2xl mx-auto px-4 py-4 pb-24 space-y-3">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-bold">Optimize</h1>
        <span className="text-xs text-gray-400">{active.sgNumber}</span>
      </div>

      <div className="rounded-2xl bg-white border border-gray-200 p-4">
        <div className="flex items-center justify-between">
          <div className="font-bold">{pickedUp ? 'Deliver now' : 'Go to pickup'}</div>
          <div className="font-bold">{fmtCents(active.fareCents)}</div>
        </div>
        <div className="text-xs text-gray-500 mt-0.5">
          {vehicleLabel(active.vehicle)}
          {active.itemCategory ? ` · ${active.itemCategory === 'food' ? '🍔 Food' : '📦 Non-Food'}` : ''}
          {active.itemDescription && active.itemDescription !== 'Parcel'
            ? ` · ${active.itemDescription}`
            : ''}
        </div>

        <div className="mt-3 space-y-2">
          {legs.map((leg) => (
            <div
              key={leg.key}
              className={`rounded-xl border p-3 ${
                leg.next
                  ? 'border-amber-400 bg-amber-50'
                  : leg.done
                    ? 'border-gray-100 bg-gray-50 opacity-60'
                    : 'border-gray-200'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-gray-500">
                  {leg.done ? '✓ ' : ''}
                  {leg.label}
                  {leg.next ? ' — next' : ''}
                </span>
                <a
                  href={googleMapsDirUrl(leg.address, leg.lat, leg.lng)}
                  target="_blank"
                  rel="noreferrer"
                  className="shrink-0 rounded-lg bg-gray-900 px-3 py-1.5 text-xs font-bold text-white"
                >
                  🧭 Google Maps
                </a>
                <a
                  href={wazeDirUrl(leg.address, leg.lat, leg.lng)}
                  target="_blank"
                  rel="noreferrer"
                  className="shrink-0 rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-bold text-white"
                >
                  Waze
                </a>
              </div>
              <div className="text-[15px] font-semibold text-gray-900 break-words mt-1">
                {leg.address || '—'}
              </div>
              {leg.sub && <div className="text-[13px] text-gray-500 mt-0.5">{leg.sub}</div>}
            </div>
          ))}
        </div>

        <button
          type="button"
          onClick={onGoMyJobs}
          className="mt-3 w-full rounded-lg border-2 border-amber-400 bg-amber-50 py-2.5 text-sm font-bold text-amber-800"
        >
          Open My Jobs (photo / complete)
        </button>
      </div>
    </div>
  )
}
