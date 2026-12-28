// Driver sign-up email OTP verification (2026-12-24).
//
// Jayson's rule: a NEW driver must verify their email with a 6-digit
// code before they can go online / accept jobs ("Verify before jobs").
// Existing drivers are grandfathered: the SQL backfills
// delivery_drivers.email_verified_at for every row that exists when it
// runs, and the gate only blocks a row whose email_verified_at column
// exists and is still NULL.
//
// Flow:
//   1. registerDriver creates the account (email_verified_at NULL),
//      then send() emails a 6-digit code via Resend. Only an HMAC hash
//      of the code is stored (delivery_driver_email_otps), 10-minute
//      expiry, single use, max 5 wrong attempts then the code is dead.
//   2. verify() checks the code (constant-time hash compare), marks
//      the OTP used and stamps email_verified_at on the driver row.
//   3. Resend is rate-limited: 60-second cooldown between sends,
//      max 5 sends/hour/driver, max 10 sends/hour/IP. A new code
//      kills every earlier unused code for that driver.
//
// Email: Resend HTTP API (no SDK), SAME server env as the secure
// password reset (server/password-reset.js):
//   RESEND_API_KEY            — Resend API key (never in chat/git/client)
//   PASSWORD_RESET_FROM_EMAIL — e.g. "SG Delivery <no-reply@send.goridesg.com>"
//                               (domain must be verified in Resend)
//   PASSWORD_RESET_PEPPER     — optional HMAC pepper (falls back to
//                               RESEND_API_KEY)
// APP_PUBLIC_URL is not needed here (the email carries a code, not a
// link). If email is not configured, send() refuses honestly with a
// 503 and NO code row is left usable — sign-up itself still succeeds
// and the driver can tap "Resend code" once Resend is set up. Do not
// deploy this before Resend is configured, or new drivers cannot
// verify and stay blocked from jobs.
//
// Table: delivery_driver_email_otps — see
// supabase-schema-delivery-driver-email-otp.sql (RLS on, no policies;
// only the Render servers' Secret key can reach it).
const crypto = require('crypto');

const TABLE = 'delivery_driver_email_otps';
const CODE_TTL_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const RESEND_COOLDOWN_MS = 60 * 1000;
const RATE_WINDOW_MS = 60 * 60 * 1000;
const RATE_LIMITS = { driver: 5, ip: 10 };

