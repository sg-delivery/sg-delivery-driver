// Supabase PostgREST client (server-side only). The Secret (service_role)
// key is read ONLY from the SUPABASE_SECRET_KEY environment variable on
// this Render server, so the delivery_* tables can stay locked behind
// RLS with no anon policies. It must never reach the client/browser, be
// pasted into any setup UI, be stored in the app store, or be logged.
// Fallback (pre-lockdown / local dev): Publishable (anon) key from
// SUPABASE_PUBLISHABLE_KEY env or the saved setup key. Key is sent in
// the `apikey` header only — never in `Authorization` (the new
// sb_secret_/sb_publishable_ keys are not bearer tokens).
const store = require('./store');

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://odoayumfghogyxpruvzy.supabase.co';

// Server-only Secret key first (Render env), then Publishable fallback.
function getKey() {
  return (process.env.SUPABASE_SECRET_KEY || '').trim()
    || process.env.SUPABASE_PUBLISHABLE_KEY
    || store.get('supabase_publishable_key')
    || '';
}

function isSecretKey(key) {
  if (!key || typeof key !== 'string') return false;
  const k = key.trim();
  if (k.startsWith('sb_secret_')) return true;
  const parts = k.split('.');
  if (parts.length === 3) {
    try {
      return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')).role === 'service_role';
    } catch (e) { return false; }
  }
  return false;
}

// Never expose even a hint of the Secret key in UI responses or logs.
function keyHint(key) {
  return key && !isSecretKey(key) ? key.slice(-4) : '';
}

// Refuse anything that looks like a Supabase Secret / service_role key.
// Publishable keys are `sb_publishable_...` or a legacy JWT with role "anon".
function classifyKey(key) {
  if (!key || typeof key !== 'string') return { ok: false, reason: 'empty' };
  const k = key.trim();
  if (k.startsWith('sb_secret_')) {
    return { ok: false, reason: 'secret', message: 'That looks like a Supabase Secret (service_role) key. Never paste it here — it belongs only in the SUPABASE_SECRET_KEY environment variable on the Render server. Please paste the Publishable key instead (it starts with sb_publishable_).' };
  }
  if (k.startsWith('sb_publishable_')) return { ok: true, kind: 'publishable' };
  // Legacy JWT form: three base64url segments, payload contains role.
  const parts = k.split('.');
  if (parts.length === 3) {
    try {
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
      if (payload.role === 'anon') return { ok: true, kind: 'jwt-anon' };
      if (payload.role === 'service_role') {
        return { ok: false, reason: 'secret', message: 'That is a Supabase service_role key. Never paste it here — it belongs only in the SUPABASE_SECRET_KEY environment variable on the Render server. Please paste the Publishable (anon) key instead.' };
      }
      return { ok: false, reason: 'role', message: 'That key is not a Publishable (anon) key for this project. Please paste the Publishable key from your Supabase project settings.' };
    } catch (e) {
      return { ok: false, reason: 'jwt', message: 'That key could not be read as a Supabase Publishable key. Please check it and paste it again.' };
    }
  }
  return { ok: false, reason: 'format', message: 'That does not look like a Supabase Publishable key (it should start with sb_publishable_). Please paste the Publishable key from your Supabase project settings.' };
}

