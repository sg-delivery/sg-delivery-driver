import { useEffect, useState } from 'react'
import AddressField from './AddressField'
import { ErrorBox, inputCls, labelCls, primaryBtn, secondaryBtn } from './Auth'
import { VEHICLES } from './utils'

// ---------------------------------------------------------------------------
// Slide-over panel shell used by the three ≡ side-bar panels.
// ---------------------------------------------------------------------------

export function Panel({ title, onClose, children }) {
  return (
    <div className="fixed inset-0 z-40 flex">
      <div className="flex-1 bg-black/40" onClick={onClose} />
      <div className="w-full max-w-sm bg-white h-full overflow-y-auto nice-scroll shadow-xl">
        <div className="sticky top-0 bg-white border-b border-gray-200 px-4 py-3 flex items-center justify-between z-10">
          <div className="font-bold">{title}</div>
          <button type="button" onClick={onClose} className="text-sm font-semibold text-brand-600">
            Close
          </button>
        </div>
        <div className="p-4 space-y-4">{children}</div>
      </div>
    </div>
  )
}

function ChipGroup({ options, value, onChange, multi = false }) {
  const isActive = (opt) => (multi ? (value || []).includes(opt.value) : value === opt.value)
  const pick = (opt) => {
    if (multi) {
      const cur = value || []
      onChange(cur.includes(opt.value) ? cur.filter((v) => v !== opt.value) : [...cur, opt.value])
    } else {
      onChange(opt.value)
    }
  }
  return (
    <div className="flex flex-wrap gap-2">
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          onClick={() => pick(opt)}
          className={`rounded-full border px-3 py-1.5 text-sm font-semibold ${
            isActive(opt)
              ? 'border-brand-600 bg-brand-600 text-white'
              : 'border-gray-300 bg-white text-gray-700'
          }`}
        >
          {opt.label}
        </button>
      ))}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Order Preferences (from the ≡ side bar). Apply genuinely filters
// Available jobs — the parent stores the prefs and Pickup applies them.
// ---------------------------------------------------------------------------

const DEFAULT_PREFS = {
  serviceTypes: [],
  pickupTime: 'any',
  pickupDistance: 'any',
  totalDistance: 'any',
  locationMode: 'any',
  locationFrom: 'current',
}

