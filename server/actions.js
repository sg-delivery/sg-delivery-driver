// All 40 API actions (SPEC §5). Every action is POST /api/<camelCaseName>
// with a JSON body, returning {ok:true, ...} or {ok:false, error:"..."}.
// No getQuote / createOrder / HitPay action exists here: the driver never
// quotes or creates an order and never takes a card payment (SPEC §0, §12).
const crypto = require('crypto');
const sb = require('./supabase');
const autoCancel = require('./auto-cancel');
const store = require('./store');
const auth = require('./auth');
const search = require('./search');
const ai = require('./ai');
const holding = require('./holding-reply');
const { createPasswordReset } = require('./password-reset');
const erp = require('./erp');
const promotion = require('./promotion');
const cpf = require('./cpf');
const { createEmailOtp, emailVerificationRequired } = require('./email-otp');

// Driver sign-up email OTP (2026-12-24): same Resend env as the
// secure password reset. db adapter over this app's Supabase client.
const emailOtp = createEmailOtp({
  db: {
    select: (table, query) => sb.get(table, query),
    insert: (table, row) => sb.post(table, row),
    update: (table, row, query) => sb.patch(table, row, query),
    remove: (table, query) => sb.del(table, query),
  },
});

function err(message, status = 400) {
  const e = new Error(message);
  e.status = status;
  throw e;
}

function requireFields(body, fields) {
  for (const f of fields) {
    if (body[f] === undefined || body[f] === null || String(body[f]).trim() === '') {
      err(`Please fill in ${f}.`);
    }
  }
}


const autoCancelAdapter = {
  listSearching: () => sb.get('delivery_orders', {
    select: 'id,status,created_at,scheduled_at,pickup_at,pickup_window_start,pickup_window_end,driver_phone,driver_name,accepted_at,payment_method,payment_status',
    status: 'eq.searching', order: 'created_at.asc', limit: '1000',
  }),
  cancelIfSearching: (row, patch) => sb.patch('delivery_orders', patch, {
    id: `eq.${row.id}`, status: 'eq.searching',
  }),
};

function tokenFrom(body) {
  return body.token || body.driverToken || '';
}

// Verify the session server-side and load the driver's full row. Never
// trust a client-supplied driver id.
async function requireDriver(body) {
  const session = await auth.verifySession(tokenFrom(body));
  if (!session) err('Your session has expired. Please sign in again.', 401);
  const rows = await sb.get('delivery_drivers', {
    select: '*',
    id: `eq.${session.account_id}`,
    limit: '1',
  });
  if (!rows || !rows.length) err('Driver account not found.', 401);
  return { driver: rows[0], session };
}

// Staff approval gate: a new driver cannot work until staff approve
// them in the Staff app. Only an explicit false blocks — a missing
// value is treated as approved, so existing drivers keep working.
function requireApproved(driver) {
  if (driver.approved === false) {
    err('Your account is waiting for approval from our staff. You\'ll be able to go on duty once approved.');
  }
}

// Staff suspension: a suspended driver cannot work until staff
// reinstate them in the Staff app. Only an explicit true blocks — a
// missing value is treated as not suspended, so existing drivers keep
// working.
function requireNotSuspended(driver) {
  if (driver.suspended === true) {
    const reason = (driver.suspended_reason || '').trim();
    err(reason
      ? `Your account is suspended. ${reason}`
      : 'Your account is suspended. Please contact our staff for help.');
  }
}

// Email OTP gate (2026-12-24): a NEW driver must verify their email
// before going online / accepting jobs. Existing drivers are
// grandfathered — the SQL backfills email_verified_at, and a row read
// before the column existed has no such key and is never blocked.
function requireEmailVerified(driver) {
  if (emailVerificationRequired(driver)) {
    err('Please verify your email first. Enter the 6-digit code we emailed you, then you can go online.');
  }
}

async function getDriverRowById(id) {
  const rows = await sb.get('delivery_drivers', {
    select: '*',
    id: `eq.${id}`,
    limit: '1',
  });
  return rows && rows[0] ? rows[0] : null;
}

// --- SG order numbers: creation rank, 1-based, by created_at asc, id asc ---
async function orderIdRank() {
  const rows = await sb.get('delivery_orders', {
    select: 'id',
    order: 'created_at.asc,id.asc',
    limit: '10000',
  });
  const map = new Map();
  (rows || []).forEach((r, i) => map.set(r.id, i + 1));
  return map;
}

function sgNumber(n) {
  return `SG-${String(n).padStart(5, '0')}`;
}

// Parse an SG display number ("SG-00027", "sg-27", 27, "27") to its
// creation rank, or null when it is not one.
function parseSgRank(value) {
  if (value === undefined || value === null || value === '') return null;
  const m = String(value).trim().match(/^(?:SG-)?0*(\d+)$/i);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  return Number.isFinite(n) && n >= 1 ? n : null;
}

// Resolve any order reference the client may send to {uuid, rank}.
// SG-00027 (2026-12-23) failed Accept with "That order number is not
// valid" because the old resolver only accepted a plain number and
// parseInt() choked on the reference it actually received. The client
// now sends id + sgId + sgNumber together (see api.js orderRef), and
// this resolver accepts every shape, in order:
//   1. exact database id — number, numeric string or uuid string,
//      compared as text so bigint-as-string and uuid ids both match;
//   2. SG display number / sgId — the creation rank (SG-00027 -> 27th
//      order), which is what the driver sees on the card;
//   3. legacy plain number treated as rank (old clients).
// Exact id wins over rank: treating a database id as a rank picks the
// wrong order whenever identity ids have gaps (deleted/failed rows).
async function resolveOrderRef(ref) {
  const body = ref && typeof ref === 'object' ? ref : { id: ref };
  const rawId = body.id ?? body.orderId ?? body.order_id;
  const rows = await sb.get('delivery_orders', {
    select: 'id',
    order: 'created_at.asc,id.asc',
    limit: '10000',
  });
  const list = rows || [];
  if (rawId !== undefined && rawId !== null && String(rawId).trim() !== '') {
    const rawText = String(rawId).trim();
    const exactIdx = list.findIndex(
      (r) => String(r.id) === rawText
        || (/^\d+$/.test(rawText) && Number(r.id) === Number(rawText)),
    );
    if (exactIdx >= 0) return { uuid: list[exactIdx].id, rank: exactIdx + 1 };
  }
  const rank = parseSgRank(body.sgNumber ?? body.sg_number)
    ?? parseSgRank(body.sgId ?? body.sg_id)
    ?? (typeof rawId === 'string' && /^SG-/i.test(rawId.trim()) ? parseSgRank(rawId) : null);
  if (rank !== null) {
    const row = list[rank - 1];
    if (!row) err('That order could not be found.');
    return { uuid: row.id, rank };
  }
  const legacyRank = parseSgRank(rawId);
  if (legacyRank !== null && list[legacyRank - 1]) {
    return { uuid: list[legacyRank - 1].id, rank: legacyRank };
  }
  err('That order number is not valid.');
}

async function getOrderByUuid(uuid) {
  const rows = await sb.get('delivery_orders', { select: '*', id: `eq.${uuid}`, limit: '1' });
  if (!rows || !rows.length) err('That order could not be found.');
  return rows[0];
}

// Accept an SG number ("SG-00027" / 27 / "27"), a database id
// (number, numeric string or uuid), or a full {id, sgId, sgNumber}
// reference object from the client.
async function resolveOrderId(orderId) {
  return resolveOrderRef(orderId);
}

// Signed, short-lived photo URL for the client (see supabase.js).
// Path columns win over legacy stored URLs, which are re-signed from
// their path when they point at our bucket.
async function photoUrl(row, urlCol, pathCol, proofCol) {
  const value = row[pathCol] || row[proofCol] || row[urlCol];
  return value ? sb.signedPhotoUrl(value) : null;
}

async function shapeOrder(row, rank) {
  const [pickupPhotoUrl, dropoffPhotoUrl, deliveryPhotoUrl] = await Promise.all([
    photoUrl(row, 'pickup_photo_url', 'pickup_photo_path', 'proof_pickup_photo'),
    photoUrl(row, 'dropoff_photo_url', 'dropoff_photo_path', 'proof_dropoff_photo'),
    photoUrl(row, 'dropoff_photo_url', 'delivery_photo_path', 'proof_dropoff_photo'),
  ]);
  const priceCents = row.price != null ? Math.round(Number(row.price) * 100) : null;
  const fareCents = row.fare_cents != null ? row.fare_cents : priceCents;
  const isCard = String(row.payment_method || '').toLowerCase() === 'card';
  const discountMatch = /^promo15:(?:([A-Z0-9]+):)?(\d+)$/.exec(String(row.vehicle_type || ''));
  const discountCents = discountMatch ? Number(discountMatch[2]) : 0;
  const discountedFareCents = fareCents != null ? fareCents - discountCents : priceCents;
  const cardFeeCents = isCard && priceCents != null && discountedFareCents != null ? Math.max(0, priceCents - discountedFareCents) : 0;
  return {
    id: row.id,
    sgId: rank,
    sgNumber: rank ? sgNumber(rank) : null,
    status: row.status,
    pickupAddress: row.pickup_address,
    dropoffAddress: row.dropoff_address,
    pickupLevel: row.pickup_level,
    pickupUnit: row.pickup_unit,
    dropoffLevel: row.dropoff_level,
    dropoffUnit: row.dropoff_unit,
    pickupLat: row.pickup_lat,
    pickupLng: row.pickup_lng,
    dropoffLat: row.dropoff_lat,
    dropoffLng: row.dropoff_lng,
    stops: row.stops || [],
    vehicle: row.vehicle,
    deliverySpeed: row.delivery_speed || 'regular',
    fareCents,
    originalFareCents: fareCents,
    discountCents,
    discountedFareCents,
    promoCode: discountCents > 0 ? (discountMatch && discountMatch[1] ? discountMatch[1] : 'NEWYEAR15') : '',
    collectCents: isCard ? 0 : discountedFareCents,
    cardFeeCents,
    totalCents: priceCents,
    price: row.price,
    paymentMethod: row.payment_method,
    paymentGateway: row.payment_gateway,
    paymentReference: row.payment_reference,
    paymentStatus: row.payment_status,
    refundNeeded: row.payment_status === 'refund_needed',
    cardBrand: row.card_brand,
    cardLast4: row.card_last4,
    customerName: row.customer_name,
    customerPhone: row.customer_phone,
    senderName: row.sender_name,
    senderPhone: row.sender_phone,
    recipientName: row.recipient_name || row.receiver_name,
    recipientPhone: row.recipient_phone || row.receiver_phone,
    driverName: row.driver_name,
    driverPhone: row.driver_phone,
    driverVehicle: row.driver_vehicle,
    driverPlate: row.driver_plate,
    pickupPhotoUrl,
    dropoffPhotoUrl,
    deliveryPhotoUrl,
    pickupPhotoPath: row.pickup_photo_path,
    deliveryPhotoPath: row.delivery_photo_path,
    distanceKm: row.distance_km,
    estimatedTime: row.estimated_time,
    // ERP pass-through (added by supabase-schema-delivery-erp.sql, which
    // Jayson has not run yet): defaults [] / 0 until the columns exist,
    // so older rows and a not-yet-migrated database keep displaying.
    // ERP is added on top of the fare and goes 100% to the driver; it
    // never enters the fare split.
    erpCharges: Array.isArray(row.erp_charges) ? row.erp_charges : [],
    erpTotalCents: row.erp_total_cents != null ? row.erp_total_cents : 0,
    itemDescription: row.item_description || null,
    itemCategory: row.item_category || null,
    notes: row.notes || row.booking_notes || null,
    scheduledAt: row.scheduled_at,
    pickupAt: row.pickup_at,
    itemLengthCm: row.item_length_cm ?? null,
    itemWidthCm: row.item_width_cm ?? null,
    itemHeightCm: row.item_height_cm ?? null,
    itemWeightKg: row.item_weight_kg ?? null,
    pickupWindowStart: row.pickup_window_start ?? null,
    pickupWindowEnd: row.pickup_window_end ?? null,
    deliveryWindowStart: row.delivery_window_start ?? null,
    deliveryWindowEnd: row.delivery_window_end ?? null,
    acceptedAt: row.accepted_at,
    pickedUpAt: row.picked_up_at,
    deliveredAt: row.delivered_at,
    cancelledBy: row.cancelled_by,
    cancelReason: row.cancel_reason,
    createdAt: row.created_at,
  };
}

// --- Vehicle catalogue keys -------------------------------------------------
// Eleven types: E-bike, Courier, Car, MPV, Van 1.7m, Van 2.4m, Lorry 10ft,
// Lorry 14ft, Lorry 24ft, Bike Towing, Car Towing. Catalogue keys (shared
// with the customer app): ebike, courier, car, mpv, van17, van24, lorry10, lorry14,
// lorry24, bike_towing, car_towing. LIVE SURPRISE: the driver
// job_types_enabled / job_types_unlocked arrays use "motorcycle" where the
// order `vehicle` column uses "courier" (verified live 2026-12-01: driver
// 2 has "motorcycle" in both arrays). Every comparison below maps through
// this normaliser so the two spellings agree.
const JOB_TYPE_KEYS = ['ebike', 'motorcycle', 'car', 'mpv', 'van17', 'van24', 'lorry10', 'lorry14', 'lorry24', 'bike_towing', 'car_towing'];

