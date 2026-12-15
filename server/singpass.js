// Singpass Myinfo (FAPI 2.0) staging endpoints.
//
// Public JWKS: served from SINGPASS_PUBLIC_JWK if set, otherwise derived
// from SINGPASS_PRIVATE_JWK by stripping all private parameters. Either
// env var may hold a single JWK or a JWKS object ({"keys":[...]}).
// FAPI 2.0 requires at least one signing key (use=sig) and one encryption
// key (use=enc).
//
// Staging fallback: if neither env var is set, an ephemeral EC P-256
// sig+enc pair is generated in server memory at startup and its public
// JWKS served, so the Singpass Developer Portal staging validation passes
// without manual key handling. Ephemeral keys change on every restart and
// are STAGING-ONLY — production must set SINGPASS_PRIVATE_JWK (and
// optionally SINGPASS_PUBLIC_JWK) in the environment. Env-configured keys
// always take precedence, and invalid env config still fails closed (503);
// it never falls back to ephemeral keys. Only key IDs are logged, never
// private key material.
//
// Full FAPI 2.0 flow below: PAR + PKCE + DPoP + private_key_jwt, token
// exchange, encrypted ID token / Userinfo decryption+verification.
// Authorization codes, state, tokens and Myinfo profile data are never
// logged. Retrieved profile is held server-side only, handed to the
// client once via GET /api/singpass/profile, then deleted.

const crypto = require('crypto');
const jose = require('jose');

const PRIVATE_PARAMS = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'k'];
const CURVE_SIG_ALG = { 'P-256': 'ES256', 'P-384': 'ES384', 'P-521': 'ES512' };
const ENC_ALGS = ['ECDH-ES+A128KW', 'ECDH-ES+A192KW', 'ECDH-ES+A256KW'];

function parseKeySet(raw, envName) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`${envName} is not valid JSON`);
  }
  const keys = Array.isArray(parsed && parsed.keys) ? parsed.keys : [parsed];
  if (!keys.length || keys.some((k) => !k || typeof k !== 'object')) {
    throw new Error(`${envName} does not contain any keys`);
  }
  return keys;
}

function toPublicKey(key, { rejectPrivate }) {
  if (rejectPrivate && PRIVATE_PARAMS.some((p) => p in key)) {
    throw new Error('public JWKS contains private key material');
  }
  const pub = {};
  for (const [name, value] of Object.entries(key)) {
    if (!PRIVATE_PARAMS.includes(name)) pub[name] = value;
  }
  return pub;
}

function validatePublicKeys(keys) {
  const kids = new Set();
  let hasSig = false;
  let hasEnc = false;
  for (const key of keys) {
    if (key.kty !== 'EC') throw new Error('only EC keys are supported');
    if (!CURVE_SIG_ALG[key.crv]) throw new Error(`unsupported curve: ${key.crv}`);
    if (!key.x || !key.y) throw new Error('EC key missing x/y');
    if (!key.kid || typeof key.kid !== 'string') throw new Error('key missing kid');
    if (kids.has(key.kid)) throw new Error(`duplicate kid: ${key.kid}`);
    kids.add(key.kid);
    if (key.use === 'sig') {
      if (key.alg !== CURVE_SIG_ALG[key.crv]) {
        throw new Error(`signing key alg must be ${CURVE_SIG_ALG[key.crv]} for ${key.crv}`);
      }
      hasSig = true;
    } else if (key.use === 'enc') {
      if (!ENC_ALGS.includes(key.alg)) throw new Error(`unsupported encryption alg: ${key.alg}`);
      hasEnc = true;
    } else {
      throw new Error('key use must be "sig" or "enc"');
    }
  }
  if (!hasSig || !hasEnc) {
    throw new Error('JWKS must contain at least one sig key and one enc key');
  }
  return keys;
}

// Ephemeral staging keys, generated once per process and kept only in
// memory. The private JWKs are never exported, logged, or served.
let ephemeralPrivateJwks = null;

