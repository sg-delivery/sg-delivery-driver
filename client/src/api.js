// API client for the standalone SG Delivery Driver server.
// Same-origin calls: POST /api/<camelCaseActionName> with a JSON body.
// Responses are {ok:true, ...data} or {ok:false, error:"..."}.
// Display error.error plainly; never invent data.

const API_BASE = '/api'

export async function apiCall(action, body = {}) {
  // 30s cap: no request may spin forever — a stuck call surfaces as an
  // error the user can retry instead of a frozen button (2026-12-07:
  // driver chat sat on "Sending…" for minutes with no timeout anywhere).
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 30000)
  let res
  try {
    res = await fetch(`${API_BASE}/${action}`, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  } catch {
    throw new Error('Could not reach the server. Check your connection and try again.')
  } finally {
    clearTimeout(timer)
  }
  let data
  try {
    data = await res.json()
  } catch {
    throw new Error('The server returned an invalid response.')
  }
  if (!data || data.ok !== true) {
    const err = new Error((data && data.error) || 'Something went wrong. Please try again.')
    if (data && data.retryAfterSeconds) err.retryAfterSeconds = data.retryAfterSeconds
    throw err
  }
  return data
}

// ---- session (localStorage) ----
const TOKEN_KEY = 'sgdd_token'
const DRIVER_KEY = 'sgdd_driver'

export function getToken() {
  return localStorage.getItem(TOKEN_KEY) || ''
}
export function getStoredDriver() {
  try {
    return JSON.parse(localStorage.getItem(DRIVER_KEY) || 'null')
  } catch {
    return null
  }
}
export function saveSession(token, driver) {
  if (token) localStorage.setItem(TOKEN_KEY, token)
  if (driver) localStorage.setItem(DRIVER_KEY, JSON.stringify(driver))
}
export function clearSession() {
  localStorage.removeItem(TOKEN_KEY)
  localStorage.removeItem(DRIVER_KEY)
}

// ---- normalisers (defensive: accept the spec's field names and close aliases) ----

export function normSgNumber(o) {
  const n = o?.sgNumber ?? o?.orderNumber ?? o?.sg ?? o?.number ?? o?.displayNumber
  if (n === undefined || n === null) return ''
  const num = Number(n)
  if (Number.isFinite(num)) return `SG-${String(num).padStart(5, '0')}`
  return String(n).startsWith('SG-') ? String(n) : `SG-${n}`
}

