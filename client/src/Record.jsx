import { useEffect, useRef, useState } from 'react'
import {
  addErpCharge,
  advanceOrder,
  cancelDriverOrder,
  getToken,
  listErpGantries,
  uploadDeliveryPhoto,
  uploadPickupPhoto,
} from './api'
import { OrderChat } from './DriverChat'
import DriverMap from './DriverMap'
import { etaLine, nextTargetFor, orderPoints } from './tracking'
import { useDriverRoute } from './useDriverRoute'
import {
  composeAddress,
  fmtCents,
  formatDateTime,
  googleMapsDirUrl,
  wazeDirUrl,
  statusLabel,
  vehicleLabel,
} from './utils'

// Read a photo file as a base64 data URL (the server stores it).
function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('Could not read that photo.'))
    reader.readAsDataURL(file)
  })
}

// One button that takes the photo AND advances the job in the same step.
// Tapping opens the camera; the photo uploads through the existing
// proof-photos path, then the stage advances. If the photo is cancelled
// or the upload fails, the stage does NOT advance. When the photo is
// already stored (e.g. the advance failed after a good upload), the
// button advances straight away without opening the camera again.
function PhotoAdvanceButton({
  buttonLabel,
  advanceLabel,
  photoDone,
  busy,
  buttonClass,
  onTakePhoto,
  onAdvance,
}) {
  const [error, setError] = useState('')
  const inputRef = useRef(null)
  const [localBusy, setLocalBusy] = useState(false)

  const pick = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return // photo cancelled — the stage does not advance
    setError('')
    setLocalBusy(true)
    try {
      const base64 = await fileToBase64(file)
      await onTakePhoto(base64)
    } catch (err) {
      setError(err.message)
    } finally {
      setLocalBusy(false)
    }
  }

  const busyNow = busy || localBusy

  return (
    <div>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={pick}
        disabled={busyNow}
      />
      <button
        type="button"
        onClick={() => {
          if (photoDone) onAdvance()
          else inputRef.current?.click()
        }}
        disabled={busyNow}
        className={`w-full rounded-lg py-3 text-sm font-semibold text-white disabled:opacity-50 ${
          buttonClass || 'bg-brand-600'
        }`}
      >
        {busyNow ? 'Uploading…' : photoDone ? advanceLabel : buttonLabel}
      </button>
      {error && <div className="text-sm text-red-600 mt-1">{error}</div>}
    </div>
  )
}

// ---------------------------------------------------------------------------
// ERP (Electronic Road Pricing) pass-through. The ERP is added on top of
// the fare and goes 100% to the driver — it never enters the fare split.
// Cash: the driver collects fare + ERP in cash on delivery. Card/wallet:
// the fare was already paid, so the ERP is an extra amount due on
// delivery, collected in cash. Never a second card charge.
// ---------------------------------------------------------------------------

