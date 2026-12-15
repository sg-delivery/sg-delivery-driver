# Singpass Myinfo — SG Delivery Driver (staging)

Driver sign-up identity verification only. Manual sign-up stays available.
Applicant: EJ CAR LEASING PTE. LTD. Portal draft created in the Singpass
Developer Portal (Staging), app name "SG Delivery Driver", industry Logistics.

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
- `GET /api/singpass/callback` — placeholder page. Ignores and never logs
  query parameters (codes/state), `no-store`, `no-referrer`, strict CSP.

Tests: `npm test` (`server/singpass.test.js`, ephemeral keys only).

## Remaining for full FAPI 2.0 integration

1. Deploy this code; verify the live JWKS URL returns 200 with sig+enc
   public keys and no `d` parameter (ephemeral staging keys are enough for
   this; set env keys before production).
2. Finish portal wizard: Step 3 data scopes (minimum: name, NRIC/FIN, DOB,
   residential address, mobile, email — justify each), Step 4 review.
   Get the staging `client_id`.
3. Implement the flow server-side with a maintained OIDC/FAPI library
   (e.g. `openid-client`): discovery (staging issuer
   `https://stg-id.singpass.gov.sg/fapi`), Pushed Authorization Requests,
   PKCE (S256), state + nonce, DPoP (ephemeral ES256 key per flow),
   `private_key_jwt` client assertion signed with the sig key, token
   exchange at the callback, decrypt/verify encrypted ID token and
   Userinfo (`person_info`) with the enc key, validate iss/aud/exp/nonce.
4. Show retrieved Myinfo data to the driver for checking before saving;
   only save on submit; keep manual sign-up as the non-Singpass alternative.
5. Fix database security (Supabase Auth / RLS) before any real NRIC data
   is stored. Current tables have RLS off.
6. User journey document + service agreement, production app submission
   (approval up to ~2 weeks), production keys set via env vars
   (`SINGPASS_PRIVATE_JWK` — ephemeral keys must not be used in
   production), privacy policy update, Play listing/data-safety updates.