function getEphemeralPrivateJwks() {
  if (!ephemeralPrivateJwks) {
    const makeKey = (use, alg) => {
      const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      return {
        ...privateKey.export({ format: 'jwk' }),
        kid: `staging-ephemeral-${use}-${crypto.randomUUID()}`,
        use,
        alg,
      };
    };
    ephemeralPrivateJwks = {
      keys: [makeKey('sig', 'ES256'), makeKey('enc', 'ECDH-ES+A128KW')],
    };
    console.log(
      'Singpass JWKS: no env keys configured, using ephemeral staging keys ' +
      `(kids: ${ephemeralPrivateJwks.keys.map((k) => k.kid).join(', ')}). ` +
      'Staging only — production must set SINGPASS_PRIVATE_JWK.',
    );
  }
  return ephemeralPrivateJwks;
}

// Returns the public JWKS object, or throws with a safe (secret-free) message.
// Env-configured keys take precedence; invalid env config throws (fail
// closed). Only when neither env var is set are ephemeral staging keys used.
function getPublicJwks(env = process.env) {
  if (env.SINGPASS_PUBLIC_JWK) {
    const keys = parseKeySet(env.SINGPASS_PUBLIC_JWK, 'SINGPASS_PUBLIC_JWK')
      .map((k) => toPublicKey(k, { rejectPrivate: true }));
    return { keys: validatePublicKeys(keys) };
  }
  if (env.SINGPASS_PRIVATE_JWK) {
    const keys = parseKeySet(env.SINGPASS_PRIVATE_JWK, 'SINGPASS_PRIVATE_JWK')
      .map((k) => toPublicKey(k, { rejectPrivate: false }));
    return { keys: validatePublicKeys(keys) };
  }
  const keys = getEphemeralPrivateJwks().keys
    .map((k) => toPublicKey(k, { rejectPrivate: false }));
  return { keys: validatePublicKeys(keys) };
}

function jwksHandler(req, res) {
  try {
    const jwks = getPublicJwks();
    res.set({
      'Content-Type': 'application/jwk-set+json',
      'Cache-Control': 'public, max-age=300',
    });
    res.status(200).json(jwks);
  } catch {
    // Fail closed; do not leak configuration details.
    res.set('Cache-Control', 'no-store');
    res.status(503).json({ error: 'JWKS not available' });
  }
}

// ---------------------------------------------------------------------------
// FAPI 2.0 flow (Singpass Myinfo v5, staging by default)
// Official docs: https://docs.developer.singpass.gov.sg/docs/technical-specifications/integration-guide
// Scopes (Data Catalog > Personal): uinfin=NRIC/FIN, name=Principal Name,
// dob, mobileno, email, regadd=Registered Address.
// ---------------------------------------------------------------------------

const DEFAULT_CLIENT_ID = '804WkGzukNEKoHCqTfwQSg57C5XNdih7'; // staging App ID (public identifier)
const DEFAULT_ISSUER = 'https://stg-id.singpass.gov.sg/fapi';
const DEFAULT_REDIRECT_URI = 'https://sg-delivery-driver.onrender.com/api/singpass/callback';
const DEFAULT_SCOPES = 'openid uinfin name dob mobileno email regadd';
const FLOW_TTL_MS = 10 * 60 * 1000;
const PROFILE_TTL_MS = 10 * 60 * 1000;
const STATE_COOKIE = 'sgd_sp_state';
const PROFILE_COOKIE = 'sgd_sp_profile';

function getConfig(env = process.env) {
  return {
    clientId: env.SINGPASS_CLIENT_ID || DEFAULT_CLIENT_ID,
    issuer: (env.SINGPASS_ISSUER || DEFAULT_ISSUER).replace(/\/$/, ''),
    redirectUri: env.SINGPASS_REDIRECT_URI || DEFAULT_REDIRECT_URI,
    scopes: env.SINGPASS_SCOPES || DEFAULT_SCOPES,
  };
}

