// Automatic ERP (Electronic Road Pricing) detection — SG Delivery driver app.
//
// Reads the real LTA data in server/data (erp-gantries.json: 71 of 78
// gantries with coordinates; erp-rates.json: rate table effective
// 23 Nov 2026). Nothing here invents a gantry position or a rate: a
// gantry with no published coordinates is skipped in detection, and a
// group that does not charge in the table charges $0.
//
// How detection works
// --------------------
// GPS fixes arrive ~10 s apart; at expressway speed a vehicle travels
// ~220 m between fixes, so proximity to a single fix is not enough. A
// gantry counts as crossed when the SEGMENT between two consecutive
// fixes passes within DETECTION_THRESHOLD_M of the gantry's published
// midpoint (point-to-segment distance). The gantry is a line across the
// carriageway and the data holds its midpoint, so the threshold must
// cover the half-width of a wide carriageway plus ordinary GPS error.
//
// Money rule (pass-through, NOT fare): the charge is added on top of
// fare_cents and goes 100% to the driver. It never enters the fare
// split (driver 85% / subagent 5% / admin 10% applies to fare only).
// Cash orders: the driver collects fare + ERP in cash on delivery.
// Card orders: the fare was already charged at booking, so the ERP
// shows as an additional amount due on delivery (collect in cash) —
// never a second card charge.
//
// Vehicle mapping (from the order's `vehicle` value):
//   Courier            -> motorcycle 0.5x
//   Car, MPV           -> car / taxi / light goods 1.0x
//   Van 1.7m, Van 2.4m -> light goods 1.0x
//   Lorry 10ft/14ft/24ft -> heavy goods 1.5x
//   Bike Towing, Car Towing -> heavy goods 1.5x
//   *** ASSUMPTION TO CONFIRM: tow trucks are classed as lorries
//   (heavy goods 1.5x). LTA's table has no separate towing class; if
//   the tow truck is a light vehicle it should be 1.0x instead. ***
//
// Charging rules (from erp-rates.json): only while the order is
// picked_up; only during the gantry group's weekday bands, in
// Singapore time (Asia/Singapore), bands [start, end); never on
// Saturdays or Sundays (no bands) and never on a listed Singapore
// public holiday. One charge per gantry per order (dedupe by gantry_id).
// Amount = car_cents x multiplier, rounded to whole cents. LTA caps
// the car rate at $5.00; the table's highest car band is $4.00, so the
// cap never binds on current data, but it is enforced anyway.
'use strict';

const fs = require('fs');
const path = require('path');