export function normOrder(o) {
  if (!o) return null
  // The server stores the "arrived at pickup" stage as 'at_pickup' in the
  // database; the client calls that stage 'arrived' everywhere, so map it
  // here and every status check below works as designed.
  const status = o.status === 'at_pickup' ? 'arrived' : o.status || ''
  const route = o.route || {}
  const units = o.units || {}
  const pickupAddress =
    o.pickup_address ?? o.pickupAddress ?? route.pickup ?? route.from ?? ''
  const dropoffAddress =
    o.dropoff_address ?? o.dropoffAddress ?? route.dropoff ?? route.to ?? ''
  return {
    raw: o,
    id: o.id,
    // SG rank from the server (shapeOrder.sgId). Kept so every order
    // action can send id + sgId + sgNumber together — Accept on
    // SG-00027 failed with "That order number is not valid" when only
    // the raw id was sent and the server could not parse it.
    sgId: o.sgId ?? o.sg_id ?? null,
    sgNumber: normSgNumber(o),
    status,
    createdAt: o.created_at ?? o.createdAt ?? '',
    acceptedAt: o.accepted_at ?? o.acceptedAt ?? '',
    pickedUpAt: o.picked_up_at ?? o.pickedUpAt ?? '',
    pickupAt: o.pickup_at ?? o.pickupAt ?? o.scheduled_at ?? o.scheduledAt ?? '',
    scheduledAt: o.scheduled_at ?? o.scheduledAt ?? '',
    pickupAddress,
    dropoffAddress,
    pickupLevel: o.pickup_level ?? o.pickupLevel ?? units.pickupLevel ?? units.pickup_level ?? '',
    pickupUnit: o.pickup_unit ?? o.pickupUnit ?? units.pickupUnit ?? units.pickup_unit ?? '',
    dropoffLevel: o.dropoff_level ?? o.dropoffLevel ?? units.dropoffLevel ?? units.dropoff_level ?? '',
    dropoffUnit: o.dropoff_unit ?? o.dropoffUnit ?? units.dropoffUnit ?? units.dropoff_unit ?? '',
    pickupLat: o.pickup_lat ?? o.pickupLat ?? route.pickupLat ?? null,
    pickupLng: o.pickup_lng ?? o.pickupLng ?? route.pickupLng ?? null,
    dropoffLat: o.dropoff_lat ?? o.dropoffLat ?? route.dropoffLat ?? null,
    dropoffLng: o.dropoff_lng ?? o.dropoffLng ?? route.dropoffLng ?? null,
    stops: Array.isArray(o.stops) ? o.stops : o.route?.stops || [],
    stopCount: o.stop_count ?? o.stopCount ?? (Array.isArray(o.stops) ? o.stops.length : 0),
    vehicle: o.vehicle ?? (String(o.vehicle_type||'').startsWith('promo15:') ? '' : o.vehicle_type) ?? o.vehicleType ?? '',
    speed: o.delivery_speed ?? o.speed ?? 'regular',
    fareCents: o.fare_cents ?? o.fareCents ?? 0,
    discountCents: o.discountCents ?? 0,
    discountedFareCents: o.discountedFareCents ?? (o.fare_cents ?? o.fareCents ?? 0) - (o.discountCents ?? 0),
    promoCode: o.promoCode ?? '',
    collectCents: o.collectCents ?? null,
    totalCents: o.totalCents ?? null,
    // ERP pass-through: [] / 0 until the server's ERP columns exist.
    erpCharges: Array.isArray(o.erp_charges ?? o.erpCharges) ? (o.erp_charges ?? o.erpCharges) : [],
    erpTotalCents: o.erp_total_cents ?? o.erpTotalCents ?? 0,
    paymentMethod: o.payment_method ?? o.paymentMethod ?? '',
    paymentReference: o.payment_reference ?? o.paymentReference ?? '',
    driverName: o.driver_name ?? o.driverName ?? '',
    driverPhone: o.driver_phone ?? o.driverPhone ?? '',
    driverVehicle: o.driver_vehicle ?? o.driverVehicle ?? '',
    driverPlate: o.driver_plate ?? o.driverPlate ?? '',
    senderName: o.sender_name ?? o.senderName ?? '',
    senderPhone: o.sender_phone ?? o.senderPhone ?? o.sender_contact ?? '',
    recipientName: o.recipient_name ?? o.receiver_name ?? o.recipientName ?? '',
    recipientPhone:
      o.recipient_phone ?? o.receiver_phone ?? o.recipientPhone ?? o.recipient_contact ?? '',
    pickupPhotoUrl: o.pickup_photo_url ?? o.pickupPhotoUrl ?? o.proof_pickup_photo ?? '',
    dropoffPhotoUrl: o.dropoff_photo_url ?? o.dropoffPhotoUrl ?? o.proof_dropoff_photo ?? '',
    distanceKm: o.distance_km ?? o.distanceKm ?? null,
    cancelledBy: o.cancelled_by ?? o.cancelledBy ?? '',
    cancelReason: o.cancel_reason ?? o.cancelReason ?? '',
    refundNeeded: o.refundNeeded ?? o.paymentStatus === 'refund_needed',
    itemDescription: o.item_description ?? o.itemDescription ?? '',
    itemCategory: o.item_category ?? o.itemCategory ?? null,
    notes: o.notes ?? o.booking_notes ?? '',
    // Size / weight / time windows (2026-12-23): server shapeOrder sends
    // these camelCase; without pass-through here the Available Jobs card
    // could never show them.
    itemLengthCm: o.item_length_cm ?? o.itemLengthCm ?? null,
    itemWidthCm: o.item_width_cm ?? o.itemWidthCm ?? null,
    itemHeightCm: o.item_height_cm ?? o.itemHeightCm ?? null,
    itemWeightKg: o.item_weight_kg ?? o.itemWeightKg ?? null,
    pickupWindowStart: o.pickup_window_start ?? o.pickupWindowStart ?? null,
    pickupWindowEnd: o.pickup_window_end ?? o.pickupWindowEnd ?? null,
    deliveryWindowStart: o.delivery_window_start ?? o.deliveryWindowStart ?? null,
    deliveryWindowEnd: o.delivery_window_end ?? o.deliveryWindowEnd ?? null,
  }
}

