// Secure email password reset (2026-12-23).
//
// Replaces the old direct reset (login id + new password, no proof of
// ownership — anyone who knew a phone/email could take over the
// account). Flow now:
//   1. requestPasswordReset: generic response whether or not the
//      account exists; if it does and has an email, a single-use
//      token (32 random bytes, only its SHA-256 hash stored, 30-minute
//      expiry) is emailed as a link to this app's /reset-password page.
//   2. completePasswordReset: the token is claimed atomically
//      (PATCH ... WHERE used_at IS NULL AND expires_at > now), the
//      password hash is updated with the role's existing formula, ALL
//      sessions for that role+account are revoked, and any other
//      outstanding reset tokens for the account are deleted.
//
// Rate limits (counted in delivery_password_resets, so they survive
// restarts and are shared across the four apps): 10 requests/hour/IP,
// 5/hour/login-id, 3/hour/account. Unknown login ids still record a
// dummy attempt row so the IP/login limits bite.
//
// Email: Resend HTTP API (no SDK dependency). Server env only:
//   RESEND_API_KEY            — Resend API key (never in chat/git/client)
//   PASSWORD_RESET_FROM_EMAIL — e.g. "SG Delivery <no-reply@sgdelivery.com.sg>"
//                               (domain must be verified in Resend)
//   APP_PUBLIC_URL            — optional override of this app's public URL
//   PASSWORD_RESET_PEPPER     — optional HMAC pepper for IP/login hashes
//                               (falls back to RESEND_API_KEY)
// If email is not configured or sending fails, the response stays the
// same generic message (no account enumeration) and the reason is
// logged server-side only.
//
// Table: delivery_password_resets — see
// supabase-schema-delivery-password-resets.sql (RLS on, no policies;
// only the Render servers' Secret key can reach it).
const crypto = require('crypto');

const GENERIC_MESSAGE = 'If an account matches, we have emailed a password reset link. Please check your email (including spam). The link expires in 30 minutes.';
const TOKEN_TTL_MS = 30 * 60 * 1000;
const RATE_WINDOW_MS = 60 * 60 * 1000;
const RATE_LIMITS = { ip: 10, login: 5, account: 3 };
const TABLE = 'delivery_password_resets';

