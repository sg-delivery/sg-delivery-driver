// Platform-worker CPF — pure calculation, no database, no I/O.
//
// Implements the CPF Board platform-worker contribution table for
// 2025-2029 as supplied for this build (2026-12-27):
//
//   Increased cohort: born on/after 1995-01-01, OR cpf_opt_in.
//     Age bands: <=35, 36-45, 46-50, 51-55, 56-60, 61-65, 66-70, >70.
//     Rates below are the full rates that apply when monthly net
//     earnings (NE) exceed S$750. total = worker + operator in every
//     cell (asserted in cpf.test.js).
//   Non-opt-in cohort born before 1995: MediSave only, paid by the
//     worker, operator 0%. Age bands <=35 / 36-45 / 46-50 / >50 at
//     8 / 9 / 10 / 10.5% when NE exceeds S$750.
//
//   Thresholds on monthly NE (increased cohort):
//     NE <= S$50          nil
//     S$50 < NE <= S$500  operator % of NE only, worker 0
//     S$500 < NE <= S$750 worker = phaseCoeff * (NE - 500),
//                         operator = operator % of NE,
//                         phaseCoeff = worker% * 0.03
//                         (e.g. 2026, <=35: 13 * 0.03 = 0.39, and
//                         0.39 * 250 = S$97.50 = 13% of S$750, so the
//                         phase-in joins the full rate exactly)
//     NE > S$750          full worker% + operator% of NE
//   MediSave-only thresholds: NE <= S$500 nil; S$500-750 worker =
//   coeff * (NE - 500) with coeff 0.24 / 0.27 / 0.30 / 0.315
//   (= rate% * 0.03); NE > S$750 full rate.
//
//   Rounding: total rounded to the nearest dollar, worker cents
//   dropped (floored to the dollar), operator = total - worker.
//   MediSave-only has no operator to absorb the rounding difference,
//   so there total = worker (floored) and operator stays 0 — this
//   interpretation is flagged for confirmation; it differs from a
//   nearest-dollar total by at most S$1.
//
//   Annual NE ceiling S$102,000: a month's NE is capped by the
//   remaining ceiling after prior months in the same calendar year
//   (priorYearToDateNetEarningsCents). Without prior-month data the
//   caller passes 0 and no cap binds except within the month itself.
//
//   FEDA (Fixed Expense Deduction Amount) turns gross earnings into
//   NE: NE = gross * (1 - FEDA%). Car/MPV/van/lorry/towing 60%,
//   courier/motorcycle/e-bike/PAB 35%, bicycle/foot 20%, unknown 20%.
//
// Gross earnings are the caller's assumption (actions.js): driver
// share (85% of fare - S$0.50) + ERP total + promotion bonuses in the
// month, FEDA per order by the order's vehicle, bonus FEDA by the
// driver's mode of transport. Cash and card both count; cash already
// collected does not reduce CPF.
//
// Years before 2025: nil (the platform-worker scheme starts 2025).
// Years after 2029: 2029 rates (the table's steady state).
// Age is the driver's age at the end of the contribution month.
// A missing/invalid date of birth makes the result unavailable
// (available:false, amounts null) rather than guessing a cohort.

'use strict';

const SGT_OFFSET_MS = 8 * 60 * 60 * 1000;
const ANNUAL_NE_CEILING_CENTS = 102000 * 100;

const AGE_BANDS = [
  { label: '35 and below', maxAge: 35 },
  { label: '36-45', maxAge: 45 },
  { label: '46-50', maxAge: 50 },
  { label: '51-55', maxAge: 55 },
  { label: '56-60', maxAge: 60 },
  { label: '61-65', maxAge: 65 },
  { label: '66-70', maxAge: 70 },
  { label: 'Above 70', maxAge: Infinity },
];

