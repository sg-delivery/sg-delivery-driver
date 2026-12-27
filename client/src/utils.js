// Small shared helpers: money, vehicles, speeds, units, labels.

export const fmtCents = (cents) => `S$${(Number(cents || 0) / 100).toFixed(2)}`
export const fmtDollars = (dollars) => `S$${Number(dollars || 0).toFixed(2)}`

export const SPEED_MULTIPLIERS = { priority: 1.4, regular: 1.0, pooling: 0.775 }
export const SPEED_LABELS = {
  priority: 'Priority',
  regular: 'Regular',
  pooling: 'Pooling',
}
export const SPEED_DESCRIPTIONS = {
  priority: 'Match faster for quick deliveries',
  regular: 'Standard delivery',
  pooling: 'Pick up within 2h, deliver within 4h',
}

export function composeUnit(level, unit) {
  const l = String(level || '').trim()
  const u = String(unit || '').trim()
  if (l && u) return `#${l}-${u}`
  if (u) return `#${u}`
  if (l) return `Level ${l}`
  return ''
}

export function composeAddress(address, level, unit) {
  const u = composeUnit(level, unit)
  return u ? `${address} ${u}` : address
}

// Short area for the on-duty job list, e.g. "Tampines" from
// "Blk 123 Tampines St 11, Singapore 521123".
export function shortArea(address) {
  const a = String(address || '').trim()
  if (!a) return ''
  const first = a.split(',')[0].trim()
  // Drop a leading "Blk 123 " style prefix where possible.
  const m = first.match(/^(?:Blk\s+\S+|Block\s+\S+|No\.?\s*\S+)\s+(.+)$/i)
  return (m ? m[1] : first).slice(0, 40)
}

export const VEHICLES = [
  { key: 'ebike', label: 'E-bike', base: 800, note: 'Small parcel only' },
  { key: 'courier', label: 'Courier', base: 800, note: '' },
  { key: 'car', label: 'Car', base: 1300, note: '' },
  { key: 'mpv', label: 'MPV', base: 1800, note: 'Weight < 25 kg' },
  { key: 'van17', label: 'Van 1.7m', base: 2800, note: '' },
  { key: 'van24', label: 'Van 2.4m', base: 3800, note: '' },
  { key: 'lorry10', label: 'Lorry 10ft', base: 4500, note: '' },
  { key: 'lorry14', label: 'Lorry 14ft', base: 6500, note: '' },
  { key: 'lorry24', label: 'Lorry 24ft', base: 9500, note: '' },
  { key: 'bike_towing', label: 'Bike Towing', base: 5000, note: '' },
  { key: 'car_towing', label: 'Car Towing', base: 8000, note: '' },
]

export const VEHICLE_LABELS = Object.fromEntries(VEHICLES.map((v) => [v.key, v.label]))

export function vehicleLabel(key) {
  return VEHICLE_LABELS[key] || key || '—'
}

// Singapore banks for the bank-name dropdown: DBS, POSB, OCBC and UOB
// first, then other major local and international banks, then "Other".
export const SG_BANKS = [
  'DBS',
  'POSB',
  'OCBC',
  'UOB',
  'Citibank',
  'HSBC',
  'Standard Chartered',
  'Maybank',
  'CIMB',
  'Bank of China',
  'ICBC',
  'Bank of America',
  'BNP Paribas',
  'Deutsche Bank',
  'JPMorgan Chase',
  'RHB',
  'Bank of Singapore',
  'State Bank of India',
  'Other',
]

export const STATUS_LABELS = {
  searching: 'Searching for driver',
  accepted: 'Driver assigned',
  arrived: 'Arrived at pickup',
  picked_up: 'Picked up — on the way',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
}

export function statusLabel(status) {
  return STATUS_LABELS[status] || status || '—'
}

export function formatDateTime(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleString('en-SG', {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  })
}

export function formatDate(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString('en-SG', { day: 'numeric', month: 'short', year: 'numeric' })
}

// Haversine distance in km between two lat/lng points.
export function distanceKm(lat1, lng1, lat2, lng2) {
  if (
    lat1 === null || lat1 === undefined || lng1 === null || lng1 === undefined ||
    lat2 === null || lat2 === undefined || lng2 === null || lng2 === undefined
  ) {
    return null
  }
  const R = 6371
  const dLat = ((Number(lat2) - Number(lat1)) * Math.PI) / 180
  const dLng = ((Number(lng2) - Number(lng1)) * Math.PI) / 180
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((Number(lat1) * Math.PI) / 180) *
      Math.cos((Number(lat2) * Math.PI) / 180) *
      Math.sin(dLng / 2) * Math.sin(dLng / 2)
  return 2 * R * Math.asin(Math.sqrt(a))
}

