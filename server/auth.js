// Auth: password hashing and sessions, per SPEC §2.
// Formulas verified against the live Play Store test driver row
// (phone 90000012, password 1234567890) — do not change them.
//   password hash: SHA-256 hex of "sg-delivery-driver:<phone>:<password>"
//   session token stored as SHA-256 hex of "sg-delivery-session:<token>"
const crypto = require('crypto');
const sb = require('./supabase');

function normalizePhone(phone) {
  return String(phone || '').replace(/[\s-]/g, '');
}

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function hashPassword(phone, password) {
  return crypto.createHash('sha256')
    .update(`sg-delivery-driver:${normalizePhone(phone)}:${password}`)
    .digest('hex');
}

function hashSessionToken(token) {
  return crypto.createHash('sha256')
    .update(`sg-delivery-session:${token}`)
    .digest('hex');
}

function newSessionToken() {
  return crypto.randomBytes(32).toString('hex');
}

async function createSession(accountId) {
  const token = newSessionToken();
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  await sb.post('delivery_sessions', {
    token: hashSessionToken(token),
    role: 'driver',
    account_id: accountId,
    expires_at: expiresAt,
  });
  return { token, expiresAt };
}

async function verifySession(token) {
  if (!token || typeof token !== 'string') return null;
  const rows = await sb.get('delivery_sessions', {
    select: 'id,token,role,account_id,expires_at',
    token: `eq.${hashSessionToken(token)}`,
    role: 'eq.driver',
    limit: '1',
  });
  if (!rows || !rows.length) return null;
  const row = rows[0];
  if (new Date(row.expires_at).getTime() <= Date.now()) return null;
  return row;
}

async function deleteSession(token) {
  if (!token) return;
  await sb.del('delivery_sessions', { token: `eq.${hashSessionToken(token)}` });
}

// Delete only this driver's sessions. account_id alone is not enough:
// customer and driver ids share the same numeric space (both have an
// id 2, an id 12, ...), so the role filter is mandatory.
async function deleteSessionsForAccount(accountId) {
  await sb.del('delivery_sessions', { account_id: `eq.${accountId}`, role: 'eq.driver' });
}

// Find a driver row by phone (normalised) or email (lowercased).
async function findDriverByLoginId(loginId) {
  const phone = normalizePhone(loginId);
  const email = normalizeEmail(loginId);
  const rows = await sb.get('delivery_drivers', {
    select: 'id,full_name,phone,email,password_hash,approved,suspended,suspended_reason,created_at',
    or: `(phone.eq.${phone},email.eq.${email})`,
    limit: '2',
  });
  return rows && rows[0] ? rows[0] : null;
}

// The login/register shape. Both `vehicle`/`plate` (brief) and
// `modeOfTransport`/`plateNumber` (SPEC) are returned so the client can
// use either name.
function publicDriver(row) {
  return {
    id: row.id,
    fullName: row.full_name,
    phone: row.phone,
    email: row.email,
    vehicle: row.mode_of_transport,
    modeOfTransport: row.mode_of_transport,
    plate: row.plate_number,
    plateNumber: row.plate_number,
    onDuty: row.on_duty,
    // Staff approval: true once staff approve the driver in the Staff
    // app; false while the account waits. May be undefined on rows
    // read before the column existed — the client treats that as approved.
    approved: row.approved,
    // Email OTP: false only for a new driver who has not verified yet.
    // A missing column (SQL not run / grandfathered row) reads verified.
    emailVerified: !('email_verified_at' in row) || Boolean(row.email_verified_at),
    emailVerifiedAt: row.email_verified_at || null,
    // Staff suspension: true while the account is suspended in the
    // Staff app. May be undefined on rows read before the columns
    // existed — the client treats that as not suspended.
    suspended: row.suspended,
    suspendedReason: row.suspended_reason,
    // Platform-worker CPF: date of birth decides the cohort/age band;
    // cpf_opt_in (increased cohort for pre-1995 drivers) may not exist
    // as a column yet — undefined reads as false/null, never a break.
    dateOfBirth: row.date_of_birth || null,
    cpfOptIn: row.cpf_opt_in === true,
    cpfOptInAt: row.cpf_opt_in_at || null,
  };
}

// Mask a bank account number: only the last 4 digits ever leave the server.
function maskBankAccount(number) {
  const digits = String(number || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length <= 4) return `•••• ${digits}`;
  return `•••• ${digits.slice(-4)}`;
}

module.exports = {
  normalizePhone,
  normalizeEmail,
  hashPassword,
  hashSessionToken,
  newSessionToken,
  createSession,
  verifySession,
  deleteSession,
  deleteSessionsForAccount,
  findDriverByLoginId,
  publicDriver,
  maskBankAccount,
};
