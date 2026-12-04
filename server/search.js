// Singapore address search: OneMap + Photon, and Nominatim reverse geocode.
// OneMap needs a token (free OneMap account; the search API returns
// Unauthorized without one). Preferred: the server mints its own JWT from
// the ONEMAP_EMAIL / ONEMAP_EMAIL_PASSWORD env vars and refreshes it
// itself. Fallback: a token pasted from the OneMap site in ONEMAP_TOKEN is
// used directly until it expires (it cannot renew itself). Either way the
// credentials never go in the repo. Photon is the keyless fallback, but
// Photon/Nominatim block the hosting server's datacenter IP, so from the
// server they usually return nothing — the browser asks them directly
// instead (see client/src/api.js photonSearchDirect). Never fail the
// request because one source is down.
const SG_BBOX = '103.59,1.21,104.06,1.49'; // minLon,minLat,maxLon,maxLat
const UA = 'SG-Delivery-Driver/1.0 (contact: adminsgdelivery@gmail.com)';
const ONEMAP_EMAIL = process.env.ONEMAP_EMAIL || '';
const ONEMAP_PASSWORD = process.env.ONEMAP_EMAIL_PASSWORD || '';
const ONEMAP_TOKEN = process.env.ONEMAP_TOKEN || '';

// Cached OneMap JWT: { token, expiry (unix seconds) }. Valid 3 days;
// re-mint when it is missing or about to expire. A static token
// (ONEMAP_TOKEN) cannot renew itself — once OneMap rejects it, stop
// offering it so searches fall through to Photon instead of 401ing on
// every keystroke.
let oneMapToken = null;
let staticTokenDead = false;

function tokenExpiry(token) {
  try {
    const payload = JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8'));
    return Number(payload.exp) || 0;
  } catch {
    return 0;
  }
}

async function mintOneMapToken() {
  if (!ONEMAP_EMAIL || !ONEMAP_PASSWORD) return null;
  try {
    const res = await fetch('https://www.onemap.gov.sg/api/auth/post/getToken', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: ONEMAP_EMAIL, password: ONEMAP_PASSWORD }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || !data.access_token) return null;
    oneMapToken = { token: data.access_token, expiry: Number(data.expiry_timestamp) || 0 };
    return oneMapToken.token;
  } catch {
    return null;
  }
}

async function getOneMapToken() {
  const now = Math.floor(Date.now() / 1000);
  if (oneMapToken && oneMapToken.expiry - now > 3600) return oneMapToken.token;
  if (ONEMAP_TOKEN && !staticTokenDead) {
    const expiry = tokenExpiry(ONEMAP_TOKEN);
    if (expiry - now > 60) {
      oneMapToken = { token: ONEMAP_TOKEN, expiry };
      return oneMapToken.token;
    }
  }
  return mintOneMapToken();
}

const ABBREV = [
  [/\brd\b/gi, 'road'], [/\bst\b/gi, 'street'], [/\bave\b/gi, 'avenue'],
  [/\bdr\b/gi, 'drive'], [/\bcres\b/gi, 'crescent'], [/\bjln\b/gi, 'jalan'],
  [/\blor\b/gi, 'lorong'], [/\bblk\b/gi, 'block'], [/\bctrl\b/gi, 'central'],
  [/\bpk\b/gi, 'park'], [/\bgdn\b/gi, 'garden'], [/\bter\b/gi, 'terrace'],
];

function expandAbbreviations(q) {
  let out = q;
  for (const [re, full] of ABBREV) out = out.replace(re, full);
  return out;
}

async function fetchJson(url, headers = {}) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, ...headers }, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function oneMapSearch(query, retry = true) {
  const token = await getOneMapToken();
  // No OneMap account configured yet — OneMap answers Unauthorized without
  // a token, so skip it and let Photon answer.
  if (!token) return [];
  const url = `https://www.onemap.gov.sg/api/common/elastic/search?searchVal=${encodeURIComponent(query)}&returnGeom=Y&getAddrDetails=Y&pageNum=1`;
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Authorization: token }, signal: AbortSignal.timeout(8000) });
    if (res.status === 401 || res.status === 403) {
      // Token expired or rejected — mint a fresh one and try once more.
      if (retry) {
        if (oneMapToken && oneMapToken.token === ONEMAP_TOKEN) staticTokenDead = true;
        oneMapToken = null;
        const fresh = await mintOneMapToken();
        if (fresh) return oneMapSearch(query, false);
      }
      return [];
    }
    if (!res.ok) return [];
    const data = await res.json();
    if (!data || !Array.isArray(data.results)) return [];
    return data.results.map((r) => ({
      title: r.SEARCHVAL || r.BLK_NO ? `${r.BLK_NO ? r.BLK_NO + ' ' : ''}${r.ROAD_NAME || ''}`.trim() : r.ADDRESS || '',
      detail: r.ADDRESS || '',
      address: r.ADDRESS || '',
      lat: parseFloat(r.LATITUDE),
      lng: parseFloat(r.LONGITUDE),
    })).filter((r) => r.address && Number.isFinite(r.lat) && Number.isFinite(r.lng));
  } catch (e) {
    // OneMap unreachable — Photon answers instead.
    return [];
  }
}

async function photonSearch(query) {
  const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(query)}&limit=8&bbox=${SG_BBOX}`;
  try {
    const data = await fetchJson(url);
    if (!data || !Array.isArray(data.features)) return [];
    return data.features.map((f) => {
      const p = f.properties || {};
      const parts = [p.name, p.street, p.district, p.city].filter(Boolean);
      const title = p.name || [p.housenumber, p.street].filter(Boolean).join(' ') || p.street || '';
      const postcode = p.postcode ? `SINGAPORE ${p.postcode}` : 'SINGAPORE';
      const detail = [...parts.slice(1), postcode].filter(Boolean).join(', ');
      const address = [...parts, postcode].filter(Boolean).join(' ');
      const [lng, lat] = f.geometry.coordinates;
      return { title, detail, address, lat, lng };
    }).filter((r) => r.address && Number.isFinite(r.lat) && Number.isFinite(r.lng));
  } catch (e) {
    return [];
  }
}

function dedupe(results) {
  const seen = new Set();
  const out = [];
  for (const r of results) {
    const key = `${r.title}|${r.detail}|${r.lat.toFixed(5)}|${r.lng.toFixed(5)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  return out;
}

async function searchAddress(query) {
  const q = String(query || '').trim();
  if (q.length < 2) return [];
  let results = dedupe([...(await oneMapSearch(q)), ...(await photonSearch(q))]);
  if (results.length < 3) {
    const expanded = expandAbbreviations(q);
    if (expanded !== q) {
      results = dedupe([...results, ...(await oneMapSearch(expanded)), ...(await photonSearch(expanded))]);
    }
  }
  return results.slice(0, 12);
}

async function reverseGeocode(lat, lng) {
  const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}&addressdetails=1`;
  const data = await fetchJson(url);
  const a = (data && data.address) || {};
  const house = [a.house_number, a.road].filter(Boolean).join(' ');
  const road = a.road || a.suburb || a.neighbourhood || '';
  const postcode = a.postcode ? `SINGAPORE ${a.postcode}` : 'SINGAPORE';
  const address = [house || road, postcode].filter(Boolean).join(' ');
  return {
    address: address || data.display_name || '',
    detail: data.display_name || '',
    lat: Number(lat),
    lng: Number(lng),
  };
}

module.exports = { searchAddress, reverseGeocode, expandAbbreviations };