function loadJson(name) {
  const file = path.join(__dirname, 'data', name);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

const gantriesData = loadJson('erp-gantries.json');
const ratesData = loadJson('erp-rates.json');

// Gantry midpoint -> segment test threshold, in metres. A gantry spans
// the carriageway and the data point is its midpoint, so a vehicle in
// the far lane of a wide expressway can be ~20 m from the midpoint
// even while passing under the gantry; 40 m covers that plus normal
// phone GPS error (~10 m) without reaching the next gantry on a
// parallel road (nearest distinct gantry pairs are > 100 m apart in
// the data — the closest Orchard gantries are ~200 m apart).
const DETECTION_THRESHOLD_M = 40;

// LTA car-rate cap, cents ($5.00).
const MAX_CAR_CENTS = 500;

const MULTIPLIERS = ratesData.vehicle_multipliers || {};

// Gantries with published coordinates (71 of 78). The 7 without
// coordinates (41, 50, 52, 53, 68, 71, 74) are listed in
// gantriesData.meta.missing_coordinates and are never used here.
const GANTRIES = (gantriesData.gantries || []).filter(
  (g) => Number.isFinite(g.lat) && Number.isFinite(g.lng),
);
const GANTRY_BY_ID = new Map(GANTRIES.map((g) => [g.id, g]));

// Groups that charge, keyed by group id.
const CHARGING_GROUPS = ratesData.groups || {};

// Public holidays, as a Set of 'YYYY-MM-DD' (gazetted dates plus the
// observed Mondays in lieu, which MOM lists as public holidays).
const HOLIDAYS = new Set();
for (const year of Object.keys(ratesData.public_holidays || {})) {
  for (const h of ratesData.public_holidays[year] || []) {
    if (h && h.date) HOLIDAYS.add(h.date);
  }
}

// --- Vehicle mapping -------------------------------------------------------

// Returns the LTA multiplier key for an order vehicle string, or null
// when the vehicle is not one of the ten known types.
function vehicleClass(vehicle) {
  const v = String(vehicle || '').trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (v === 'ebike' || v === 'pab') return null; // E-bike (PAB): no ERP charge
  if (v === 'courier' || v === 'motorcycle' || v === 'bike') return 'motorcycle';
  if (v === 'car' || v === 'mpv') return 'car_taxi_light_goods';
  if (v === 'van17' || v === 'van1.7m' || v === 'van24' || v === 'van2.4m') {
    return 'car_taxi_light_goods';
  }
  if (/^lorry(10|14|24)/.test(v)) return 'heavy_goods_small_bus';
  // Bike Towing / Car Towing: tow trucks are lorries — see the
  // ASSUMPTION note at the top of this file.
  if (v === 'biketowing' || v === 'cartowing') return 'heavy_goods_small_bus';
  return null;
}

function vehicleMultiplier(vehicle) {
  const cls = vehicleClass(vehicle);
  if (!cls) return null;
  const m = MULTIPLIERS[cls];
  return Number.isFinite(m) ? m : null;
}

// --- Singapore time --------------------------------------------------------

const SGT_OFFSET_MS = 8 * 60 * 60 * 1000;

// SGT calendar parts for an epoch-ms instant, without relying on the
// host's timezone database (Render hosts run UTC).
function sgtParts(ms) {
  const d = new Date(ms + SGT_OFFSET_MS);
  const pad = (n) => String(n).padStart(2, '0');
  return {
    date: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`,
    dayOfWeek: d.getUTCDay(), // 0 = Sunday … 6 = Saturday
    minutes: d.getUTCHours() * 60 + d.getUTCMinutes(),
  };
}

function bandMinutes(hhmm) {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + m;
}

// Car rate (cents) for a group at an instant, or null when the group
// does not charge then. Weekday bands only; Saturdays and Sundays
// never charge and public holidays never charge.
function carRateCentsAt(groupId, atMs) {
  const group = CHARGING_GROUPS[groupId];
  if (!group || group.charging === false) return null;
  const { date, dayOfWeek, minutes } = sgtParts(atMs);
  if (dayOfWeek === 0 || dayOfWeek === 6) return null;
  if (HOLIDAYS.has(date)) return null;
  const bands = group.weekday || [];
  for (const band of bands) {
    const start = bandMinutes(band.start);
    const end = bandMinutes(band.end);
    // Bands are [start, end): from and including start until but
    // excluding end (LTA's own definition).
    if (minutes >= start && minutes < end) {
      return Math.min(band.car_cents, MAX_CAR_CENTS);
    }
  }
  return null;
}

// --- Geometry --------------------------------------------------------------

// Equirectangular projection around a reference latitude: accurate to
// well under a metre over the ~220 m segments used here.
function toLocalMeters(lat, lng, refLat) {
  const R = 6371000;
  const latRad = (lat * Math.PI) / 180;
  const lngRad = (lng * Math.PI) / 180;
  const refLatRad = (refLat * Math.PI) / 180;
  return [R * lngRad * Math.cos(refLatRad), R * latRad];
}

// Shortest distance (metres) from point P to segment AB.
function pointToSegmentDistanceM(p, a, b) {
  const refLat = (a.lat + b.lat) / 2;
  const [px, py] = toLocalMeters(p.lat, p.lng, refLat);
  const [ax, ay] = toLocalMeters(a.lat, a.lng, refLat);
  const [bx, by] = toLocalMeters(b.lat, b.lng, refLat);
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  let t = 0;
  if (lenSq > 0) {
    t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
    t = Math.max(0, Math.min(1, t));
  }
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  return Math.hypot(px - cx, py - cy);
}

// --- Detection -------------------------------------------------------------

// order: { vehicle, status, erp_charges? } — erp_charges entries carry
// gantry_id for dedupe. prevFix / currFix: { lat, lng }. at: Date or
// epoch ms (defaults to now); the crossing time is stamped from it.
// Returns an array of new charge objects (possibly empty). Pure: no I/O.
function detectErpCharges({ prevFix, currFix, order, at }) {
  if (!order || order.status !== 'picked_up') return [];
  if (!prevFix || !currFix) return [];
  if (!Number.isFinite(prevFix.lat) || !Number.isFinite(prevFix.lng)) return [];
  if (!Number.isFinite(currFix.lat) || !Number.isFinite(currFix.lng)) return [];
  const multiplier = vehicleMultiplier(order.vehicle);
  if (multiplier === null) return [];
  const atMs = at instanceof Date ? at.getTime() : Number(at) || Date.now();
  const alreadyCharged = new Set(
    (Array.isArray(order.erp_charges) ? order.erp_charges : [])
      .map((c) => c && c.gantry_id)
      .filter(Boolean),
  );
  const seenThisRun = new Set();
  const charges = [];
  for (const gantry of GANTRIES) {
    if (alreadyCharged.has(gantry.id) || seenThisRun.has(gantry.id)) continue;
    const distM = pointToSegmentDistanceM(
      { lat: gantry.lat, lng: gantry.lng },
      prevFix,
      currFix,
    );
    if (distM > DETECTION_THRESHOLD_M) continue;
    const carCents = carRateCentsAt(gantry.group, atMs);
    if (carCents === null) continue; // outside charging hours / day
    const amountCents = Math.round(carCents * multiplier);
    if (amountCents <= 0) continue;
    seenThisRun.add(gantry.id);
    charges.push({
      gantry_id: gantry.id,
      gantry_name: gantry.name,
      rate_group: gantry.group,
      crossed_at: new Date(atMs).toISOString(),
      amount_cents: amountCents,
      source: 'auto',
    });
  }
  return charges;
}

// --- Lists for the manual fallback ------------------------------------------

// Every gantry the driver can pick from when adding a charge by hand:
// the 71 with coordinates plus the 7 whose position is unknown (marked
// so, never guessed). Sorted by gantry number.
function getErpGantries() {
  const withCoords = GANTRIES.map((g) => ({
    id: g.id,
    gantry_number: g.gantry_number,
    name: g.name,
    group: g.group,
    has_coordinates: true,
  }));
  const missing = (gantriesData.meta.missing_coordinates || []).map((m) => ({
    id: `erp-${m.gantry_number}`,
    gantry_number: m.gantry_number,
    name: m.name,
    group: m.group,
    has_coordinates: false,
  }));
  return [...withCoords, ...missing].sort((a, b) => a.gantry_number - b.gantry_number);
}

function findGantryById(gantryId) {
  if (!gantryId) return null;
  const fromCoords = GANTRY_BY_ID.get(String(gantryId));
  if (fromCoords) return fromCoords;
  const missing = (gantriesData.meta.missing_coordinates || [])
    .find((m) => `erp-${m.gantry_number}` === String(gantryId));
  return missing
    ? { id: `erp-${missing.gantry_number}`, gantry_number: missing.gantry_number, name: missing.name, group: missing.group }
    : null;
}

// --- Missing-column tolerance ----------------------------------------------
// The erp_charges / erp_total_cents columns are added by
// workspace/android/sg-delivery/supabase-schema-delivery-erp.sql, which
// Jayson has NOT run yet. Until then PostgREST answers a PATCH naming
// them with 400 / PGRST204 "Could not find the '...' column". Treat
// that as "ERP storage not set up yet" and skip the write — never let
// it break the location save it rides on.
function isMissingColumnError(err) {
  if (!err) return false;
  if (err.code === 'PGRST204') return true;
  return /could not find the '?(erp_charges|erp_total_cents)'? column/i.test(String(err.message || ''));
}

module.exports = {
  DETECTION_THRESHOLD_M,
  MAX_CAR_CENTS,
  GANTRY_COUNT: GANTRIES.length,
  detectErpCharges,
  carRateCentsAt,
  vehicleClass,
  vehicleMultiplier,
  pointToSegmentDistanceM,
  getErpGantries,
  findGantryById,
  isMissingColumnError,
};