function otpError(message, status = 400, extra) {
  const e = new Error(message);
  e.status = status;
  if (extra) Object.assign(e, extra);
  return e;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

// A driver needs verification only when the column exists on the row
// and is still NULL. Rows read before the SQL ran have no such key
// (grandfathered / not set up yet) and are never blocked.
function emailVerificationRequired(driver) {
  return Boolean(driver)
    && Object.prototype.hasOwnProperty.call(driver, 'email_verified_at')
    && !driver.email_verified_at;
}

// db adapter interface (wired to this app's Supabase client):
//   select(table, queryObj) -> rows
//   insert(table, row) -> rows
//   update(table, row, queryObj) -> updated rows (return=representation)
//   remove(table, queryObj)
function createEmailOtp(options) {
  const {
    db,
    appName = 'SG Delivery',
    env = process.env,
    fetchImpl = fetch,
    now = () => Date.now(),
    logger = console,
    randomCode = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0'),
  } = options;

  function pepper() {
    return env.PASSWORD_RESET_PEPPER || env.RESEND_API_KEY || 'sg-delivery-email-otp';
  }

  function hashCode(driverId, email, code) {
    return crypto.createHmac('sha256', pepper())
      .update(`driver-email-otp:${driverId}:${String(email).toLowerCase()}:${code}`)
      .digest('hex');
  }

  function hashIp(ip) {
    return crypto.createHmac('sha256', pepper())
      .update(`ip:${String(ip || 'unknown')}`)
      .digest('hex');
  }

  function emailConfigured() {
    return Boolean(env.RESEND_API_KEY && env.PASSWORD_RESET_FROM_EMAIL);
  }

  async function sendOtpEmail(to, code) {
    const subject = `${appName} — your verification code is ${code}`;
    const text = [
      `Welcome to ${appName}!`,
      '',
      `Your email verification code is: ${code}`,
      '',
      'Enter this 6-digit code in the Driver app to verify your email.',
      'The code expires in 10 minutes. Do not share it with anyone —',
      'our staff will never ask for it.',
      '',
      'If you did not sign up as a driver, ignore this email.',
    ].join('\n');
    const html = `<p>Welcome to ${escapeHtml(appName)}!</p>`
      + `<p>Your email verification code is:</p>`
      + `<p style="font-size:32px;font-weight:bold;letter-spacing:6px">${escapeHtml(code)}</p>`
      + '<p>Enter this 6-digit code in the Driver app to verify your email. '
      + 'The code expires in 10 minutes. Do not share it with anyone — '
      + 'our staff will never ask for it.</p>'
      + '<p>If you did not sign up as a driver, ignore this email.</p>';
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 10000);
    try {
      const res = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.RESEND_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: env.PASSWORD_RESET_FROM_EMAIL,
          to: [to],
          subject,
          text,
          html,
        }),
        signal: ctl.signal,
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`Resend refused the email (HTTP ${res.status}): ${body.slice(0, 200)}`);
      }
    } finally {
      clearTimeout(timer);
    }
  }

  async function countSince(query, sinceIso, limit) {
    const rows = await db.select(TABLE, {
      select: 'id',
      ...query,
      created_at: `gt.${sinceIso}`,
      limit: String(limit + 1),
    });
    return (rows || []).length;
  }

  // Send (or resend) a code to the signed-in driver's own email.
  // The driver row is loaded server-side from the session, so a code
  // can only ever go to the account's registered email.
  async function send({ driver, ip }) {
    if (!driver || driver.id == null) throw otpError('Driver account not found.', 401);
    if (!emailVerificationRequired(driver)) {
      return { sent: false, alreadyVerified: true, message: 'Your email is already verified.' };
    }
    const email = String(driver.email || '').trim().toLowerCase();
    if (!/^\S+@\S+\.\S+$/.test(email)) {
      throw otpError('Your account has no valid email address. Please contact our staff for help.');
    }
    if (!emailConfigured()) {
      logger.error('[email-otp] email not configured: set RESEND_API_KEY and PASSWORD_RESET_FROM_EMAIL on this Render service. No OTP email sent.');
      throw otpError('Email verification is not set up yet. Please try again later or contact our staff.', 503);
    }

    const atMs = now();
    const atIso = new Date(atMs).toISOString();
    const sinceIso = new Date(atMs - RATE_WINDOW_MS).toISOString();
    const ipHash = hashIp(ip);

    // Cooldown: the newest code for this driver must be >= 60s old.
    const latest = await db.select(TABLE, {
      select: 'id,created_at',
      driver_id: `eq.${driver.id}`,
      order: 'created_at.desc',
      limit: '1',
    });
    if (latest && latest.length) {
      const ageMs = atMs - new Date(latest[0].created_at).getTime();
      if (ageMs < RESEND_COOLDOWN_MS) {
        const retryAfterSeconds = Math.ceil((RESEND_COOLDOWN_MS - ageMs) / 1000);
        throw otpError(
          `Please wait ${retryAfterSeconds} seconds before asking for a new code.`,
          429,
          { retryAfterSeconds },
        );
      }
    }

    const [driverCount, ipCount] = await Promise.all([
      countSince({ driver_id: `eq.${driver.id}` }, sinceIso, RATE_LIMITS.driver),
      countSince({ request_ip_hash: `eq.${ipHash}` }, sinceIso, RATE_LIMITS.ip),
    ]);
    if (driverCount >= RATE_LIMITS.driver || ipCount >= RATE_LIMITS.ip) {
      logger.log(`[email-otp] send rate-limited driver=${driverCount} ip=${ipCount}`);
      throw otpError('Too many codes requested. Please wait an hour and try again.', 429);
    }

    // A new code kills every earlier unused code for this driver.
    // Marked used, not deleted, so they still count toward the
    // per-driver hourly send limit.
    await db.update(TABLE, { used_at: atIso }, {
      driver_id: `eq.${driver.id}`,
      used_at: 'is.null',
    });

    const code = randomCode();
    const inserted = await db.insert(TABLE, {
      driver_id: driver.id,
      email,
      code_hash: hashCode(driver.id, email, code),
      attempts: 0,
      request_ip_hash: ipHash,
      expires_at: new Date(atMs + CODE_TTL_MS).toISOString(),
      used_at: null,
    });
    const rowId = inserted && inserted[0] ? inserted[0].id : null;
    try {
      await sendOtpEmail(email, code);
    } catch (e) {
      // Do not leave a live code whose email never arrived.
      if (rowId != null) await db.remove(TABLE, { id: `eq.${rowId}` }).catch(() => {});
      logger.error(`[email-otp] email send failed: ${e.message}`);
      throw otpError('We could not send the verification email. Please try again in a few minutes.', 502);
    }
    logger.log('[email-otp] verification code sent');
    return {
      sent: true,
      email,
      expiresInSeconds: Math.round(CODE_TTL_MS / 1000),
      resendAfterSeconds: Math.round(RESEND_COOLDOWN_MS / 1000),
      message: `We emailed a 6-digit code to ${email}. It expires in 10 minutes.`,
    };
  }

  // Check a code for the signed-in driver. Wrong codes count toward
  // the 5-attempt cap; hitting the cap kills the code.
  async function verify({ driver, code }) {
    if (!driver || driver.id == null) throw otpError('Driver account not found.', 401);
    if (!emailVerificationRequired(driver)) {
      return { verified: true, alreadyVerified: true, message: 'Your email is already verified.' };
    }
    const cleanCode = String(code || '').trim();
    if (!/^\d{6}$/.test(cleanCode)) {
      throw otpError('Please enter the 6-digit code from your email.');
    }
    const rows = await db.select(TABLE, {
      select: 'id,email,code_hash,attempts,expires_at,used_at,created_at',
      driver_id: `eq.${driver.id}`,
      used_at: 'is.null',
      order: 'created_at.desc',
      limit: '1',
    });
    const row = rows && rows[0];
    if (!row) {
      throw otpError('No code is waiting. Tap "Resend code" to get a new one.');
    }
    if (new Date(row.expires_at).getTime() <= now()) {
      await db.update(TABLE, { used_at: new Date(now()).toISOString() }, { id: `eq.${row.id}` })
        .catch(() => {});
      throw otpError('That code has expired. Tap "Resend code" to get a new one.');
    }
    if ((row.attempts || 0) >= MAX_ATTEMPTS) {
      await db.update(TABLE, { used_at: new Date(now()).toISOString() }, { id: `eq.${row.id}` })
        .catch(() => {});
      throw otpError('Too many wrong tries. Tap "Resend code" to get a new code.');
    }

    const expected = Buffer.from(row.code_hash, 'hex');
    const given = Buffer.from(hashCode(driver.id, row.email, cleanCode), 'hex');
    const matches = expected.length === given.length
      && crypto.timingSafeEqual(expected, given);
    if (!matches) {
      const attempts = (row.attempts || 0) + 1;
      const patch = { attempts };
      if (attempts >= MAX_ATTEMPTS) patch.used_at = new Date(now()).toISOString();
      await db.update(TABLE, patch, { id: `eq.${row.id}` });
      if (attempts >= MAX_ATTEMPTS) {
        throw otpError('Too many wrong tries. Tap "Resend code" to get a new code.');
      }
      const left = MAX_ATTEMPTS - attempts;
      throw otpError(`That code is not correct. ${left} ${left === 1 ? 'try' : 'tries'} left.`);
    }

    // Atomic single-use claim: only one concurrent submit can win.
    const claimed = await db.update(TABLE, { used_at: new Date(now()).toISOString() }, {
      id: `eq.${row.id}`,
      used_at: 'is.null',
      expires_at: `gt.${new Date(now()).toISOString()}`,
    });
    if (!claimed || !claimed.length) {
      throw otpError('That code was already used. Tap "Resend code" if you still need one.');
    }

    const verifiedAt = new Date(now()).toISOString();
    await db.update('delivery_drivers', { email_verified_at: verifiedAt }, {
      id: `eq.${driver.id}`,
      email_verified_at: 'is.null',
    });
    // Kill any other outstanding codes for this driver.
    await db.update(TABLE, { used_at: verifiedAt }, {
      driver_id: `eq.${driver.id}`,
      used_at: 'is.null',
    }).catch(() => {});
    logger.log('[email-otp] driver email verified');
    return { verified: true, verifiedAt, message: 'Email verified. Thank you!' };
  }

  return { send, verify, emailConfigured };
}

module.exports = {
  createEmailOtp,
  emailVerificationRequired,
  CODE_TTL_MS,
  MAX_ATTEMPTS,
  RESEND_COOLDOWN_MS,
  RATE_LIMITS,
};