function sha256Hex(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function hashToken(token) {
  return sha256Hex(`sg-delivery-password-reset:${token}`);
}

function hmacHex(key, text) {
  return crypto.createHmac('sha256', key).update(text).digest('hex');
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function resetError(message, status = 400) {
  const e = new Error(message);
  e.status = status;
  return e;
}

// db adapter interface (each app wires its own Supabase client):
//   select(table, queryObj) -> rows
//   insert(table, row) -> rows
//   update(table, row, queryObj) -> updated rows (return=representation)
//   remove(table, queryObj)
// roles: { customer: { table, label, find(db, loginId), getById(db, id),
//                      email(row), passwordHash(row, password) }, ... }
function createPasswordReset(options) {
  const {
    db,
    roles,
    appName = 'SG Delivery',
    defaultAppUrl = '',
    env = process.env,
    fetchImpl = fetch,
    now = () => Date.now(),
    minResponseMs = 300,
    logger = console,
  } = options;

  function pepper() {
    return env.PASSWORD_RESET_PEPPER || env.RESEND_API_KEY || 'sg-delivery-password-reset';
  }

  function appUrl() {
    const raw = String(env.APP_PUBLIC_URL || defaultAppUrl || '').trim().replace(/\/+$/, '');
    if (!/^https:\/\/[^\s/]+/.test(raw)) return '';
    return raw;
  }

  function emailConfigured() {
    return Boolean(env.RESEND_API_KEY && env.PASSWORD_RESET_FROM_EMAIL && appUrl());
  }

  async function sendResetEmail(to, roleLabel, link) {
    const subject = `${appName} — reset your password`;
    const text = [
      `We received a request to reset the password for your ${appName} ${roleLabel} account.`,
      '',
      'Open this link to choose a new password (expires in 30 minutes, one use only):',
      link,
      '',
      'If you did not ask for this, ignore this email — your password has not changed.',
    ].join('\n');
    const html = `<p>We received a request to reset the password for your ${escapeHtml(appName)} ${escapeHtml(roleLabel)} account.</p>`
      + `<p><a href="${escapeHtml(link)}">Choose a new password</a> — the link expires in 30 minutes and can be used once.</p>`
      + '<p>If you did not ask for this, ignore this email — your password has not changed.</p>';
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

  async function recordDummyAttempt(role, loginHash, ipHash, atIso) {
    // Counts toward IP/login rate limits without being a usable token:
    // random hash, already used, already expired, no account.
    await db.insert(TABLE, {
      role,
      account_id: null,
      login_id_hash: loginHash,
      request_ip_hash: ipHash,
      token_hash: sha256Hex(`dummy:${crypto.randomBytes(32).toString('hex')}`),
      expires_at: atIso,
      used_at: atIso,
    });
  }

  // Always resolves with the same generic message. Never reveals
  // whether the account exists, has an email, is rate-limited, or
  // whether email sending is configured/working.
  async function request({ role, loginId, ip }) {
    const started = now();
    const finish = async () => {
      const wait = minResponseMs - (now() - started);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      return { message: GENERIC_MESSAGE };
    };
    const roleCfg = roles[role];
    const cleanLogin = String(loginId || '').trim().slice(0, 120);
    if (!roleCfg || !cleanLogin) return finish();

    const loginHash = hmacHex(pepper(), `login:${role}:${cleanLogin.toLowerCase()}`);
    const ipHash = hmacHex(pepper(), `ip:${String(ip || 'unknown')}`);
    const atIso = new Date(now()).toISOString();
    const sinceIso = new Date(now() - RATE_WINDOW_MS).toISOString();

    try {
      const [ipCount, loginCount] = await Promise.all([
        countSince({ request_ip_hash: `eq.${ipHash}` }, sinceIso, RATE_LIMITS.ip),
        countSince({ login_id_hash: `eq.${loginHash}` }, sinceIso, RATE_LIMITS.login),
      ]);
      if (ipCount >= RATE_LIMITS.ip || loginCount >= RATE_LIMITS.login) {
        logger.log(`[password-reset] rate-limited request role=${role} ip=${ipCount} login=${loginCount}`);
        return finish();
      }

      const account = await roleCfg.find(db, cleanLogin);
      const email = account ? String(roleCfg.email(account) || '').trim().toLowerCase() : '';
      if (!account || !/^\S+@\S+\.\S+$/.test(email)) {
        await recordDummyAttempt(role, loginHash, ipHash, atIso);
        return finish();
      }

      const accountCount = await countSince(
        { role: `eq.${role}`, account_id: `eq.${account.id}` },
        sinceIso,
        RATE_LIMITS.account,
      );
      if (accountCount >= RATE_LIMITS.account) {
        await recordDummyAttempt(role, loginHash, ipHash, atIso);
        logger.log(`[password-reset] account rate-limited role=${role}`);
        return finish();
      }

      if (!emailConfigured()) {
        await recordDummyAttempt(role, loginHash, ipHash, atIso);
        logger.error('[password-reset] email not configured: set RESEND_API_KEY, PASSWORD_RESET_FROM_EMAIL and APP_PUBLIC_URL on this Render service. No reset email sent.');
        return finish();
      }

      // A new request kills earlier unused links for this account.
      // Marked used, not deleted, so they still count toward the
      // per-account hourly rate limit.
      await db.update(TABLE, { used_at: atIso }, {
        role: `eq.${role}`,
        account_id: `eq.${account.id}`,
        used_at: 'is.null',
      });

      const token = crypto.randomBytes(32).toString('base64url');
      const inserted = await db.insert(TABLE, {
        role,
        account_id: account.id,
        login_id_hash: loginHash,
        request_ip_hash: ipHash,
        token_hash: hashToken(token),
        expires_at: new Date(now() + TOKEN_TTL_MS).toISOString(),
        used_at: null,
      });
      const rowId = inserted && inserted[0] ? inserted[0].id : null;
      const link = `${appUrl()}/reset-password?token=${encodeURIComponent(token)}&role=${encodeURIComponent(role)}`;
      try {
        await sendResetEmail(email, roleCfg.label, link);
      } catch (e) {
        // Do not leave a live token whose email never arrived; record a
        // dummy attempt instead so IP/login limits still count it.
        if (rowId != null) {
          await db.remove(TABLE, { id: `eq.${rowId}` }).catch(() => {});
        }
        await recordDummyAttempt(role, loginHash, ipHash, atIso).catch(() => {});
        logger.error(`[password-reset] email send failed role=${role}: ${e.message}`);
        return finish();
      }
      logger.log(`[password-reset] reset email sent role=${role}`);
      return finish();
    } catch (e) {
      // Table missing / Supabase unreachable: stay generic, log loudly.
      logger.error(`[password-reset] request failed role=${role}: ${e.message} (is delivery_password_resets created? run supabase-schema-delivery-password-resets.sql)`);
      return finish();
    }
  }

  async function complete({ token, newPassword, expectedRole }) {
    const cleanToken = String(token || '').trim();
    if (!/^[A-Za-z0-9_-]{40,60}$/.test(cleanToken)) {
      throw resetError('This reset link is not valid. Please request a new one.', 400);
    }
    if (typeof newPassword !== 'string' || newPassword.length < 6) {
      throw resetError('Your new password must be at least 6 characters.', 400);
    }
    if (newPassword.length > 100) {
      throw resetError('Your new password is too long (max 100 characters).', 400);
    }
    const rows = await db.select(TABLE, {
      select: 'id,role,account_id,expires_at,used_at',
      token_hash: `eq.${hashToken(cleanToken)}`,
      limit: '1',
    });
    const row = rows && rows[0];
    const invalid = () => resetError('This reset link is invalid, expired or already used. Please request a new one.', 400);
    if (!row || row.used_at || row.account_id == null) throw invalid();
    if (new Date(row.expires_at).getTime() <= now()) throw invalid();
    const roleCfg = roles[row.role];
    if (!roleCfg) throw invalid();
    if (expectedRole && row.role !== expectedRole) throw invalid();

    // Atomic single-use claim: only one concurrent submit can win.
    const claimed = await db.update(TABLE, { used_at: new Date(now()).toISOString() }, {
      id: `eq.${row.id}`,
      used_at: 'is.null',
      expires_at: `gt.${new Date(now()).toISOString()}`,
    });
    if (!claimed || !claimed.length) throw invalid();

    const account = await roleCfg.getById(db, row.account_id);
    if (!account) throw invalid();
    await db.update(roleCfg.table, {
      password_hash: await roleCfg.passwordHash(account, newPassword),
    }, { id: `eq.${account.id}` });

    // Revoke every session for this role+account (role matters: ids
    // share one numeric space across customer/driver/subagent/admin),
    // and kill any other outstanding reset links.
    await db.remove('delivery_sessions', {
      role: `eq.${row.role}`,
      account_id: `eq.${account.id}`,
    });
    await db.update(TABLE, { used_at: new Date(now()).toISOString() }, {
      role: `eq.${row.role}`,
      account_id: `eq.${account.id}`,
      used_at: 'is.null',
    });
    logger.log(`[password-reset] password reset completed role=${row.role}; sessions revoked`);
    return { reset: true, role: row.role };
  }

  return { request, complete, emailConfigured, GENERIC_MESSAGE };
}

module.exports = { createPasswordReset, hashToken, GENERIC_MESSAGE, RATE_LIMITS, TOKEN_TTL_MS };
