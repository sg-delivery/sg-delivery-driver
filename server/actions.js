// All 40 API actions (SPEC §5). Every action is POST /api/<camelCaseName>
// with a JSON body, returning {ok:true, ...} or {ok:false, error:"..."}.
// No getQuote / createOrder / HitPay action exists here: the driver never
// quotes or creates an order and never takes a card payment (SPEC §0, §12).
const crypto = require('crypto');
const sb = require('./supabase');
const store = require('./store');
const auth = require('./auth');
const search = require('./search');
const ai = require('./ai');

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

async function resolveSgId(numericId) {
  const n = parseInt(numericId, 10);
  if (!Number.isFinite(n) || n < 1) err('That order number is not valid.');
  const rows = await sb.get('delivery_orders', {
    select: 'id',
    order: 'created_at.asc,id.asc',
    limit: '10000',
  });
  const row = (rows || [])[n - 1];
  if (!row) err('That order could not be found.');
  return { uuid: row.id, rank: n };
}

async function getOrderByUuid(uuid) {
  const rows = await sb.get('delivery_orders', { select: '*', id: `eq.${uuid}`, limit: '1' });
  if (!rows || !rows.length) err('That order could not be found.');
  return rows[0];
}

// Accept either an SG number (e.g. 12 / "12") or an order uuid.
async function resolveOrderId(orderId) {
  const raw = String(orderId || '').trim();
  if (!raw) err('That order could not be found.');
  if (/^\d+$/.test(raw)) return resolveSgId(raw);
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)) {
    await getOrderByUuid(raw); // throws if missing
    const rankMap = await orderIdRank();
    return { uuid: raw, rank: rankMap.get(raw) || null };
  }
  err('That order could not be found.');
}

function photoUrl(row, urlCol, pathCol, proofCol) {
  if (row[urlCol]) return row[urlCol];
  if (row[pathCol]) return sb.publicPhotoUrl(row[pathCol]);
  if (row[proofCol]) return sb.publicPhotoUrl(row[proofCol]);
  return null;
}

function shapeOrder(row, rank) {
  const priceCents = row.price != null ? Math.round(Number(row.price) * 100) : null;
  const fareCents = row.fare_cents != null ? row.fare_cents : priceCents;
  const isCard = String(row.payment_method || '').toLowerCase() === 'card';
  const cardFeeCents = isCard && priceCents != null && fareCents != null ? Math.max(0, priceCents - fareCents) : 0;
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
    cardFeeCents,
    totalCents: priceCents,
    price: row.price,
    paymentMethod: row.payment_method,
    paymentGateway: row.payment_gateway,
    paymentReference: row.payment_reference,
    paymentStatus: row.payment_status,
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
    pickupPhotoUrl: photoUrl(row, 'pickup_photo_url', 'pickup_photo_path', 'proof_pickup_photo'),
    dropoffPhotoUrl: photoUrl(row, 'dropoff_photo_url', 'dropoff_photo_path', 'proof_dropoff_photo'),
    deliveryPhotoUrl: photoUrl(row, 'dropoff_photo_url', 'delivery_photo_path', 'proof_dropoff_photo'),
    pickupPhotoPath: row.pickup_photo_path,
    deliveryPhotoPath: row.delivery_photo_path,
    distanceKm: row.distance_km,
    estimatedTime: row.estimated_time,
    scheduledAt: row.scheduled_at,
    pickupAt: row.pickup_at,
    acceptedAt: row.accepted_at,
    pickedUpAt: row.picked_up_at,
    deliveredAt: row.delivered_at,
    cancelledBy: row.cancelled_by,
    cancelReason: row.cancel_reason,
    createdAt: row.created_at,
  };
}

