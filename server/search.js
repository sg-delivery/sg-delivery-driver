// Singapore address search: OneMap + Photon, and Nominatim reverse geocode.
// OneMap returns Unauthorized without a paid token — tolerate it; Photon is
// the working fallback. Never fail the request because one source is down.
const SG_BBOX = '103.59,1.21,104.06,1.49'; // minLon,minLat,maxLon,maxLat
const UA = 'SG-Delivery-Driver/1.0 (contact: adminsgdelivery@gmail.com)';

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
  const res = await fetch(url, { headers: { 'User-Agent': UA, ...headers } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function oneMapSearch(query) {
  const url = `https://www.onemap.gov.sg/api/common/elastic/search?searchVal=${encodeURIComponent(query)}&returnGeom=Y&getAddrDetails=Y&pageNum=1`;
  try {
    const data = await fetchJson(url);
    if (!data || !Array.isArray(data.results)) return [];
    return data.results.map((r) => ({
      title: r.SEARCHVAL || r.BLK_NO ? `${r.BLK_NO ? r.BLK_NO + ' ' : ''}${r.ROAD_NAME || ''}`.trim() : r.ADDRESS || '',
      detail: r.ADDRESS || '',
      address: r.ADDRESS || '',
      lat: parseFloat(r.LATITUDE),
      lng: parseFloat(r.LONGITUDE),
    })).filter((r) => r.address && Number.isFinite(r.lat) && Number.isFinite(r.lng));
  } catch (e) {
    // OneMap without a paid token answers Unauthorized; that is expected.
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
  return results.slice(0, 8);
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