export function OrderPreferencesPanel({ prefs, onSave, onClose }) {
  const [local, setLocal] = useState({ ...DEFAULT_PREFS, ...(prefs || {}) })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const set = (key, value) => setLocal((p) => ({ ...p, [key]: value }))

  const apply = async () => {
    setError('')
    setBusy(true)
    try {
      await onSave(local)
      onClose()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Panel title="Order Preferences" onClose={onClose}>
      <ErrorBox error={error} />
      <div>
        <div className={labelCls}>Service type</div>
        <ChipGroup
          multi
          value={local.serviceTypes}
          onChange={(v) => set('serviceTypes', v)}
          options={VEHICLES.map((v) => ({ value: v.key, label: v.label }))}
        />
        <p className="text-xs text-gray-500 mt-1">No type selected means all types.</p>
      </div>
      <div>
        <div className={labelCls}>Pickup time</div>
        <ChipGroup
          value={local.pickupTime}
          onChange={(v) => set('pickupTime', v)}
          options={[
            { value: 'any', label: 'Any time' },
            { value: 'now', label: 'Now' },
            { value: 'later_today', label: 'Later today' },
            { value: 'next_30_days', label: 'Next 30 days' },
          ]}
        />
      </div>
      <div>
        <div className={labelCls}>Distance to pick-up</div>
        <ChipGroup
          value={local.pickupDistance}
          onChange={(v) => set('pickupDistance', v)}
          options={[
            { value: 'any', label: 'Any' },
            { value: '2', label: '2 km' },
            { value: '5', label: '5 km' },
            { value: '10', label: '10 km' },
          ]}
        />
      </div>
      <div>
        <div className={labelCls}>Total distance</div>
        <ChipGroup
          value={local.totalDistance}
          onChange={(v) => set('totalDistance', v)}
          options={[
            { value: 'any', label: 'Any' },
            { value: '5', label: '5 km' },
            { value: '10', label: '10 km' },
            { value: '20', label: '20 km' },
          ]}
        />
      </div>
      <div>
        <div className={labelCls}>Location</div>
        <ChipGroup
          value={local.locationMode}
          onChange={(v) => set('locationMode', v)}
          options={[
            { value: 'any', label: 'All orders' },
            { value: 'immediate', label: 'Immediate orders' },
            { value: 'scheduled', label: 'Scheduled orders' },
          ]}
        />
        <div className="mt-2">
          <ChipGroup
            value={local.locationFrom}
            onChange={(v) => set('locationFrom', v)}
            options={[
              { value: 'current', label: 'From Current location' },
              { value: 'dropoff', label: 'From Final drop-off' },
            ]}
          />
        </div>
      </div>
      <div className="flex gap-2">
        <button type="button" onClick={apply} disabled={busy} className="flex-1 rounded-lg bg-brand-600 py-3 text-sm font-semibold text-white disabled:opacity-50">
          {busy ? 'Applying…' : 'Apply'}
        </button>
        <button
          type="button"
          onClick={() => { setLocal(DEFAULT_PREFS); }}
          className="flex-1 rounded-lg border border-gray-300 py-3 text-sm font-semibold text-gray-700"
        >
          Clear all
        </button>
      </div>
    </Panel>
  )
}

// ---------------------------------------------------------------------------
// Distance sidebar (from the ≡ side bar). Saved per driver.
// ---------------------------------------------------------------------------

const DISTANCE_OPTIONS = [
  { value: 'any', label: 'Any distance' },
  { value: '3', label: 'Within 3 km' },
  { value: '5', label: 'Within 5 km' },
  { value: '10', label: 'Within 10 km' },
  { value: '30plus', label: '30 km and above' },
]

export function DistancePanel({ distance, gpsState, onSave, onClose }) {
  const [value, setValue] = useState(distance || 'any')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const apply = async (v) => {
    setValue(v)
    setError('')
    setBusy(true)
    try {
      await onSave(v)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Panel title="Distance" onClose={onClose}>
      <ErrorBox error={error} />
      <p className="text-sm text-gray-600">
        Filter Available jobs by how far the pickup is from your current location.
      </p>
      {gpsState && (
        <div className="rounded-lg bg-gray-50 border border-gray-200 px-3 py-2 text-xs text-gray-600">
          {gpsState}
        </div>
      )}
      <div className="space-y-2">
        {DISTANCE_OPTIONS.map((opt) => (
          <button
            key={opt.value}
            type="button"
            onClick={() => apply(opt.value)}
            disabled={busy}
            className={`w-full rounded-xl border px-4 py-3 text-left text-sm font-semibold ${
              value === opt.value
                ? 'border-brand-600 bg-orange-50 text-brand-700'
                : 'border-gray-200 bg-white text-gray-700'
            }`}
          >
            {opt.label}
          </button>
        ))}
      </div>
      <button type="button" onClick={onClose} className={secondaryBtn}>
        Done
      </button>
    </Panel>
  )
}

// ---------------------------------------------------------------------------
// Heading home (from the ≡ side bar). The driver sets where they want to
// end up; jobs dropping off within 5 km are shown, nearest first.
// Live OneMap search with suggestions; typed addresses are resolved to
// coordinates on save. No "Use my home address" pill.
// ---------------------------------------------------------------------------

export function HeadingHomePanel({ headingHome, onSave, onClear, onClose }) {
  const [address, setAddress] = useState({
    address: headingHome?.address || '',
    lat: headingHome?.lat ?? null,
    lng: headingHome?.lng ?? null,
  })
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setAddress({
      address: headingHome?.address || '',
      lat: headingHome?.lat ?? null,
      lng: headingHome?.lng ?? null,
    })
  }, [headingHome])

  const save = async () => {
    setError('')
    setNotice('')
    if (!address.address.trim()) {
      setError('Enter the address where you want to end up.')
      return
    }
    setBusy(true)
    try {
      // Typed addresses are resolved to coordinates on save; if the
      // address was typed with no suggestion chosen, coordinates stay
      // null and the filter does not apply until a suggestion is picked.
      await onSave(address.address.trim(), address.lat, address.lng)
      setNotice('Heading home saved. Pickup now shows jobs dropping off within 5 km of it, nearest first.')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const clear = async () => {
    setError('')
    setBusy(true)
    try {
      await onClear()
      setAddress({ address: '', lat: null, lng: null })
      setNotice('Heading home cleared.')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Panel title="Heading home" onClose={onClose}>
      <ErrorBox error={error} />
      {notice && (
        <div className="rounded-lg bg-green-50 border border-green-200 px-3 py-2 text-sm text-green-700">
          {notice}
        </div>
      )}
      <p className="text-sm text-gray-600">
        Set where you want to end up. Pickup will show jobs whose final drop-off is within
        5 km of it, nearest first.
      </p>
      <AddressField
        label="Destination"
        value={address}
        onChange={setAddress}
        placeholder="Type an address"
        alwaysOfferTyped
      />
      {headingHome?.address && (
        <div className="rounded-lg bg-orange-50 border border-orange-200 px-3 py-2 text-sm text-orange-800">
          Currently heading home to: <strong>{headingHome.address}</strong>
        </div>
      )}
      <div className="flex gap-2">
        <button type="button" onClick={save} disabled={busy} className="flex-1 rounded-lg bg-brand-600 py-3 text-sm font-semibold text-white disabled:opacity-50">
          {busy ? 'Saving…' : 'Save destination'}
        </button>
        <button type="button" onClick={clear} disabled={busy} className="flex-1 rounded-lg border border-gray-300 py-3 text-sm font-semibold text-gray-700 disabled:opacity-50">
          Clear
        </button>
      </div>
      <button type="button" onClick={onClose} className={secondaryBtn}>
        Done
      </button>
    </Panel>
  )
}
