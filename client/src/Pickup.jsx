import { useMemo, useState } from 'react'
import { distanceKm, fmtCents, googleMapsDirUrl, shortArea, vehicleLabel } from './utils'
import DriverMap from './DriverMap'
import { etaLine, orderPoints } from './tracking'
import { useDriverRoute } from './useDriverRoute'
import { filterAvailableJobs } from './availableJobs'

export { filterAvailableJobs }

// ---------------------------------------------------------------------------
// One available job — yellow Available Jobs style (2026-12-23, Jayson):
// pickup row (blue) / drop-off row (green), date + time, item line only
// when the booking recorded one, fare + Accept Job footer. No size,
// weight or time-window is shown unless the order actually carries it.
// ---------------------------------------------------------------------------

function jobDate(order) {
  const raw = order.scheduledAt || order.pickupAt || order.createdAt
  const d = raw ? new Date(raw) : null
  return d && !Number.isNaN(d.getTime()) ? d : null
}

function fmtDay(d) {
  return d
    ? d.toLocaleDateString('en-SG', { day: 'numeric', month: 'short', timeZone: 'Asia/Singapore' })
    : ''
}

function fmtTime(d) {
  return d
    ? d.toLocaleTimeString('en-SG', {
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
        timeZone: 'Asia/Singapore',
      }).toUpperCase()
    : ''
}

function isTodaySg(d) {
  if (!d) return false
  const fmt = (x) => x.toLocaleDateString('en-SG', { timeZone: 'Asia/Singapore' })
  return fmt(d) === fmt(new Date())
}


function fmtWindow(start, end) {
  if (!start || !end) return ''
  const a = new Date(start); const b = new Date(end)
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return ''
  return `${fmtTime(a)}-${fmtTime(b)}`
}
function fmtNum(v) { if (v === null || v === undefined || v === '') return ''; const n = Number(v); return Number.isFinite(n) && n > 0 ? String(n).replace(/\.0+$/, '') : '' }
function sizeWeightLine(order) {
  const dims = [order.itemLengthCm, order.itemWidthCm, order.itemHeightCm].map(fmtNum)
  const parts = []
  if (dims.every(Boolean)) parts.push(`${dims.join(' × ')} cm (L×W×H)`)
  else if (dims.some(Boolean)) parts.push(dims.map((d,i)=>d?`${['L','W','H'][i]} ${d} cm`:'').filter(Boolean).join(' · '))
  if (fmtNum(order.itemWeightKg)) parts.push(`max ${fmtNum(order.itemWeightKg)}kg`)
  return parts.join(' & ')
}

function AddressRow({ tone, day, right, address, sub }) {
  return (
    <div className="flex">
      <div
        className={`w-9 shrink-0 flex items-start justify-center pt-3 font-bold ${
          tone === 'pickup' ? 'bg-blue-50 text-blue-600' : 'bg-green-50 text-green-600'
        }`}
      >
        1
      </div>
      <div className="min-w-0 flex-1 px-3 py-2.5">
        <div className="flex items-baseline justify-between gap-2 text-[13px] text-gray-500">
          <span>{day}</span>
          <span className="font-semibold text-gray-600 shrink-0">{right}</span>
        </div>
        <div className="text-[15px] leading-snug text-gray-900 break-words">{address || '—'}</div>
        {sub && <div className="text-[13px] text-gray-500 mt-0.5 break-words">{sub}</div>}
      </div>
    </div>
  )
}