// Private sig+enc JWKs for signing client assertions / decrypting tokens.
// Env private keys take precedence; a public-only env cannot run the flow;
// otherwise the ephemeral staging pair (same keys as the served JWKS).
function getPrivateKeys(env = process.env) {
  let keys;
  if (env.SINGPASS_PRIVATE_JWK) {
    keys = parseKeySet(env.SINGPASS_PRIVATE_JWK, 'SINGPASS_PRIVATE_JWK');
  } else if (env.SINGPASS_PUBLIC_JWK) {
    throw new Error('SINGPASS_PRIVATE_JWK is required to run the Singpass flow');
  } else {
    keys = getEphemeralPrivateJwks().keys;
  }
  validatePublicKeys(keys.map((k) => toPublicKey(k, { rejectPrivate: false })));
  const sig = keys.find((k) => k.use === 'sig');
  const enc = keys.find((k) => k.use === 'enc');
  if (!sig.d || !enc.d) throw new Error('Singpass private keys are incomplete');
  return { sig, enc };
}

// Injectable fetch / JWKS for tests; production uses global fetch and the
// issuer's remote JWKS (cached by jose).
let fetchImpl = (...args) => fetch(...args);
let remoteJwksCache = new Map();
let jwksOverride = null;
let discoveryCache = null; // { issuer, doc, fetchedAt }

async function getDiscovery(config) {
  if (discoveryCache && discoveryCache.issuer === config.issuer &&
      Date.now() - discoveryCache.fetchedAt < 60 * 60 * 1000) {
    return discoveryCache.doc;
  }
  const res = await fetchImpl(`${config.issuer}/.well-known/openid-configuration`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`discovery failed (${res.status})`);
  const doc = await res.json();
  if (doc.issuer !== config.issuer) throw new Error('discovery issuer mismatch');
  for (const field of ['authorization_endpoint', 'pushed_authorization_request_endpoint',
    'token_endpoint', 'userinfo_endpoint', 'jwks_uri']) {
    if (!doc[field]) throw new Error(`discovery missing ${field}`);
  }
  discoveryCache = { issuer: config.issuer, doc, fetchedAt: Date.now() };
  return doc;
}

function getRemoteJwks(doc) {
  if (jwksOverride) return jwksOverride;
  if (!remoteJwksCache.has(doc.jwks_uri)) {
    remoteJwksCache.set(doc.jwks_uri, jose.createRemoteJWKSet(new URL(doc.jwks_uri)));
  }
  return remoteJwksCache.get(doc.jwks_uri);
}

async function signClientAssertion(config, sigJwk) {
  const key = await jose.importJWK(sigJwk, sigJwk.alg);
  const now = Math.floor(Date.now() / 1000);
  return new jose.SignJWT({})
    .setProtectedHeader({ alg: sigJwk.alg, typ: 'JWT', kid: sigJwk.kid })
    .setIssuer(config.clientId)
    .setSubject(config.clientId)
    .setAudience(config.issuer) // aud must be the issuer identifier exactly
    .setIssuedAt(now)
    .setExpirationTime(now + 120) // docs: exp <= 2 minutes after iat
    .setJti(crypto.randomUUID())
    .sign(key);
}

async function signDpopProof(dpop, method, url, { ath, nonce } = {}) {
  const key = await jose.importJWK(dpop.privateJwk, 'ES256');
  const claims = { htm: method, htu: url };
  if (ath) claims.ath = ath;
  if (nonce) claims.nonce = nonce;
  return new jose.SignJWT(claims)
    .setProtectedHeader({ alg: 'ES256', typ: 'dpop+jwt', jwk: dpop.publicJwk })
    .setIssuedAt()
    .setExpirationTime('2m')
    .setJti(crypto.randomUUID())
    .sign(key);
}

function makeDpopKey() {
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const privateJwk = privateKey.export({ format: 'jwk' });
  const { d, ...publicJwk } = privateJwk;
  return { privateJwk, publicJwk };
}