// --- Vehicle catalogue keys -------------------------------------------------
// Ten types: Courier, Car, MPV, Van 1.7m, Van 2.4m, Lorry 10ft, Lorry 14ft,
// Lorry 24ft, Bike Towing, Car Towing. Catalogue keys (shared with the
// customer app): courier, car, mpv, van17, van24, lorry10, lorry14,
// lorry24, bike_towing, car_towing. LIVE SURPRISE: the driver
// job_types_enabled / job_types_unlocked arrays use "motorcycle" where the
// order `vehicle` column uses "courier" (verified live 2026-12-01: driver
// 2 has "motorcycle" in both arrays). Every comparison below maps through
// this normaliser so the two spellings agree.
const JOB_TYPE_KEYS = ['motorcycle', 'car', 'mpv', 'van17', 'van24', 'lorry10', 'lorry14', 'lorry24', 'bike_towing', 'car_towing'];

function normalizeVehicleKey(value) {
  if (value === undefined || value === null) return null;
  const v = String(value).trim().toLowerCase().replace(/[\s_-]+/g, '');
  const map = {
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

async function computeWallet(driver) {
  const phone = driver.phone;
  const delivered = await sb.get('delivery_orders', {
    select: 'id,fare_cents',
    driver_phone: `eq.${phone}`,
    status: 'eq.delivered',
    limit: '1000',
  });
  let earnedCents = 0;
  let totalFaresCents = 0;
  for (const o of delivered || []) {
    const fare = o.fare_cents != null ? Number(o.fare_cents) : 0;
    totalFaresCents += fare;
    earnedCents += driverShareCents(fare);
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
  const availableCents = earnedCents - pendingWithdrawalsCents - paidWithdrawalsCents;
  return {
    earnedCents,
    availableCents,
    completedJobs: (delivered || []).length,
    totalFaresCents,
    pendingWithdrawalsCents,
    paidWithdrawalsCents,
    rejectedWithdrawalsCents,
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

function ageAt(dateOfBirth, atMs) {
  if (!dateOfBirth) return null;
  const dob = new Date(String(dateOfBirth).trim());
  if (Number.isNaN(dob.getTime())) return null;
  const at = new Date(atMs + SGT_OFFSET_MS);
  let age = at.getUTCFullYear() - dob.getUTCFullYear();
  const monthDiff = at.getUTCMonth() - dob.getUTCMonth();
  if (monthDiff < 0 || (monthDiff === 0 && at.getUTCDate() < dob.getUTCDate())) age -= 1;
  return age;
}

// 2026 CPF Board Platform Workers Act worker rates by age band.
function cpfRateForAge(age) {
  if (age === null || age === undefined) return null;
  if (age <= 35) return 13;
  if (age <= 45) return 14;
  if (age <= 50) return 15;
  if (age <= 60) return 15.5;
  if (age <= 65) return 12.5;
  if (age <= 70) return 9.5;
  return 5.5;
}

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

async function registerDriver(body) {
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
    password_hash: auth.hashPassword(phone, body.password),
  };
  const inserted = await sb.post('delivery_drivers', row);
  const created = inserted && inserted[0] ? inserted[0] : await auth.findDriverByLoginId(phone);
  if (!created) err('Your account could not be created. Please try again.');
  const { token } = await auth.createSession(created.id);
  return { driver: auth.publicDriver(created), token };
}

async function resetDriverPassword(body) {
  requireFields(body, ['loginId', 'newPassword']);
  if (String(body.newPassword).length < 6) err('Your new password must be at least 6 characters.');
  const row = await auth.findDriverByLoginId(body.loginId);
  if (!row) err('No account was found for that phone number or email.');
  await sb.patch('delivery_drivers', {
    password_hash: auth.hashPassword(row.phone, body.newPassword),
  }, { id: `eq.${row.id}` });
  // Log straight in with the new password, like the live app.
  const { token } = await auth.createSession(row.id);
  const full = await getDriverRowById(row.id);
  return { driver: auth.publicDriver(full || row), token };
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
      dateOfBirth: rest.date_of_birth,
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
      suspended: rest.suspended,
      suspendedReason: rest.suspended_reason,
      subagentId: rest.subagent_id,
      jobTypesEnabled: rest.job_types_enabled || [],
      jobTypesUnlocked: rest.job_types_unlocked || [],
      createdAt: rest.created_at,
      updatedAt: rest.updated_at,
    },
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
  // Platform rule (2026-12-07, Jayson): drivers only see jobs whose
  // pickup is 3–5 km away. This REPLACES the driver's own distance
  // to pick-up preference and the Distance sidebar pick — a driver
  // cannot widen or narrow it. Needs a real GPS fix and pickup
  // coordinates; with neither, the server says so and does not filter.
  // (distancePick is kept in the signature for callers but ignored.)
  if (gps && order.pickup_lat != null && order.pickup_lng != null) {
    // Round to 0.1 km first: a pickup at exactly 5.0 km can measure
    // 5.0000000001 in floating point and would wrongly be hidden.
    const d = Math.round(haversineKm(gps.lat, gps.lng, Number(order.pickup_lat), Number(order.pickup_lng)) * 10) / 10;
    if (d < 3 || d > 5) return false;
  }
  return true;
}

async function listOrders(body) {
  const { driver } = await requireDriver(body);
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
  let distanceNotFiltered = false;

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
    // Order Preferences + Distance filters apply genuinely to Available
    // jobs. Heading-home is NOT filtered here: the client filters from
    // listOrders + the saved destination (see saveHeadingHome).
    // The 3–5 km pickup rule always applies, so with no GPS fix the
    // distance filter cannot run at all.
    if (!gps) {
      distanceNotFiltered = true; // no GPS fix: do not filter by distance
    }
    available = onRows
      .filter((r) => jobPassesPrefs(r, prefs, distancePick, gps))
      .map((r) => shapeOrder(r, rankMap.get(r.id)));
  }

  if (scope === 'all' || scope === 'mine' || scope === 'my' || scope === 'myjobs') {
    const rows = await sb.get('delivery_orders', {
      select: '*',
      driver_phone: `eq.${driver.phone}`,
      order: 'created_at.desc',
      limit: String(limit),
    });
    mine = (rows || []).map((r) => shapeOrder(r, rankMap.get(r.id)));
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
  return {
    orders,
    availableCount: available.length,
    myJobsCount: mine.length,
    gpsAvailable: Boolean(gps),
    distanceNotFiltered,
    lastLocation: gps ? { lat: gps.lat, lng: gps.lng, updatedAt: gps.updated_at } : null,
  };
}

async function driverInProgressJob(phone) {
  const rows = await sb.get('delivery_orders', {
    select: 'id,status',
    driver_phone: `eq.${phone}`,
    status: 'in.(accepted,at_pickup,picked_up)',
    limit: '1',
  });
  return rows && rows[0] ? rows[0] : null;
}

async function acceptOrder(body) {
  const { driver } = await requireDriver(body);
  requireApproved(driver);
  requireNotSuspended(driver);
  const { uuid, rank } = await resolveSgId(body.id);
  const order = await getOrderByUuid(uuid);
  // ONE-JOB-AT-A-TIME GUARD (server-side, mandatory).
  const busy = await driverInProgressJob(driver.phone);
  if (busy) {
    err('You already have a job in progress — finish it or cancel it before accepting another one');
  }
  if (order.status !== 'searching') {
    err('This job is no longer available. It may already have been taken or cancelled.');
  }
  const enabled = (driver.job_types_enabled || []).map((k) => normalizeVehicleKey(k)).filter(Boolean);
  const key = normalizeVehicleKey(order.vehicle);
  if (!key || !enabled.includes(key)) {
    err('This job type is switched off in your My Job Types. Turn it on to accept this kind of job.');
  }
  await sb.patch('delivery_orders', {
    driver_phone: driver.phone,
    driver_name: driver.full_name,
    driver_vehicle: driver.mode_of_transport,
    driver_plate: driver.plate_number,
    status: 'accepted',
    accepted_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }, { id: `eq.${uuid}` });
  const updated = await getOrderByUuid(uuid);
  const rankMap = await orderIdRank();
  return {
    sgId: rank,
    sgNumber: sgNumber(rank),
    status: 'accepted',
    order: shapeOrder(updated, rankMap.get(uuid) || rank),
  };
}

async function advanceOrder(body) {
  const { driver } = await requireDriver(body);
  const { uuid, rank } = await resolveSgId(body.id);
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
    order: shapeOrder(updated, rankMap.get(uuid) || rank),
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
  const { uuid, rank } = await resolveSgId(body.id);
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
  // delivery_photo_path); the public URL is built from the path on read.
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
    photoUrl: sb.publicPhotoUrl(objectPath),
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
  const { uuid, rank } = await resolveSgId(body.id);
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
    order: shapeOrder(updated, rankMap.get(uuid) || rank),
  };
}

// ============================ GoRide rides — driver side ============================
// Rides live in the merged customer app's ride_orders table (same Supabase
// project). The customer side needs no changes: its shapeRide already
// returns driver_name/phone/vehicle/plate and its Rides screen already
// shows the driver + Call driver once one accepts. The driver side below
// only ever touches rides through these actions.
//
// NOTE: ride_orders gains six driver-side columns (accepted_at,
// arrived_at, started_at, completed_at, cancelled_by, cancel_reason) via
// supabase-schema-ride-driver-fields.sql — Jayson checks that file first,
// then runs it, then this code deploys. Until it runs, accept/cancel
// patches that set those columns fail; reads are unaffected (a missing
// column simply reads as undefined).

// Tier labels + seat counts. Mirrors the merged customer app's
// server/rideFare.js RIDE_SERVICES — the driver app keeps its own copy
// so it never imports from the customer app. Legacy tiers (comfort, xl)
// stay computable for old ride_orders rows.
const RIDE_TIER_LABELS = {
  anyride: 'AnyRide',
  goride_go: 'GoRide GO',
  economy_large: 'Economy Large',
  junior: 'Junior',
  junior_large: 'Junior Large',
  pets_carrier: 'Pets (Carrier)',
  pets_leashed: 'Pets (Leashed)',
  premium: 'Premium',
  premium_large: 'Premium Large',
  standard_taxi: 'Standard Taxi',
  exec_large: 'Exec Large',
  go_green: 'Go Green',
  wheelchair_space: 'Wheelchair Space',
  taxi_metered_standard: 'Standard Taxi – Metered',
  taxi_metered_large: 'Large Taxi – Metered',
  taxi_metered_premium: 'Premium Taxi – Metered',
  taxi_metered_premium_large: 'Premium Large Taxi – Metered',
  comfort: 'Comfort',
  xl: 'XL',
};
const RIDE_TIER_SEATS = {
  anyride: 4,
  goride_go: 4,
  economy_large: 6,
  junior: 4,
  junior_large: 6,
  pets_carrier: 2,
  pets_leashed: 2,
  premium: 4,
  premium_large: 6,
  standard_taxi: 4,
  exec_large: 6,
  go_green: 4,
  wheelchair_space: 4,
  taxi_metered_standard: 4,
  taxi_metered_large: 6,
  taxi_metered_premium: 4,
  taxi_metered_premium_large: 6,
  comfort: 4,
  xl: 6,
};

function rideTierLabel(tier) {
  const key = String(tier || '').toLowerCase();
  return RIDE_TIER_LABELS[key] || tier || '';
}

function rideTierSeats(tier) {
  const key = String(tier || '').toLowerCase();
  return RIDE_TIER_SEATS[key] ?? 4;
}

// Vehicle rule: only Car and MPV drivers take rides at all. A 6-seater
// tier needs an MPV; 4-seater (and smaller, e.g. Pets) tiers take Car or
// MPV. Van / Lorry / Bike / Courier drivers never see rides.
function driverCanTakeRide(driver, tier) {
  const vehicle = String(driver.mode_of_transport || '').trim().toLowerCase();
  if (vehicle !== 'car' && vehicle !== 'mpv') return false;
  if (rideTierSeats(tier) === 6 && vehicle !== 'mpv') return false;
  return true;
}

// --- SG ride numbers: creation rank, 1-based, by created_at asc, id asc ---
async function rideIdRank() {
  const rows = await sb.get('ride_orders', {
    select: 'id',
    order: 'created_at.asc,id.asc',
    limit: '10000',
  });
  const map = new Map();
  (rows || []).forEach((r, i) => map.set(r.id, i + 1));
  return map;
}

function rideNumber(n) {
  return `RD-${String(n).padStart(5, '0')}`;
}

function shapeRide(row, rank, pickupDistanceKm = null) {
  return {
    id: row.id,
    rideNumber: rank ? rideNumber(rank) : null,
    rideId: rank,
    status: row.status,
    pickupAddress: row.pickup_address,
    dropoffAddress: row.dropoff_address,
    pickupLat: row.pickup_lat,
    pickupLng: row.pickup_lng,
    dropoffLat: row.dropoff_lat,
    dropoffLng: row.dropoff_lng,
    tier: row.vehicle_tier,
    tierLabel: rideTierLabel(row.vehicle_tier),
    pricing: row.pricing || (row.fare_cents == null ? 'metered' : 'fixed'),
    fareCents: row.fare_cents,
    cardFeeCents: row.card_fee_cents || 0,
    totalCents: row.total_cents,
    distanceKm: row.distance_km != null ? Number(row.distance_km) : null,
    paymentMethod: row.payment_method,
    riderName: row.rider_name,
    riderPhone: row.rider_phone,
    driverName: row.driver_name,
    driverPhone: row.driver_phone,
    driverVehicle: row.driver_vehicle,
    driverPlate: row.driver_plate,
    pickupDistanceKm,
    createdAt: row.created_at,
    acceptedAt: row.accepted_at || null,
    cancelReason: row.cancel_reason || null,
    cancelledBy: row.cancelled_by || null,
  };
}

async function getRideByUuid(uuid) {
  const rows = await sb.get('ride_orders', { select: '*', id: `eq.${uuid}`, limit: '1' });
  if (!rows || !rows.length) err('That ride could not be found.');
  return rows[0];
}

async function driverInProgressRide(phone) {
  const rows = await sb.get('ride_orders', {
    select: 'id,status',
    driver_phone: `eq.${phone}`,
    status: 'in.(accepted,arrived,started)',
    limit: '1',
  });
  return rows && rows[0] ? rows[0] : null;
}

async function listRides(body) {
  const { driver } = await requireDriver(body);
  requireApproved(driver);
  requireNotSuspended(driver);
  const gps = await getLastDriverLocation(driver.id);
  const rankMap = await rideIdRank();

  const rows = await sb.get('ride_orders', {
    select: '*',
    status: 'eq.searching',
    order: 'created_at.desc',
    limit: '100',
  });
  // Vehicle rule first, then the 3–5 km pickup band (same rule as
  // delivery jobs in jobPassesPrefs): a ride shows only when the pickup
  // is 3–5 km from the driver's last known position. No GPS fix, or no
  // pickup coordinates on the ride, means the distance cannot be
  // measured — the ride is shown, not hidden.
  const available = (rows || [])
    .filter((r) => driverCanTakeRide(driver, r.vehicle_tier))
    .map((r) => {
      let d = null;
      if (gps && r.pickup_lat != null && r.pickup_lng != null) {
        // Rounded to 0.1 km first: a pickup at exactly 5.0 km measures
        // 5.0000000001 in floating point and would otherwise be hidden.
        d = Math.round(haversineKm(gps.lat, gps.lng, Number(r.pickup_lat), Number(r.pickup_lng)) * 10) / 10;
      }
      return { row: r, distanceKm: d };
    })
    .filter(({ distanceKm: d }) => d === null || (d >= 3 && d <= 5))
    .map(({ row: r, distanceKm: d }) => shapeRide(
      r,
      rankMap.get(r.id),
      d == null ? null : Math.round(d * 10) / 10,
    ));

  // The driver's own rides: active one first, then history, newest first.
  const mine = await sb.get('ride_orders', {
    select: '*',
    driver_phone: `eq.${driver.phone}`,
    order: 'created_at.desc',
    limit: '100',
  });
  const myRides = (mine || []).map((r) => shapeRide(r, rankMap.get(r.id)));
  const activeRide = myRides.find((r) => ['accepted', 'arrived', 'started'].includes(r.status)) || null;

  return {
    rides: available,
    myRides,
    activeRide,
    gpsAvailable: Boolean(gps),
    distanceNotFiltered: !gps,
  };
}

async function acceptRide(body) {
  const { driver } = await requireDriver(body);
  requireApproved(driver);
  requireNotSuspended(driver);
  const id = String(body.id || body.rideId || '').trim();
  if (!id) err('That ride could not be found.');
  const ride = await getRideByUuid(id);
  if (ride.status !== 'searching') {
    err('This ride is no longer available. It may already have been taken or cancelled.');
  }
  if (!driverCanTakeRide(driver, ride.vehicle_tier)) {
    err('Your vehicle cannot take this ride. 6-seater rides need an MPV.');
  }
  // ONE-ACTIVE-JOB GUARD (server-side, mandatory): one delivery job or
  // one ride at a time, never both.
  const busyDelivery = await driverInProgressJob(driver.phone);
  if (busyDelivery) {
    err('You already have a delivery job in progress — finish it or cancel it before accepting a ride');
  }
  const busyRide = await driverInProgressRide(driver.phone);
  if (busyRide) {
    err('You already have a ride in progress — finish it or cancel it before accepting another one');
  }
  const now = new Date().toISOString();
  await sb.patch('ride_orders', {
    driver_phone: driver.phone,
    driver_name: driver.full_name,
    driver_vehicle: driver.mode_of_transport,
    driver_plate: driver.plate_number,
    status: 'accepted',
    accepted_at: now,
    updated_at: now,
  }, { id: `eq.${ride.id}` });
  const updated = await getRideByUuid(ride.id);
  const rankMap = await rideIdRank();
  const rank = rankMap.get(ride.id) || null;
  return {
    rideId: updated.id,
    rideNumber: rank ? rideNumber(rank) : null,
    status: 'accepted',
    ride: shapeRide(updated, rank),
  };
}

async function updateRideStatus(body) {
  const { driver } = await requireDriver(body);
  const id = String(body.id || body.rideId || '').trim();
  if (!id) err('That ride could not be found.');
  const stage = String(body.stage || body.status || '').trim().toLowerCase();
  if (!['arrived', 'started', 'completed'].includes(stage)) {
    err('That stage is not valid. Use arrived, started or completed.');
  }
  const ride = await getRideByUuid(id);
  if (ride.driver_phone !== driver.phone) {
    err('That ride is not assigned to you.');
  }
  if (ride.status === 'cancelled') err('This ride was cancelled, so it can no longer be changed.');
  if (ride.status === 'completed') err('This ride has already been completed.');
  const now = new Date().toISOString();
  const patch = { updated_at: now };
  if (stage === 'arrived') {
    if (ride.status !== 'accepted') {
      err('You can only mark arrival on a ride you have accepted.');
    }
    patch.status = 'arrived';
    patch.arrived_at = now;
  } else if (stage === 'started') {
    if (ride.status !== 'arrived') {
      err('Please mark that you have arrived at the pickup first.');
    }
    patch.status = 'started';
    patch.started_at = now;
  } else {
    if (ride.status !== 'started') {
      err('Please start the trip before completing it.');
    }
    patch.status = 'completed';
    patch.completed_at = now;
    // Metered rides store no fare at request time: the taxi meter
    // decides it, so the driver enters the meter total on completion.
    // Card fee matches the customer app: round(fare x 2.8%) + $0.50.
    const isMetered = String(ride.pricing || '').toLowerCase() === 'metered' || ride.fare_cents == null;
    if (isMetered) {
      const meterFare = parseInt(body.meterFareCents, 10);
      if (!Number.isFinite(meterFare) || meterFare <= 0) {
        err('Enter the meter total for this trip.');
      }
      patch.fare_cents = meterFare;
      const isCard = String(ride.payment_method || '').toLowerCase() === 'card';
      const fee = isCard ? Math.round(meterFare * 0.028) + 50 : 0;
      patch.card_fee_cents = fee;
      patch.total_cents = meterFare + fee;
    }
  }
  await sb.patch('ride_orders', patch, { id: `eq.${ride.id}` });
  const updated = await getRideByUuid(ride.id);
  const rankMap = await rideIdRank();
  const rank = rankMap.get(ride.id) || null;
  return {
    rideId: updated.id,
    rideNumber: rank ? rideNumber(rank) : null,
    status: updated.status,
    ride: shapeRide(updated, rank),
  };
}

async function cancelRide(body) {
  const { driver } = await requireDriver(body);
  const id = String(body.id || body.rideId || '').trim();
  if (!id) err('That ride could not be found.');
  const reason = String(body.reason || '').trim();
  if (!reason) err('Please tell us why you are cancelling this ride.');
  const ride = await getRideByUuid(id);
  if (ride.driver_phone !== driver.phone) {
    err('That ride is not assigned to you.');
  }
  if (ride.status === 'completed') err('This ride has already been completed, so it can no longer be cancelled.');
  if (ride.status === 'cancelled') {
    const rankMap = await rideIdRank();
    const rank = rankMap.get(ride.id) || null;
    return {
      rideId: ride.id,
      rideNumber: rank ? rideNumber(rank) : null,
      status: 'cancelled',
    };
  }
  if (!['accepted', 'arrived'].includes(ride.status)) {
    err('This ride can no longer be cancelled — the trip has already started.');
  }
  await sb.patch('ride_orders', {
    status: 'cancelled',
    cancelled_by: 'driver',
    cancel_reason: reason.slice(0, 500),
    updated_at: new Date().toISOString(),
  }, { id: `eq.${ride.id}` });
  const updated = await getRideByUuid(ride.id);
  const rankMap = await rideIdRank();
  const rank = rankMap.get(ride.id) || null;
  return {
    rideId: updated.id,
    rideNumber: rank ? rideNumber(rank) : null,
    status: 'cancelled',
    ride: shapeRide(updated, rank),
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
  const { uuid, rank } = await requireOwnOrder(driver, body.orderId);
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
  const { uuid, rank } = await requireOwnOrder(driver, body.orderId);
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

async function saveDriverLocation(body) {
  const { driver } = await requireDriver(body);
  const lat = Number(body.lat);
  const lng = Number(body.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) err('A valid latitude and longitude are required.');
  if (!driver.on_duty) {
    err('You are off duty. Go online to share your location.');
  }
  const driverUuid = driverLocationUuid(driver.id);
  const now = new Date().toISOString();
  const existing = await sb.get('delivery_driver_locations', {
    select: 'id',
    driver_id: `eq.${driverUuid}`,
    limit: '1',
  });
  if (existing && existing.length) {
    await sb.patch('delivery_driver_locations', {
      lat,
      lng,
      order_id: null,
      updated_at: now,
    }, { id: `eq.${existing[0].id}` });
  } else {
    await sb.post('delivery_driver_locations', {
      driver_id: driverUuid,
      lat,
      lng,
      order_id: null,
      updated_at: now,
    });
  }
  return { saved: true, lat, lng };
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
  if (amountCents > wallet.availableCents) {
    err(`That is more than your available balance of S$${(wallet.availableCents / 100).toFixed(2)}.`);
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
  for (const o of rows || []) {
    // A delivered order counts in the period of its delivery; fall back
    // to created_at when delivered_at is missing.
    const whenMs = new Date(o.delivered_at || o.created_at).getTime();
    if (Number.isNaN(whenMs) || whenMs < from || whenMs > to) continue;
    const fare = o.fare_cents != null ? Number(o.fare_cents) : 0;
    const share = driverShareCents(fare);
    const platform = fare - share;
    const subagent = hasSubagent ? Math.round(fare * 0.05) : 0;
    const admin = platform - subagent;
    grossFaresCents += fare;
    driverShareCentsTotal += share;
    platformCentsTotal += platform;
    subagentCentsTotal += subagent;
    adminCentsTotal += admin;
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
      platformCents: platform,
      subagentCents: subagent,
      adminCents: admin,
    });
  }
  // CPF withholding line — statement only. No money is withheld or moved
  // by this app, and SG Delivery does not send money to CPF Board.
  const age = ageAt(driver.date_of_birth, to);
  const cpfRate = cpfRateForAge(age);
  const cpfWithheldCents = cpfRate === null ? 0 : Math.round(driverShareCentsTotal * cpfRate / 100);
  const totalPaymentCents = driverShareCentsTotal - cpfWithheldCents;
  return {
    period,
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    jobs,
    completedJobs: jobs.length,
    grossFaresCents,
    driverShareCents: driverShareCentsTotal,
    payoutCents: driverShareCentsTotal,
    platformCents: platformCentsTotal,
    subagentCents: subagentCentsTotal,
    adminCents: adminCentsTotal,
    cpfRate,
    cpfAge: age,
    cpfWithheldCents,
    totalPaymentCents,
    hoursOnline: 'Not tracked',
    cpfNote: cpfRate === null
      ? 'Your date of birth is not on file, so the CPF withholding rate cannot be computed for this statement.'
      : `Withheld earnings for CPF · ${cpfRate}%`,
    note: 'The CPF withholding line is for this statement only. SG Delivery does not send money to CPF Board.',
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

function shapeDriverAdminMessage(m) {
  // Driver-facing: assistant replies are PLAIN "Admin" — no AI label,
  // no mention that an AI answered.
  const sender = m.sender === 'participant' ? 'driver' : 'admin';
  return {
    id: m.id,
    sender,
    body: m.body,
    createdAt: m.created_at,
    hasPhoto: Boolean(m.photo_path),
    photoUrl: m.photo_path ? sb.publicPhotoUrl(m.photo_path) : '',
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
    messages: (rows || []).map(shapeDriverAdminMessage),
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
      // No LLM key: auto-reply is off. Store, flag, invent nothing.
      needsAdmin = true;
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
      }
    }
  } catch (e) {
    // LLM failure: flag for the admin, never invent a reply.
    console.error('[ai] auto-reply failed for conversation', convId, '- flagged for admin:', e && e.message ? e.message : String(e));
    needsAdmin = true;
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
  return {
    conversationId: conv.id,
    message: msg ? {
      id: msg.id,
      sender: 'participant',
      body: msg.body,
      photoUrl: sb.publicPhotoUrl(objectPath),
      createdAt: msg.created_at,
    } : null,
    photoPath: objectPath,
    photoUrl: sb.publicPhotoUrl(objectPath),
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
    const { uuid } = await requireOwnOrder(driver, body.orderId);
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

// ============================ Dispatch ============================

const ACTIONS = {
  loginDriver,
  registerDriver,
  resetDriverPassword,
  logoutDriver,
  deleteDriverAccount,
  getDriverProfile,
  saveDriverBank,
  getSupabaseSettings,
  saveSupabaseKey,
  listOrders,
  acceptOrder,
  advanceOrder,
  uploadPickupPhoto,
  uploadDeliveryPhoto,
  cancelDriverOrder,
  listRides,
  acceptRide,
  updateRideStatus,
  cancelRide,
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
  setDriverDuty,
  getDriverWallet,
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
};

module.exports = { ACTIONS };
