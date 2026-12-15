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
// Callback: placeholder only. It deliberately does not read, log, or echo
// any query parameters (authorization codes / state must never be logged).

const crypto = require('crypto');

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

function callbackHandler(req, res) {
  // Placeholder until the full FAPI 2.0 flow (PAR, PKCE, DPoP, token
  // exchange, encrypted ID token / Userinfo) is implemented. Query
  // parameters are intentionally ignored and never logged.
  res.set({
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
    'X-Content-Type-Options': 'nosniff',
  });
  res.status(200).send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>SG Delivery Driver — Singpass</title>
<style>body{font-family:system-ui,sans-serif;margin:2rem;line-height:1.5;color:#111}</style>
</head><body>
<h1>Singpass sign-up is being set up</h1>
<p>This service is not live yet. Please return to the SG Delivery Driver app
and sign up using the manual form.</p>
</body></html>`);
}

function registerSingpassRoutes(app) {
  // Generate ephemeral staging keys at startup when no env keys are set,
  // so the JWKS is stable for the life of the process. Invalid env config
  // is left to fail closed in the handler; do not generate a fallback here.
  if (!process.env.SINGPASS_PUBLIC_JWK && !process.env.SINGPASS_PRIVATE_JWK) {
    getEphemeralPrivateJwks();
  }
  app.get('/.well-known/jwks.json', jwksHandler);
  app.get('/api/singpass/callback', callbackHandler);
}

module.exports = { registerSingpassRoutes, getPublicJwks, jwksHandler, callbackHandler };