// Full rates (NE > S$750), percent, in AGE_BANDS order.
const INCREASED_RATES = {
  2025: {
    total: [14, 15, 16, 16.5, 16.5, 14, 14, 12.5],
    worker: [10.5, 11.5, 12.5, 13, 13, 10.5, 10.5, 9],
    operator: [3.5, 3.5, 3.5, 3.5, 3.5, 3.5, 3.5, 3.5],
  },
  2026: {
    total: [20, 21, 22, 22.5, 22.5, 19.5, 16.5, 12.5],
    worker: [13, 14, 15, 15.5, 15.5, 12.5, 9.5, 5.5],
    operator: [7, 7, 7, 7, 7, 7, 7, 7],
  },
  2027: {
    total: [26, 27, 28, 28.5, 28.5, 23.5, 16.5, 12.5],
    worker: [15.5, 16.5, 17.5, 18, 18, 13, 7.5, 5],
    operator: [10.5, 10.5, 10.5, 10.5, 10.5, 10.5, 9, 7.5],
  },
  2028: {
    total: [32, 33, 34, 34, 34, 26, 16.5, 12.5],
    worker: [18, 19, 20, 20, 20, 13, 7.5, 5],
    operator: [14, 14, 14, 14, 14, 13, 9, 7.5],
  },
  2029: {
    total: [37, 37, 37, 37, 37, 26, 16.5, 12.5],
    worker: [20, 20, 20, 20, 20, 13, 7.5, 5],
    operator: [17, 17, 17, 17, 17, 13, 9, 7.5],
  },
};

const MEDISAVE_BANDS = [
  { label: '35 and below', maxAge: 35, ratePercent: 8, phaseCoefficient: 0.24 },
  { label: '36-45', maxAge: 45, ratePercent: 9, phaseCoefficient: 0.27 },
  { label: '46-50', maxAge: 50, ratePercent: 10, phaseCoefficient: 0.3 },
  { label: 'Above 50', maxAge: Infinity, ratePercent: 10.5, phaseCoefficient: 0.315 },
];

const INCREASED_COHORT_FROM = '1995-01-01';

// --- FEDA -------------------------------------------------------------------

function fedaForVehicle(vehicle) {
  const v = String(vehicle || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
  if (!v) return { percent: 20, category: 'unknown', assumed: true };
  // Towing first: "bike_towing" / "car_towing" are tow trucks, not bikes/cars.
  if (v.includes('tow')) return { percent: 60, category: 'towing', assumed: false };
  if (v === 'bicycle' || v === 'foot' || v === 'onfoot' || v === 'walking' || v === 'pedestrian') {
    return { percent: 20, category: 'bicycle/foot', assumed: false };
  }
  if (
    v === 'courier' || v === 'motorcycle' || v === 'motorbike' || v === 'ebike'
    || v === 'pab' || v === 'bike' || v === 'scooter'
  ) {
    return { percent: 35, category: 'courier/motorcycle/e-bike', assumed: false };
  }
  if (
    v === 'car' || v === 'mpv' || v.startsWith('van') || v.startsWith('lorry')
    || v === 'truck' || v.startsWith('truck')
  ) {
    return { percent: 60, category: 'car/MPV/van/lorry', assumed: false };
  }
  return { percent: 20, category: 'unknown', assumed: true };
}

function fedaRatePercent(vehicle) {
  return fedaForVehicle(vehicle).percent;
}

// --- Dates / age / cohort ----------------------------------------------------

function parseDateOfBirth(value) {
  if (!value) return null;
  const m = String(value).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) {
    return null;
  }
  return { year: y, month: mo, day: d, iso: `${m[1]}-${m[2]}-${m[3]}` };
}

// Age at the end of the given contribution month.
function ageAtMonthEnd(dateOfBirth, year, month) {
  const dob = parseDateOfBirth(dateOfBirth);
  if (!dob) return null;
  // Last day of the month, as a calendar date.
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  let age = year - dob.year;
  if (month < dob.month || (month === dob.month && lastDay < dob.day)) age -= 1;
  return age;
}