export function normDriver(d) {
  if (!d) return null
  return {
    raw: d,
    id: d.id,
    fullName: d.full_name ?? d.fullName ?? d.name ?? '',
    surname: d.surname ?? '',
    gender: d.gender ?? '',
    dateOfBirth: d.date_of_birth ?? d.dateOfBirth ?? '',
    email: d.email ?? '',
    phone: d.phone ?? '',
    homeAddress: d.home_address ?? d.homeAddress ?? '',
    postalCode: d.postal_code ?? d.postalCode ?? '',
    nricId: d.nric_id ?? d.nricId ?? d.nric ?? '',
    referredBy: d.referred_by ?? d.referredBy ?? '',
    subagentCode: d.subagent_code ?? d.subagentCode ?? '',
    modeOfTransport: d.mode_of_transport ?? d.modeOfTransport ?? d.vehicle ?? '',
    plateNumber: d.plate_number ?? d.plateNumber ?? d.plate ?? '',
    licences: Array.isArray(d.licences)
      ? d.licences
      : Array.isArray(d.qualified_licences)
        ? d.qualified_licences
        : [],
    jobType: d.job_type ?? d.jobType ?? '',
    bankName: d.bank_name ?? d.bankName ?? '',
    bankAccountNumber: d.bank_account_number ?? d.bankAccountNumber ?? '',
    accountHolderName: d.account_holder_name ?? d.accountHolderName ?? '',
    referralCode: d.referral_code ?? d.referralCode ?? '',
    subagentReferralCode: d.subagent_referral_code ?? d.subagentReferralCode ?? '',
    rating: d.rating ?? d.star_rating ?? null,
    completedJobs: d.completed_jobs ?? d.completedJobs ?? 0,
    onDuty: d.on_duty ?? d.onDuty ?? false,
    // Staff approval. A missing value (older saved session) means
    // approved, so existing drivers keep working.
    approved: d.approved ?? true,
    // Email OTP: missing (older saved session) counts as verified.
    emailVerified: d.emailVerified ?? d.email_verified ?? true,
    // Staff suspension. A missing value (older saved session) means
    // not suspended, so existing drivers keep working.
    suspended: d.suspended ?? false,
    suspendedReason: d.suspended_reason ?? d.suspendedReason ?? '',
    // Platform-worker CPF (server cpf.js). Missing (older saved
    // session / pre-SQL columns) reads as not opted in.
    cpfOptIn: d.cpf_opt_in ?? d.cpfOptIn ?? false,
    cpfOptInAt: d.cpf_opt_in_at ?? d.cpfOptInAt ?? null,
  }
}

export function normMessage(m) {
  if (!m) return null
  const rawSender = m.sender ?? m.sender_role ?? m.senderRole ?? ''
  // Drivers must never be told the AI replies: automatic replies are
  // presented as plain "Admin" on the driver side.
  const sender =
    rawSender === 'admin' || rawSender === 'assistant' || rawSender === 'ai'
      ? 'admin'
      : rawSender === 'driver'
        ? 'driver'
        : rawSender === 'customer'
          ? 'customer'
          : 'admin'
  return {
    id: m.id,
    sender,
    body: m.body ?? m.message ?? '',
    createdAt: m.created_at ?? m.createdAt ?? '',
    hasPhoto: Boolean(m.has_photo ?? m.hasPhoto ?? m.photo_url ?? m.photoUrl),
    photoUrl: m.photo_url ?? m.photoUrl ?? '',
  }
}