async function request(method, table, opts = {}) {
  const key = opts.keyOverride !== undefined ? opts.keyOverride : getKey();
  if (!key) {
    const err = new Error('No Supabase Publishable key is saved yet. Open the setup screen and paste the Publishable key.');
    err.code = 'NO_KEY';
    throw err;
  }
  const params = new URLSearchParams(opts.query || {});
  const url = `${SUPABASE_URL}/rest/v1/${table}?${params.toString()}`;
  const headers = {
    apikey: key,
    'Content-Type': 'application/json',
  };
  // Prefer header: return=representation and/or caller-supplied values
  // (opts.prefer, a string or array — e.g. 'resolution=ignore-duplicates'
  // for insert-ignore-duplicates upserts), combined into one header.
  const prefer = [];
  if (opts.returnRepresentation) prefer.push('return=representation');
  if (opts.prefer) prefer.push(...(Array.isArray(opts.prefer) ? opts.prefer : [opts.prefer]));
  if (prefer.length) headers.Prefer = prefer.join(', ');
  const res = await fetch(url, {
    method,
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    redirect: 'manual',
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (e) { data = text; }
  if (!res.ok) {
    const msg = (data && data.message) || (typeof data === 'string' ? data : '') || `Supabase request failed (${res.status})`;
    const err = new Error(msg);
    err.status = res.status;
    err.code = data && data.code;
    throw err;
  }
  return data;
}

const get = (table, query) => request('GET', table, { query });
const post = (table, body, query) => request('POST', table, { body, query, returnRepresentation: true });
const patch = (table, body, query) => request('PATCH', table, { body, query, returnRepresentation: true });
const del = (table, query) => request('DELETE', table, { query });

// Live read probe used by setup / settings: proves the key is accepted
// right now. A refused write must surface the real cause, never the old
// misleading "Supabase refused the saved Publishable key" message.
async function probe(keyOverride) {
  try {
    await request('GET', 'delivery_drivers', { query: { select: 'id', limit: '1' }, keyOverride });
    return true;
  } catch (e) {
    if (e.status === 401 || e.status === 403) return false;
    throw e;
  }
}

// Upload raw bytes to a Storage bucket (proof-photos). The server key
// goes in the `apikey` header only; `x-upsert: true` overwrites a previous
// photo at the same path (re-takes). Returns the storage path.
async function uploadObject(bucket, objectPath, bytes, contentType) {
  const key = getKey();
  if (!key) {
    const err = new Error('No Supabase Publishable key is saved yet. Open the setup screen and paste the Publishable key.');
    err.code = 'NO_KEY';
    throw err;
  }
  const url = `${SUPABASE_URL}/storage/v1/object/${bucket}/${objectPath}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      apikey: key,
      'Content-Type': contentType || 'image/jpeg',
      'x-upsert': 'true',
    },
    body: bytes,
    redirect: 'manual',
  });
  const text = await res.text();
  if (!res.ok) {
    let msg = text || `Storage upload failed (${res.status})`;
    try { const d = JSON.parse(text); if (d.message) msg = d.message; } catch (e) { /* keep raw text */ }
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  return objectPath;
}

// --- Proof-photo URLs: signed, short-lived, server-side only -------------
// The proof-photos bucket is going private. Clients must never receive a
// permanent public URL: this server (which holds the Secret key in its
// Render environment) asks Supabase Storage to sign each photo path for
// 1 hour and hands the client only that expiring URL. Signing is cached
// per path until 5 minutes before expiry, identical in-flight requests
// share one sign call, and at most 10 sign calls run at once, so a list
// of orders does not become a storm of Storage requests. If signing
// fails for any reason (no key yet, Storage unreachable, old publishable
// key after the bucket flip) we fall back to the old public URL for
// 60 seconds at a time — while the bucket is still public nothing
// breaks, and once it is private a working Secret key signs normally.
const SIGNED_PHOTO_TTL_SECONDS = 3600;
const SIGNED_PHOTO_REFRESH_BEFORE_MS = 5 * 60 * 1000;
const SIGNED_PHOTO_FALLBACK_CACHE_MS = 60 * 1000;
const SIGNED_PHOTO_MAX_CONCURRENT = 10;
const signedPhotoCache = new Map(); // path -> { url, usableUntil }
const signedPhotoInFlight = new Map(); // path -> Promise<string>
let signedPhotoActive = 0;
const signedPhotoWaiters = [];

function acquireSignSlot() {
  if (signedPhotoActive < SIGNED_PHOTO_MAX_CONCURRENT) {
    signedPhotoActive += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => signedPhotoWaiters.push(resolve));
}

function releaseSignSlot() {
  const next = signedPhotoWaiters.shift();
  if (next) next(); // hand the slot straight to the next waiter
  else signedPhotoActive -= 1;
}

// Stored values are normally bare paths ("pickup-photo/order-12.jpg"),
// but legacy rows may hold a full public/signed/authenticated URL for
// the same bucket — pull the path back out so it can be re-signed.
function proofPhotoPath(value) {
  if (!value) return null;
  const s = String(value).trim();
  if (!s) return null;
  const m = s.match(/\/storage\/v1\/object\/(?:public|sign|authenticated)\/proof-photos\/([^?#]+)/);
  if (m) {
    try { return decodeURIComponent(m[1]); } catch (e) { return m[1]; }
  }
  if (/^https?:\/\//i.test(s)) return null; // some other host: not ours to sign
  return s.replace(/^\/+/, '');
}

function encodePhotoPath(path) {
  return path.split('/').map(encodeURIComponent).join('/');
}

function publicPhotoUrl(photoPath) {
  if (!photoPath) return null;
  const path = proofPhotoPath(photoPath);
  if (!path) return String(photoPath); // external URL: leave as stored
  return `${SUPABASE_URL}/storage/v1/object/public/proof-photos/${encodePhotoPath(path)}`;
}

async function requestSignedPhotoUrl(path) {
  const key = getKey();
  if (!key) throw new Error('No Supabase key is configured on this server.');
  await acquireSignSlot();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 5000);
  try {
    const res = await fetch(
      `${SUPABASE_URL}/storage/v1/object/sign/proof-photos/${encodePhotoPath(path)}`,
      {
        method: 'POST',
        headers: {
          apikey: key,
          // Legacy JWT keys are bearer tokens; sb_secret_/sb_publishable_
          // keys are not, so they travel in `apikey` only.
          ...(key.split('.').length === 3 ? { Authorization: `Bearer ${key}` } : {}),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ expiresIn: SIGNED_PHOTO_TTL_SECONDS }),
        signal: ctl.signal,
        redirect: 'manual',
      },
    );
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
    if (!res.ok) throw new Error(`Storage sign failed (${res.status})`);
    const signed = data && (data.signedURL || data.signedUrl || data.signed_url);
    if (!signed || typeof signed !== 'string') throw new Error('Storage sign returned no URL.');
    if (/^https?:\/\//i.test(signed)) return signed;
    // Supabase returns a path like "/object/sign/proof-photos/...?token=…"
    return `${SUPABASE_URL}/storage/v1${signed.startsWith('/') ? '' : '/'}${signed}`;
  } finally {
    clearTimeout(timer);
    releaseSignSlot();
  }
}

async function signedPhotoUrl(photoPath) {
  if (!photoPath) return null;
  const path = proofPhotoPath(photoPath);
  if (!path) return String(photoPath); // external URL: leave as stored
  const now = Date.now();
  const cached = signedPhotoCache.get(path);
  if (cached && cached.usableUntil > now) return cached.url;
  const inFlight = signedPhotoInFlight.get(path);
  if (inFlight) return inFlight;
  const promise = (async () => {
    try {
      const url = await requestSignedPhotoUrl(path);
      signedPhotoCache.set(path, {
        url,
        usableUntil: Date.now() + SIGNED_PHOTO_TTL_SECONDS * 1000 - SIGNED_PHOTO_REFRESH_BEFORE_MS,
      });
      return url;
    } catch (e) {
      // Never fail a page over a photo link: old public URL (works while
      // the bucket is public), retried after a short pause.
      const url = publicPhotoUrl(path);
      signedPhotoCache.set(path, { url, usableUntil: Date.now() + SIGNED_PHOTO_FALLBACK_CACHE_MS });
      return url;
    } finally {
      signedPhotoInFlight.delete(path);
      if (signedPhotoCache.size > 1000) {
        for (const k of signedPhotoCache.keys()) {
          if (signedPhotoCache.size <= 1000) break;
          signedPhotoCache.delete(k);
        }
      }
    }
  })();
  signedPhotoInFlight.set(path, promise);
  return promise;
}

module.exports = {
  SUPABASE_URL,
  getKey,
  keyHint,
  classifyKey,
  request,
  get,
  post,
  patch,
  del,
  probe,
  publicPhotoUrl,
  signedPhotoUrl,
  uploadObject,
};