// POST/GET to Singpass with DPoP; retry once on a DPoP-Nonce challenge.
async function dpopFetch(dpop, method, url, { headers = {}, body, ath } = {}) {
  let nonce;
  for (let attempt = 0; attempt < 2; attempt++) {
    const proof = await signDpopProof(dpop, method, url, { ath, nonce });
    const res = await fetchImpl(url, {
      method,
      headers: { ...headers, DPoP: proof },
      body,
    });
    const serverNonce = res.headers.get('dpop-nonce');
    if (attempt === 0 && serverNonce && (res.status === 400 || res.status === 401)) {
      const text = await res.clone().text().catch(() => '');
      if (text.includes('use_dpop_nonce')) { nonce = serverNonce; continue; }
    }
    return res;
  }
  throw new Error('DPoP nonce retry exhausted');
}

// In-memory flow + profile stores (single Render instance; short TTLs).
const flows = new Map(); // state -> { nonce, codeVerifier, dpop, expiresAt }
const profiles = new Map(); // id -> { profile, expiresAt }

function prune(map) {
  const now = Date.now();
  for (const [k, v] of map) if (v.expiresAt < now) map.delete(k);
}

function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function setCookie(res, name, value, maxAgeSec) {
  const secure = process.env.NODE_ENV === 'production' || process.env.RENDER ? '; Secure' : '';
  res.append('Set-Cookie',
    `${name}=${encodeURIComponent(value)}; Path=/api/singpass; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure}`);
}

function clearCookie(res, name) {
  res.append('Set-Cookie', `${name}=; Path=/api/singpass; HttpOnly; SameSite=Lax; Max-Age=0`);
}