export function normAddressResult(r) {
  if (!r) return null
  const lat = r.lat ?? r.latitude ?? r.LATITUDE
  const lng = r.lng ?? r.lon ?? r.longitude ?? r.LONGITUDE
  return {
    title: r.title ?? r.name ?? r.address ?? r.ADDRESS ?? '',
    detail: r.detail ?? r.subtitle ?? r.road ?? r.ROAD ?? r.postal ?? '',
    lat: lat !== undefined && lat !== null ? Number(lat) : null,
    lng: lng !== undefined && lng !== null ? Number(lng) : null,
  }
}

export function normJobTypes(d) {
  if (!d) return { unlocked: [], enabled: [] }
  const jt = d.jobTypes ?? d.job_types ?? d
  if (Array.isArray(jt)) {
    // [{key, unlocked, enabled}] form
    return {
      unlocked: jt.filter((t) => t.unlocked !== false).map((t) => t.key ?? t.type ?? t),
      enabled: jt.filter((t) => t.enabled).map((t) => t.key ?? t.type ?? t),
    }
  }
  return {
    unlocked: Array.isArray(d.unlocked)
      ? d.unlocked
      : Array.isArray(d.job_types_unlocked)
        ? d.job_types_unlocked
        : [],
    enabled: Array.isArray(d.enabled)
      ? d.enabled
      : Array.isArray(d.job_types_enabled)
        ? d.job_types_enabled
        : [],
  }
}

export function normWallet(d) {
  if (!d) return null
  const w = d.wallet ?? d
  return {
    earnedCents: w.earned_cents ?? w.earnedCents ?? 0,
    bonusCents: w.bonus_cents ?? w.bonusCents ?? 0,
    availableCents: w.available_cents ?? w.availableCents ?? 0,
    completedJobs: w.completed_jobs ?? w.completedJobs ?? 0,
    totalFaresCents: w.total_fares_cents ?? w.totalFaresCents ?? 0,
    pendingCents: w.pending_cents ?? w.pendingCents ?? w.pendingWithdrawalsCents ?? 0,
    paidCents: w.paid_cents ?? w.paidCents ?? w.paidWithdrawalsCents ?? 0,
    // CPF / cash (server cpf.js). Null when the server cannot compute
    // CPF (date of birth not on file) or is an older server — the UI
    // must say so, never substitute a client-side rate.
    cashCollectedCents: w.cashCollectedCents ?? w.cash_collected_cents ?? null,
    erpCents: w.erpCents ?? w.erp_cents ?? null,
    cpfReserveCents: w.cpfReserveCents ?? w.cpf_reserve_cents ?? null,
    cpfBlockedCents: w.cpfBlockedCents ?? w.cpf_blocked_cents ?? null,
    // Real withdrawal cap after the CPF hold. Older server without the
    // hold: fall back to available-after-CPF, then raw available.
    withdrawableCents: w.withdrawableCents ?? w.withdrawable_cents
      ?? w.availableAfterCpfCents ?? w.available_after_cpf_cents
      ?? w.available_cents ?? w.availableCents ?? 0,
    availableAfterCpfCents: w.availableAfterCpfCents ?? w.available_after_cpf_cents ?? null,
    cpf: w.cpf ?? null,
  }
}

export function normWithdrawal(w) {
  if (!w) return null
  return {
    id: w.id,
    amountCents: w.amount_cents ?? w.amountCents ?? 0,
    status: w.status || '',
    bankName: w.bank_name ?? w.bankName ?? '',
    bankAccountNumber: w.bank_account_number ?? w.bankAccountNumber ?? '',
    createdAt: w.created_at ?? w.createdAt ?? '',
    paidAt: w.paid_at ?? w.paidAt ?? '',
  }
}

// ---- action wrappers ----