function cohortFor(dateOfBirth, cpfOptIn) {
  const dob = parseDateOfBirth(dateOfBirth);
  if (cpfOptIn === true) return 'increased';
  if (!dob) return null;
  return dob.iso >= INCREASED_COHORT_FROM ? 'increased' : 'medisave_only';
}

function ageBandIndex(age) {
  for (let i = 0; i < AGE_BANDS.length; i++) {
    if (age <= AGE_BANDS[i].maxAge) return i;
  }
  return AGE_BANDS.length - 1;
}

function medisaveBand(age) {
  return MEDISAVE_BANDS.find((b) => age <= b.maxAge) || MEDISAVE_BANDS[MEDISAVE_BANDS.length - 1];
}

// --- Month keys (Singapore time) ---------------------------------------------

function monthKey(year, month) {
  return `${year}-${String(month).padStart(2, '0')}`;
}

function parseMonthKey(key) {
  const m = String(key || '').trim().match(/^(\d{4})-(\d{2})$/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (month < 1 || month > 12) return null;
  return { year, month };
}

function addMonthsToKey(key, delta) {
  const p = parseMonthKey(key);
  if (!p) return null;
  const total = p.year * 12 + (p.month - 1) + delta;
  return monthKey(Math.floor(total / 12), (total % 12) + 1);
}

function monthKeyFromMs(ms) {
  if (!Number.isFinite(ms)) return null;
  const s = new Date(ms + SGT_OFFSET_MS);
  return monthKey(s.getUTCFullYear(), s.getUTCMonth() + 1);
}

// Epoch ms of SGT midnight on a 'YYYY-MM-DD' date, or null.
function sgtDateToMs(dateStr) {
  const m = String(dateStr || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) - SGT_OFFSET_MS;
}

// --- Core calculation ----------------------------------------------------------

function unavailable(reason, base) {
  return {
    ...base,
    available: false,
    reason,
    cohort: base.cohort ?? null,
    workerCents: null,
    operatorCents: null,
    totalCents: null,
    workerPercent: null,
    operatorPercent: null,
    totalPercent: null,
    phaseCoefficient: null,
    thresholdBand: null,
  };
}

// input: {
//   year, month (1-12)  OR  monthKey: 'YYYY-MM',
//   dateOfBirth, cpfOptIn,
//   earningsItems: [{ grossCents, vehicle?, fedaRatePercent? }],
//   grossCents + vehicle/driverMode   (single-item shorthand),
//   bonusCents + bonusVehicle/driverMode (added as its own item),
//   netEarningsCents                  (direct NE, skips FEDA),
//   priorYearToDateNetEarningsCents   (NE already counted this year),
//   age                               (explicit override, for tests)
// }
function calculateMonthlyCpf(input = {}) {
  const fromKey = input.monthKey ? parseMonthKey(input.monthKey) : null;
  const year = Number(input.year ?? (fromKey && fromKey.year));
  const month = Number(input.month ?? (fromKey && fromKey.month));
  const key = Number.isFinite(year) && Number.isFinite(month) ? monthKey(year, month) : null;
  const dateOfBirth = input.dateOfBirth ?? input.dob ?? null;
  const cpfOptIn = input.cpfOptIn === true || input.optIn === true;
  const cohort = cohortFor(dateOfBirth, cpfOptIn);

  // Gross / FEDA / NE. NE is rounded to the nearest cent once, on the
  // monthly aggregate, not per order.
  let grossCents = null;
  let netEarningsCents = null;
  const items = [];
  if (Array.isArray(input.earningsItems)) items.push(...input.earningsItems);
  if (input.grossCents != null) {
    items.push({ grossCents: input.grossCents, vehicle: input.vehicle ?? input.driverMode });
  }
  if (input.bonusCents) {
    items.push({
      grossCents: input.bonusCents,
      vehicle: input.bonusVehicle ?? input.driverMode ?? input.vehicle,
    });
  }
  if (items.length) {
    grossCents = 0;
    let neExactCents = 0;
    for (const item of items) {
      const gross = Number(item && item.grossCents) || 0;
      const feda = item && item.fedaRatePercent != null
        ? Number(item.fedaRatePercent)
        : fedaRatePercent(item && item.vehicle);
      grossCents += gross;
      neExactCents += (gross * (100 - feda)) / 100;
    }
    netEarningsCents = Math.round(neExactCents);
  } else if (input.netEarningsCents != null) {
    netEarningsCents = Math.round(Number(input.netEarningsCents) || 0);
  } else {
    grossCents = 0;
    netEarningsCents = 0;
  }
  if (netEarningsCents < 0) netEarningsCents = 0;
  const fedaCents = grossCents === null ? null : grossCents - netEarningsCents;

  const priorYtd = Math.max(0, Math.round(Number(input.priorYearToDateNetEarningsCents) || 0));
  const remainingCeiling = Math.max(0, ANNUAL_NE_CEILING_CENTS - priorYtd);
  const cappedNetEarningsCents = Math.min(netEarningsCents, remainingCeiling);

  const base = {
    monthKey: key,
    year: Number.isFinite(year) ? year : null,
    month: Number.isFinite(month) ? month : null,
    cohort,
    cpfOptIn,
    dateOfBirth: parseDateOfBirth(dateOfBirth) ? parseDateOfBirth(dateOfBirth).iso : null,
    grossCents,
    fedaCents,
    netEarningsCents,
    cappedNetEarningsCents,
    annualCeilingCents: ANNUAL_NE_CEILING_CENTS,
    priorYearToDateNetEarningsCents: priorYtd,
    ceilingApplied: cappedNetEarningsCents < netEarningsCents,
  };

  if (!key || month < 1 || month > 12) return unavailable('invalid_month', base);
  const age = input.age != null ? Number(input.age) : ageAtMonthEnd(dateOfBirth, year, month);
  base.age = Number.isFinite(age) ? age : null;
  if (base.age === null || base.age < 0 || base.age > 120) {
    return unavailable('date_of_birth_not_on_file', base);
  }
  if (!cohort) return unavailable('date_of_birth_not_on_file', base);

  const neDollars = cappedNetEarningsCents / 100;
  let workerPercent;
  let operatorPercent;
  let totalPercent;
  let phaseCoefficient;
  let ageBandLabel;
  let rateYear = year;

  if (cohort === 'increased') {
    rateYear = Math.min(Math.max(year, 2025), 2029);
    const idx = ageBandIndex(base.age);
    ageBandLabel = AGE_BANDS[idx].label;
    const rates = INCREASED_RATES[rateYear];
    workerPercent = rates.worker[idx];
    operatorPercent = rates.operator[idx];
    totalPercent = rates.total[idx];
    phaseCoefficient = Math.round(workerPercent * 0.03 * 10000) / 10000;
  } else {
    const band = medisaveBand(base.age);
    ageBandLabel = band.label;
    workerPercent = band.ratePercent;
    operatorPercent = 0;
    totalPercent = band.ratePercent;
    phaseCoefficient = band.phaseCoefficient;
  }

  let thresholdBand;
  let workerRawDollars = 0;
  let operatorRawDollars = 0;
  if (year < 2025) {
    thresholdBand = 'pre_2025';
  } else if (cohort === 'increased') {
    if (cappedNetEarningsCents <= 50 * 100) {
      thresholdBand = 'nil';
    } else if (cappedNetEarningsCents <= 500 * 100) {
      thresholdBand = 'operator_only';
      operatorRawDollars = (neDollars * operatorPercent) / 100;
    } else if (cappedNetEarningsCents <= 750 * 100) {
      thresholdBand = 'phase_in';
      workerRawDollars = phaseCoefficient * (neDollars - 500);
      operatorRawDollars = (neDollars * operatorPercent) / 100;
    } else {
      thresholdBand = 'full';
      workerRawDollars = (neDollars * workerPercent) / 100;
      operatorRawDollars = (neDollars * operatorPercent) / 100;
    }
  } else if (cappedNetEarningsCents <= 500 * 100) {
    thresholdBand = 'nil';
  } else if (cappedNetEarningsCents <= 750 * 100) {
    thresholdBand = 'phase_in';
    workerRawDollars = phaseCoefficient * (neDollars - 500);
  } else {
    thresholdBand = 'full';
    workerRawDollars = (neDollars * workerPercent) / 100;
  }

  // Rounding: worker cents dropped; total nearest dollar; operator is
  // the remainder. The epsilon guards float dust just below a dollar.
  const EPS = 1e-9;
  const workerDollars = Math.floor(workerRawDollars + EPS);
  let totalDollars;
  let operatorDollars;
  if (cohort === 'medisave_only') {
    totalDollars = workerDollars;
    operatorDollars = 0;
  } else {
    totalDollars = Math.round(workerRawDollars + operatorRawDollars + EPS);
    operatorDollars = totalDollars - workerDollars;
  }

  return {
    ...base,
    available: true,
    reason: null,
    ageBand: ageBandLabel,
    rateYear,
    // Full (>S$750) rates for the cohort/age/year, even when a lower
    // threshold band applied this month.
    workerPercent,
    operatorPercent,
    totalPercent,
    phaseCoefficient,
    thresholdBand,
    workerCents: workerDollars * 100,
    operatorCents: operatorDollars * 100,
    totalCents: totalDollars * 100,
  };
}

// --- Monthly aggregation (caller-normalised rows) ------------------------------
// orders:  [{ dateMs, grossCents, vehicle, cashCollectedCents?, erpCents? }]
// bonuses: [{ dateMs | periodStart, bonusCents, vehicle? }]
// A bonus is attributed to the month of its period start (deterministic,
// unlike the lazy credited_at stamp). cutoffMs/fromMs optionally bound
// which rows count (month-to-date statements).

function emptyBucket(key) {
  const p = parseMonthKey(key);
  return {
    monthKey: key,
    year: p ? p.year : null,
    month: p ? p.month : null,
    items: [],
    orderGrossCents: 0,
    bonusCents: 0,
    erpCents: 0,
    cashCollectedCents: 0,
    completedJobs: 0,
  };
}

function aggregateMonthlyEarnings({ orders = [], bonuses = [], driverMode = null, cutoffMs = null, fromMs = null } = {}) {
  const buckets = {};
  const bucketFor = (key) => {
    if (!buckets[key]) buckets[key] = emptyBucket(key);
    return buckets[key];
  };
  const inRange = (ms) => Number.isFinite(ms)
    && (cutoffMs === null || ms <= cutoffMs)
    && (fromMs === null || ms >= fromMs);

  for (const o of orders || []) {
    if (!o || !inRange(o.dateMs)) continue;
    const key = monthKeyFromMs(o.dateMs);
    if (!key) continue;
    const b = bucketFor(key);
    const gross = Number(o.grossCents) || 0;
    b.items.push({ grossCents: gross, vehicle: o.vehicle });
    b.orderGrossCents += gross;
    b.erpCents += Number(o.erpCents) || 0;
    b.cashCollectedCents += Number(o.cashCollectedCents) || 0;
    b.completedJobs += 1;
  }
  for (const bonus of bonuses || []) {
    if (!bonus) continue;
    const ms = bonus.dateMs != null ? bonus.dateMs : sgtDateToMs(bonus.periodStart);
    if (!inRange(ms)) continue;
    const key = monthKeyFromMs(ms);
    if (!key) continue;
    const b = bucketFor(key);
    const amount = Number(bonus.bonusCents ?? bonus.grossCents) || 0;
    b.items.push({ grossCents: amount, vehicle: bonus.vehicle ?? driverMode });
    b.bonusCents += amount;
  }
  return buckets;
}

// CPF detail for every bucket month plus any extraMonthKeys (so empty
// current/previous months still report), tracking the annual NE ceiling
// through prior months of the same year. Months with no bucket count as
// zero NE. Note: if the caller's order history is truncated, prior-year
// -to-date NE (and therefore the ceiling) is understated.
function calculateCpfByMonth(buckets, driver = {}, extraMonthKeys = []) {
  const keys = [...new Set([...Object.keys(buckets || {}), ...extraMonthKeys.filter(Boolean)])].sort();
  const out = {};
  const ytdByYear = {};
  for (const key of keys) {
    const p = parseMonthKey(key);
    if (!p) continue;
    const bucket = (buckets && buckets[key]) || emptyBucket(key);
    const priorYtd = ytdByYear[p.year] || 0;
    const detail = calculateMonthlyCpf({
      year: p.year,
      month: p.month,
      dateOfBirth: driver.dateOfBirth ?? driver.date_of_birth ?? null,
      cpfOptIn: driver.cpfOptIn === true || driver.cpf_opt_in === true,
      earningsItems: bucket.items,
      priorYearToDateNetEarningsCents: priorYtd,
    });
    out[key] = {
      ...detail,
      orderGrossCents: bucket.orderGrossCents,
      bonusCents: bucket.bonusCents,
      erpCents: bucket.erpCents,
      cashCollectedCents: bucket.cashCollectedCents,
      completedJobs: bucket.completedJobs,
    };
    ytdByYear[p.year] = priorYtd + detail.cappedNetEarningsCents;
  }
  return out;
}

// Reserve: worker share for the given months. Null when any
// month is unavailable (no DOB) so the caller can say so honestly
// instead of showing S$0 as if it were computed.
function cpfReserveCents(details) {
  let sum = 0;
  for (const d of details || []) {
    if (!d || !d.available || d.workerCents === null) return null;
    sum += d.workerCents;
  }
  return sum;
}

// Withdrawal block (Jayson, 2026-12-27): the CPF reserve (worker share,
// previous + current month) is held back from wallet withdrawals, so a
// driver cannot cash out money the company must pay to CPF — cash-job
// drivers already hold the fare, which makes this hold essential.
// Unknown reserve (date of birth not on file) blocks withdrawal entirely
// until admin records the DOB; allowing it would let the CPF share be
// withdrawn. availableCents may be negative (already withdrew more than
// earned minus reserve) — withdrawable never goes below 0.
function withdrawableAfterCpfReserve(availableCents, reserveCents) {
  const available = Number.isFinite(Number(availableCents)) ? Math.trunc(Number(availableCents)) : 0;
  if (reserveCents === null || reserveCents === undefined || !Number.isFinite(Number(reserveCents))) {
    return { withdrawableCents: 0, cpfBlockedCents: Math.max(0, available), reserveKnown: false };
  }
  const reserve = Math.max(0, Math.trunc(Number(reserveCents)));
  const withdrawableCents = Math.max(0, available - reserve);
  return {
    withdrawableCents,
    cpfBlockedCents: Math.max(0, Math.min(Math.max(0, available), reserve)),
    reserveKnown: true,
  };
}

module.exports = {
  AGE_BANDS,
  INCREASED_RATES,
  MEDISAVE_BANDS,
  ANNUAL_NE_CEILING_CENTS,
  INCREASED_COHORT_FROM,
  fedaForVehicle,
  fedaRatePercent,
  parseDateOfBirth,
  ageAtMonthEnd,
  cohortFor,
  monthKey,
  parseMonthKey,
  addMonthsToKey,
  monthKeyFromMs,
  sgtDateToMs,
  calculateMonthlyCpf,
  aggregateMonthlyEarnings,
  calculateCpfByMonth,
  cpfReserveCents,
  withdrawableAfterCpfReserve,
};
