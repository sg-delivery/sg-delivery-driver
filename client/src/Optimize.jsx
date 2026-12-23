import { distanceKm, fmtCents, googleMapsDirUrl, vehicleLabel, wazeDirUrl } from './utils'
import DriverMap from './DriverMap'
import { etaLine } from './tracking'
import { useDriverRoute } from './useDriverRoute'

// Optimize tab: route across up to 3 active jobs. Remaining stops are
// ordered nearest-first from the driver's GPS (then from each stop),
// while respecting each job's sequence: pickup → stops → drop-off.
// A picked-up job therefore contributes only its stops/drop-off, and
// its drop-off can never appear before another stop of that same job.
// Without coordinates, picked-up deliveries come first, then pickups,
// each in accepted order.

function jobStops(order) {
  const stops = Array.isArray(order.stops) ? order.stops : []
  const remaining = []
  if (order.status !== 'picked_up') {
    remaining.push({
      key: `${order.id}-pickup`,
      type: 'Pickup',
      order,
      address: order.pickupAddress,
      lat: order.pickupLat,
      lng: order.pickupLng,
      sub: order.senderName || '',
    })
  }
  stops.forEach((s, i) => {
    remaining.push({
      key: `${order.id}-stop-${i}`,
      type: `Stop ${i + 1}`,
      order,
      address: s.address,
      lat: s.lat ?? s.latitude ?? null,
      lng: s.lng ?? s.longitude ?? null,
      sub: s.unit || '',
    })
  })
  remaining.push({
    key: `${order.id}-dropoff`,
    type: 'Drop-off',
    order,
    address: order.dropoffAddress,
    lat: order.dropoffLat,
    lng: order.dropoffLng,
    sub: order.recipientName || '',
  })
  return remaining
}

export function optimizeRoute(orders, gps) {
  const active = (orders || [])
    .filter((o) => ['accepted', 'arrived', 'picked_up'].includes(o.status))
    .sort((a, b) =>
      String(a.acceptedAt || a.createdAt || '').localeCompare(
        String(b.acceptedAt || b.createdAt || ''),
      ),
    )
  const queues = active.map((o) => jobStops(o))
  const route = []
  let from = gps?.lat != null && gps?.lng != null ? { lat: gps.lat, lng: gps.lng } : null

  while (queues.some((q) => q.length)) {
    const heads = queues.map((q, i) => ({ stop: q[0], queue: i })).filter((x) => x.stop)
    let chosen = null
    if (from) {
      const measured = heads
        .map((x) => ({ ...x, d: distanceKm(from.lat, from.lng, x.stop.lat, x.stop.lng) }))
        .filter((x) => x.d !== null)
        .sort((a, b) => a.d - b.d)
      if (measured.length) chosen = measured[0]
    }
    if (!chosen) {
      // No usable coordinates: deliver what is already on board first,
      // then go to the next pickup (accepted order within each group).
      chosen =
        heads.find((x) => x.stop.order.status === 'picked_up') ||
        heads.find((x) => x.stop.type === 'Pickup') ||
        heads[0]
      chosen = { ...chosen, d: null }
    }
    queues[chosen.queue].shift()
    route.push({ ...chosen.stop, distanceFromPreviousKm: chosen.d ?? null })
    if (chosen.stop.lat != null && chosen.stop.lng != null) {
      from = { lat: chosen.stop.lat, lng: chosen.stop.lng }
    }
  }
  return { active, route }
}