function normalizeVehicleKey(value) {
  if (value === undefined || value === null) return null;
  const v = String(value).trim().toLowerCase().replace(/[\s_-]+/g, '');
  const map = {
    ebike: 'ebike',
    pab: 'ebike',
    courier: 'motorcycle',
    motorcycle: 'motorcycle',
    bike: 'motorcycle',
    car: 'car',
    mpv: 'mpv',
    van17: 'van17',
    van1point7m: 'van17',
    van17m: 'van17',
    van24: 'van24',
    van2point4m: 'van24',
    van24m: 'van24',
    lorry10: 'lorry10',
    lorry10ft: 'lorry10',
    lorry14: 'lorry14',
    lorry14ft: 'lorry14',
    lorry24: 'lorry24',
    lorry24ft: 'lorry24',
    biketowing: 'bike_towing',
    cartowing: 'car_towing',
  };
  if (map[v]) return map[v];
  // "Van 1.7m" -> "van17m" after strip is "van1.7m" (dots survive the
  // replace above); handle dotted forms explicitly.
  const dotted = String(value).trim().toLowerCase();
  if (/van\s*1\.7/.test(dotted)) return 'van17';
  if (/van\s*2\.4/.test(dotted)) return 'van24';
  if (/lorry\s*10/.test(dotted)) return 'lorry10';
  if (/lorry\s*14/.test(dotted)) return 'lorry14';
  if (/lorry\s*24/.test(dotted)) return 'lorry24';
  if (/bike/.test(dotted) && /tow/.test(dotted)) return 'bike_towing';
  if (/car/.test(dotted) && /tow/.test(dotted)) return 'car_towing';
  return null;
}

// The live driver rows store mode_of_transport in mixed case ("MPV",
// "car"). Normalise to the job-type key; fall back to the raw lowercased
// value when it matches nothing (so an unknown type at least round-trips).
function modeToJobKey(mode) {
  const key = normalizeVehicleKey(mode);
  if (key) return key;
  const raw = String(mode || '').trim().toLowerCase();
  return raw || null;
}

// --- Wallet / earnings ------------------------------------------------------
// Driver keeps 85% of fare − S$0.50 per completed (delivered) order.
// Splits run on fare_cents (fare alone, never the card fee).
function driverShareCents(fareCents) {
  if (fareCents == null) return 0;
  return Math.max(0, Math.round(Number(fareCents) * 0.85) - 50);
}

// --- CPF / cash helpers -----------------------------------------------------
// Gross earnings assumption for CPF (see server/cpf.js): driver share
// (85% of fare - S$0.50) + ERP total + promotion bonuses in the month.
// FEDA is per order by the order's vehicle; a bonus takes the driver's
// mode of transport and is attributed to the month of its period start.
// Cash and card both count as gross; cash already collected by the
// driver does not reduce CPF.
function orderDiscountCents(row) {
  const m = /^promo15:(?:[A-Z0-9]+:)?(\d+)$/.exec(String((row && row.vehicle_type) || ''));
  return m ? Number(m[1]) : 0;
}

function orderErpCents(row) {
  return row && row.erp_total_cents != null ? Number(row.erp_total_cents) || 0 : 0;
}

function orderGrossCents(row) {
  const fare = row && row.fare_cents != null ? Number(row.fare_cents) : 0;
  return driverShareCents(fare) + orderErpCents(row);
}

// Cash physically collected by the driver on a delivered order: the
// discounted fare on a cash order, plus ERP on every order (ERP is
// collected in cash on delivery even for card orders — see erp.js).
function orderCashCollectedCents(row) {
  const fare = row && row.fare_cents != null ? Number(row.fare_cents) : 0;
  const isCard = String((row && row.payment_method) || '').toLowerCase() === 'card';
  const fareCash = isCard ? 0 : Math.max(0, fare - orderDiscountCents(row));
  return fareCash + orderErpCents(row);
}

function isMissingColumnError(e) {
  return Boolean(e) && (e.code === 'PGRST204'
    || /could not find the .* column|column .* does not exist|schema cache/i.test(String(e.message || '')));
}

// Delivered orders with the columns CPF/wallet maths need. Explicit
// selects fail wholesale when a column does not exist yet (erp_total_cents
// pre-SQL), so fall back to narrower selects instead of breaking the
// wallet. Missing ERP/vehicle then read as 0 / unknown-FEDA, honestly.
async function fetchDeliveredOrders(phone) {
  const selects = [
    'id,fare_cents,vehicle,vehicle_type,payment_method,erp_total_cents,delivered_at,created_at',
    'id,fare_cents,vehicle,vehicle_type,payment_method,delivered_at,created_at',
    'id,fare_cents,vehicle,payment_method,delivered_at,created_at',
    'id,fare_cents,delivered_at,created_at',
  ];
  let lastError = null;
  for (const select of selects) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const rows = await sb.get('delivery_orders', {
        select,
        driver_phone: `eq.${phone}`,
        status: 'eq.delivered',
        order: 'created_at.desc',
        limit: '10000',
      });
      return rows || [];
    } catch (e) {
      if (!isMissingColumnError(e)) throw e;
      lastError = e;
    }
  }
  throw lastError;
}

function cpfOrderRows(delivered) {
  return (delivered || []).map((o) => ({
    dateMs: promotion.parseTimestampMs(o.delivered_at || o.created_at),
    grossCents: orderGrossCents(o),
    vehicle: o.vehicle,
    erpCents: orderErpCents(o),
    cashCollectedCents: orderCashCollectedCents(o),
  }));
}

function cpfBonusRows(bonusRows) {
  return (bonusRows || []).map((b) => ({
    periodStart: String(b.period_start || '').slice(0, 10),
    bonusCents: Number(b.bonus_cents) || 0,
  }));
}

async function computeWallet(driver, nowMs = Date.now()) {
  const phone = driver.phone;
  // Promotion bonuses: credit any finished weekday/weekend periods first
  // (lazy, insert-ignore-duplicates), then add credited bonuses to the
  // available balance. Both steps are guarded in promotion.js — if the
  // promotion tables do not exist yet, bonuses read as 0 and the wallet
  // maths below is exactly as before.
  await promotion.ensureCredits(sb, phone);
  const bonusRows = await promotion.fetchBonusRows(sb, phone);
  const bonusCents = (bonusRows || []).reduce((sum, b) => sum + (Number(b.bonus_cents) || 0), 0);
  const delivered = await fetchDeliveredOrders(phone);
  let earnedCents = 0;
  let totalFaresCents = 0;
  let cashCollectedCents = 0;
  let erpCents = 0;
  for (const o of delivered) {
    const fare = o.fare_cents != null ? Number(o.fare_cents) : 0;
    totalFaresCents += fare;
    earnedCents += driverShareCents(fare);
    cashCollectedCents += orderCashCollectedCents(o);
    erpCents += orderErpCents(o);
  }
  const withdrawals = await sb.get('delivery_withdrawals', {
    select: 'amount_cents,status',
    driver_id: `eq.${driver.id}`,
    limit: '1000',
  });
  let pendingWithdrawalsCents = 0;
  let paidWithdrawalsCents = 0;
  let rejectedWithdrawalsCents = 0;
  for (const w of withdrawals || []) {
    const amount = Number(w.amount_cents) || 0;
    const s = String(w.status || '').toLowerCase();
    if (s === 'pending') pendingWithdrawalsCents += amount;
    else if (s === 'paid') paidWithdrawalsCents += amount;
    else if (s === 'rejected') rejectedWithdrawalsCents += amount;
  }
  // A rejected withdrawal returns its amount to the balance (it is never
  // subtracted). A balance of 0 after withdrawing the full payout is
  // correct, not a bug.
  // availableCents = earnings + bonuses - pending/paid withdrawals.
  // The CPF reserve is then HELD BACK from withdrawals (Jayson approved
  // 2026-12-27: "Yes block CPF withdrawal") — see withdrawableCents
  // below. Cash already collected is still not deducted here (separate
  // policy), and ERP is not added to availableCents.
  const availableCents = earnedCents + bonusCents - pendingWithdrawalsCents - paidWithdrawalsCents;

  // Reserve estimate = worker CPF share for the previous + current
  // calendar months (no submission ledger exists yet, so older months
  // are not reserved here). Null when the driver's date of birth is not
  // on file — shown honestly, never as a computed S$0.
  const currentMonthKey = cpf.monthKeyFromMs(nowMs);
  const previousMonthKey = cpf.addMonthsToKey(currentMonthKey, -1);
  const buckets = cpf.aggregateMonthlyEarnings({
    orders: cpfOrderRows(delivered),
    bonuses: cpfBonusRows(bonusRows),
    driverMode: driver.mode_of_transport,
  });
  const cpfByMonth = cpf.calculateCpfByMonth(buckets, driver, [previousMonthKey, currentMonthKey]);
  const currentMonthCpf = cpfByMonth[currentMonthKey];
  const previousMonthCpf = cpfByMonth[previousMonthKey];
  const cpfReserveCents = cpf.cpfReserveCents([previousMonthCpf, currentMonthCpf]);
  // Withdrawal cap after the CPF hold. Unknown reserve (no date of
  // birth on file) blocks withdrawal until admin records the DOB, so
  // the worker CPF share can never be cashed out by mistake.
  const cpfHold = cpf.withdrawableAfterCpfReserve(availableCents, cpfReserveCents);
  const withdrawableCents = cpfHold.withdrawableCents;

  return {
    earnedCents,
    bonusCents,
    availableCents,
    completedJobs: delivered.length,
    totalFaresCents,
    pendingWithdrawalsCents,
    paidWithdrawalsCents,
    rejectedWithdrawalsCents,
    // All-time cash the driver has physically collected (see
    // orderCashCollectedCents). Display only; not deducted above.
    cashCollectedCents,
    erpCents,
    cpfReserveCents,
    cpfBlockedCents: cpfHold.cpfBlockedCents,
    withdrawableCents,
    availableAfterCpfCents: withdrawableCents,
    cpf: {
      available: Boolean(currentMonthCpf && currentMonthCpf.available),
      reason: currentMonthCpf ? currentMonthCpf.reason : 'date_of_birth_not_on_file',
      cohort: currentMonthCpf ? currentMonthCpf.cohort : null,
      cpfOptIn: driver.cpf_opt_in === true,
      cpfOptInAt: driver.cpf_opt_in_at || null,
      dateOfBirth: driver.date_of_birth || null,
      reserveCents: cpfReserveCents,
      reserveMonths: [previousMonthKey, currentMonthKey],
      previousMonth: previousMonthCpf,
      currentMonth: currentMonthCpf,
      reserveIsDisplayOnly: false,
      withdrawalCapUnchanged: false,
      reserveKnown: cpfHold.reserveKnown,
      blockedCents: cpfHold.cpfBlockedCents,
      withdrawableCents,
      note: cpfHold.reserveKnown
        ? 'Your CPF reserve (worker share, last + this month) is held back from withdrawals. You can withdraw up to the amount after the CPF reserve. No money is sent to CPF Board by this app yet.'
        : 'Your date of birth is not on file, so your CPF reserve cannot be computed and withdrawals are blocked. Please tell our staff so they can record your date of birth.',
    },
  };
}

// --- Per-driver UI settings (prefs / distance / heading home) --------------
// LIVE FINDING: delivery_drivers has NO column for Order Preferences,
// Distance or Heading-home (verified live 2026-12-01 against the full
// row and the schema files), and no new table/column may be invented.
// These three settings are therefore parked in the server store keyed by
// driver id (see store.js / README) until a `preferences` column exists
// on delivery_drivers. No account, order, wallet or bank data lives here.
function getDriverPrefsBlob(driverId) {
  const all = store.get('driver_preferences') || {};
  return all[String(driverId)] || {};
}

function saveDriverPrefsBlob(driverId, patch) {
  const all = { ...(store.get('driver_preferences') || {}) };
  all[String(driverId)] = { ...(all[String(driverId)] || {}), ...patch };
  store.save({ driver_preferences: all });
  return all[String(driverId)];
}

const DEFAULT_PREFERENCES = {
  serviceTypes: 'all',
  pickupTime: 'any',
  distanceToPickup: 'any',
  totalDistance: 'any',
  location: 'any',
};

// --- Distances --------------------------------------------------------------
function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2)
    + Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180)
    * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.asin(Math.sqrt(a));
}

// delivery_driver_locations.driver_id is a uuid-typed column; the live
// rows carry the driver's bigint id zero-padded into uuid form, e.g.
// driver 2 -> "00000000-0000-0000-0000-000000000002" (verified live).
function driverLocationUuid(driverId) {
  return `00000000-0000-0000-0000-${String(driverId).padStart(12, '0')}`;
}

async function getLastDriverLocation(driverId) {
  const rows = await sb.get('delivery_driver_locations', {
    select: 'lat,lng,updated_at',
    driver_id: `eq.${driverLocationUuid(driverId)}`,
    order: 'updated_at.desc',
    limit: '1',
  });
  return rows && rows[0] ? rows[0] : null;
}

// --- Singapore-time helpers (statements) ------------------------------------
const SGT_OFFSET_MS = 8 * 60 * 60 * 1000;

// Start of the SGT calendar day containing `ms` (epoch ms, UTC).
function sgtDayStart(ms) {
  const s = new Date(ms + SGT_OFFSET_MS);
  s.setUTCHours(0, 0, 0, 0);
  return s.getTime() - SGT_OFFSET_MS;
}

function sgtDayEnd(ms) {
  return sgtDayStart(ms) + 24 * 60 * 60 * 1000 - 1;
}

function sgtMonthStart(ms) {
  const s = new Date(ms + SGT_OFFSET_MS);
  s.setUTCDate(1);
  s.setUTCHours(0, 0, 0, 0);
  return s.getTime() - SGT_OFFSET_MS;
}

function sgtMonthEnd(ms) {
  const s = new Date(sgtMonthStart(ms) + SGT_OFFSET_MS);
  s.setUTCMonth(s.getUTCMonth() + 1);
  return s.getTime() - SGT_OFFSET_MS - 1;
}

function parseAnchorDate(dateStr) {
  if (!dateStr) return Date.now();
  const m = String(dateStr).trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return Date.now();
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) - SGT_OFFSET_MS;
}