export const getSupabaseSettings = () => apiCall('getSupabaseSettings', {})
export const saveSupabaseKey = (key) => apiCall('saveSupabaseKey', { key })

export const loginDriver = (loginId, password) => apiCall('loginDriver', { loginId, password })
export const registerDriver = (body) => apiCall('registerDriver', body)
export const sendDriverEmailOtp = (token) => apiCall('sendDriverEmailOtp', { token })
export const verifyDriverEmailOtp = (token, code) =>
  apiCall('verifyDriverEmailOtp', { token, code })
export const requestPasswordReset = (loginId) =>
  apiCall('requestPasswordReset', { loginId })
export const completePasswordReset = (token, newPassword) =>
  apiCall('completePasswordReset', { token, newPassword })
export const logoutDriver = (token) => apiCall('logoutDriver', { token })
export const deleteDriverAccount = (token, password) =>
  apiCall('deleteDriverAccount', { token, password })
export const getDriverProfile = (token) => apiCall('getDriverProfile', { token })
export const listDriverDocuments = (token) => apiCall('listDriverDocuments', { token })
export const uploadDriverDocument = (token, docType, payload) =>
  apiCall('uploadDriverDocument', { token, docType, ...payload })
export const saveDriverBank = (token, bankName, bankAccountNumber, accountHolderName) =>
  apiCall('saveDriverBank', { token, bankName, bankAccountNumber, accountHolderName })

export const listOrders = (token, limit = 100) => apiCall('listOrders', { token, limit })

// Every order action sends the full reference — database id AND SG
// rank/number — so the server can resolve the job whichever shape the
// id takes (number, numeric string, uuid, or missing). Sending only
// the raw id broke Accept on SG-00027 ("That order number is not
// valid"). Accepts a normOrder object or a bare id for old callers.
export function orderRef(orderOrId) {
  if (orderOrId && typeof orderOrId === 'object') {
    return {
      id: orderOrId.id ?? null,
      sgId: orderOrId.sgId ?? null,
      sgNumber: orderOrId.sgNumber || null,
    }
  }
  return { id: orderOrId ?? null, sgId: null, sgNumber: null }
}

export const acceptOrder = (token, order) =>
  apiCall('acceptOrder', { token, ...orderRef(order) })
export const advanceOrder = (token, order, stage) =>
  apiCall('advanceOrder', { token, ...orderRef(order), stage })
export const uploadPickupPhoto = (token, order, photoBase64) =>
  apiCall('uploadPickupPhoto', { token, ...orderRef(order), photoBase64 })
export const uploadDeliveryPhoto = (token, order, photoBase64) =>
  apiCall('uploadDeliveryPhoto', { token, ...orderRef(order), photoBase64 })
export const cancelDriverOrder = (token, order, reason) =>
  apiCall('cancelDriverOrder', { token, ...orderRef(order), reason })
export const listOrderMessages = (token, order) =>
  apiCall('listOrderMessages', { token, orderId: orderRef(order).id, ...orderRef(order) })
export const sendOrderMessage = (token, order, body) =>
  apiCall('sendOrderMessage', { token, orderId: orderRef(order).id, ...orderRef(order), body })

export const getDriverJobTypes = (token) => apiCall('getDriverJobTypes', { token })
export const saveDriverJobTypes = (token, enabled) =>
  apiCall('saveDriverJobTypes', { token, enabled })
export const getDriverPreferences = (token) => apiCall('getDriverPreferences', { token })
export const saveDriverPreferences = (token, prefs) =>
  apiCall('saveDriverPreferences', { token, prefs })
export const saveDriverDistance = (token, distance) =>
  apiCall('saveDriverDistance', { token, distance })
export const getDriverDistance = (token) => apiCall('getDriverDistance', { token })
export const saveHeadingHome = (token, address, lat, lng) =>
  apiCall('saveHeadingHome', { token, address, lat, lng })
export const getHeadingHome = (token) => apiCall('getHeadingHome', { token })
export const saveDriverLocation = (token, lat, lng) =>
  apiCall('saveDriverLocation', { token, lat, lng })