function ErpSection({ order, onChanged }) {
  const [showForm, setShowForm] = useState(false)
  const [gantries, setGantries] = useState(null)
  const [gantryId, setGantryId] = useState('')
  const [amount, setAmount] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState('')

  const charges = Array.isArray(order.erpCharges) ? order.erpCharges : []
  const erpTotal = Number(order.erpTotalCents) || 0
  const fare = Number(order.discountedFareCents ?? order.fareCents) || 0
  const fullFare = Number(order.fareCents) || 0
  const discount = Number(order.discountCents) || 0
  const isPickedUp = order.status === 'picked_up'
  const payMethod = String(order.paymentMethod || '').toLowerCase()
  const prepaid = payMethod === 'card' || payMethod === 'wallet'

  // Show once picked up (charges can appear from then on) or whenever a
  // charge already exists on the job.
  if (!isPickedUp && erpTotal <= 0) return null

  const openForm = async () => {
    setShowForm((s) => !s)
    setError('')
    setSaved('')
    if (!gantries) {
      try {
        const d = await listErpGantries(getToken())
        setGantries(Array.isArray(d.gantries) ? d.gantries : [])
      } catch (err) {
        setGantries([])
        setError(err.message)
      }
    }
  }

  const submit = async (e) => {
    e.preventDefault()
    const dollars = Number(amount)
    if (!Number.isFinite(dollars) || dollars <= 0) {
      setError('Enter the ERP amount in dollars, for example 1.00.')
      return
    }
    setError('')
    setSaved('')
    setBusy(true)
    try {
      await addErpCharge(getToken(), order, Math.round(dollars * 100), gantryId || undefined)
      setSaved('ERP charge added.')
      setAmount('')
      setGantryId('')
      setShowForm(false)
      onChanged()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3">
      <div className="text-xs font-bold text-amber-800">ERP — Electronic Road Pricing</div>
      <div className="mt-2 text-sm space-y-1">
        <div className="flex justify-between">
          <span className="text-gray-500">Fare{discount > 0 ? ` (full ${fmtCents(fullFare)}, ${order.promoCode || 'SG15'} -${fmtCents(discount)})` : ''}</span>
          <span className="font-semibold">{fmtCents(fare)}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-gray-500">ERP (goes to you in full)</span>
          <span className="font-semibold">{fmtCents(erpTotal)}</span>
        </div>
        <div className="flex justify-between border-t border-amber-200 pt-1">
          <span className="text-gray-500">Total due on delivery</span>
          <span className="font-bold">{fmtCents(fare + erpTotal)}</span>
        </div>
      </div>
      {charges.length > 0 && (
        <ul className="mt-2 space-y-1 text-xs text-gray-700">
          {charges.map((c, i) => (
            <li key={c.gantry_id || i} className="flex justify-between gap-2">
              <span>
                {c.gantry_name || 'ERP gantry'}
                {c.crossed_at ? ` · ${formatDateTime(c.crossed_at)}` : ''}
                {c.source === 'manual' ? ' · added by you' : ''}
              </span>
              <span className="font-semibold shrink-0">{fmtCents(c.amount_cents)}</span>
            </li>
          ))}
        </ul>
      )}
      {charges.length === 0 && (
        <p className="mt-2 text-xs text-gray-600">
          No ERP gantry crossed yet on this job. Charges are detected automatically from your
          location while the job is picked up.
        </p>
      )}
      {erpTotal > 0 && (
        <p className="mt-2 text-xs text-gray-700">
          {prepaid
            ? `Fare already paid by ${payMethod}. Collect ${fmtCents(erpTotal)} extra in cash on delivery for the ERP.`
            : `Collect ${fmtCents(fare + erpTotal)} in cash on delivery (fare after discount ${fmtCents(fare)} + ERP ${fmtCents(erpTotal)}). Your payout is on full fare.`}
        </p>
      )}
      {isPickedUp && (
        <div className="mt-2">
          <button
            type="button"
            onClick={openForm}
            className="text-sm font-semibold text-brand-700 underline"
          >
            {showForm ? 'Hide Add ERP' : 'Add ERP'}
          </button>
          {showForm && (
            <form onSubmit={submit} className="mt-2 space-y-2">
              <p className="text-xs text-gray-600">
                Use this if a gantry was missed — for example your location was off when you
                passed it. One charge per gantry per job.
              </p>
              <div>
                <label className="text-xs font-semibold text-gray-600" htmlFor={`erp-gantry-${order.id}`}>
                  Gantry (optional)
                </label>
                <select
                  id={`erp-gantry-${order.id}`}
                  value={gantryId}
                  onChange={(e) => setGantryId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm bg-white"
                >
                  <option value="">No gantry — amount only</option>
                  {(gantries || []).map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.gantry_number ? `#${g.gantry_number} — ` : ''}{g.name}
                      {g.has_coordinates === false ? ' (position unknown)' : ''}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-xs font-semibold text-gray-600" htmlFor={`erp-amount-${order.id}`}>
                  Amount (S$)
                </label>
                <input
                  id={`erp-amount-${order.id}`}
                  type="number"
                  inputMode="decimal"
                  min="0.01"
                  step="0.01"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder="1.00"
                  className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
                />
              </div>
              {error && <div className="text-sm text-red-600">{error}</div>}
              {saved && <div className="text-sm text-green-700">{saved}</div>}
              <button
                type="submit"
                disabled={busy}
                className="w-full rounded-lg bg-amber-600 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
              >
                {busy ? 'Adding…' : 'Add ERP charge'}
              </button>
            </form>
          )}
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// The Ongoing working card: in-app OneMap map (driver GPS, remaining
// stops, road route/ETA) plus Google Maps/Waze backup buttons.
// ---------------------------------------------------------------------------

function WorkingCard({ order, gps, highlighted, onChanged, onOpenAdminChat }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [showChat, setShowChat] = useState(false)
  const [showCancel, setShowCancel] = useState(false)
  const [cancelReason, setCancelReason] = useState('')
  const [pickupPhotoDone, setPickupPhotoDone] = useState(Boolean(order.pickupPhotoUrl))
  const [deliveryPhotoDone, setDeliveryPhotoDone] = useState(Boolean(order.dropoffPhotoUrl))
  const cardRef = useRef(null)

  useEffect(() => {
    if (highlighted && cardRef.current) {
      cardRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  }, [highlighted])

  const stage = order.status
  const isArrived = stage === 'arrived' || stage === 'picked_up'
  const isPickedUp = stage === 'picked_up'

  const doAdvance = async (nextStage) => {
    setError('')
    setBusy(true)
    try {
      await advanceOrder(getToken(), order, nextStage)
      onChanged()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const doCancel = async (e) => {
    e.preventDefault()
    if (!cancelReason.trim()) {
      setError('Tell the customer why you are cancelling.')
      return
    }
    setError('')
    setBusy(true)
    try {
      await cancelDriverOrder(getToken(), order, cancelReason.trim())
      onChanged()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const mapPoints = orderPoints(order, { remainingOnly: true })
  const route = useDriverRoute(gps ? [gps, ...mapPoints] : [])
  const pickupAddr = composeAddress(order.pickupAddress, order.pickupLevel, order.pickupUnit)
  const dropoffAddr = composeAddress(order.dropoffAddress, order.dropoffLevel, order.dropoffUnit)

  return (
    <div
      ref={cardRef}
      id={`job-${order.id}`}
      className={`rounded-2xl bg-white border p-4 ${
        highlighted ? 'border-brand-600 ring-2 ring-brand-500' : 'border-gray-200'
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="text-xs text-gray-500">{order.sgNumber}</div>
          <div className="font-bold text-lg">{fmtCents(order.fareCents)}</div>
          {(order.discountCents || 0) > 0 && <div className="text-xs font-semibold text-green-700">{order.promoCode || 'SG15'} -{fmtCents(order.discountCents)} · Collect {String(order.paymentMethod||'').toLowerCase()==='card' ? 'S$0.00 fare (card paid)' : fmtCents(order.discountedFareCents ?? order.fareCents)} · Payout on full fare</div>}
          <div className="text-xs text-gray-500">
            {order.pickupAt ? `Pickup ${formatDateTime(order.pickupAt)} · ` : ''}
            {statusLabel(order.status)}
          </div>
        </div>
        <span className="rounded-full bg-orange-100 text-orange-800 px-2 py-0.5 text-[11px] font-bold">
          {vehicleLabel(order.vehicle)}
        </span>
      </div>

      <div className="mt-3 text-sm space-y-1">
        <div className="flex justify-between">
          <span className="text-gray-500">Customer</span>
          <span className="font-semibold">{order.senderName || '—'}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-gray-500">Payment</span>
          <span className="font-semibold">
            {order.paymentMethod || '—'}
            {order.paymentMethod === 'Card' ? ' · Paid by card via HitPay' : ''}
          </span>
        </div>
        <div className="flex justify-between">
          <span className="text-gray-500">Speed</span>
          <span className="font-semibold capitalize">{order.speed || 'Regular'}</span>
        </div>
      </div>

      <ErpSection order={order} onChanged={onChanged} />

      {/* Pickup / drop-off rows — each tappable to open Google Maps directions */}
      <div className="mt-3 space-y-2">
        <a
          href={googleMapsDirUrl(order.pickupAddress, order.pickupLat, order.pickupLng)}
          target="_blank"
          rel="noreferrer"
          className="block rounded-xl border border-gray-200 px-3 py-2.5"
        >
          <div className="text-[11px] font-bold text-brand-600">PICKUP ↗</div>
          <div className="text-sm font-medium text-gray-900 underline decoration-orange-300">
            {pickupAddr}
          </div>
        </a>
        <a
          href={googleMapsDirUrl(order.dropoffAddress, order.dropoffLat, order.dropoffLng)}
          target="_blank"
          rel="noreferrer"
          className="block rounded-xl border border-gray-200 px-3 py-2.5"
        >
          <div className="text-[11px] font-bold text-brand-600">DROP-OFF ↗</div>
          <div className="text-sm font-medium text-gray-900 underline decoration-orange-300">
            {dropoffAddr}
          </div>
        </a>
      </div>

      <div className="mt-3">
        <DriverMap points={mapPoints} driverPos={gps} driverLabel="You" nextTarget={nextTargetFor(order)} route={route} height={230} />
        {etaLine(route, isPickedUp ? 'dropoff' : null) && (
          <div className="mt-1 text-sm font-bold text-blue-700">{isPickedUp ? '' : 'Pickup → drop-off: '}{etaLine(route, isPickedUp ? 'dropoff' : null)}</div>
        )}
        {!gps && <div className="mt-1 text-xs text-gray-500">Turn location on to see your GPS pin and ETA.</div>}
      </div>

      <div className="mt-3 grid grid-cols-2 gap-2">
        {order.senderPhone && (
          <a
            href={`tel:${order.senderPhone}`}
            className="rounded-lg border border-gray-300 bg-white py-2.5 text-center text-sm font-semibold text-gray-700"
          >
            📞 Call customer
          </a>
        )}
        {order.recipientPhone && (
          <a
            href={`tel:${order.recipientPhone}`}
            className="rounded-lg border border-gray-300 bg-white py-2.5 text-center text-sm font-semibold text-gray-700"
          >
            📞 Call recipient
          </a>
        )}
      </div>

      {/* GPS to the NEXT place: pickup until picked up, then drop-off.
          (Before, this always pointed at drop-off, so "GPS to pickup"
          never existed.) Coordinates first; wrapper opens Maps/Waze
          externally. */}
      <div className="mt-2 grid grid-cols-2 gap-2">
        <a
          href={
            isPickedUp
              ? googleMapsDirUrl(order.dropoffAddress, order.dropoffLat, order.dropoffLng)
              : googleMapsDirUrl(order.pickupAddress, order.pickupLat, order.pickupLng)
          }
          target="_blank"
          rel="noreferrer"
          className="rounded-lg bg-gray-900 py-2.5 text-center text-sm font-semibold text-white"
        >
          🧭 GPS to {isPickedUp ? 'drop-off' : 'pickup'} · Google Maps
        </a>
        <a
          href={
            isPickedUp
              ? wazeDirUrl(order.dropoffAddress, order.dropoffLat, order.dropoffLng)
              : wazeDirUrl(order.pickupAddress, order.pickupLat, order.pickupLng)
          }
          target="_blank"
          rel="noreferrer"
          className="rounded-lg bg-sky-500 py-2.5 text-center text-sm font-semibold text-white"
        >
          🧭 GPS to {isPickedUp ? 'drop-off' : 'pickup'} · Waze
        </a>
      </div>

      {/* Photos taken so far — stay visible after the stage moves on */}
      {(order.pickupPhotoUrl || order.dropoffPhotoUrl) && (
        <div className="mt-3 flex flex-wrap gap-3 text-xs font-semibold">
          {order.pickupPhotoUrl && (
            <span className="text-green-700">
              ✓ Pickup photo{' '}
              <a href={order.pickupPhotoUrl} target="_blank" rel="noreferrer" className="underline">
                View
              </a>
            </span>
          )}
          {order.dropoffPhotoUrl && (
            <span className="text-green-700">
              ✓ Delivery photo{' '}
              <a href={order.dropoffPhotoUrl} target="_blank" rel="noreferrer" className="underline">
                View
              </a>
            </span>
          )}
        </div>
      )}

      {/* Stage buttons — the photo IS the advance: taking it uploads it and
          moves the job on in the same step. "Arrived" stays a plain button
          (no photo). */}
      <div className="mt-4 space-y-2">
        {error && (
          <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-700">
            {error}
          </div>
        )}

        {stage === 'accepted' && (
          <button
            type="button"
            onClick={() => doAdvance('arrived')}
            disabled={busy}
            className="w-full rounded-lg bg-brand-600 py-3 text-sm font-semibold text-white disabled:opacity-50"
          >
            {busy ? 'Updating…' : "I've arrived at pickup"}
          </button>
        )}

        {stage === 'arrived' && (
          <>
            <PhotoAdvanceButton
              buttonLabel="📷 Take pickup photo — Picked up"
              advanceLabel="Picked up — head to drop-off"
              photoDone={pickupPhotoDone}
              busy={busy}
              onTakePhoto={async (base64) => {
                setError('')
                setBusy(true)
                try {
                  await uploadPickupPhoto(getToken(), order, base64)
                  setPickupPhotoDone(true)
                  await advanceOrder(getToken(), order, 'picked_up')
                  onChanged()
                } catch (err) {
                  setError(err.message)
                } finally {
                  setBusy(false)
                }
              }}
              onAdvance={() => doAdvance('picked_up')}
            />
            <p className="text-xs text-gray-500">
              Take a photo of the item at pickup — it marks the job Picked up in the same step.
              The customer will see it in My Orders.
            </p>
          </>
        )}

        {stage === 'picked_up' && (
          <>
            <PhotoAdvanceButton
              buttonLabel="📷 Take delivery photo — Complete"
              advanceLabel="Complete delivery"
              photoDone={deliveryPhotoDone}
              busy={busy}
              buttonClass="bg-green-600"
              onTakePhoto={async (base64) => {
                setError('')
                setBusy(true)
                try {
                  await uploadDeliveryPhoto(getToken(), order, base64)
                  setDeliveryPhotoDone(true)
                  await advanceOrder(getToken(), order, 'delivered')
                  onChanged()
                } catch (err) {
                  setError(err.message)
                } finally {
                  setBusy(false)
                }
              }}
              onAdvance={() => doAdvance('delivered')}
            />
            <p className="text-xs text-gray-500">
              Take a proof-of-delivery photo at the drop-off — it completes the job in the same step.
              The customer will see it in My Orders.
            </p>
          </>
        )}
      </div>

      {/* Live chat + cancel */}
      <div className="mt-3 flex gap-2">
        <button
          type="button"
          onClick={() => setShowChat((s) => !s)}
          className="flex-1 rounded-lg border border-gray-300 bg-white py-2.5 text-sm font-semibold text-gray-700"
        >
          {showChat ? 'Hide chat' : '💬 Live chat'}
        </button>
        <button
          type="button"
          onClick={() => {
            setShowChat(false)
            onOpenAdminChat(order)
          }}
          className="flex-1 rounded-lg border border-gray-300 bg-white py-2.5 text-sm font-semibold text-gray-700"
        >
          Message Admin
        </button>
        <button
          type="button"
          onClick={() => setShowCancel((s) => !s)}
          className="flex-1 rounded-lg border border-red-200 bg-white py-2.5 text-sm font-semibold text-red-600"
        >
          Cancel job
        </button>
      </div>

      {showChat && <OrderChat orderId={order} onClose={() => setShowChat(false)} />}

      {showCancel && (
        <form onSubmit={doCancel} className="mt-3 rounded-xl border border-red-200 bg-red-50 p-3 space-y-2">
          <div className="text-sm font-bold text-red-700">Cancel this job?</div>
          <p className="text-xs text-gray-600">
            The customer will see that you cancelled and why.
          </p>
          <input
            type="text"
            value={cancelReason}
            onChange={(e) => setCancelReason(e.target.value)}
            placeholder="Reason for cancelling"
            className="w-full rounded-lg border border-gray-300 px-3 py-2.5 text-sm outline-none focus:border-red-500"
          />
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={busy}
              className="flex-1 rounded-lg bg-red-600 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
            >
              {busy ? 'Cancelling…' : 'Confirm cancel'}
            </button>
            <button
              type="button"
              onClick={() => setShowCancel(false)}
              className="flex-1 rounded-lg border border-gray-300 bg-white py-2.5 text-sm font-semibold text-gray-700"
            >
              Keep job
            </button>
          </div>
        </form>
      )}
    </div>
  )
}

function PastOrderCard({ order }) {
  const pickupAddr = composeAddress(order.pickupAddress, order.pickupLevel, order.pickupUnit)
  const dropoffAddr = composeAddress(order.dropoffAddress, order.dropoffLevel, order.dropoffUnit)
  return (
    <div className="rounded-2xl bg-white border border-gray-200 p-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="text-xs text-gray-500">{order.sgNumber}</div>
          <div className="font-bold">{fmtCents(order.fareCents)}</div>
        </div>
        <span
          className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
            order.status === 'delivered' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'
          }`}
        >
          {statusLabel(order.status)}
        </span>
      </div>
      <div className="mt-2 text-sm text-gray-700">
        {pickupAddr} → {dropoffAddr}
      </div>
      <div className="text-xs text-gray-500 mt-1">
        {vehicleLabel(order.vehicle)} · {order.paymentMethod || '—'}
        {order.createdAt ? ` · ${formatDateTime(order.createdAt)}` : ''}
        {Number(order.erpTotalCents) > 0 &&
          ` · ERP ${fmtCents(order.erpTotalCents)} (collect total ${fmtCents((Number(order.discountedFareCents ?? order.fareCents) || 0) + Number(order.erpTotalCents))})`}
      </div>
      {order.status === 'cancelled' && order.cancelReason && (
        <div className="text-xs text-red-600 mt-1">
          Cancelled{order.cancelledBy ? ` by ${order.cancelledBy}` : ''}: {order.cancelReason}
        </div>
      )}
      {(order.pickupPhotoUrl || order.dropoffPhotoUrl) && (
        <div className="flex gap-3 mt-2 text-xs font-semibold">
          {order.pickupPhotoUrl && (
            <a href={order.pickupPhotoUrl} target="_blank" rel="noreferrer" className="text-brand-600 underline">
              Pickup photo
            </a>
          )}
          {order.dropoffPhotoUrl && (
            <a href={order.dropoffPhotoUrl} target="_blank" rel="noreferrer" className="text-brand-600 underline">
              Delivery photo
            </a>
          )}
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Record tab: Ongoing / Completed / Canceled over real orders.
// Refreshes on open.
// ---------------------------------------------------------------------------

export default function Record({ orders, gps, onChanged, acceptedBanner, highlightJobId, onOpenAdminChat, onRefresh, initialTab = 'ongoing', title = 'My Jobs' }) {
  const [tab, setTab] = useState(initialTab)
  const [localBanner, setLocalBanner] = useState(acceptedBanner || '')

  useEffect(() => {
    setLocalBanner(acceptedBanner || '')
  }, [acceptedBanner])

  useEffect(() => {
    onRefresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const stageRank = { picked_up: 0, arrived: 1, accepted: 2 }
  const ongoing = (orders || [])
    .filter((o) => ['accepted', 'arrived', 'picked_up'].includes(o.status))
    .sort((a, b) =>
      (stageRank[a.status] - stageRank[b.status]) ||
      String(a.acceptedAt || a.createdAt || '').localeCompare(String(b.acceptedAt || b.createdAt || '')),
    )
  const completed = (orders || []).filter((o) => o.status === 'delivered')
  const canceled = (orders || []).filter((o) => o.status === 'cancelled')

  const list = tab === 'ongoing' ? ongoing : tab === 'completed' ? completed : canceled

  return (
    <div className="max-w-2xl mx-auto px-4 py-4 pb-24 space-y-3">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-bold">{title}</h1>
        <button type="button" onClick={onRefresh} className="text-sm font-semibold text-brand-600">
          Refresh
        </button>
      </div>

      {localBanner && (
        <div className="rounded-lg bg-green-50 border border-green-200 px-3 py-2 text-sm text-green-700 flex items-center justify-between gap-2">
          <span>{localBanner}</span>
          <button type="button" onClick={() => setLocalBanner('')} className="font-semibold underline shrink-0">
            Dismiss
          </button>
        </div>
      )}

      <div className="grid grid-cols-3 gap-1 rounded-xl bg-gray-200 p-1">
        {[
          { key: 'ongoing', label: `Ongoing (${ongoing.length}/3)` },
          { key: 'completed', label: `Completed (${completed.length})` },
          { key: 'canceled', label: `Canceled (${canceled.length})` },
        ].map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTab(t.key)}
            className={`rounded-lg py-2 text-xs font-bold ${
              tab === t.key ? 'bg-white text-gray-900 shadow' : 'text-gray-600'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {list.length === 0 && (
        <div className="rounded-2xl bg-white border border-gray-200 p-5 text-center text-sm text-gray-500">
          {tab === 'ongoing'
            ? 'No jobs in progress. Accepted jobs appear here.'
            : tab === 'completed'
              ? 'No completed deliveries yet.'
              : 'No cancelled jobs.'}
        </div>
      )}

      {tab === 'ongoing' &&
        list.map((o) => (
          <WorkingCard
            key={o.id}
            order={o}
            gps={gps}
            highlighted={highlightJobId === o.id}
            onChanged={onChanged}
            onOpenAdminChat={onOpenAdminChat}
          />
        ))}
      {tab !== 'ongoing' && list.map((o) => <PastOrderCard key={o.id} order={o} />)}
    </div>
  )
}