// GPS directions (2026-12-23 fix): coordinates first — the booking's
// exact pickup/drop-off pin — because a typed address with level/unit
// can send Google Maps to the wrong place or nowhere. Address fallback
// gets ", Singapore" so it cannot match another country. These are
// plain https links: the Android wrapper intercepts google.com/maps
// and waze.com and opens the real Maps/Waze app externally (loading
// them inside the WebView failed with the "No connection" screen).
function validCoord(lat, lng) {
  const la = Number(lat)
  const ln = Number(lng)
  return (
    lat !== null && lat !== undefined && lat !== '' &&
    lng !== null && lng !== undefined && lng !== '' &&
    Number.isFinite(la) && Number.isFinite(ln) &&
    la >= -90 && la <= 90 && ln >= -180 && ln <= 180 &&
    !(la === 0 && ln === 0)
  )
}

function destText(address) {
  const a = String(address || '').trim()
  if (!a) return 'Singapore'
  return /singapore/i.test(a) ? a : `${a}, Singapore`
}

export function googleMapsDirUrl(address, lat, lng) {
  const dest = validCoord(lat, lng) ? `${Number(lat)},${Number(lng)}` : destText(address)
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(dest)}&travelmode=driving`
}

export function wazeDirUrl(address, lat, lng) {
  if (validCoord(lat, lng)) {
    return `https://waze.com/ul?ll=${Number(lat)},${Number(lng)}&navigate=yes`
  }
  return `https://waze.com/ul?q=${encodeURIComponent(destText(address))}&navigate=yes`
}

// Platform-worker CPF is calculated on the server (server/cpf.js:
// 2025-2029 table, increased vs MediSave-only cohorts, FEDA, monthly
// thresholds). The client never computes a CPF rate itself — the old
// 2026-only flat rate is gone. These helpers only label what the
// server sent; when the server sends no CPF detail, the UI says the
// estimate is unavailable instead of inventing one.
export function cpfCohortLabel(cohort) {
  if (cohort === 'increased') return 'Increased CPF contributions'
  if (cohort === 'medisave_only') return 'MediSave only (not opted in)'
  return 'CPF cohort not known'
}

export function cpfThresholdLabel(band) {
  switch (band) {
    case 'nil':
      return 'Net earnings at/below the threshold — no CPF this month'
    case 'operator_only':
      return 'Operator contribution only at this net-earnings level'
    case 'phase_in':
      return 'Phase-in band (net earnings S$500–S$750)'
    case 'full':
      return 'Full rate (net earnings above S$750)'
    case 'pre_2025':
      return 'Before the platform-worker CPF scheme (2025)'
    default:
      return ''
  }
}

export function fmtPercent(value) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return '—'
  return `${Number(value)}%`
}

export function ageFromDob(dob) {
  if (!dob) return null
  const d = new Date(dob)
  if (Number.isNaN(d.getTime())) return null
  const now = new Date()
  let age = now.getFullYear() - d.getFullYear()
  const m = now.getMonth() - d.getMonth()
  if (m < 0 || (m === 0 && now.getDate() < d.getDate())) age -= 1
  return age
}

// ---------------------------------------------------------------------------
// Login id: one field accepts an email address OR an SG phone number.
// Phones may be typed with the +65 / 65 country code and spaces or dashes
// ("6585499327", "+65 8549 9327") — those are stripped to the 8-digit
// number the account was registered with. The server already looks an
// account up by phone OR email; this just makes sure the phone arrives
// in the form the server stores.
// ---------------------------------------------------------------------------

export function isEmailLoginId(value) {
  return /^\S+@\S+\.\S+$/.test(String(value || '').trim())
}

export function normalizeLoginId(value) {
  const raw = String(value || '').trim()
  if (isEmailLoginId(raw)) return raw
  let digits = raw.replace(/[\s-]/g, '')
  if (digits.startsWith('+65')) digits = digits.slice(3)
  else if (digits.startsWith('65') && digits.length > 8) digits = digits.slice(2)
  return digits
}

// '' when the input is a usable login id, otherwise the error to show.
export function loginIdError(value) {
  const raw = String(value || '').trim()
  if (!raw) return 'Enter your phone number or email.'
  if (isEmailLoginId(raw)) return ''
  if (/^[89]\d{7}$/.test(normalizeLoginId(raw))) return ''
  return 'Enter a valid phone number (8 digits, starting with 8 or 9) or an email address.'
}