export const setDriverDuty = (token, onDuty) => apiCall('setDriverDuty', { token, onDuty })
export const addErpCharge = (token, order, amountCents, gantryId) =>
  apiCall('addErpCharge', { token, ...orderRef(order), amountCents, gantryId })
export const listErpGantries = (token) => apiCall('listErpGantries', { token })

export const getDriverWallet = (token) => apiCall('getDriverWallet', { token })
export const getDriverPromotion = (token) => apiCall('getDriverPromotion', { token })
export const requestWithdrawal = (token, amountCents) =>
  apiCall('requestWithdrawal', { token, amountCents })
export const getDriverStatements = (token, period) =>
  apiCall('getDriverStatements', { token, period })
export const listWithdrawals = (token) => apiCall('listWithdrawals', { token })

export const getDriverAdminChat = (token) => apiCall('getDriverAdminChat', { token })
export const sendDriverAdminMessage = (token, body) =>
  apiCall('sendDriverAdminMessage', { token, body })
export const uploadDriverAdminPhoto = (token, photoBase64, filename, caption) =>
  apiCall('uploadDriverAdminPhoto', { token, photoBase64, filename, caption })
export const getDriverSupportInbox = (token) => apiCall('getDriverSupportInbox', { token })
export const submitDriverFeedback = (token, rating, message, orderId) =>
  apiCall('submitDriverFeedback', { token, rating, message, orderId })
export const getAiAdminReplies = () => apiCall('getAiAdminReplies', {})
export const setAiAdminReplies = (enabled) => apiCall('setAiAdminReplies', { enabled })

export const searchAddress = (query) => apiCall('searchAddress', { query })
export const reverseGeocode = (lat, lng) => apiCall('reverseGeocode', { lat, lng })

// ---- direct geocoding from the browser ----
// The hosting server's datacenter IP is blocked by Photon/Nominatim, so the
// server search usually comes back empty. The phone asks them directly
// instead — a normal browser request from a real user IP. Only used when
// the server returns no results; never throws, returns [] / null on failure.
const SG_BBOX = '103.59,1.21,104.06,1.49' // minLon,minLat,maxLon,maxLat

export async function photonSearchDirect(query) {
  const q = String(query || '').trim()
  if (q.length < 2) return []
  try {
    const res = await fetch(
      `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=8&bbox=${SG_BBOX}`,
    )
    if (!res.ok) return []
    const data = await res.json()
    if (!data || !Array.isArray(data.features)) return []
    return data.features
      .map((f) => {
        const p = f.properties || {}
        const parts = [p.name, p.street, p.district, p.city].filter(Boolean)
        const title =
          p.name || [p.housenumber, p.street].filter(Boolean).join(' ') || p.street || ''
        const postcode = p.postcode ? `SINGAPORE ${p.postcode}` : 'SINGAPORE'
        const detail = [...parts.slice(1), postcode].filter(Boolean).join(', ')
        const address = [...parts, postcode].filter(Boolean).join(' ')
        const coords = f.geometry ? f.geometry.coordinates : []
        return { title, detail, address, lat: coords[1], lng: coords[0] }
      })
      .filter((r) => r.address && Number.isFinite(r.lat) && Number.isFinite(r.lng))
  } catch {
    return []
  }
}

export async function nominatimReverseDirect(lat, lng) {
  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}&addressdetails=1`,
    )
    if (!res.ok) return null
    const data = await res.json()
    const a = (data && data.address) || {}
    const house = [a.house_number, a.road].filter(Boolean).join(' ')
    const road = a.road || a.suburb || a.neighbourhood || ''
    const postcode = a.postcode ? `SINGAPORE ${a.postcode}` : 'SINGAPORE'
    const address = [house || road, postcode].filter(Boolean).join(' ')
    return { address: address || data.display_name || '', detail: data.display_name || '', lat, lng }
  } catch {
    return null
  }
}

export const getDriverRoute = (token, points) => apiCall('getDriverRoute', { token, points })