// Strict YYYY-MM-DD parse for the "kind:date" period form: rejects
// impossible dates ("2026-13-40") instead of letting Date.UTC roll
// them over into another month. Returns epoch ms, or null.
function parseStrictDate(dateStr) {
  const m = String(dateStr || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const ms = Date.UTC(y, mo - 1, d) - SGT_OFFSET_MS;
  const check = new Date(ms + SGT_OFFSET_MS);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
  return ms;
}

// CPF rates/thresholds/FEDA live in server/cpf.js (2025-2029 table,
// increased vs MediSave-only cohorts). The old 2026-only flat worker
// rate on driver share is gone — statements and wallet use cpf.js.

// ============================ Auth / account ============================

async function loginDriver(body) {
  requireFields(body, ['loginId', 'password']);
  const row = await auth.findDriverByLoginId(body.loginId);
  if (!row) err('No account was found for that phone number or email.');
  const hash = auth.hashPassword(row.phone, body.password);
  if (hash !== row.password_hash) err('The password is incorrect. Please try again.', 401);
  const { token } = await auth.createSession(row.id);
  const full = await getDriverRowById(row.id);
  return { driver: auth.publicDriver(full || row), token };
}

function makeReferralCodeBase(fullName, surname) {
  const first = String(fullName || '').trim().split(/\s+/)[0] || '';
  const last = String(surname || '').trim() || String(fullName || '').trim().split(/\s+/).slice(-1)[0] || '';
  const clean = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const a = clean(first);
  const b = clean(last);
  if (a && b && a !== b) return `${a}.${b}`;
  if (a) return a;
  return 'driver';
}

async function referralCodeTaken(code) {
  const inDrivers = await sb.get('delivery_drivers', {
    select: 'id',
    my_referral_code: `eq.${code}`,
    limit: '1',
  });
  if (inDrivers && inDrivers.length) return true;
  const inSubagents = await sb.get('delivery_subagents', {
    select: 'id',
    my_referral_code: `eq.${code}`,
    limit: '1',
  });
  return Boolean(inSubagents && inSubagents.length);
}

async function generateReferralCode(fullName, surname) {
  const base = makeReferralCodeBase(fullName, surname);
  for (let attempt = 0; attempt < 10; attempt++) {
    const digits = String(Math.floor(10000 + Math.random() * 90000));
    const code = `${base}${digits}`;
    // eslint-disable-next-line no-await-in-loop
    if (!(await referralCodeTaken(code))) return code;
  }
  // Extremely unlikely fallback: longer random tail.
  return `${base}${Date.now().toString().slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
}


// --- Driver documents -------------------------------------------------------
// Private bucket `driver-documents` (SQL:
// supabase-schema-delivery-driver-documents.sql). Uploads go through this
// server after the driver's own session check; only the storage path is
// kept in delivery_driver_documents. The Staff server mints short-lived
// signed URLs for the admin viewer. Drivers never receive a URL.
const DRIVER_DOCUMENT_TYPES = {
  profile_photo: 'Profile photo',
  nric_front: 'NRIC / ID — front',
  nric_back: 'NRIC / ID — back',
  licence_front: 'Driving licence — front',
  licence_back: 'Driving licence — back',
  vehicle_insurance: 'Vehicle insurance',
  vehicle_registration: 'Vehicle registration / log card',
  vehicle_photo: 'Vehicle photo (plate visible)',
};
const DOCUMENT_SETUP_MESSAGE = 'Document upload is not set up yet. The admin must run supabase-schema-delivery-driver-documents.sql in Supabase first.';

function isMissingDocumentsTable(e) {
  return /delivery_driver_documents|driver-documents/i.test(String(e && e.message || ''));
}

function sniffDocumentMime(bytes) {
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes.length > 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (bytes.length > 5 && bytes.toString('ascii', 0, 5) === '%PDF-') return 'application/pdf';
  return null;
}

async function storeDriverDocument(driverId, docType, payload) {
  if (!DRIVER_DOCUMENT_TYPES[docType]) err('That document type is not recognised.');
  const bytes = decodePhotoInput(payload && (payload.dataBase64 || payload.photoBase64 || payload));
  if (!bytes) err('No file was received. Please choose the document again.');
  if (bytes.length > 8 * 1024 * 1024) err('That file is too large (max 8 MB).');
  const mimeType = sniffDocumentMime(bytes);
  if (!mimeType) err('Please upload a photo (JPG/PNG) or a PDF.');
  const ext = mimeType === 'application/pdf' ? 'pdf' : mimeType === 'image/png' ? 'png' : mimeType === 'image/webp' ? 'webp' : 'jpg';
  const objectPath = `driver-${driverId}/${docType}.${ext}`;
  try {
    await sb.uploadObject('driver-documents', objectPath, bytes, mimeType);
    const existing = await sb.get('delivery_driver_documents', {
      select: 'id', driver_id: `eq.${driverId}`, doc_type: `eq.${docType}`, limit: '1',
    });
    const row = {
      driver_id: driverId, doc_type: docType, storage_path: objectPath,
      mime_type: mimeType, file_size: bytes.length, uploaded_at: new Date().toISOString(),
    };
    if (existing && existing.length) {
      await sb.patch('delivery_driver_documents', row, { id: `eq.${existing[0].id}` });
    } else {
      await sb.post('delivery_driver_documents', row);
    }
  } catch (e) {
    if (isMissingDocumentsTable(e) || /bucket/i.test(String(e.message || ''))) err(DOCUMENT_SETUP_MESSAGE, 503);
    throw e;
  }
  return { type: docType, label: DRIVER_DOCUMENT_TYPES[docType], uploaded: true };
}

async function driverDocumentStatuses(driverId) {
  let rows = [];
  let setupRequired = false;
  try {
    rows = await sb.get('delivery_driver_documents', {
      select: 'doc_type,uploaded_at', driver_id: `eq.${driverId}`, limit: '50',
    }) || [];
  } catch (e) {
    if (!isMissingDocumentsTable(e)) throw e;
    setupRequired = true;
  }
  const byType = new Map(rows.map((r) => [r.doc_type, r]));
  return {
    setupRequired,
    documents: Object.entries(DRIVER_DOCUMENT_TYPES).map(([type, label]) => ({
      type, label,
      uploaded: byType.has(type),
      uploadedAt: byType.get(type)?.uploaded_at || null,
    })),
  };
}

async function listDriverDocuments(body) {
  const { driver } = await requireDriver(body);
  return driverDocumentStatuses(driver.id);
}

async function uploadDriverDocument(body) {
  const { driver } = await requireDriver(body);
  await storeDriverDocument(driver.id, String(body.docType || ''), body);
  return driverDocumentStatuses(driver.id);
}

async function registerDriver(body, ctx = {}) {
  requireFields(body, ['fullName', 'phone', 'email', 'password', 'modeOfTransport']);
  if (String(body.password).length < 6) err('Your password must be at least 6 characters.');
  const phone = auth.normalizePhone(body.phone);
  const email = auth.normalizeEmail(body.email);
  if (!phone) err('Please enter a phone number.');
  if (!/^\S+@\S+\.\S+$/.test(email)) err('Please enter a valid email address.');
  const jobKey = modeToJobKey(body.modeOfTransport);
  if (!jobKey) err('Please choose a mode of transport.');

  const existing = await sb.get('delivery_drivers', {
    select: 'id,phone,email',
    or: `(phone.eq.${phone},email.eq.${email})`,
    limit: '2',
  });
  if (existing && existing.length) {
    const dup = existing[0];
    err(dup.phone === phone
      ? 'An account with that phone number already exists. Try signing in instead.'
      : 'An account with that email already exists. Try signing in instead.');
  }

  // Subagent join code, when supplied, must match a real subagent code.
  // A wrong code is rejected. When absent, the driver has no subagent.
  let subagentId = null;
  const subagentCode = String(body.subagentCode || '').trim();
  if (subagentCode) {
    const subs = await sb.get('delivery_subagents', {
      select: 'id,code',
      code: `eq.${subagentCode}`,
      limit: '1',
    });
    if (!subs || !subs.length) {
      err('That subagent code was not recognised. Please check it and try again, or leave it blank if you are not joining through a subagent.');
    }
    subagentId = subs[0].id;
  }

  // referredBy is the referrer's referral code, if any. A wrong referral
  // code must not block sign-up — it is stored as given, never validated.
  const referralCode = await generateReferralCode(body.fullName, body.surname);

  const licences = Array.isArray(body.licences)
    ? body.licences
    : (body.licences ? [body.licences] : []);
  const dob = String(body.dateOfBirth || '').trim();

  // Build the insert row. Empty dateOfBirth is OMITTED, not sent as "" —
  // sending an empty string for a date column fails the insert.
  const row = {
    full_name: String(body.fullName).trim(),
    surname: String(body.surname || '').trim(),
    gender: String(body.gender || '').trim(),
    ...(dob ? { date_of_birth: dob } : {}),
    email,
    phone,
    home_address: String(body.homeAddress || '').trim(),
    postal_code: String(body.postalCode || '').trim(),
    nric_id: String(body.nricId || '').trim(),
    my_referral_code: referralCode,
    referred_by: String(body.referredBy || '').trim(),
    mode_of_transport: String(body.modeOfTransport).trim(),
    plate_number: String(body.plateNumber || '').trim(),
    licences,
    job_type: String(body.jobType || '').trim(),
    bank_name: String(body.bankName || '').trim(),
    bank_account_number: String(body.bankAccountNumber || '').trim(),
    account_holder_name: String(body.accountHolderName || '').trim(),
    subagent_id: subagentId,
    // A new driver starts with only their own vehicle type unlocked and
    // ON. The Supabase columns still default to '[]', so the insert must
    // set them explicitly — otherwise a new driver sees no jobs.
    job_types_unlocked: [jobKey],
    job_types_enabled: [jobKey],
    on_duty: false,
    // New drivers wait for staff approval before they can drive.
    // The Staff app approves them; until then the server refuses
    // duty, job lists and accepts (see requireApproved).
    approved: false,
    // New drivers must verify email by OTP before jobs (2026-12-24).
    // Existing drivers were backfilled verified by the SQL.
    email_verified_at: null,
    password_hash: auth.hashPassword(phone, body.password),
  };
  // CPF opt-in (increased-contribution cohort for drivers born before
  // 1995) + email OTP column: either column set may not exist yet
  // (pre-SQL). Try the full insert, retry dropping whichever optional
  // columns the DB rejects, so sign-up never breaks.
  const cpfOptIn = body.cpfOptIn === true || body.cpf_opt_in === true;
  let cpfOptInSaved = false;
  let cpfOptInWarning = null;
  let inserted;
  const fullRow = cpfOptIn
    ? { ...row, cpf_opt_in: true, cpf_opt_in_at: new Date().toISOString() }
    : row;
  try {
    inserted = await sb.post('delivery_drivers', fullRow);
    cpfOptInSaved = cpfOptIn;
  } catch (e) {
    const msg = String((e && e.message) || '');
    if (!/email_verified_at|cpf_opt_in/.test(msg) && !isMissingColumnError(e)) throw e;
    const { email_verified_at: _omitOtp, cpf_opt_in: _omitCpf, cpf_opt_in_at: _omitCpfAt, ...rowWithoutOptional } = fullRow;
    // Keep email_verified_at (OTP gate) if only CPF columns are missing.
    const retryRow = /cpf_opt_in/.test(msg) && !/email_verified_at/.test(msg)
      ? { ...row }
      : rowWithoutOptional;
    inserted = await sb.post('delivery_drivers', retryRow);
    if (cpfOptIn) {
      cpfOptInWarning = 'Your CPF opt-in could not be saved yet. Please tell our staff so they can record it.';
    }
  }
  const created = inserted && inserted[0] ? inserted[0] : await auth.findDriverByLoginId(phone);
  if (!created) err('Your account could not be created. Please try again.');
  const { token } = await auth.createSession(created.id);
  // Documents picked at sign-up upload now that the account exists.
  // A failed document never undoes the account — the driver is told
  // which ones to add later in Profile, and the admin sees them missing.
  const documentWarnings = [];
  const docs = body.documents && typeof body.documents === 'object' ? body.documents : {};
  for (const docType of Object.keys(DRIVER_DOCUMENT_TYPES)) {
    if (!docs[docType]) continue;
    try {
      await storeDriverDocument(created.id, docType, docs[docType]);
    } catch (e) {
      documentWarnings.push(`${DRIVER_DOCUMENT_TYPES[docType]}: ${e.message}`);
    }
  }
  // Email the 6-digit verification code now. A send failure (Resend
  // not configured yet, table SQL not run) never undoes the account —
  // the driver can tap "Resend code" on the verify screen.
  let emailVerification = { required: true, sent: false, message: '' };
  try {
    const sent = await emailOtp.send({
      driver: { ...created, email_verified_at: created.email_verified_at ?? null },
      ip: ctx.ip,
    });
    emailVerification = { required: true, sent: Boolean(sent.sent), message: sent.message || '' };
  } catch (e) {
    emailVerification = { required: true, sent: false, message: e.message };
    console.error('[email-otp] sign-up code not sent:', e.message);
  }
  return {
    driver: auth.publicDriver(created),
    token,
    documentWarnings,
    emailVerification,
    cpfOptIn,
    cpfOptInSaved,
    cpfOptInWarning,
  };
}

async function sendDriverEmailOtp(body, ctx = {}) {
  const { driver } = await requireDriver(body);
  return emailOtp.send({ driver, ip: ctx.ip });
}

async function verifyDriverEmailOtp(body) {
  const { driver } = await requireDriver(body);
  const result = await emailOtp.verify({ driver, code: body.code });
  const full = await getDriverRowById(driver.id);
  return { ...result, driver: auth.publicDriver(full || driver) };
}


// --- Secure email password reset (2026-12-23) ---
// Direct reset (login id + new password, no proof) is DISABLED: anyone
// who knew a phone/email could take over the account. Reset now needs
// the single-use link emailed to the account's registered email.
const passwordReset = createPasswordReset({
  db: {
    select: (t, q) => sb.get(t, q),
    insert: (t, row) => sb.post(t, row),
    update: (t, row, q) => sb.patch(t, row, q),
    remove: (t, q) => sb.del(t, q),
  },
  appName: 'SG Delivery',
  defaultAppUrl: 'https://sg-delivery-driver.onrender.com',
  roles: {
    driver: {
      table: 'delivery_drivers',
      label: 'driver',
      // Separate exact-match queries (never an `or` filter built from
      // user input, which commas/parentheses could bend).
      find: async (db, loginId) => {
        const phone = auth.normalizePhone(loginId);
        const email = auth.normalizeEmail(loginId);
        if (phone) {
          const byPhone = await db.select('delivery_drivers', { select: 'id,phone,email', phone: `eq.${phone}`, limit: '1' });
          if (byPhone && byPhone[0]) return byPhone[0];
        }
        if (email.includes('@')) {
          const byEmail = await db.select('delivery_drivers', { select: 'id,phone,email', email: `eq.${email}`, limit: '1' });
          if (byEmail && byEmail[0]) return byEmail[0];
        }
        return null;
      },
      getById: async (db, id) => {
        const rows = await db.select('delivery_drivers', { select: 'id,phone,email', id: `eq.${id}`, limit: '1' });
        return rows && rows[0] ? rows[0] : null;
      },
      email: (row) => row.email,
      passwordHash: (row, password) => auth.hashPassword(row.phone, password),
    },
  },
});

async function requestPasswordReset(body, ctx) {
  return passwordReset.request({ role: 'driver', loginId: body.loginId, ip: ctx && ctx.ip });
}

async function completePasswordReset(body) {
  return passwordReset.complete({ token: body.token, newPassword: body.newPassword, expectedRole: 'driver' });
}

async function resetDriverPassword() {
  // Disabled 2026-12-23 — see requestPasswordReset above. Old app
  // versions calling this get a plain refusal, never a reset.
  err('Password reset now works by email link. Please update the app, tap Forgot password, and use the link sent to your registered email.', 410);
}

async function logoutDriver(body) {
  const token = tokenFrom(body);
  if (!token) return { loggedOut: true };
  // Signing out also takes the driver off duty.
  const session = await auth.verifySession(token);
  if (session) {
    try {
      await sb.patch('delivery_drivers', { on_duty: false }, { id: `eq.${session.account_id}` });
    } catch (e) { /* account may be gone; logout still succeeds */ }
  }
  await auth.deleteSession(token);
  return { loggedOut: true };
}

async function deleteDriverAccount(body) {
  const { driver } = await requireDriver(body);
  requireFields(body, ['password']);
  const rows = await sb.get('delivery_drivers', {
    select: 'id,phone,password_hash',
    id: `eq.${driver.id}`,
    limit: '1',
  });
  const row = rows && rows[0];
  if (!row) err('Driver account not found.', 401);
  if (auth.hashPassword(row.phone, body.password) !== row.password_hash) {
    err('The password is incorrect. Your account was not deleted.', 401);
  }
  // Refuse while a job is in progress or a withdrawal is still pending.
  const inProgress = await sb.get('delivery_orders', {
    select: 'id,status',
    driver_phone: `eq.${row.phone}`,
    status: 'in.(accepted,at_pickup,picked_up)',
    limit: '1',
  });
  if (inProgress && inProgress.length) {
    err('You still have a job in progress. Please finish it or cancel it before deleting your account.');
  }
  const pending = await sb.get('delivery_withdrawals', {
    select: 'id',
    driver_id: `eq.${driver.id}`,
    status: 'in.(pending,Pending)',
    limit: '1',
  });
  if (pending && pending.length) {
    err('You still have a withdrawal pending. Please wait for it to be decided before deleting your account.');
  }
  // Blank the driver fields on past orders (orders stay, anonymised).
  await sb.patch('delivery_orders', {
    driver_name: null, driver_phone: null, driver_vehicle: null, driver_plate: null,
  }, { driver_phone: `eq.${row.phone}` });
  // Delete the Message Admin conversation + its messages.
  const convs = await sb.get('delivery_admin_conversations', {
    select: 'id',
    participant_role: 'eq.driver',
    participant_id: `eq.${driver.id}`,
  });
  for (const c of convs || []) {
    await sb.del('delivery_admin_messages', { conversation_id: `eq.${c.id}` });
    await sb.del('delivery_admin_conversations', { id: `eq.${c.id}` });
  }
  // Delete the driver's location rows.
  await sb.del('delivery_driver_locations', { driver_id: `eq.${driverLocationUuid(driver.id)}` });
  // delivery_driver_documents rows cascade-delete with the driver row.
  await auth.deleteSessionsForAccount(driver.id);
  await sb.del('delivery_drivers', { id: `eq.${driver.id}` });
  return { deleted: true };
}

async function getDriverProfile(body) {
  const { driver } = await requireDriver(body);
  const {
    password_hash: _passwordHash,
    bank_account_number: bankAccountNumber,
    ...rest
  } = driver;
  return {
    driver: {
      id: rest.id,
      fullName: rest.full_name,
      surname: rest.surname,
      gender: rest.gender,
      dateOfBirth: rest.date_of_birth || null,
      cpfOptIn: rest.cpf_opt_in === true,
      cpfOptInAt: rest.cpf_opt_in_at || null,
      email: rest.email,
      phone: rest.phone,
      homeAddress: rest.home_address,
      postalCode: rest.postal_code,
      nricId: rest.nric_id,
      myReferralCode: rest.my_referral_code,
      referredBy: rest.referred_by,
      modeOfTransport: rest.mode_of_transport,
      vehicle: rest.mode_of_transport,
      plateNumber: rest.plate_number,
      plate: rest.plate_number,
      licences: rest.licences || [],
      jobType: rest.job_type,
      bankName: rest.bank_name,
      bankAccountMasked: auth.maskBankAccount(bankAccountNumber),
      hasBankDetails: Boolean(rest.bank_name && bankAccountNumber),
      accountHolderName: rest.account_holder_name,
      onDuty: rest.on_duty,
      approved: rest.approved,
      emailVerified: !('email_verified_at' in rest) || Boolean(rest.email_verified_at),
      suspended: rest.suspended,
      suspendedReason: rest.suspended_reason,
      subagentId: rest.subagent_id,
      jobTypesEnabled: rest.job_types_enabled || [],
      jobTypesUnlocked: rest.job_types_unlocked || [],
      createdAt: rest.created_at,
      updatedAt: rest.updated_at,
    },
    ...(await driverDocumentStatuses(driver.id)),
  };
}

async function saveDriverBank(body) {
  const { driver } = await requireDriver(body);
  requireFields(body, ['bankName', 'bankAccountNumber']);
  const bankName = String(body.bankName).trim();
  const bankAccountNumber = String(body.bankAccountNumber).trim();
  const accountHolderName = body.accountHolderName !== undefined
    ? String(body.accountHolderName).trim()
    : driver.account_holder_name;
  const oldBank = {
    bankName: driver.bank_name,
    bankAccountNumber: driver.bank_account_number,
    accountHolderName: driver.account_holder_name,
  };
  await sb.patch('delivery_drivers', {
    bank_name: bankName,
    bank_account_number: bankAccountNumber,
    account_holder_name: accountHolderName || null,
    updated_at: new Date().toISOString(),
  }, { id: `eq.${driver.id}` });
  // Profile history: the live project has NO delivery_profile_history
  // table (verified 2026-12-01: PGRST205, and no schema file creates it),
  // so the old record cannot be written anywhere without inventing a
  // table or columns. The bank change itself is saved; the admin keeps
  // the old values only in the server log line below until the table is
  // created in Supabase — run
  // workspace/android/sg-delivery/supabase-schema-delivery-profile-history.sql
  // once in the SQL Editor (see README). Until then this answers
  // profileHistorySaved:false.
  console.log(`[bank] driver ${driver.id} bank changed (old: ${oldBank.bankName || ''} ${auth.maskBankAccount(oldBank.bankAccountNumber)} holder=${oldBank.accountHolderName || ''})`);
  return {
    saved: true,
    bankName,
    bankAccountMasked: auth.maskBankAccount(bankAccountNumber),
    accountHolderName: accountHolderName || null,
    profileHistorySaved: false,
    profileHistoryNote: 'The old bank details could not be kept in delivery_profile_history — that table does not exist in Supabase yet.',
  };
}

// ============================ Supabase setup ============================

async function getSupabaseSettings() {
  const key = sb.getKey();
  const configured = Boolean(key);
  let connected = false;
  if (configured) {
    try { connected = await sb.probe(); } catch (e) { connected = false; }
  }
  return { configured, connected, projectUrl: sb.SUPABASE_URL, keyHint: sb.keyHint(key) };
}

async function saveSupabaseKey(body) {
  requireFields(body, ['key']);
  const key = String(body.key).trim();
  const verdict = sb.classifyKey(key);
  if (!verdict.ok) err(verdict.message);
  // A saved key can only be replaced from setup mode (no key configured)
  // or by the SUPABASE_PUBLISHABLE_KEY env var taking precedence. This is
  // deliberate: the setup screen is the one place a key is entered, and a
  // signed-in driver must not be able to re-point the app at another
  // project. To change a saved key, delete server/data/store.json (or set
  // the env var) and save again on the setup screen.
  if (sb.getKey() && !process.env.SUPABASE_PUBLISHABLE_KEY) {
    err('A Supabase key is already saved. To change it, remove the saved key (delete server/data/store.json on the server, or set the SUPABASE_PUBLISHABLE_KEY environment variable) and save the new key on the setup screen.');
  }
  let accepted = false;
  try {
    accepted = await sb.probe(key);
  } catch (e) {
    err(`Supabase could not be reached to test the key: ${e.message}`);
  }
  if (!accepted) err('Supabase did not accept that key. Please check it is the Publishable key for this project and try again.');
  store.save({ supabase_publishable_key: key });
  return { configured: true, connected: true, projectUrl: sb.SUPABASE_URL, keyHint: sb.keyHint(key) };
}

// ============================ Orders — list, accept, work, cancel ============================

// Defensive readers for the saved Order Preferences filter. The client
// owns the exact field names; only recognisable values filter anything —
// an unknown shape never hides a job.
function prefsServiceTypes(prefs) {
  const raw = prefs.serviceTypes ?? prefs.service_types ?? prefs.vehicleTypes ?? prefs.vehicle_types;
  if (!raw) return null;
  const list = (Array.isArray(raw) ? raw : [raw])
    .map((v) => (String(v).toLowerCase() === 'all' ? null : normalizeVehicleKey(v)))
    .filter(Boolean);
  return list.length ? list : null;
}

function prefsPickupTime(prefs) {
  const raw = prefs.pickupTime ?? prefs.pickup_time ?? prefs.time;
  if (!raw) return null;
  const v = String(raw).toLowerCase().replace(/[\s_-]+/g, '');
  if (v === 'now' || v === 'pickupnow' || v === 'immediate') return 'now';
  if (v === 'latertoday' || v === 'later' || v === 'today') return 'later_today';
  if (v === 'next30days' || v === 'next30' || v === 'scheduled') return 'next_30_days';
  return null;
}

function prefsKmLimit(prefs, keys) {
  for (const k of keys) {
    const raw = prefs[k];
    if (raw === undefined || raw === null || raw === '') continue;
    const v = String(raw).toLowerCase().trim();
    if (v === 'any' || v === 'all') return null;
    const m = v.match(/(\d+(?:\.\d+)?)/);
    if (m) return parseFloat(m[1]);
  }
  return null;
}

function prefsLocation(prefs) {
  const raw = prefs.location ?? prefs.orderLocation;
  if (!raw) return null;
  const v = String(raw).toLowerCase();
  if (v.includes('immediate')) return 'immediate';
  if (v.includes('schedul')) return 'scheduled';
  return null;
}

function normalizeDistancePick(distance) {
  if (distance === undefined || distance === null) return 'any';
  const v = String(distance).trim().toLowerCase();
  if (!v || v === 'any' || v === 'anydistance' || v === 'all') return 'any';
  if (v.includes('30') && (v.includes('above') || v.includes('+') || v.includes('above30') || v.includes('30km'))) return '30+';
  const m = v.match(/(\d+)/);
  if (m && ['3', '5', '10'].includes(m[1])) return m[1];
  return 'any';
}

function jobPassesPrefs(order, prefs, distancePick, gps) {
  // Service types.
  const types = prefsServiceTypes(prefs);
  if (types) {
    const key = normalizeVehicleKey(order.vehicle);
    if (!key || !types.includes(key)) return false;
  }
  // Pickup time / Location (Immediate vs Scheduled).
  const isScheduled = Boolean(order.scheduled_at || order.pickup_at);
  const pickupTime = prefsPickupTime(prefs);
  if (pickupTime === 'now' && isScheduled) return false;
  if (pickupTime === 'later_today') {
    if (!isScheduled) return false;
    const schedMs = new Date(order.scheduled_at || order.pickup_at).getTime();
    if (schedMs < sgtDayStart(Date.now()) || schedMs > sgtDayEnd(Date.now())) return false;
  }
  if (pickupTime === 'next_30_days') {
    if (!isScheduled) return false;
    const schedMs = new Date(order.scheduled_at || order.pickup_at).getTime();
    if (schedMs > Date.now() + 30 * 24 * 60 * 60 * 1000) return false;
  }
  const location = prefsLocation(prefs);
  if (location === 'immediate' && isScheduled) return false;
  if (location === 'scheduled' && !isScheduled) return false;
  // Total distance (route distance on the order).
  const totalLimit = prefsKmLimit(prefs, ['totalDistance', 'total_distance', 'totaldistance']);
  if (totalLimit !== null && order.distance_km != null && Number(order.distance_km) > totalLimit) return false;
  // Since 2026-12-24 there is no pickup-distance cutoff: matching
  // jobs across Singapore are returned. GPS is used only to sort
  // available jobs nearest pickup first in listOrders. The legacy
  // distancePick/gps parameters stay in the signature for callers.
  return true;
}

async function listOrders(body) {
  const { driver } = await requireDriver(body);
  await autoCancel.sweepExpiredOrdersSafely(autoCancelAdapter);
  // Unapproved drivers see no jobs at all (their own list is empty too —
  // they cannot have accepted one before approval).
  requireApproved(driver);
  // Suspended drivers see no jobs at all, same as unapproved.
  requireNotSuspended(driver);
  const scope = String(body.scope || 'all').toLowerCase();
  const limit = Math.min(Math.max(parseInt(body.limit, 10) || 100, 1), 100);
  const enabled = (driver.job_types_enabled || []).map((k) => normalizeVehicleKey(k)).filter(Boolean);
  const blob = getDriverPrefsBlob(driver.id);
  const prefs = { ...DEFAULT_PREFERENCES, ...(blob.preferences || {}) };
  const distancePick = normalizeDistancePick(blob.distance ?? 'any');
  const gps = await getLastDriverLocation(driver.id);
  const rankMap = await orderIdRank();

  let available = [];
  let mine = [];
  // Kept in the response for older clients: pickup distance no
  // longer filters Available jobs at all.
  const distanceNotFiltered = true;

  if (scope === 'all' || scope === 'available' || scope === 'searching') {
    const rows = await sb.get('delivery_orders', {
      select: '*',
      status: 'eq.searching',
      order: 'created_at.desc',
      limit: String(limit),
    });
    // Vehicle type must be ON for this driver.
    const onRows = (rows || []).filter((r) => {
      const key = normalizeVehicleKey(r.vehicle);
      return key && enabled.includes(key);
    });
    // Order Preferences apply genuinely to Available jobs.
    // Heading-home is NOT filtered here: the client filters from
    // listOrders + the saved destination (see saveHeadingHome).
    // No pickup-distance cutoff: with GPS, sort nearest pickup
    // first (missing coordinates last); without GPS, keep newest.
    const passingRows = onRows.filter((r) => jobPassesPrefs(r, prefs, distancePick, gps));
    if (gps) {
      const pickupDistance = (r) => (
        r.pickup_lat == null || r.pickup_lng == null
          ? Number.POSITIVE_INFINITY
          : haversineKm(gps.lat, gps.lng, Number(r.pickup_lat), Number(r.pickup_lng))
      );
      passingRows.sort((a, b) => pickupDistance(a) - pickupDistance(b));
    }
    available = await Promise.all(passingRows
      .map((r) => shapeOrder(r, rankMap.get(r.id))));
  }

  if (scope === 'all' || scope === 'mine' || scope === 'my' || scope === 'myjobs') {
    const rows = await sb.get('delivery_orders', {
      select: '*',
      driver_phone: `eq.${driver.phone}`,
      order: 'created_at.desc',
      limit: String(limit),
    });
    mine = await Promise.all((rows || []).map((r) => shapeOrder(r, rankMap.get(r.id))));
  }

  // One combined list, newest first, never the same job twice. The client
  // filters by status (Pickup shows searching; Record shows the rest).
  const seen = new Set();
  const orders = [];
  for (const o of [...mine, ...available]) {
    if (seen.has(o.id)) continue;
    seen.add(o.id);
    orders.push(o);
  }
  orders.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  // Promotion acceptance rate: log exactly the available (searching) jobs
  // returned here — after vehicle and preference filters — as
  // offers for this driver, but only while on duty. Fire-and-forget
  // insert-ignore-duplicates; it must never block or fail this response
  // (listOrders polls every 20 seconds).
  if (driver.on_duty && available.length) {
    promotion.logJobOffers(sb, driver.phone, available.map((o) => o.id));
  }
  return {
    orders,
    availableCount: available.length,
    myJobsCount: mine.length,
    gpsAvailable: Boolean(gps),
    distanceNotFiltered,
    lastLocation: gps ? { lat: gps.lat, lng: gps.lng, updatedAt: gps.updated_at } : null,
  };
}

const MAX_ACTIVE_JOBS = 3;
const ACTIVE_JOB_STATUSES = ['accepted', 'at_pickup', 'picked_up'];

async function driverActiveJobs(phone) {
  const rows = await sb.get('delivery_orders', {
    select: 'id,status,picked_up_at,accepted_at',
    driver_phone: `eq.${phone}`,
    status: `in.(${ACTIVE_JOB_STATUSES.join(',')})`,
    limit: String(MAX_ACTIVE_JOBS),
  });
  // Deterministic order: picked-up jobs first, earliest pickup first,
  // then at-pickup, then accepted (earliest acceptance first). The
  // location/ERP primary-job pick relies on this so a gantry crossing
  // with 2-3 parcels on board charges the first picked-up parcel's
  // customer only (Jayson's rule, 2026-12-23), never an arbitrary one.
  const rank = { picked_up: 0, at_pickup: 1, accepted: 2 };
  const when = (j) => {
    const t = Date.parse(j.picked_up_at || j.accepted_at || '');
    return Number.isFinite(t) ? t : Number.MAX_SAFE_INTEGER;
  };
  return (rows || []).slice().sort((a, b) =>
    (rank[a.status] - rank[b.status]) || (when(a) - when(b)));
}

// Serialize accepts per driver in this server process so two rapid taps
// cannot both pass the count check and exceed the 3-job cap.
const acceptQueues = new Map();
function queueAccept(phone, work) {
  const previous = acceptQueues.get(phone) || Promise.resolve();
  const run = previous.catch(() => {}).then(work);
  acceptQueues.set(phone, run);
  run.finally(() => {
    if (acceptQueues.get(phone) === run) acceptQueues.delete(phone);
  }).catch(() => {});
  return run;
}

async function acceptOrder(body) {
  const { driver } = await requireDriver(body);
  await autoCancel.sweepExpiredOrdersSafely(autoCancelAdapter);
  return queueAccept(driver.phone, () => acceptOrderForDriver(body, driver));
}

async function acceptOrderForDriver(body, driver) {
  requireApproved(driver);
  requireNotSuspended(driver);
  requireEmailVerified(driver);
  const { uuid, rank } = await resolveOrderRef(body);
  const order = await getOrderByUuid(uuid);
  // MAX-3-ACTIVE-JOBS GUARD (server-side, mandatory). Accepted,
  // at-pickup and picked-up jobs all count; delivered/cancelled do not.
  const activeJobs = await driverActiveJobs(driver.phone);
  if (activeJobs.length >= MAX_ACTIVE_JOBS) {
    err(`You already have ${activeJobs.length} active jobs (maximum ${MAX_ACTIVE_JOBS}). Finish or cancel one before accepting another. See My Jobs.`);
  }
  if (order.status !== 'searching') {
    err('This job is no longer available. It may already have been taken or cancelled.');
  }
  const enabled = (driver.job_types_enabled || []).map((k) => normalizeVehicleKey(k)).filter(Boolean);
  const key = normalizeVehicleKey(order.vehicle);
  if (!key || !enabled.includes(key)) {
    err('This job type is switched off in your My Job Types. Turn it on to accept this kind of job.');
  }
  const claimed = await sb.patch('delivery_orders', {
    driver_phone: driver.phone,
    driver_name: driver.full_name,
    driver_vehicle: driver.mode_of_transport,
    driver_plate: driver.plate_number,
    status: 'accepted',
    accepted_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }, { id: `eq.${uuid}`, status: 'eq.searching' });
  if (!claimed || !claimed.length) {
    err('This job is no longer available. It may already have been taken or cancelled.');
  }
  // Promotion acceptance rate: mark this driver's offer accepted (or
  // insert an accepted offer if none was logged). Guarded inside
  // promotion.js — a missing offers table never fails the accept.
  await promotion.markOfferAccepted(sb, driver.phone, uuid);
  const updated = await getOrderByUuid(uuid);
  const rankMap = await orderIdRank();
  return {
    sgId: rank,
    sgNumber: sgNumber(rank),
    status: 'accepted',
    activeJobCount: activeJobs.length + 1,
    maxActiveJobs: MAX_ACTIVE_JOBS,
    order: await shapeOrder(updated, rankMap.get(uuid) || rank),
  };
}

async function advanceOrder(body) {
  const { driver } = await requireDriver(body);
  const { uuid, rank } = await resolveOrderRef(body);
  const stage = String(body.stage || '').trim();
  if (!['arrived', 'picked_up', 'delivered'].includes(stage)) {
    err('That stage is not valid. Use arrived, picked_up or delivered.');
  }
  const order = await getOrderByUuid(uuid);
  if (order.driver_phone !== driver.phone) {
    err('That job is not assigned to you.');
  }
  if (order.status === 'cancelled') err('This job was cancelled, so it can no longer be advanced.');
  if (order.status === 'delivered') err('This job has already been delivered.');
  const now = new Date().toISOString();
  let patch;
  if (stage === 'arrived') {
    if (order.status !== 'accepted') {
      err('You can only mark arrival on a job you have accepted and not yet started.');
    }
    patch = { status: 'at_pickup' };
  } else if (stage === 'picked_up') {
    if (order.status !== 'at_pickup') {
      err('Please mark that you have arrived at the pickup first.');
    }
    // Pickup-photo gate: refuse unless a pickup photo is already stored.
    const hasPhoto = Boolean(order.pickup_photo_path || order.pickup_photo_url || order.proof_pickup_photo);
    if (!hasPhoto) {
      err('Please take a photo of the item at pickup before continuing.');
    }
    patch = { status: 'picked_up', picked_up_at: now };
  } else {
    if (order.status !== 'picked_up') {
      err('Please mark the item as picked up before completing the delivery.');
    }
    // Delivery-photo gate: refuse unless a proof-of-delivery photo is stored.
    const hasPhoto = Boolean(
      order.delivery_photo_path || order.dropoff_photo_path
      || order.dropoff_photo_url || order.proof_dropoff_photo,
    );
    if (!hasPhoto) {
      err('Please take a proof-of-delivery photo before completing the job.');
    }
    patch = { status: 'delivered', delivered_at: now };
  }
  await sb.patch('delivery_orders', { ...patch, updated_at: now }, { id: `eq.${uuid}` });
  const updated = await getOrderByUuid(uuid);
  const rankMap = await orderIdRank();
  return {
    sgId: rank,
    sgNumber: sgNumber(rank),
    status: updated.status,
    order: await shapeOrder(updated, rankMap.get(uuid) || rank),
  };
}

function decodePhotoInput(input) {
  if (!input) return null;
  let b64 = String(input).trim();
  const dataUrl = b64.match(/^data:[\w/+.-]+;base64,(.+)$/);
  if (dataUrl) b64 = dataUrl[1];
  b64 = b64.replace(/\s+/g, '');
  if (!b64) return null;
  const bytes = Buffer.from(b64, 'base64');
  if (!bytes.length) return null;
  return bytes;
}

async function uploadOrderPhoto(body, kind) {
  const { driver } = await requireDriver(body);
  const { uuid, rank } = await resolveOrderRef(body);
  const order = await getOrderByUuid(uuid);
  if (order.driver_phone !== driver.phone) {
    err('That job is not assigned to you.');
  }
  if (order.status === 'cancelled' || order.status === 'delivered') {
    err('Photos can no longer be added to this job.');
  }
  const bytes = decodePhotoInput(body.photo ?? body.photoBase64);
  if (!bytes) err('No photo was received. Please take the photo again.');
  if (bytes.length > 10 * 1024 * 1024) err('That photo is too large. Please take a smaller photo and try again.');
  const isPickup = kind === 'pickup';
  const objectPath = isPickup
    ? `pickup-photo/order-${rank}.jpg`
    : `delivery-photo/order-${rank}.jpg`;
  await sb.uploadObject('proof-photos', objectPath, bytes, 'image/jpeg');
  // The live app stores the path only (pickup_photo_path /
  // delivery_photo_path); a signed URL is built from the path on read.
  // dropoff_photo_path is a second legacy column for the same delivery
  // photo and is left alone — the customer read path checks the delivery
  // column first.
  const patch = isPickup
    ? { pickup_photo_path: objectPath }
    : { delivery_photo_path: objectPath };
  await sb.patch('delivery_orders', { ...patch, updated_at: new Date().toISOString() }, { id: `eq.${uuid}` });
  return {
    sgId: rank,
    sgNumber: sgNumber(rank),
    photoPath: objectPath,
    photoUrl: await sb.signedPhotoUrl(objectPath),
  };
}

async function uploadPickupPhoto(body) {
  return uploadOrderPhoto(body, 'pickup');
}

async function uploadDeliveryPhoto(body) {
  return uploadOrderPhoto(body, 'delivery');
}

async function cancelDriverOrder(body) {
  const { driver } = await requireDriver(body);
  const { uuid, rank } = await resolveOrderRef(body);
  const reason = String(body.reason || '').trim();
  if (!reason) err('Please tell us why you are cancelling this job.');
  const order = await getOrderByUuid(uuid);
  if (order.driver_phone !== driver.phone) {
    err('That job is not assigned to you.');
  }
  if (order.status === 'delivered') err('This job has already been delivered, so it can no longer be cancelled.');
  if (order.status === 'cancelled') {
    return { sgId: rank, sgNumber: sgNumber(rank), status: 'cancelled' };
  }
  await sb.patch('delivery_orders', {
    status: 'cancelled',
    cancelled_by: 'driver',
    cancel_reason: reason.slice(0, 500),
    updated_at: new Date().toISOString(),
  }, { id: `eq.${uuid}` });
  const updated = await getOrderByUuid(uuid);
  const rankMap = await orderIdRank();
  return {
    sgId: rank,
    sgNumber: sgNumber(rank),
    status: 'cancelled',
    order: await shapeOrder(updated, rankMap.get(uuid) || rank),
  };
}

// ============================ Order chat ============================

async function requireOwnOrder(driver, orderId) {
  const { uuid, rank } = await resolveOrderId(orderId);
  const order = await getOrderByUuid(uuid);
  if (order.driver_phone !== driver.phone) {
    err('That job is not assigned to you.');
  }
  return { order, uuid, rank };
}

async function listOrderMessages(body) {
  const { driver } = await requireDriver(body);
  const { uuid, rank } = await requireOwnOrder(driver, body);
  const rows = await sb.get('delivery_order_messages', {
    select: 'id,sender_role,body,created_at',
    order_id: `eq.${uuid}`,
    order: 'created_at.asc',
    limit: '200',
  });
  return {
    sgId: rank,
    messages: (rows || []).map((m) => ({ id: m.id, sender: m.sender_role, senderRole: m.sender_role, body: m.body, createdAt: m.created_at })),
  };
}

async function sendOrderMessage(body) {
  const { driver } = await requireDriver(body);
  if (!body.body || !String(body.body).trim()) err('Please write a message first.');
  if (String(body.body).length > 500) err('Messages are limited to 500 characters.');
  const { uuid, rank } = await requireOwnOrder(driver, body);
  const order = await getOrderByUuid(uuid);
  if (order.status === 'cancelled') err('This order was cancelled, so no more messages can be sent on it.');
  const inserted = await sb.post('delivery_order_messages', {
    order_id: uuid,
    sender_role: 'driver',
    body: String(body.body).slice(0, 500),
  });
  const msg = inserted && inserted[0] ? inserted[0] : null;
  return {
    sgId: rank,
    message: msg ? { id: msg.id, sender: msg.sender_role, body: msg.body, createdAt: msg.created_at } : null,
  };
}

// ============================ Job types, preferences, distance, heading home ============================

async function getDriverJobTypes(body) {
  const { driver } = await requireDriver(body);
  return {
    unlocked: driver.job_types_unlocked || [],
    enabled: driver.job_types_enabled || [],
  };
}

async function saveDriverJobTypes(body) {
  const { driver } = await requireDriver(body);
  if (!Array.isArray(body.enabled)) err('Please send the list of job types to switch on.');
  const unlocked = (driver.job_types_unlocked || []).map((k) => normalizeVehicleKey(k)).filter(Boolean);
  const enabled = body.enabled.map((k) => normalizeVehicleKey(k)).filter(Boolean);
  // A locked type cannot be turned on — refuse it server-side.
  const locked = enabled.filter((k) => !unlocked.includes(k));
  if (locked.length) {
    err('One of those job types is locked for your account, so it cannot be switched on. Please contact the admin to unlock it.');
  }
  // De-dupe, keep catalogue order.
  const saved = JOB_TYPE_KEYS.filter((k) => enabled.includes(k));
  await sb.patch('delivery_drivers', {
    job_types_enabled: saved,
    updated_at: new Date().toISOString(),
  }, { id: `eq.${driver.id}` });
  return { unlocked: driver.job_types_unlocked || [], enabled: saved };
}

async function getDriverPreferences(body) {
  const { driver } = await requireDriver(body);
  const blob = getDriverPrefsBlob(driver.id);
  return { preferences: { ...DEFAULT_PREFERENCES, ...(blob.preferences || {}) } };
}

async function saveDriverPreferences(body) {
  const { driver } = await requireDriver(body);
  if (!body.preferences || typeof body.preferences !== 'object' || Array.isArray(body.preferences)) {
    err('Please send the preferences to save.');
  }
  const saved = saveDriverPrefsBlob(driver.id, { preferences: body.preferences });
  return { preferences: { ...DEFAULT_PREFERENCES, ...(saved.preferences || {}) }, saved: true };
}

async function saveDriverDistance(body) {
  const { driver } = await requireDriver(body);
  const distance = normalizeDistancePick(body.distance);
  saveDriverPrefsBlob(driver.id, { distance });
  return { distance, saved: true };
}

async function getDriverDistance(body) {
  const { driver } = await requireDriver(body);
  const blob = getDriverPrefsBlob(driver.id);
  return { distance: normalizeDistancePick(blob.distance ?? 'any') };
}

async function saveHeadingHome(body) {
  const { driver } = await requireDriver(body);
  const address = String(body.address || '').trim();
  const lat = body.lat !== undefined && body.lat !== null && body.lat !== '' ? Number(body.lat) : null;
  const lng = body.lng !== undefined && body.lng !== null && body.lng !== '' ? Number(body.lng) : null;
  if ((lat !== null && !Number.isFinite(lat)) || (lng !== null && !Number.isFinite(lng))) {
    err('That destination does not have a valid location.');
  }
  // Clearing the destination clears the filter.
  const headingHome = (!address && lat === null && lng === null)
    ? null
    : { address, lat, lng };
  saveDriverPrefsBlob(driver.id, { headingHome });
  // NOTE: the filtering itself happens client-side from listOrders + this
  // saved destination (jobs whose final drop-off is within 5 km of it,
  // nearest first). The server does not pre-filter listOrders by it.
  return { headingHome, saved: true };
}

async function getHeadingHome(body) {
  const { driver } = await requireDriver(body);
  const blob = getDriverPrefsBlob(driver.id);
  const headingHome = blob.headingHome || null;
  return {
    headingHome,
    address: headingHome ? headingHome.address : '',
    lat: headingHome ? headingHome.lat : null,
    lng: headingHome ? headingHome.lng : null,
  };
}

// ============================ Location and duty ============================

// Append ERP charges to an order and keep erp_total_cents in sync.
// Re-reads the order first so a charge detected from one GPS fix does
// not overwrite a charge saved from the previous fix. Returns the new
// charges, or [] when the ERP columns do not exist yet in Supabase
// (schema file not run — tolerated, never an error) or nothing is new.
// Any other write failure is logged and swallowed too: ERP storage
// must never break the location save it rides on.
async function appendErpCharges(orderId, newCharges) {
  if (!newCharges || !newCharges.length) return [];
  try {
    const fresh = await getOrderByUuid(orderId);
    const existing = Array.isArray(fresh.erp_charges) ? fresh.erp_charges : [];
    const seen = new Set(existing.map((c) => c && c.gantry_id).filter(Boolean));
    const toAdd = newCharges.filter((c) => c && c.gantry_id && !seen.has(c.gantry_id));
    if (!toAdd.length) return [];
    const merged = [...existing, ...toAdd];
    const total = merged.reduce((sum, c) => sum + (Number(c.amount_cents) || 0), 0);
    await sb.patch('delivery_orders', {
      erp_charges: merged,
      erp_total_cents: total,
    }, { id: `eq.${orderId}` });
    return toAdd;
  } catch (e) {
    if (erp.isMissingColumnError(e)) {
      console.log('[erp] erp_charges columns not in Supabase yet — charge skipped (run supabase-schema-delivery-erp.sql after Jayson checks it).');
      return [];
    }
    console.log(`[erp] could not save ERP charge for order ${orderId}: ${e.message}`);
    return [];
  }
}

async function saveDriverLocation(body) {
  const { driver } = await requireDriver(body);
  const lat = Number(body.lat);
  const lng = Number(body.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) err('A valid latitude and longitude are required.');
  // The driver's active job (accepted / at pickup / picked up), if any.
  // Location sharing stays on while a job is in progress even if the
  // driver went off duty — the customer needs to see the car travel to
  // pickup and then to drop-off, and ERP detection needs the fixes.
  const activeJobs = await driverActiveJobs(driver.phone);
  // Primary job for the single order_id stamp + ERP: the earliest
  // picked-up job first (driverActiveJobs sorts that way; ERP only
  // applies after pickup), then at-pickup, then accepted. ERP is
  // charged on this one job only, never duplicated across all
  // parcels in the vehicle for the same gantry crossing.
  const active = ['picked_up', 'at_pickup', 'accepted']
    .map((status) => activeJobs.find((j) => j.status === status))
    .find(Boolean) || null;
  if (!driver.on_duty && !active) {
    err('You are off duty. Go online to share your location.');
  }
  // Previous fix first: ERP detection compares the segment between
  // consecutive fixes, and the active order's current erp_charges are
  // needed for dedupe.
  const prevFix = await getLastDriverLocation(driver.id);
  let activeOrder = null;
  if (active) {
    try { activeOrder = await getOrderByUuid(active.id); } catch (e) { activeOrder = null; }
  }
  const driverUuid = driverLocationUuid(driver.id);
  const now = new Date().toISOString();
  const existing = await sb.get('delivery_driver_locations', {
    select: 'id',
    driver_id: `eq.${driverUuid}`,
    limit: '1',
  });
  // Stamp order_id on the location row while a job is active so the
  // customer/admin read path can tie the position to the job; null for
  // plain on-duty saves (as before).
  const orderId = activeOrder ? activeOrder.id : null;
  if (existing && existing.length) {
    await sb.patch('delivery_driver_locations', {
      lat,
      lng,
      order_id: orderId,
      updated_at: now,
    }, { id: `eq.${existing[0].id}` });
  } else {
    await sb.post('delivery_driver_locations', {
      driver_id: driverUuid,
      lat,
      lng,
      order_id: orderId,
      updated_at: now,
    });
  }
  // Automatic ERP detection: only while the active order is picked_up,
  // only from the segment between the previous fix and this one.
  let erpAdded = [];
  if (activeOrder && prevFix) {
    const detected = erp.detectErpCharges({
      prevFix: { lat: Number(prevFix.lat), lng: Number(prevFix.lng) },
      currFix: { lat, lng },
      order: activeOrder,
      at: new Date(now),
    });
    if (detected.length) {
      erpAdded = await appendErpCharges(activeOrder.id, detected);
    }
  }
  return { saved: true, lat, lng, erpAdded };
}

// Manual ERP fallback: the driver adds a charge by hand when automatic
// detection missed a gantry (e.g. GPS was off at the crossing, or the
// gantry has no published coordinates). Same pass-through money rule as
// automatic charges; never a second card charge.
async function addErpCharge(body) {
  const { driver } = await requireDriver(body);
  const { uuid, rank } = await resolveOrderRef(body);
  const order = await getOrderByUuid(uuid);
  if (order.driver_phone !== driver.phone) {
    err('That job is not assigned to you.');
  }
  if (order.status !== 'picked_up') {
    err('ERP charges can only be added while the job is picked up — after pickup and before delivery.');
  }
  const amountCents = Number(body.amountCents);
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    err('Enter the ERP amount in cents as a whole number above 0 (for example 100 for S$1.00).');
  }
  let gantry = null;
  if (body.gantryId) {
    gantry = erp.findGantryById(body.gantryId);
    if (!gantry) err('That gantry was not recognised. Pick one from the list.');
    const existing = Array.isArray(order.erp_charges) ? order.erp_charges : [];
    if (existing.some((c) => c && c.gantry_id === gantry.id)) {
      err(`${gantry.name} has already been charged on this job — one charge per gantry per job.`);
    }
  }
  const charge = {
    gantry_id: gantry ? gantry.id : null,
    gantry_name: gantry ? gantry.name : (String(body.gantryName || '').trim() || 'ERP gantry'),
    rate_group: gantry ? gantry.group : null,
    crossed_at: new Date().toISOString(),
    amount_cents: amountCents,
    source: 'manual',
  };
  try {
    const added = await appendErpCharges(uuid, [charge]);
    if (!added.length) {
      // appendErpCharges returns [] when the columns do not exist yet.
      err('ERP charges are not set up in the database yet — the ERP columns still need to be added. Tell the admin, or add the charge again once they are.');
    }
  } catch (e) {
    if (erp.isMissingColumnError(e)) {
      err('ERP charges are not set up in the database yet — the ERP columns still need to be added. Tell the admin, or add the charge again once they are.');
    }
    throw e;
  }
  const updated = await getOrderByUuid(uuid);
  const rankMap = await orderIdRank();
  return {
    sgId: rank,
    sgNumber: sgNumber(rank),
    charge,
    order: await shapeOrder(updated, rankMap.get(uuid) || rank),
  };
}

// Gantry picker list for the manual "Add ERP" control.
async function listErpGantries(body) {
  await requireDriver(body);
  return { gantries: erp.getErpGantries() };
}

async function setDriverDuty(body) {
  const { driver } = await requireDriver(body);
  const onDuty = body.onDuty === true || body.onDuty === 'true' || body.onDuty === 1;
  const offDuty = body.onDuty === false || body.onDuty === 'false' || body.onDuty === 0;
  if (!onDuty && !offDuty) err('Please say whether you are going on duty or off duty.');
  // Going on duty needs staff approval and a non-suspended account;
  // going off duty always works.
  if (onDuty) requireApproved(driver);
  if (onDuty) requireNotSuspended(driver);
  if (onDuty) requireEmailVerified(driver);
  await sb.patch('delivery_drivers', {
    on_duty: onDuty,
    updated_at: new Date().toISOString(),
  }, { id: `eq.${driver.id}` });
  return { onDuty };
}

// ============================ Wallet, withdrawals, statements ============================

async function getDriverWallet(body) {
  const { driver } = await requireDriver(body);
  const wallet = await computeWallet(driver);
  return {
    ...wallet,
    bankName: driver.bank_name || '',
    bankAccountMasked: auth.maskBankAccount(driver.bank_account_number),
    hasBankDetails: Boolean(driver.bank_name && driver.bank_account_number),
  };
}

// Weekday/weekend promotion state for the Promotion card: current
// period (whichever contains now), last finished period with its
// credited status, and recent credited bonuses. Finished periods are
// credited lazily inside getPromotionState (ensureCredits).
async function getDriverPromotion(body) {
  const { driver } = await requireDriver(body);
  return promotion.getPromotionState(sb, driver.phone);
}

async function requestWithdrawal(body) {
  const { driver } = await requireDriver(body);
  const amountCents = parseInt(body.amountCents, 10);
  if (!Number.isFinite(amountCents) || amountCents <= 0) {
    err('Please enter an amount to withdraw.');
  }
  if (!driver.bank_name || !driver.bank_account_number) {
    err('Please add your bank details in Profile before withdrawing.');
  }
  const wallet = await computeWallet(driver);
  // CPF hold: cap is withdrawableCents (available minus CPF reserve),
  // never the raw available balance.
  if (amountCents > wallet.withdrawableCents) {
    if (!wallet.cpf.reserveKnown) {
      err('Withdrawals are blocked because your date of birth is not on file, so your CPF reserve cannot be computed. Please tell our staff so they can record your date of birth.');
    }
    err(`You can withdraw up to S$${(wallet.withdrawableCents / 100).toFixed(2)}. S$${(wallet.cpfBlockedCents / 100).toFixed(2)} is held back for your CPF reserve (worker share, last + this month) and cannot be withdrawn.`);
  }
  // LIVE: delivery_withdrawals columns are id, driver_id, amount_cents,
  // bank_name, bank_account_masked, status, created_at, decided_at.
  // Status values are lowercase (the one live row reads "paid").
  const inserted = await sb.post('delivery_withdrawals', {
    driver_id: driver.id,
    amount_cents: amountCents,
    bank_name: driver.bank_name,
    bank_account_masked: auth.maskBankAccount(driver.bank_account_number),
    status: 'pending',
  });
  const row = inserted && inserted[0] ? inserted[0] : null;
  const walletAfter = await computeWallet(driver);
  return {
    withdrawal: row ? {
      id: row.id,
      amountCents: row.amount_cents,
      bankName: row.bank_name,
      bankAccountMasked: row.bank_account_masked,
      status: 'pending',
      statusLabel: 'Pending',
      createdAt: row.created_at,
    } : { amountCents, status: 'pending', statusLabel: 'Pending' },
    availableCents: walletAfter.availableCents,
    cpfReserveCents: walletAfter.cpfReserveCents,
    cpfBlockedCents: walletAfter.cpfBlockedCents,
    withdrawableCents: walletAfter.withdrawableCents,
    availableAfterCpfCents: walletAfter.availableAfterCpfCents,
    cashCollectedCents: walletAfter.cashCollectedCents,
    withdrawalCapUnchanged: false,
  };
}

async function getDriverStatements(body) {
  const { driver } = await requireDriver(body);
  // Accept BOTH period forms:
  //   { period: "daily"|"weekly"|"monthly", date: "YYYY-MM-DD" } — original
  //   period: "daily:<YYYY-MM-DD>" | "weekly:<YYYY-MM-DD>" |
  //           "monthly:<YYYY-MM>" — the period ids the client sends
  //           (Wallet.jsx buildPeriods: "daily:2026-12-01",
  //           "weekly:2026-11-30", "monthly:2026-11").
  // In the "kind:date" form the date is the period's START: the day
  // itself for daily, the Monday for weekly, the 1st for monthly. In
  // the original {period, date} form the date keeps its old meaning:
  // the day for daily, the LAST day of the 7-day window for weekly,
  // any day of the month for monthly.
  const rawPeriod = String(body.period || 'monthly').trim().toLowerCase();
  let period = rawPeriod;
  let anchorMs = parseAnchorDate(body.date);
  let weeklyStartsAtAnchor = false;
  const m = rawPeriod.match(/^(daily|weekly|monthly):(.+)$/);
  if (m) {
    period = m[1];
    const datePart = m[2].trim();
    if (period === 'monthly') {
      const mm = datePart.match(/^(\d{4})-(\d{2})$/);
      if (mm) {
        anchorMs = parseStrictDate(`${mm[1]}-${mm[2]}-01`);
        if (anchorMs === null) err('That period is not valid. Use monthly:<YYYY-MM>.');
      } else {
        anchorMs = parseStrictDate(datePart);
        if (anchorMs === null) err('That period is not valid. Use monthly:<YYYY-MM>.');
      }
    } else {
      anchorMs = parseStrictDate(datePart);
      if (anchorMs === null) {
        err(`That period is not valid. Use ${period}:<YYYY-MM-DD>.`);
      }
    }
    if (period === 'weekly') weeklyStartsAtAnchor = true;
  }
  if (!['daily', 'weekly', 'monthly'].includes(period)) {
    err('Period must be daily, weekly or monthly.');
  }
  let from;
  let to;
  if (period === 'daily') {
    from = sgtDayStart(anchorMs);
    to = sgtDayEnd(anchorMs);
  } else if (period === 'weekly') {
    if (weeklyStartsAtAnchor) {
      // Client sends the Monday: the week runs Mon–Sun from that date.
      from = sgtDayStart(anchorMs);
      to = sgtDayEnd(anchorMs + 6 * 24 * 60 * 60 * 1000);
    } else {
      // Original {period, date} form: the date is the last day.
      to = sgtDayEnd(anchorMs);
      from = to - 6 * 24 * 60 * 60 * 1000;
    }
  } else {
    from = sgtMonthStart(anchorMs);
    to = sgtMonthEnd(anchorMs);
  }
  const rows = await sb.get('delivery_orders', {
    select: '*',
    driver_phone: `eq.${driver.phone}`,
    status: 'eq.delivered',
    order: 'delivered_at.desc',
    limit: '500',
  });
  const rankMap = await orderIdRank();
  const hasSubagent = Boolean(driver.subagent_id);
  const jobs = [];
  let grossFaresCents = 0;
  let driverShareCentsTotal = 0;
  let platformCentsTotal = 0;
  let subagentCentsTotal = 0;
  let adminCentsTotal = 0;
  let erpCentsTotal = 0;
  let cashCollectedCentsTotal = 0;
  for (const o of rows || []) {
    // A delivered order counts in the period of its delivery; fall back
    // to created_at when delivered_at is missing.
    const whenMs = promotion.parseTimestampMs(o.delivered_at || o.created_at);
    if (whenMs === null || whenMs < from || whenMs > to) continue;
    const fare = o.fare_cents != null ? Number(o.fare_cents) : 0;
    const share = driverShareCents(fare);
    const platform = fare - share;
    const subagent = hasSubagent ? Math.round(fare * 0.05) : 0;
    const admin = platform - subagent;
    const erpCents = orderErpCents(o);
    const cashCollectedCents = orderCashCollectedCents(o);
    grossFaresCents += fare;
    driverShareCentsTotal += share;
    platformCentsTotal += platform;
    subagentCentsTotal += subagent;
    adminCentsTotal += admin;
    erpCentsTotal += erpCents;
    cashCollectedCentsTotal += cashCollectedCents;
    const rank = rankMap.get(o.id);
    jobs.push({
      sgId: rank,
      sgNumber: rank ? sgNumber(rank) : null,
      date: o.delivered_at || o.created_at,
      vehicle: o.vehicle,
      deliverySpeed: o.delivery_speed,
      route: `${o.pickup_address || ''} → ${o.dropoff_address || ''}`,
      fareCents: fare,
      driverShareCents: share,
      erpCents,
      grossCents: share + erpCents,
      cashCollectedCents,
      paymentMethod: o.payment_method || null,
      platformCents: platform,
      subagentCents: subagent,
      adminCents: admin,
    });
  }

  // Promotion bonuses in the period, attributed by period start (the
  // same attribution CPF uses — see cpf.js).
  const bonusRows = await promotion.fetchBonusRows(sb, driver.phone);
  let bonusCentsTotal = 0;
  for (const b of bonusRows || []) {
    const ms = cpf.sgtDateToMs(String(b.period_start || '').slice(0, 10));
    if (ms === null || ms < from || ms > to) continue;
    bonusCentsTotal += Number(b.bonus_cents) || 0;
  }
  // Period gross earnings for CPF purposes: driver share + ERP + bonus.
  const grossEarningsCents = driverShareCentsTotal + erpCentsTotal + bonusCentsTotal;

  // CPF is a MONTHLY calculation (server/cpf.js), never a per-day or
  // per-week rate. A monthly statement shows that month's CPF. A daily
  // or weekly statement shows the month-to-date CPF estimate for the
  // calendar month containing the period end, counting that month's
  // earnings from the 1st up to the period end, labelled as such.
  // Prior months of the year feed the S$102,000 annual NE ceiling.
  const isMonthly = period === 'monthly';
  const cpfMonthKey = cpf.monthKeyFromMs(isMonthly ? from : to);
  const deliveredAll = await fetchDeliveredOrders(driver.phone);
  const cpfBuckets = cpf.aggregateMonthlyEarnings({
    orders: cpfOrderRows(deliveredAll),
    bonuses: cpfBonusRows(bonusRows),
    driverMode: driver.mode_of_transport,
    cutoffMs: isMonthly ? null : to,
  });
  const cpfByMonth = cpf.calculateCpfByMonth(cpfBuckets, driver, [cpfMonthKey]);
  const cpfDetail = cpfByMonth[cpfMonthKey];
  const cpfIsMonthToDateEstimate = !isMonthly;
  const cpfIsEstimate = cpfIsMonthToDateEstimate
    || cpfMonthKey === cpf.monthKeyFromMs(Date.now());
  const monthLabel = new Date(sgtMonthStart(isMonthly ? from : to) + SGT_OFFSET_MS)
    .toLocaleDateString('en-SG', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const cpfLabel = cpfIsMonthToDateEstimate
    ? `Month-to-date CPF estimate (${monthLabel}, up to this ${period === 'daily' ? 'day' : 'week'}) — CPF is calculated monthly, not per ${period === 'daily' ? 'day' : 'week'}`
    : `CPF for ${monthLabel}${cpfIsEstimate ? ' (month in progress — estimate)' : ''}`;
  const cpfWorkerCents = cpfDetail && cpfDetail.available ? cpfDetail.workerCents : null;
  // Only a monthly statement nets the worker CPF share against the
  // period gross; netting a month-to-date figure against one day/week
  // would misstate the period payout.
  const totalPaymentCents = isMonthly && cpfWorkerCents !== null
    ? grossEarningsCents - cpfWorkerCents
    : grossEarningsCents;
  return {
    period,
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    jobs,
    completedJobs: jobs.length,
    grossFaresCents,
    driverShareCents: driverShareCentsTotal,
    erpCents: erpCentsTotal,
    bonusCents: bonusCentsTotal,
    grossEarningsCents,
    cashCollectedCents: cashCollectedCentsTotal,
    payoutCents: driverShareCentsTotal,
    platformCents: platformCentsTotal,
    subagentCents: subagentCentsTotal,
    adminCents: adminCentsTotal,
    cpf: cpfDetail,
    cpfLabel,
    cpfIsEstimate,
    cpfIsMonthToDateEstimate,
    cpfMonthKey,
    // Back-compat aliases for older clients. cpfRate is the full
    // (>S$750 NE) worker rate for the cohort/age/year, not a flat
    // rate applied to this period.
    cpfRate: cpfDetail ? cpfDetail.workerPercent : null,
    cpfAge: cpfDetail ? cpfDetail.age : null,
    cpfWorkerCents,
    cpfOperatorCents: cpfDetail && cpfDetail.available ? cpfDetail.operatorCents : null,
    cpfTotalCents: cpfDetail && cpfDetail.available ? cpfDetail.totalCents : null,
    cpfWithheldCents: cpfWorkerCents === null ? 0 : cpfWorkerCents,
    totalPaymentCents,
    hoursOnline: 'Not tracked',
    cpfNote: !cpfDetail || !cpfDetail.available
      ? 'Your date of birth is not on file, so CPF cannot be computed for this statement.'
      : cpfLabel,
    note: 'CPF figures are estimates. The worker CPF share is held back from wallet withdrawals; no money is sent to CPF Board by this app yet.',
  };
}

async function listWithdrawals(body) {
  const { driver } = await requireDriver(body);
  const rows = await sb.get('delivery_withdrawals', {
    select: 'id,amount_cents,bank_name,bank_account_masked,status,created_at,decided_at',
    driver_id: `eq.${driver.id}`,
    order: 'created_at.desc',
    limit: '100',
  });
  const label = (s) => {
    const v = String(s || '').toLowerCase();
    if (v === 'pending') return 'Pending';
    if (v === 'paid') return 'Paid';
    if (v === 'rejected') return 'Rejected';
    return s || '';
  };
  return {
    withdrawals: (rows || []).map((w) => ({
      id: w.id,
      amountCents: w.amount_cents,
      bankName: w.bank_name,
      bankAccountMasked: w.bank_account_masked,
      status: String(w.status || '').toLowerCase(),
      statusLabel: label(w.status),
      createdAt: w.created_at,
      decidedAt: w.decided_at,
    })),
  };
}

// ============================ Message Admin chat and support ============================

async function findAdminConversation(driverId) {
  const rows = await sb.get('delivery_admin_conversations', {
    select: '*',
    participant_role: 'eq.driver',
    participant_id: `eq.${driverId}`,
    limit: '1',
  });
  return rows && rows[0] ? rows[0] : null;
}

async function shapeDriverAdminMessage(m) {
  // Driver-facing: assistant replies are PLAIN "Admin" — no AI label,
  // no mention that an AI answered.
  const sender = m.sender === 'participant' ? 'driver' : 'admin';
  return {
    id: m.id,
    sender,
    body: m.body,
    createdAt: m.created_at,
    hasPhoto: Boolean(m.photo_path),
    photoUrl: m.photo_path ? await sb.signedPhotoUrl(m.photo_path) : '',
  };
}

async function getDriverAdminChat(body) {
  const { driver } = await requireDriver(body);
  const conv = await findAdminConversation(driver.id);
  if (!conv) {
    return { conversationId: null, messages: [], needsAdmin: false, adminPresent: false, aiEnabled: store.get('ai_admin_replies_enabled') !== 'off' };
  }
  const rows = await sb.get('delivery_admin_messages', {
    select: 'id,sender,body,photo_path,created_at',
    conversation_id: `eq.${conv.id}`,
    order: 'created_at.asc',
    limit: '500',
  });
  return {
    conversationId: conv.id,
    messages: await Promise.all((rows || []).map(shapeDriverAdminMessage)),
    needsAdmin: conv.needs_admin,
    adminPresent: conv.admin_present,
    aiEnabled: store.get('ai_admin_replies_enabled') !== 'off',
  };
}

async function sendDriverAdminMessage(body) {
  const { driver } = await requireDriver(body);
  if (!body.body || !String(body.body).trim()) err('Please write a message first.');
  if (String(body.body).length > 1000) err('Messages are limited to 1000 characters.');
  const text = String(body.body).slice(0, 1000);
  let conv = await findAdminConversation(driver.id);
  if (!conv) {
    const inserted = await sb.post('delivery_admin_conversations', {
      participant_role: 'driver',
      participant_id: driver.id,
      participant_name: driver.full_name,
      needs_admin: false,
      admin_present: false,
    });
    conv = inserted && inserted[0] ? inserted[0] : await findAdminConversation(driver.id);
  }
  await sb.post('delivery_admin_messages', {
    conversation_id: conv.id,
    sender: 'participant',
    body: text,
  });
  await sb.patch('delivery_admin_conversations', { updated_at: new Date().toISOString() }, { id: `eq.${conv.id}` });

  // The message is stored — return at once. The auto-reply runs in the
  // background and lands in the chat, picked up by the client's polling
  // (2026-12-07: blocking the send on the AI reply left the driver stuck
  // on "Sending…" for minutes when the LLM call stalled).
  runDriverAdminAutoReply(conv.id, driver, text).catch(() => {});
  return { conversationId: conv.id, reply: null, needsAdmin: Boolean(conv.needs_admin) };
}

// Background auto-reply for a driver admin message. Same rules as the
// old inline flow: fixed replies for profile-change / follow-up asks,
// LLM reply otherwise; any LLM failure just flags the chat for the
// admin and invents nothing. Re-reads the conversation first so an
// admin who stepped in meanwhile still silences the auto-reply.
// One safe holding reply per burst when the LLM cannot answer.
// Plain "Admin" to the driver (sender assistant, no AI label in text).
async function postDriverHoldingReplyOnce(convId) {
  try {
    const rows = await sb.get('delivery_admin_messages', {
      select: 'sender,body', conversation_id: `eq.${convId}`,
      order: 'created_at.desc', limit: '20',
    });
    if (!holding.shouldSendHoldingReply((rows || []).slice().reverse())) return null;
  } catch { /* history read failed: still acknowledge once */ }
  await sb.post('delivery_admin_messages', { conversation_id: convId, sender: 'assistant', body: holding.HOLDING_REPLY });
  return holding.HOLDING_REPLY;
}

async function runDriverAdminAutoReply(conversationId, driver, text) {
  let conv = null;
  try {
    const rows = await sb.get('delivery_admin_conversations', {
      select: 'id,needs_admin,admin_present',
      id: `eq.${conversationId}`,
      limit: '1',
    });
    conv = rows && rows[0] ? rows[0] : null;
  } catch { conv = null; }
  if (!conv || conv.admin_present || store.get('ai_admin_replies_enabled') === 'off') return;
  const convId = conv.id;
  let reply = null;
  let needsAdmin = Boolean(conv.needs_admin);
  try {
    if (ai.isProfileChange(text)) {
      // Profile-change asks get ONE fixed reply, are always flagged
      // needs_admin, and are filed as a pending profile-change request.
      reply = ai.PROFILE_CHANGE_REPLY;
      needsAdmin = true;
      await sb.post('delivery_admin_messages', { conversation_id: convId, sender: 'assistant', body: reply });
      await sb.post('delivery_profile_requests', {
        driver_id: driver.id,
        driver_name: driver.full_name,
        driver_phone: driver.phone,
        message: text,
        status: 'pending',
      });
    } else if (ai.needsAdminFlag(text)) {
      reply = ai.FOLLOW_UP_REPLY;
      needsAdmin = true;
      await sb.post('delivery_admin_messages', { conversation_id: convId, sender: 'assistant', body: reply });
    } else if (!ai.llmConfig().apiKey) {
      // No LLM key: one holding reply, flag for admin, invent nothing.
      needsAdmin = true;
      reply = await postDriverHoldingReplyOnce(convId);
    } else {
      const orders = await sb.get('delivery_orders', {
        select: 'id,status,vehicle,delivery_speed,pickup_address,dropoff_address,fare_cents,price,driver_name,payment_method,customer_name,created_at',
        driver_phone: `eq.${driver.phone}`,
        order: 'created_at.desc',
        limit: '15',
      });
      const rankMap = await orderIdRank();
      const enriched = (orders || []).map((o) => ({ ...o, sgNumber: sgNumber(rankMap.get(o.id)) }));
      const wallet = await computeWallet(driver);
      const withdrawals = await sb.get('delivery_withdrawals', {
        select: 'amount_cents,status,created_at',
        driver_id: `eq.${driver.id}`,
        order: 'created_at.desc',
        limit: '5',
      });
      const aiText = await ai.getAiReply({
        driver,
        orders: enriched,
        wallet,
        withdrawals: withdrawals || [],
        jobTypes: { unlocked: driver.job_types_unlocked || [], enabled: driver.job_types_enabled || [] },
        userMessage: text,
      });
      if (aiText) {
        reply = aiText;
        await sb.post('delivery_admin_messages', { conversation_id: convId, sender: 'assistant', body: reply });
        console.log('[ai] auto-reply sent for conversation', convId);
        if (/admin will follow up/i.test(aiText)) needsAdmin = true;
      } else {
        console.log('[ai] auto-reply empty for conversation', convId, '- flagged for admin');
        needsAdmin = true;
        reply = await postDriverHoldingReplyOnce(convId);
      }
    }
  } catch (e) {
    // LLM failure/timeout: one holding reply, flag, invent nothing.
    console.error('[ai] auto-reply failed for conversation', convId, '- flagged for admin:', e && e.message ? e.message : String(e));
    needsAdmin = true;
    try { reply = await postDriverHoldingReplyOnce(convId); } catch { /* flag below still applies */ }
  }
  try {
    if (needsAdmin !== Boolean(conv.needs_admin)) {
      await sb.patch('delivery_admin_conversations', { needs_admin: needsAdmin }, { id: `eq.${convId}` });
    }
    await sb.patch('delivery_admin_conversations', { updated_at: new Date().toISOString() }, { id: `eq.${convId}` });
  } catch { /* flagging is best-effort; the message itself is already stored */ }
}

// Real photo attach for the Message Admin chat: uploads the image to
// the proof-photos bucket (same helper as the pickup / delivery
// photos) and appends a message to the driver's admin conversation
// with photo_path set. The body is the driver's caption, if any —
// it may be empty. The automatic reply for a photo message is one
// fixed line (the assistant cannot view photos) and the conversation
// is flagged needs_admin, exactly like the other fixed auto-replies;
// when auto-reply is off or an admin has stepped in, the photo is
// stored and flagged for the admin by the normal chat flow instead.
// Driver-facing replies stay plain "Admin" — no AI label.
async function uploadDriverAdminPhoto(body) {
  const { driver } = await requireDriver(body);
  const bytes = decodePhotoInput(body.photo ?? body.photoBase64);
  if (!bytes) err('No photo was received. Please take the photo again.');
  if (bytes.length > 10 * 1024 * 1024) err('That photo is too large. Please take a smaller photo and try again.');
  const objectPath = `admin-chat/driver-${driver.id}-${Date.now()}.jpg`;
  await sb.uploadObject('proof-photos', objectPath, bytes, 'image/jpeg');
  let conv = await findAdminConversation(driver.id);
  if (!conv) {
    const inserted = await sb.post('delivery_admin_conversations', {
      participant_role: 'driver',
      participant_id: driver.id,
      participant_name: driver.full_name,
      needs_admin: false,
      admin_present: false,
    });
    conv = inserted && inserted[0] ? inserted[0] : await findAdminConversation(driver.id);
  }
  const caption = String(body.caption ?? body.body ?? '').slice(0, 1000);
  const inserted = await sb.post('delivery_admin_messages', {
    conversation_id: conv.id,
    sender: 'participant',
    body: caption,
    photo_path: objectPath,
  });
  await sb.patch('delivery_admin_conversations', { updated_at: new Date().toISOString() }, { id: `eq.${conv.id}` });

  let reply = null;
  let needsAdmin = Boolean(conv.needs_admin);
  if (!conv.admin_present && store.get('ai_admin_replies_enabled') !== 'off') {
    reply = ai.PHOTO_REPLY;
    needsAdmin = true;
    await sb.post('delivery_admin_messages', { conversation_id: conv.id, sender: 'assistant', body: reply });
    await sb.patch('delivery_admin_conversations', { needs_admin: true }, { id: `eq.${conv.id}` });
  }
  const msg = inserted && inserted[0] ? inserted[0] : null;
  const signedPhotoUrl = await sb.signedPhotoUrl(objectPath);
  return {
    conversationId: conv.id,
    message: msg ? {
      id: msg.id,
      sender: 'participant',
      body: msg.body,
      photoUrl: signedPhotoUrl,
      createdAt: msg.created_at,
    } : null,
    photoPath: objectPath,
    photoUrl: signedPhotoUrl,
    reply,
    needsAdmin,
  };
}

async function getDriverSupportInbox(body) {
  const { driver } = await requireDriver(body);
  const convs = await sb.get('delivery_admin_conversations', {
    select: '*',
    participant_role: 'eq.driver',
    participant_id: `eq.${driver.id}`,
    order: 'updated_at.desc',
    limit: '50',
  });
  const rankMap = await orderIdRank();
  const cases = [];
  for (const conv of convs || []) {
    const msgs = await sb.get('delivery_admin_messages', {
      select: 'id,sender,body,created_at',
      conversation_id: `eq.${conv.id}`,
      order: 'created_at.asc',
      limit: '200',
    });
    // Order ID only when the conversation names one (SG-##### in a message).
    let orderId = null;
    let sgId = null;
    for (const m of msgs || []) {
      const match = String(m.body || '').match(/SG-(\d{5})/i);
      if (match) {
        sgId = parseInt(match[1], 10);
        orderId = `SG-${match[1]}`;
        break;
      }
    }
    const last = (msgs || [])[(msgs || []).length - 1];
    cases.push({
      conversationId: conv.id,
      caseNumber: conv.id,
      orderId,
      sgId,
      status: conv.needs_admin ? 'Needs admin' : 'Open',
      needsAdmin: conv.needs_admin,
      adminPresent: conv.admin_present,
      updatedAt: conv.updated_at,
      createdAt: conv.created_at,
      messageCount: (msgs || []).length,
      lastMessageAt: last ? last.created_at : conv.updated_at,
      preview: last ? String(last.body || '').slice(0, 120) : '',
    });
  }
  return { cases };
}

// ============================ Driver feedback ============================

// Structured feedback from the driver to the staff: an optional 1-5 star
// rating, a required message, and an optional completed job. Stored in
// delivery_feedback (RLS off) for the Staff app to read. The table does
// not exist until supabase-schema-delivery-feedback.sql is run; the
// insert fails plainly until then.
async function submitDriverFeedback(body) {
  const { driver } = await requireDriver(body);
  const message = String(body.message || '').trim();
  if (!message) err('Please write your feedback first.');
  if (message.length > 2000) err('Feedback is limited to 2000 characters.');
  let rating = null;
  if (body.rating !== undefined && body.rating !== null && body.rating !== '') {
    rating = Number(body.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      err('Please pick a rating from 1 to 5 stars.');
    }
  }
  let orderUuid = null;
  if (body.orderId !== undefined && body.orderId !== null && String(body.orderId).trim() !== '') {
    // The job must be one the signed-in driver did. requireOwnOrder
    // resolves the SG number or uuid and checks the driver phone; it
    // does not require the job to be open, so completed jobs attach.
    const { uuid } = await requireOwnOrder(driver, body);
    orderUuid = uuid;
  }
  const inserted = await sb.post('delivery_feedback', {
    from_type: 'driver',
    from_id: driver.id,
    from_name: driver.full_name || '',
    from_phone: driver.phone || '',
    order_id: orderUuid,
    rating,
    message: message.slice(0, 2000),
  });
  const row = inserted && inserted[0] ? inserted[0] : null;
  return { feedbackId: row ? row.id : null };
}

// ============================ AI settings ============================

async function getAiAdminReplies(body) {
  // Token is accepted when the client sends one (SPEC schema carries it);
  // a missing token still reads the per-app flag, which is app-level.
  if (tokenFrom(body || {})) {
    const session = await auth.verifySession(tokenFrom(body));
    if (!session) err('Your session has expired. Please sign in again.', 401);
  }
  return { enabled: store.get('ai_admin_replies_enabled') !== 'off' ? 'on' : 'off' };
}

async function setAiAdminReplies(body) {
  if (tokenFrom(body || {})) {
    const session = await auth.verifySession(tokenFrom(body));
    if (!session) err('Your session has expired. Please sign in again.', 401);
  }
  const v = String(body.enabled || '').toLowerCase();
  if (!['on', 'off'].includes(v)) err('enabled must be "on" or "off".');
  store.save({ ai_admin_replies_enabled: v });
  return { enabled: v };
}

// ============================ Address search ============================

async function searchAddress(body) {
  if (!body.query || String(body.query).trim().length < 2) err('Please type at least 2 characters to search.');
  const results = await search.searchAddress(String(body.query).trim());
  return { results };
}

async function reverseGeocode(body) {
  const lat = Number(body.lat);
  const lng = Number(body.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) err('A valid latitude and longitude are required.');
  try {
    return await search.reverseGeocode(lat, lng);
  } catch (e) {
    // GPS failure still saves the coordinates so distances stay exact.
    return { address: '', detail: '', lat, lng, geocodeFailed: true };
  }
}


// In-app driver map route: road geometry + ETA/distance through the
// points the client is already showing (driver GPS -> pickup/stops ->
// drop-off, or the Optimize leg order). Authenticated drivers only;
// coordinates validated to Singapore and capped in search.driveRoute;
// OneMap token stays server-side, estimate fallback is labelled.
async function getDriverRoute(body) {
  const { driver } = await requireDriver(body);
  requireApproved(driver);
  requireNotSuspended(driver);
  const route = await search.driveRoute(body.points);
  if (!route) err('A valid route inside Singapore is required.');
  return { route };
}

// ============================ Dispatch ============================

const ACTIONS = {
  loginDriver,
  registerDriver,
  sendDriverEmailOtp,
  verifyDriverEmailOtp,
  resetDriverPassword,
  requestPasswordReset,
  completePasswordReset,
  logoutDriver,
  deleteDriverAccount,
  getDriverProfile,
  listDriverDocuments,
  uploadDriverDocument,
  saveDriverBank,
  getSupabaseSettings,
  saveSupabaseKey,
  listOrders,
  acceptOrder,
  advanceOrder,
  uploadPickupPhoto,
  uploadDeliveryPhoto,
  cancelDriverOrder,
  listOrderMessages,
  sendOrderMessage,
  getDriverJobTypes,
  saveDriverJobTypes,
  getDriverPreferences,
  saveDriverPreferences,
  saveDriverDistance,
  getDriverDistance,
  saveHeadingHome,
  getHeadingHome,
  saveDriverLocation,
  addErpCharge,
  listErpGantries,
  setDriverDuty,
  getDriverWallet,
  getDriverPromotion,
  requestWithdrawal,
  getDriverStatements,
  listWithdrawals,
  getDriverAdminChat,
  sendDriverAdminMessage,
  uploadDriverAdminPhoto,
  getDriverSupportInbox,
  submitDriverFeedback,
  getAiAdminReplies,
  setAiAdminReplies,
  searchAddress,
  reverseGeocode,
  getDriverRoute,
};

module.exports = {
  ACTIONS,
  autoCancelAdapter,
  _test: { jobPassesPrefs, orderCashCollectedCents, orderGrossCents, orderDiscountCents, isMissingColumnError },
};