function safeErrorPage(res, status, message) {
  res.set({
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
    'X-Content-Type-Options': 'nosniff',
  });
  res.status(status).send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>SG Delivery Driver — Singpass</title>
<style>body{font-family:system-ui,sans-serif;margin:2rem;line-height:1.5;color:#111}</style>
</head><body><h1>Singpass sign-up</h1><p>${message}</p>
<p><a href="/">Return to SG Delivery Driver</a> and sign up using the manual form.</p>
</body></html>`);
}

// GET /api/singpass/start — PAR, then redirect to Singpass authorization.
async function startHandler(req, res) {
  try {
    const config = getConfig();
    const { sig } = getPrivateKeys();
    const doc = await getDiscovery(config);
    const state = crypto.randomUUID();
    const nonce = crypto.randomUUID();
    const codeVerifier = jose.base64url.encode(crypto.randomBytes(32));
    const codeChallenge = jose.base64url.encode(
      crypto.createHash('sha256').update(codeVerifier).digest());
    const dpop = makeDpopKey();
    prune(flows);
    flows.set(state, { nonce, codeVerifier, dpop, expiresAt: Date.now() + FLOW_TTL_MS });

    const body = new URLSearchParams({
      response_type: 'code',
      client_id: config.clientId,
      redirect_uri: config.redirectUri,
      scope: config.scopes,
      state,
      nonce,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
      client_assertion: await signClientAssertion(config, sig),
    });
    const parRes = await dpopFetch(dpop, 'POST', doc.pushed_authorization_request_endpoint, {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: body.toString(),
    });
    const par = await parRes.json().catch(() => ({}));
    if (!parRes.ok || !par.request_uri) {
      flows.delete(state);
      console.error(`[singpass] PAR failed (${parRes.status}) ${par.error || ''}`.trim());
      return safeErrorPage(res, 502, 'Singpass is unavailable right now. Please try again later.');
    }
    setCookie(res, STATE_COOKIE, state, FLOW_TTL_MS / 1000);
    const authUrl = new URL(doc.authorization_endpoint);
    authUrl.searchParams.set('client_id', config.clientId);
    authUrl.searchParams.set('request_uri', par.request_uri);
    res.set('Cache-Control', 'no-store');
    return res.redirect(302, authUrl.toString());
  } catch (e) {
    console.error(`[singpass] start failed: ${e.message}`);
    return safeErrorPage(res, 502, 'Singpass is unavailable right now. Please try again later.');
  }
}

// Decrypt a JWE (enc key) wrapping a signed JWS, verify signature + claims.
async function decryptAndVerify(jwe, encJwk, doc, config, { checkNonce } = {}) {
  const encKey = await jose.importJWK(encJwk, encJwk.alg);
  const { plaintext } = await jose.compactDecrypt(jwe, encKey);
  const jws = new TextDecoder().decode(plaintext);
  const { payload } = await jose.jwtVerify(jws, getRemoteJwks(doc), {
    issuer: config.issuer,
    audience: config.clientId,
    algorithms: ['ES256'],
  });
  if (checkNonce !== undefined && payload.nonce !== checkNonce) {
    throw new Error('nonce mismatch');
  }
  return payload;
}

function fieldValue(field) {
  if (!field || typeof field !== 'object') return '';
  if (typeof field.value === 'string') return field.value;
  if (typeof field.desc === 'string') return field.desc;
  return '';
}

// Map Myinfo person_info to driver sign-up prefill fields.
function mapPersonInfo(person) {
  const name = fieldValue(person.name);
  const mobile = person.mobileno || {};
  let phone = fieldValue(mobile.nbr) || fieldValue(mobile);
  phone = phone.replace(/[\s-]/g, '').replace(/^\+65/, '');
  const regadd = person.regadd || {};
  let homeAddress = '';
  let postalCode = '';
  if (regadd.type === 'SG' || regadd.block || regadd.street) {
    const floorUnit = [fieldValue(regadd.floor), fieldValue(regadd.unit)]
      .filter(Boolean).join('-');
    homeAddress = [
      fieldValue(regadd.block) && `Blk ${fieldValue(regadd.block)}`,
      fieldValue(regadd.street),
      floorUnit && `#${floorUnit}`,
      fieldValue(regadd.building),
    ].filter(Boolean).join(' ');
    postalCode = fieldValue(regadd.postal);
  } else {
    homeAddress = [fieldValue(regadd.line1), fieldValue(regadd.line2)]
      .filter(Boolean).join(' ');
    postalCode = fieldValue(regadd.postal);
  }
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return {
    fullName: name,
    surname: parts.length > 1 ? parts[parts.length - 1] : '',
    nricId: fieldValue(person.uinfin),
    dateOfBirth: fieldValue(person.dob),
    phone,
    email: fieldValue(person.email),
    homeAddress,
    postalCode,
  };
}

