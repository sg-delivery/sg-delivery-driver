# Singpass Myinfo — SG Delivery Driver (staging)

Driver sign-up identity verification only. Manual sign-up stays available.
Applicant: EJ CAR LEASING PTE. LTD. Staging app created in the Singpass
Developer Portal 2026-12-15, app name "SG Delivery Driver", industry
Logistics, App ID/client_id `804WkGzukNEKoHCqTfwQSg57C5XNdih7` (public
identifier; override with `SINGPASS_CLIENT_ID`). Approved scopes:
NRIC/FIN, Principal Name, Date of Birth, Mobile Number, Email Address,
Registered Address.

## Portal Step 2 values

- Redirect URL: `https://sg-delivery-driver.onrender.com/api/singpass/callback`
- Token-based authentication: choose **JWKS endpoint**
- JWKS endpoint URL: `https://sg-delivery-driver.onrender.com/.well-known/jwks.json`

These work once this code is deployed. If no key env vars are set on the
`sg-delivery-driver` Render service, the server generates ephemeral
staging keys in memory at startup and serves their public JWKS, so portal
Step 2 validation passes without manual key handling.

## Keys (never commit, never paste in chat)

FAPI 2.0 needs one signing key (`use=sig`, ES256) and one encryption key
(`use=enc`, ECDH-ES+A128KW), both EC P-256 here.

**Ephemeral staging keys (current default):** with neither
`SINGPASS_PRIVATE_JWK` nor `SINGPASS_PUBLIC_JWK` set, the server generates
a fresh EC P-256 sig+enc pair in memory at startup (kids prefixed
`staging-ephemeral-`, only kids are logged, private material never leaves
memory) and serves the public JWKS. Keys change on every restart/redeploy,
so this is **staging-only** — fine for portal validation and staging
testing, not for production, where tokens encrypted/signed against a key
must remain verifiable across restarts.

**Production must set env keys.** Env-configured keys always take
precedence over ephemeral keys, and invalid env config fails closed with
503 (no ephemeral fallback).

Generate production keys once, outside the repo:

```sh
node scripts/generate-singpass-jwks.js --out-dir /tmp/singpass-keys
```

Then, via the Render dashboard Environment page (secure route, typed/pasted
there only — never in chat):

- `SINGPASS_PRIVATE_JWK` = contents of `singpass-private-jwks.json`
  (a JWKS object with both private keys; the server derives the public
  JWKS from it by stripping private parameters)
- `SINGPASS_PUBLIC_JWK` = contents of `singpass-public-jwks.json`
  (optional; if set it is served as-is and must contain no private material)

Delete the local private file after setting the env var. Rotating keys later
means generating a new pair, updating the env vars, and keeping the old
public keys in the JWKS until in-flight tokens expire.

## Endpoints implemented

- `GET /.well-known/jwks.json` — public JWKS (`application/jwk-set+json`),
  validated: EC P-256/384/521 only, unique `kid`, sig alg matches curve,
  enc alg ECDH-ES+A128/192/256KW, at least one sig + one enc key.
  No env keys → ephemeral staging keys generated in memory at startup.
  Invalid env config or private material in the public env → 503
  (fail closed, no ephemeral fallback).
- `GET /api/singpass/start` — full FAPI 2.0 flow start: discovery
  (staging issuer `https://stg-id.singpass.gov.sg/fapi`, cached 1h),
  state/nonce/PKCE S256, ephemeral ES256 DPoP key per flow, PAR with
  `private_key_jwt` client assertion (sig key, aud = issuer, exp ≤ 2 min)
  + DPoP proof; scopes `openid uinfin name dob mobileno email regadd`;
  sets httpOnly state cookie; redirects to Singpass authorization.
- `GET /api/singpass/callback` — validates `iss`, one-time state + state
  cookie, exchanges code at token endpoint (`private_key_jwt` + DPoP +
  code_verifier), decrypts/verifies encrypted ID token (enc key,
  iss/aud/exp/nonce, ES256 via issuer JWKS), calls Userinfo with
  `Authorization: DPoP` + `ath`, decrypts/verifies `person_info`
  (sub must match ID token), maps to sign-up prefill fields, stashes
  server-side (10 min), redirects to `/?singpass=1`. Codes/tokens/NRIC
  are never logged. DPoP-Nonce challenges are retried once.
- `GET /api/singpass/profile` — one-time handoff of prefill fields
  (fullName, surname, nricId, dateOfBirth, phone, email, homeAddress,
  postalCode) via httpOnly cookie; deleted after first read.
- Client: "Sign up with Singpass" button → `/api/singpass/start`; on
  return the sign-up form is prefilled for the driver to check before
  submitting. Manual sign-up unchanged.

Config env (all optional in staging): `SINGPASS_CLIENT_ID`,
`SINGPASS_ISSUER`, `SINGPASS_REDIRECT_URI`, `SINGPASS_SCOPES`,
`SINGPASS_PRIVATE_JWK`, `SINGPASS_PUBLIC_JWK`. Dependency: `jose`.

Tests: `npm test` (`server/singpass.test.js` +
`server/singpass-flow.test.js`, mocked discovery/PAR/token/userinfo with
real JWE/JWS crypto; ephemeral keys only).

## Staging test with test personas

1. Deploy this code (Render `sg-delivery-driver`); JWKS endpoint must be
   live first so Singpass can fetch the current ephemeral public keys.
   Note: ephemeral keys rotate on every restart/redeploy — Singpass may
   cache the JWKS, so if PAR/token fails with a key error right after a
   redeploy, wait/retry; set env keys to avoid this entirely.
2. In the Singpass Developer Portal (Staging) app, create a staging test
   account / test persona if none exists (App Management → Create Staging
   Test Account), with data for the approved scopes.
3. Open https://sg-delivery-driver.onrender.com, go to Driver sign up,
   tap "Sign up with Singpass", log in with the test persona
   (staging allows password-only LOA1 for test accounts), consent.
4. You should land back on the sign-up form prefilled with the persona's
   name/NRIC/DOB/mobile/email/address. Check, complete vehicle/bank/
   password, submit. Manual sign-up still works without Singpass.

## Remaining before production

1. Deploy + staging test with test personas (above).
2. Fix database security (Supabase Auth / RLS) before any real NRIC data
   is stored. Current tables have RLS off.
3. User journey document + service agreement, production app submission
   (approval up to ~2 weeks), production client_id/issuer via env,
   production keys set via `SINGPASS_PRIVATE_JWK` (ephemeral keys must
   not be used in production), privacy policy update, Play
   listing/data-safety updates. Myinfo key principles: government fields
   shown as received; mobile/email must stay editable.