function JobCard({ order, disabled, disabledReason, onAccept, highlighted, gps }) {
  const [expanded, setExpanded] = useState(false)
  const [accepting, setAccepting] = useState(false)
  const [acceptError, setAcceptError] = useState('')
  const mapPoints = orderPoints(order)
  const route = useDriverRoute(expanded && gps ? [gps, ...mapPoints] : [])

  // A tap must always do something visible: a disabled-looking button
  // explains itself inline, an in-flight accept shows "Accepting…",
  // and an API error shows on this card (the page-top notice is
  // off-screen when the driver has scrolled down the job list, which
  // made a failed accept look like a dead button).
  const handleAcceptTap = async () => {
    if (accepting) return
    if (disabled) {
      setAcceptError(disabledReason || 'This job cannot be accepted right now.')
      return
    }
    setAcceptError('')
    setAccepting(true)
    try {
      const result = await onAccept(order)
      if (result && result.ok === false) {
        setAcceptError(result.message || 'Could not accept this job. Please try again.')
      }
    } catch (e) {
      setAcceptError(e?.message || 'Could not accept this job. Please try again.')
    } finally {
      setAccepting(false)
    }
  }
  const pickupDist =
    gps?.lat != null ? distanceKm(gps.lat, gps.lng, order.pickupLat, order.pickupLng) : null
  const speed = order.speed || order.deliverySpeed || 'regular'
  const isPriority = speed === 'priority'
  const stopCount = order.stopCount || (order.stops ? order.stops.length : 0)
  const when = jobDate(order)
  const scheduled = Boolean(order.scheduledAt || order.pickupAt)
  const item = String(order.itemDescription || '').trim()
  const notes = String(order.notes || '').trim()
  const sizeWeight = sizeWeightLine(order)
  const itemLine = [item && item !== 'Parcel' ? item : '', sizeWeight, notes].filter(Boolean).join(' · ')
  const pickupWindow = fmtWindow(order.pickupWindowStart, order.pickupWindowEnd)
  const deliveryWindow = fmtWindow(order.deliveryWindowStart, order.deliveryWindowEnd)
  const payLabel =
    order.paymentMethod === 'Card'
      ? 'CARD'
      : order.paymentMethod === 'Wallet'
        ? 'WALLET'
        : order.paymentMethod === 'Supplier'
          ? 'SUPPLIER'
          : 'CASH'

  return (
    <div
      id={`job-${order.id}`}
      className={`rounded-xl bg-white border shadow-sm overflow-hidden ${
        highlighted ? 'border-amber-500 ring-2 ring-amber-400' : 'border-gray-200'
      }`}
    >
      <div className="flex items-center gap-2 px-3 pt-2.5">
        <span
          className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
            isPriority
              ? 'bg-red-100 text-red-700'
              : speed === 'pooling'
                ? 'bg-blue-100 text-blue-700'
                : 'bg-gray-100 text-gray-700'
          }`}
        >
          {isPriority ? 'Priority' : speed === 'pooling' ? 'Pooling' : 'Regular'}
        </span>
        <span className="text-xs font-semibold text-gray-700">{vehicleLabel(order.vehicle)}</span>
        {order.itemCategory && (
          <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${order.itemCategory === 'food' ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-600'}`}>
            {order.itemCategory === 'food' ? '🍔 Food' : '📦 Non-Food'}
          </span>
        )}
        {stopCount > 0 && (
          <span className="text-xs text-gray-500">
            {stopCount} stop{stopCount > 1 ? 's' : ''}
          </span>
        )}
        <span className="ml-auto text-xs text-gray-400">{order.sgNumber}</span>
      </div>

      <div className="mt-1 divide-y divide-gray-100">
        <AddressRow
          tone="pickup"
          day={fmtDay(when)}
          right={pickupWindow || (scheduled ? fmtTime(when) : 'Immediate')}
          address={order.pickupAddress}
          sub={pickupDist !== null ? `~${pickupDist.toFixed(1)} km to pickup` : ''}
        />
        <AddressRow
          tone="dropoff"
          day={fmtDay(when)}
          right={
            deliveryWindow ||
            (order.distanceKm !== null && order.distanceKm !== undefined
              ? `${Number(order.distanceKm).toFixed(1)} km total`
              : '')
          }
          address={order.dropoffAddress}
          sub={itemLine}
        />
      </div>

      <button
        type="button"
        onClick={() => setExpanded((e) => !e)}
        className="px-3 py-1 text-[13px] font-semibold text-amber-700"
      >
        {expanded ? 'Hide job details' : 'Job details'}
      </button>

      {expanded && (
        <div className="mx-3 mb-2 space-y-2 text-sm border-t border-gray-100 pt-2">
          <DriverMap points={mapPoints} driverPos={gps} driverLabel="You" route={route} height={220} />
          {etaLine(route) && <div className="font-bold text-blue-700">You → pickup → drop-off: {etaLine(route)}</div>}
          <div>
            <div className="text-xs font-semibold text-gray-500">Pickup</div>
            <a
              href={googleMapsDirUrl(order.pickupAddress, order.pickupLat, order.pickupLng)}
              target="_blank"
              rel="noreferrer"
              className="text-amber-800 underline"
            >
              {order.pickupAddress}
            </a>
          </div>
          <div>
            <div className="text-xs font-semibold text-gray-500">Drop-off</div>
            <a
              href={googleMapsDirUrl(order.dropoffAddress, order.dropoffLat, order.dropoffLng)}
              target="_blank"
              rel="noreferrer"
              className="text-amber-800 underline"
            >
              {order.dropoffAddress}
            </a>
          </div>
          <div className="grid grid-cols-2 gap-2 text-xs text-gray-600">
            <div>Vehicle: <span className="font-semibold text-gray-900">{vehicleLabel(order.vehicle)}</span></div>
            <div>Payment: <span className="font-semibold text-gray-900">{order.paymentMethod || '—'}</span></div>
            <div>Sender: <span className="font-semibold text-gray-900">{order.senderName || '—'}</span></div>
            <div>Recipient: <span className="font-semibold text-gray-900">{order.recipientName || '—'}</span></div>
            {item && <div>Item: <span className="font-semibold text-gray-900">{item}</span></div>}
            {sizeWeight && <div>Size / weight: <span className="font-semibold text-gray-900">{sizeWeight}</span></div>}
            {pickupWindow && <div>Pickup window: <span className="font-semibold text-gray-900">{pickupWindow}</span></div>}
            {deliveryWindow && <div>Delivery window: <span className="font-semibold text-gray-900">{deliveryWindow}</span></div>}
            {order.distanceKm !== null && order.distanceKm !== undefined && (
              <div>Distance: <span className="font-semibold text-gray-900">{Number(order.distanceKm).toFixed(1)} km</span></div>
            )}
            {pickupDist !== null && (
              <div>To pickup: <span className="font-semibold text-gray-900">~{pickupDist.toFixed(1)} km</span></div>
            )}
          </div>
        </div>
      )}

      <div className="flex items-center justify-between gap-3 border-t border-gray-100 px-3 py-2.5">
        <div className="font-bold text-gray-900">
          {fmtCents(order.fareCents)}
          {(order.discountCents || 0) > 0 && <span className="block text-[11px] font-semibold text-green-700">{order.promoCode || 'SG15'} -{fmtCents(order.discountCents)} · Collect {String(order.paymentMethod||'').toLowerCase()==='card' ? 'S$0.00 (card paid)' : fmtCents(order.discountedFareCents ?? order.fareCents)}</span>}
          <span className="font-semibold text-gray-500"> | {isTodaySg(when) ? 'SAME DAY' : payLabel}</span>
          {isTodaySg(when) && <span className="block text-[11px] font-semibold text-gray-400">{payLabel}</span>}
        </div>
        <button
          type="button"
          onClick={handleAcceptTap}
          aria-disabled={disabled || accepting}
          className={`relative z-10 shrink-0 rounded-lg border-2 px-4 py-2.5 text-sm font-bold ${
            disabled || accepting
              ? 'border-gray-200 bg-gray-100 text-gray-400'
              : 'border-amber-400 bg-amber-50 text-amber-700 hover:bg-amber-100 active:bg-amber-200'
          }`}
        >
          {accepting ? 'Accepting…' : disabled ? disabledReason || 'Accept Job' : '📦 | Accept Job'}
        </button>
      </div>
      {acceptError && (
        <div className="mx-3 mb-3 rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-sm font-semibold text-red-700">
          {acceptError}
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Pickup tab: yellow Available Jobs header, search, honest filters
// (All / High $$ / vehicle types actually in the list), then job cards
// grouped by day. The platform filters above (ON job types,
// preferences, heading home) still run first. There is no
// pickup-distance cutoff; search/chips only narrow or sort what is shown.
// ---------------------------------------------------------------------------

function fmtUpdatedAt(ts) {
  if (!ts) return ''
  return new Date(ts).toLocaleTimeString('en-SG', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    timeZone: 'Asia/Singapore',
  })
}

function YellowHeader({
  search,
  setSearch,
  chips,
  chip,
  setChip,
  onRefresh,
  title = 'Available Jobs',
  ordersUpdatedAt = null,
  ordersRefreshing = false,
}) {
  return (
    <div className="-mx-4 -mt-4 bg-amber-400 px-4 pt-4 pb-0 shadow-sm">
      <div className="relative">
        <h1 className="text-center text-xl font-bold text-gray-900">{title}</h1>
        <div className="mt-0.5 text-center text-[11px] font-semibold text-gray-800/70" aria-live="off">
          {ordersRefreshing
            ? '⟳ Updating…'
            : ordersUpdatedAt
              ? `● Auto-refresh 3s · updated ${fmtUpdatedAt(ordersUpdatedAt)}`
              : '● Auto-refresh 3s'}
        </div>
        <button
          type="button"
          onClick={() => onRefresh()}
          aria-label="Refresh jobs"
          aria-busy={ordersRefreshing}
          className="absolute right-0 top-0 rounded-full bg-white/70 px-2.5 py-1 text-sm font-bold text-gray-800"
        >
          <span className={ordersRefreshing ? 'inline-block animate-spin' : 'inline-block'}>⟳</span>
        </button>
      </div>
      <input
        type="search"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="Search a job..."
        className="mt-3 w-full rounded-lg border-0 bg-white px-4 py-3 text-[15px] text-gray-900 placeholder-gray-400 shadow-sm outline-none focus:ring-2 focus:ring-gray-900/30"
      />
      <div className="mt-2 flex gap-5 overflow-x-auto nice-scroll">
        {chips.map((c) => (
          <button
            key={c.key}
            type="button"
            onClick={() => setChip(c.key)}
            className={`shrink-0 border-b-[3px] pb-2 pt-1 text-[15px] font-bold ${
              chip === c.key
                ? 'border-gray-900 text-gray-900'
                : 'border-transparent text-gray-800/70'
            }`}
          >
            {c.label}
          </button>
        ))}
      </div>
    </div>
  )
}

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
  activeJobCount = 0,
  highlightJobId,
  onAccept,
  onRefresh,
  ordersUpdatedAt = null,
  ordersRefreshing = false,
  mode = 'available',
}) {
  const [search, setSearch] = useState('')
  const [chip, setChip] = useState('all')
  const [showMap, setShowMap] = useState(true)
  const maxActiveJobs = 3
  const atJobLimit = activeJobCount >= maxActiveJobs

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

  // Chips: All, High $$ (highest fare first), then only the vehicle
  // types actually present in the current list — no empty promises.
  const chips = useMemo(() => {
    const vehicles = [...new Set(available.map((o) => o.vehicle).filter(Boolean))]
    return [
      { key: 'all', label: 'All' },
      { key: 'high', label: 'High $$' },
      { key: 'non_food', label: 'Non-Food' },
      { key: 'food', label: 'Food' },
      ...vehicles.map((v) => ({ key: `veh:${v}`, label: vehicleLabel(v) })),
    ]
  }, [available])

  const shown = useMemo(() => {
    let list = available
    if (chip.startsWith('veh:')) {
      const v = chip.slice(4)
      list = list.filter((o) => o.vehicle === v)
    }
    // Food / Non-Food (2026-12-23): category chosen at booking.
    // Orders booked before the category existed have none and count
    // as Non-Food (the booking default), so they never vanish.
    if (chip === 'food') list = list.filter((o) => o.itemCategory === 'food')
    if (chip === 'non_food') list = list.filter((o) => o.itemCategory !== 'food')
    const q = search.trim().toLowerCase()
    if (q) {
      list = list.filter((o) =>
        [
          o.pickupAddress,
          o.dropoffAddress,
          o.sgNumber,
          vehicleLabel(o.vehicle),
          o.itemDescription,
          sizeWeightLine(o),
          o.notes,
          shortArea(o.pickupAddress),
          shortArea(o.dropoffAddress),
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
          .includes(q),
      )
    }
    if (chip === 'high' || mode === 'recommend') {
      list = [...list].sort((a, b) => (b.fareCents || 0) - (a.fareCents || 0))
    }
    return list
  }, [available, chip, search, mode])

  // Group by pickup day, keeping the list order inside each day.
  const groups = useMemo(() => {
    if (chip === 'high' || mode === 'recommend') return [{ label: mode === 'recommend' ? '⭐ Recommended — highest fare first' : 'High $$ first', jobs: shown }]
    const out = []
    const byDay = new Map()
    for (const o of shown) {
      const label = fmtDay(jobDate(o)) || 'Jobs'
      if (!byDay.has(label)) {
        const g = { label, jobs: [] }
        byDay.set(label, g)
        out.push(g)
      }
      byDay.get(label).jobs.push(o)
    }
    return out
  }, [shown, chip, mode])

  // Stable map points: a 3-second poll that changes nothing must not
  // hand the map a new array, or Leaflet would clear and redraw every
  // pin (visible flicker) even though the jobs are identical.
  const mapPoints = useMemo(
    () =>
      shown.slice(0, 20).map((o) => ({
        lat: o.pickupLat, lng: o.pickupLng, kind: 'job',
        pinLabel: fmtCents(o.fareCents),
        label: `${o.sgNumber} · ${fmtCents(o.fareCents)} · Pickup — ${o.pickupAddress || ''}`,
      })),
    [shown],
  )

  const header = (
    <YellowHeader
      search={search}
      setSearch={setSearch}
      chips={chips}
      chip={chip}
      setChip={setChip}
      onRefresh={onRefresh}
      ordersUpdatedAt={ordersUpdatedAt}
      ordersRefreshing={ordersRefreshing}
      title={mode === 'recommend' ? 'Recommend' : 'Available Jobs'}
    />
  )

  // Staff suspension: while the account is suspended there is no job
  // list and no way to go online — the header Go Online button is
  // disabled in App.jsx.
  if (isSuspended) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-4 pb-24 space-y-3">
        {header}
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
        {header}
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
      {header}

      {!onDuty && (
        <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-sm text-amber-800">
          You are offline. Go Online to see and accept jobs.
        </div>
      )}

      {activeJobCount > 0 && (
        <div className="rounded-lg bg-orange-50 border border-orange-200 px-3 py-2 text-sm text-orange-800">
          {atJobLimit
            ? `You have ${activeJobCount}/${maxActiveJobs} active jobs — maximum reached. Finish or cancel one before accepting another. See My Jobs.`
            : `You have ${activeJobCount}/${maxActiveJobs} active jobs. You can accept ${maxActiveJobs - activeJobCount} more. See My Jobs.`}
        </div>
      )}

      {gpsState && (
        <div className="rounded-lg bg-gray-50 border border-gray-200 px-3 py-2 text-xs text-gray-600">
          {gpsState}
        </div>
      )}

      {shown.length > 0 && (
        <div>
          <button type="button" onClick={() => setShowMap((s) => !s)} className="mb-1 text-sm font-bold text-amber-800">
            {showMap ? 'Hide map' : 'Show map'} · {shown.length} job{shown.length === 1 ? '' : 's'} in Singapore
          </button>
          {showMap && (
            <DriverMap
              points={mapPoints}
              driverPos={gps}
              driverLabel="You"
              height={240}
            />
          )}
        </div>
      )}

      {onDuty && available.length === 0 && (
        <div className="rounded-2xl bg-white border border-gray-200 p-5 text-center">
          <div className="font-bold">No jobs right now</div>
          <p className="text-sm text-gray-500 mt-1">
            Jobs across Singapore for your ON vehicle types will appear here while you are On Duty,
            nearest pickup first when GPS is on. Check My Job Types, Order Preferences and
            Heading Home if you expect to see more.
          </p>
        </div>
      )}

      {available.length > 0 && shown.length === 0 && (
        <div className="rounded-2xl bg-white border border-gray-200 p-5 text-center">
          <div className="font-bold">No jobs match</div>
          <p className="text-sm text-gray-500 mt-1">
            No available job matches this search or filter.
          </p>
          <button
            type="button"
            onClick={() => {
              setSearch('')
              setChip('all')
            }}
            className="mt-2 text-sm font-bold text-amber-700"
          >
            Clear search &amp; filter
          </button>
        </div>
      )}

      {groups.map((g) => (
        <div key={g.label} className="space-y-3">
          <div className="flex items-center justify-between pt-1">
            <h2 className="text-[17px] font-bold text-gray-900">
              {g.label}
              <span className="ml-2 text-sm font-semibold text-gray-400">
                {g.jobs.length} job{g.jobs.length === 1 ? '' : 's'}
              </span>
            </h2>
            <button
              type="button"
              onClick={() => onRefresh()}
              aria-label="Refresh jobs"
              aria-busy={ordersRefreshing}
              className="rounded-full bg-amber-100 px-2 py-0.5 text-sm font-bold text-amber-700"
            >
              <span className={ordersRefreshing ? 'inline-block animate-spin' : 'inline-block'}>⟳</span>
            </button>
          </div>
          {g.jobs.map((o) => (
            <JobCard
              key={o.id}
              order={o}
              gps={gps}
              disabled={!onDuty || atJobLimit}
              disabledReason={
                !onDuty ? 'Go Online to accept' : atJobLimit ? `Maximum ${maxActiveJobs} active jobs (${activeJobCount}/${maxActiveJobs})` : 'Accept Job'
              }
              onAccept={onAccept}
              highlighted={highlightJobId === o.id}
            />
          ))}
        </div>
      ))}
    </div>
  )
}