// GET /api/singpass/callback — validate state/iss, exchange code, fetch
// userinfo, stash profile server-side, redirect back to sign-up form.
async function callbackHandler(req, res) {
  const fail = (reason) => {
    clearCookie(res, STATE_COOKIE);
    console.error(`[singpass] callback failed: ${reason}`);
    res.set('Cache-Control', 'no-store');
    return res.redirect(302, '/?singpass_error=1');
  };
  try {
    const { code, state, iss, error } = req.query || {};
    if (error) return fail(`authorization error ${String(error).slice(0, 40)}`);
    const config = getConfig();
    if (iss && iss !== config.issuer) return fail('iss mismatch');
    prune(flows);
    const flow = typeof state === 'string' ? flows.get(state) : undefined;
    if (!flow) return fail('unknown or expired state');
    flows.delete(state); // one-time use, even on later failure
    if (parseCookies(req)[STATE_COOKIE] !== state) return fail('state cookie mismatch');
    if (!code || typeof code !== 'string') return fail('missing code');

    const { sig, enc } = getPrivateKeys();
    const doc = await getDiscovery(config);
    const tokenBody = new URLSearchParams({
      grant_type: 'authorization_code',
      redirect_uri: config.redirectUri,
      code,
      code_verifier: flow.codeVerifier,
      client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
      client_assertion: await signClientAssertion(config, sig),
    });
    const tokenRes = await dpopFetch(flow.dpop, 'POST', doc.token_endpoint, {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: tokenBody.toString(),
    });
    const tokens = await tokenRes.json().catch(() => ({}));
    if (!tokenRes.ok || !tokens.access_token || !tokens.id_token) {
      return fail(`token exchange failed (${tokenRes.status}) ${tokens.error || ''}`.trim());
    }
    if (tokens.token_type !== 'DPoP') return fail('unexpected token_type');

    const idClaims = await decryptAndVerify(tokens.id_token, enc, doc, config,
      { checkNonce: flow.nonce });

    const ath = jose.base64url.encode(
      crypto.createHash('sha256').update(tokens.access_token).digest());
    const uiRes = await dpopFetch(flow.dpop, 'GET', doc.userinfo_endpoint, {
      headers: { Authorization: `DPoP ${tokens.access_token}`, Accept: 'application/jwt' },
      ath,
    });
    const uiJwe = (await uiRes.text()).trim();
    if (!uiRes.ok || !uiJwe) return fail(`userinfo failed (${uiRes.status})`);
    const uiClaims = await decryptAndVerify(uiJwe, enc, doc, config);
    if (uiClaims.sub !== idClaims.sub) return fail('userinfo sub mismatch');
    if (!uiClaims.person_info || typeof uiClaims.person_info !== 'object') {
      return fail('userinfo missing person_info');
    }
    if (uiClaims.iat && Math.abs(Date.now() / 1000 - uiClaims.iat) > 600) {
      return fail('userinfo iat stale');
    }

    prune(profiles);
    const profileId = crypto.randomUUID();
    profiles.set(profileId, {
      profile: mapPersonInfo(uiClaims.person_info),
      expiresAt: Date.now() + PROFILE_TTL_MS,
    });
    clearCookie(res, STATE_COOKIE);
    setCookie(res, PROFILE_COOKIE, profileId, PROFILE_TTL_MS / 1000);
    res.set('Cache-Control', 'no-store');
    return res.redirect(302, '/?singpass=1');
  } catch (e) {
    return fail(e.message);
  }
}

// GET /api/singpass/profile — one-time prefill handoff, then deleted.
function profileHandler(req, res) {
  res.set('Cache-Control', 'no-store');
  prune(profiles);
  const id = parseCookies(req)[PROFILE_COOKIE];
  const entry = id ? profiles.get(id) : undefined;
  if (!entry) return res.status(404).json({ ok: false, error: 'No Singpass profile waiting.' });
  profiles.delete(id);
  clearCookie(res, PROFILE_COOKIE);
  return res.json({ ok: true, profile: entry.profile });
}

function registerSingpassRoutes(app) {
  // Generate ephemeral staging keys at startup when no env keys are set,
  // so the JWKS is stable for the life of the process. Invalid env config
  // is left to fail closed in the handler; do not generate a fallback here.
  if (!process.env.SINGPASS_PUBLIC_JWK && !process.env.SINGPASS_PRIVATE_JWK) {
    getEphemeralPrivateJwks();
  }
  app.get('/.well-known/jwks.json', jwksHandler);
  app.get('/api/singpass/start', startHandler);
  app.get('/api/singpass/callback', callbackHandler);
  app.get('/api/singpass/profile', profileHandler);
}

module.exports = {
  registerSingpassRoutes,
  getPublicJwks,
  jwksHandler,
  callbackHandler,
  startHandler,
  profileHandler,
  // Test hooks / pure helpers (no private key material exposed).
  _internals: {
    getConfig,
    mapPersonInfo,
    flows,
    profiles,
    setFetchForTests(fn) { fetchImpl = fn; discoveryCache = null; },
    setJwksForTests(jwks) { jwksOverride = jwks; },
    resetForTests() {
      fetchImpl = (...args) => fetch(...args);
      jwksOverride = null;
      discoveryCache = null;
      flows.clear();
      profiles.clear();
    },
  },
};
