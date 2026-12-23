// Singapore address search: OneMap + Photon, and Nominatim reverse geocode.
// OneMap needs a token (free OneMap account; the search API returns
// Unauthorized without one). Preferred: the server mints its own JWT from
// the ONEMAP_EMAIL / ONEMAP_EMAIL_PASSWORD env vars and refreshes it
// itself. Fallback: a token pasted from the OneMap site in ONEMAP_TOKEN is
// used directly until it expires (it cannot renew itself). Either way the
// credentials never go in the repo. The server asks OneMap only —
// Photon/Nominatim block the hosting server's datacenter IP, so asking
// them from the server just burns the timeout and slows every search;
// the browser asks Photon directly instead (see client/src/api.js
// photonSearchDirect). Never fail the request because one source is down.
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
  // OneMap only. Server-side Photon never answers from the hosting
  // server's datacenter IP, so asking it just burns the 8s timeout on
  // every search and makes the whole list slow — the phone asks Photon
  // directly instead (see client/src/api.js photonSearchDirect).
  let results = await oneMapSearch(q);
  if (results.length < 3) {
    const expanded = expandAbbreviations(q);
    if (expanded !== q) {
      results = dedupe([...results, ...(await oneMapSearch(expanded))]);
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


// ---- OneMap driving route for live tracking ----
// Server-side only: the OneMap token/credentials never reach the client.
// Returns road geometry + distance/ETA when OneMap answers; otherwise an
// honest straight-line estimate (haversine x 1.3 road factor, 30 km/h),
// labelled source:'estimate' so the UI never presents it as a road route.
const ROUTE_CACHE_MS = 45 * 1000;
const routeCache = new Map();

function validSgCoord(p) {
  if (!p) return false;
  const lat = Number(p.lat);
  const lng = Number(p.lng);
  return Number.isFinite(lat) && Number.isFinite(lng)
    && lat >= 1.15 && lat <= 1.55 && lng >= 103.55 && lng <= 104.15;
}

function haversineKm(a, b) {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180)
      * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function estimateRoute(start, end) {
  const distanceKm = Math.round(haversineKm(start, end) * 1.3 * 10) / 10;
  return {
    geometry: [[start.lat, start.lng], [end.lat, end.lng]],
    distanceKm,
    etaMinutes: Math.max(1, Math.round((distanceKm / 30) * 60)),
    source: 'estimate',
  };
}

// Google encoded polyline (precision 5), as returned in OneMap
// route_geometry. Returns [[lat,lng],...]; [] on malformed input.
function decodePolyline(encoded) {
  if (!encoded || typeof encoded !== 'string') return [];
  const points = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  const readDelta = () => {
    let result = 0;
    let shift = 0;
    let byte;
    do {
      if (index >= encoded.length) return null;
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    return (result & 1) ? ~(result >> 1) : (result >> 1);
  };
  while (index < encoded.length) {
    const dLat = readDelta();
    const dLng = readDelta();
    if (dLat === null || dLng === null) return [];
    lat += dLat;
    lng += dLng;
    points.push([lat / 1e5, lng / 1e5]);
  }
  return points.filter(([la, ln]) => validSgCoord({ lat: la, lng: ln }));
}

function parseOneMapRoute(data, start, end) {
  const summary = data && data.route_summary;
  const geometry = decodePolyline(data && data.route_geometry);
  const distanceM = Number(summary && summary.total_distance);
  const timeS = Number(summary && summary.total_time);
  if (geometry.length < 2 || !Number.isFinite(distanceM) || distanceM < 0
      || !Number.isFinite(timeS) || timeS < 0) return null;
  return {
    geometry,
    distanceKm: Math.round((distanceM / 1000) * 10) / 10,
    etaMinutes: Math.max(1, Math.round(timeS / 60)),
    source: 'onemap',
  };
}

async function oneMapDriveRoute(start, end, opts = {}) {
  const s = { lat: Number(start?.lat), lng: Number(start?.lng) };
  const e = { lat: Number(end?.lat), lng: Number(end?.lng) };
  if (!validSgCoord(s) || !validSgCoord(e)) return null;
  const key = [s.lat, s.lng, e.lat, e.lng].map((n) => n.toFixed(3)).join(',');
  const now = Date.now();
  const cached = routeCache.get(key);
  if (!opts.fetchImpl && cached && now - cached.at < ROUTE_CACHE_MS) return cached.route;
  let route = null;
  try {
    const token = opts.token !== undefined ? opts.token : await getOneMapToken();
    if (token) {
      const url = 'https://www.onemap.gov.sg/api/public/routingsvc/route'
        + `?start=${encodeURIComponent(`${s.lat},${s.lng}`)}`
        + `&end=${encodeURIComponent(`${e.lat},${e.lng}`)}&routeType=drive`;
      const doFetch = opts.fetchImpl || fetch;
      const res = await doFetch(url, {
        headers: { 'User-Agent': UA, Authorization: token },
        signal: AbortSignal.timeout(6000),
      });
      if (res && res.ok) route = parseOneMapRoute(await res.json(), s, e);
    }
  } catch {
    route = null;
  }
  if (!route) route = estimateRoute(s, e);
  if (!opts.fetchImpl && opts.token === undefined) routeCache.set(key, { at: now, route });
  if (routeCache.size > 500) routeCache.clear();
  return route;
}

// Route through 2..12 points, leg by leg. Returns combined geometry
// (legs joined without duplicate joints), totals, and per-leg detail.
async function driveRoute(points) {
  const pts = (Array.isArray(points) ? points : [])
    .map((p) => ({ lat: Number(p?.lat), lng: Number(p?.lng) }));
  if (pts.length < 2 || pts.length > 12 || !pts.every(validSgCoord)) return null;
  const legs = [];
  for (let i = 1; i < pts.length; i++) {
    legs.push(await oneMapDriveRoute(pts[i - 1], pts[i]));
  }
  if (legs.some((l) => !l)) return null;
  const geometry = [];
  for (const leg of legs) {
    for (const pt of leg.geometry) {
      const last = geometry[geometry.length - 1];
      if (!last || last[0] !== pt[0] || last[1] !== pt[1]) geometry.push(pt);
    }
  }
  return {
    geometry,
    legs,
    distanceKm: Math.round(legs.reduce((sum, l) => sum + l.distanceKm, 0) * 10) / 10,
    etaMinutes: legs.reduce((sum, l) => sum + l.etaMinutes, 0),
    source: legs.every((l) => l.source === 'onemap') ? 'onemap' : 'estimate',
  };
}

module.exports = { searchAddress, reverseGeocode, expandAbbreviations, oneMapDriveRoute, driveRoute, validSgCoord, _test: { decodePolyline, parseOneMapRoute, estimateRoute, haversineKm } };