export default function Optimize({ orders, gps, onGoAvailable, onGoMyJobs }) {
  const { active, route } = optimizeRoute(orders, gps)
  const roadRoute = useDriverRoute(gps ? [gps, ...route] : [])

  if (!active.length) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-4 pb-24 space-y-3">
        <h1 className="text-lg font-bold">Optimize</h1>
        <div className="rounded-2xl bg-white border border-gray-200 p-5 text-center">
          <div className="text-3xl">📍</div>
          <div className="font-bold mt-2">No job in progress</div>
          <p className="text-sm text-gray-500 mt-1">
            Accept a job first — your route across up to 3 active jobs, with map
            directions, will show here.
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

  const totalFare = active.reduce((sum, o) => sum + (Number(o.fareCents) || 0), 0)

  return (
    <div className="max-w-2xl mx-auto px-4 py-4 pb-24 space-y-3">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-bold">Optimize</h1>
        <span className="text-xs font-bold text-gray-500">{active.length}/3 active jobs</span>
      </div>

      <div className="rounded-2xl bg-white border border-gray-200 p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="font-bold">Best next stops</div>
          <div className="font-bold">{fmtCents(totalFare)}</div>
        </div>
        <div className="text-xs text-gray-500 mt-0.5">
          {active.map((o) => o.sgNumber).filter(Boolean).join(' · ')}
          {' · '}nearest stop first; each job&apos;s pickup stays before its drop-off.
        </div>

        <div className="mt-3">
          <DriverMap
            points={route.map((leg, i) => ({
              lat: leg.lat, lng: leg.lng, pinLabel: String(i + 1),
              kind: leg.type === 'Pickup' ? 'pickup' : leg.type === 'Drop-off' ? 'dropoff' : 'stop',
              label: `${i + 1} · ${leg.type} · ${leg.order.sgNumber} — ${leg.address || ''}`,
            }))}
            driverPos={gps}
            driverLabel="You"
            route={roadRoute}
            height={300}
          />
          {etaLine(roadRoute) && <div className="mt-1 text-sm font-bold text-blue-700">All stops: {etaLine(roadRoute)}</div>}
          {!gps && <div className="mt-1 text-xs text-gray-500">Turn location on to see your GPS pin and road ETA.</div>}
        </div>

        <div className="mt-3 space-y-2">
          {route.map((leg, i) => (
            <div
              key={leg.key}
              className={`rounded-xl border p-3 ${
                i === 0 ? 'border-amber-400 bg-amber-50' : 'border-gray-200'
              }`}
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-xs font-bold text-gray-600">
                  {i + 1} · {leg.type} · {leg.order.sgNumber}
                  {i === 0 ? ' — next' : ''}
                </span>
                <span className="flex gap-1.5">
                  <a
                    href={googleMapsDirUrl(leg.address, leg.lat, leg.lng)}
                    target="_blank"
                    rel="noreferrer"
                    className="rounded-lg bg-gray-900 px-3 py-1.5 text-xs font-bold text-white"
                  >
                    🧭 Google Maps
                  </a>
                  <a
                    href={wazeDirUrl(leg.address, leg.lat, leg.lng)}
                    target="_blank"
                    rel="noreferrer"
                    className="rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-bold text-white"
                  >
                    Waze
                  </a>
                </span>
              </div>
              <div className="text-[15px] font-semibold text-gray-900 break-words mt-1">
                {leg.address || '—'}
              </div>
              <div className="text-[13px] text-gray-500 mt-0.5">
                {[
                  leg.sub,
                  vehicleLabel(leg.order.vehicle),
                  leg.order.itemCategory
                    ? leg.order.itemCategory === 'food'
                      ? '🍔 Food'
                      : '📦 Non-Food'
                    : '',
                  leg.distanceFromPreviousKm !== null
                    ? `~${leg.distanceFromPreviousKm.toFixed(1)} km ${i === 0 ? 'from you' : 'from previous stop'}`
                    : '',
                  fmtCents(leg.order.fareCents),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
            </div>
          ))}
        </div>

        <button
          type="button"
          onClick={onGoMyJobs}
          className="mt-3 w-full rounded-lg border-2 border-amber-400 bg-amber-50 py-2.5 text-sm font-bold text-amber-800"
        >
          Open My Jobs (photos / complete)
        </button>
      </div>
    </div>
  )
}
