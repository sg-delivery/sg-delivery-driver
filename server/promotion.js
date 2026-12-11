// Driver promotion: one weekly scheme with two periods (Asia/Singapore).
//   Weekend: Sat 00:00 – Sun 23:59:59 SGT, tiers 13→S$13, 21→S$26, 32→S$49.
//   Weekday: Mon 00:00 – Fri 23:59:59 SGT, tiers 10→S$5, 17→S$12, 23→S$25.
// Highest tier only. A bonus is paid only when, in that same period, the
// driver's acceptance rate is at least 90% AND they have 0 no-shows.
// Bonuses are credited to the wallet automatically after the period ends
// (lazily, on the next wallet/promotion read — see ensureCredits).
//
// All promotion constants live in this file only. The pure helpers
// (windows, tiers, stats from rows) take no database handle and are
// unit-testable; the DB helpers take the Supabase client (`sb`) as their
// first argument.
//
// The delivery_job_offers and delivery_promotion_bonuses tables are
// created by SQL that Jayson runs himself; until he does, every helper
// touching them must fail gracefully (no throw, no broken wallet/list).

const SGT_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

// First promotion periods. Earlier periods are never credited: the first
// weekend starts Sat 2026-12-12, the first weekday period Mon 2026-12-14.
const PROMO_START_WEEKEND = '2026-12-12';
const PROMO_START_WEEKDAY = '2026-12-14';
const PROMO_START = PROMO_START_WEEKEND;

const MIN_ACCEPTANCE_RATE = 90; // percent

const TIERS = {
  weekend: [
    { orders: 13, bonusCents: 1300 },
    { orders: 21, bonusCents: 2600 },
    { orders: 32, bonusCents: 4900 },
  ],
  weekday: [
    { orders: 10, bonusCents: 500 },
    { orders: 17, bonusCents: 1200 },
    { orders: 23, bonusCents: 2500 },
  ],
};

const PERIOD_DAYS = { weekend: 2, weekday: 5 };
const PERIOD_LABELS = {
  weekend: 'Weekend Promotion · Sat–Sun',
  weekday: 'Weekday Promotion · Mon–Fri',
};
const PROMO_START_BY_TYPE = {
  weekend: PROMO_START_WEEKEND,
  weekday: PROMO_START_WEEKDAY,
};

// Lazy crediting looks back at most this many finished periods
// (16 periods = 8 weeks of weekday + weekend).
const MAX_LOOKBACK_PERIODS = 16;

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

// Parse a database timestamp to epoch ms. Timestamps may be naive
// (no timezone marker); a naive value is UTC, so append 'Z' before
// parsing instead of letting Date treat it as server-local time.
function parseTimestampMs(value) {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isFinite(t) ? t : null;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  let s = String(value).trim();
  if (!s) return null;
  s = s.replace(' ', 'T');
  const hasTz = /Z$/i.test(s) || /[+-]\d{2}:?\d{2}$/.test(s);
  if (!hasTz) {
    // Date-only values parse as UTC already; date-times need the 'Z'.
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) s = `${s}T00:00:00Z`;
    else s = `${s}Z`;
  }
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

// 'YYYY-MM-DD' of the SGT calendar day containing epoch ms `ms`.
function sgtDateStr(ms) {
  const s = new Date(ms + SGT_OFFSET_MS);
  return `${s.getUTCFullYear()}-${pad2(s.getUTCMonth() + 1)}-${pad2(s.getUTCDate())}`;
}

// Add `n` days to a 'YYYY-MM-DD' date string (pure calendar maths, UTC).
function addDays(dateStr, n) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  const t = Date.UTC(y, m - 1, d) + n * DAY_MS;
  const dt = new Date(t);
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

// Day of week of a 'YYYY-MM-DD' date: 0 = Sunday … 6 = Saturday.
function dayOfWeek(dateStr) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

// The window for one period. periodStart is the Saturday (weekend) or
// Monday (weekday) as an SGT 'YYYY-MM-DD' date. startMs/endMs are epoch
// ms (UTC): Sat 00:00:00.000 SGT through Sun 23:59:59.999 SGT, or
// Mon 00:00:00.000 SGT through Fri 23:59:59.999 SGT.
function periodWindow(periodType, periodStart) {
  const days = PERIOD_DAYS[periodType];
  if (!days) throw new Error(`Unknown promotion period type: ${periodType}`);
  const [y, m, d] = String(periodStart).split('-').map(Number);
  const startMs = Date.UTC(y, m - 1, d) - SGT_OFFSET_MS;
  const endMs = startMs + days * DAY_MS - 1;
  return {
    periodType,
    periodStart,
    periodEnd: addDays(periodStart, days - 1),
    label: PERIOD_LABELS[periodType],
    tiers: TIERS[periodType],
    startMs,
    endMs,
    startIso: new Date(startMs).toISOString(),
    endIso: new Date(endMs).toISOString(),
  };
}

// True when this period is part of the promotion (never credit earlier
// periods). ISO date strings compare correctly as strings.
function isPromoPeriod(periodType, periodStart) {
  const start = PROMO_START_BY_TYPE[periodType];
  return Boolean(start) && String(periodStart) >= start;
}

// The period containing `nowMs` — always exactly one: weekday Mon–Fri,
// weekend Sat–Sun (SGT).
function periodContaining(nowMs) {
  const today = sgtDateStr(nowMs);
  const dow = dayOfWeek(today);
  if (dow === 6) return periodWindow('weekend', today); // Saturday
  if (dow === 0) return periodWindow('weekend', addDays(today, -1)); // Sunday
  return periodWindow('weekday', addDays(today, -(dow - 1))); // Mon–Fri
}

// The finished period immediately before the one containing `nowMs`:
// on Mon morning that is the weekend just ended; on Sat morning it is
// the weekday period just ended.
function lastFinishedPeriod(nowMs) {
  const current = periodContaining(nowMs);
  if (current.periodType === 'weekend') {
    // Saturday minus 5 days is the Monday of the weekday period before.
    return periodWindow('weekday', addDays(current.periodStart, -5));
  }
  // Monday minus 2 days is the Saturday of the weekend before.
  return periodWindow('weekend', addDays(current.periodStart, -2));
}

// Finished promotion periods, most recent first, capped at
// MAX_LOOKBACK_PERIODS. Periods before the promotion start are excluded
// (and stop the walk — everything earlier is also pre-promotion).
function finishedPromoPeriods(nowMs, cap = MAX_LOOKBACK_PERIODS) {
  const periods = [];
  let period = lastFinishedPeriod(nowMs);
  while (periods.length < cap && isPromoPeriod(period.periodType, period.periodStart)) {
    periods.push(period);
    // Step to the period before this one: a weekend is preceded by the
    // weekday period starting 5 days earlier; a weekday period by the
    // weekend starting 2 days earlier.
    period = period.periodType === 'weekend'
      ? periodWindow('weekday', addDays(period.periodStart, -5))
      : periodWindow('weekend', addDays(period.periodStart, -2));
  }
  return periods;
}

// Highest tier reached at `completed` orders, or null below the first tier.
function tierFor(periodType, completed) {
  let reached = null;
  for (const tier of TIERS[periodType] || []) {
    if (completed >= tier.orders) reached = tier;
  }
  return reached;
}

function tierBonusCents(periodType, completed) {
  const tier = tierFor(periodType, completed);
  return tier ? tier.bonusCents : 0;
}

// Next tier above `completed`, with how many more orders it needs, or
// null when the top tier is already reached.
function nextTierFor(periodType, completed) {
  for (const tier of TIERS[periodType] || []) {
    if (completed < tier.orders) {
      return { orders: tier.orders, bonusCents: tier.bonusCents, remaining: tier.orders - completed };
    }
  }
  return null;
}

// Acceptance rate in percent. No offers (or the offers table not existing
// yet, which reads as no offers) means 100% — a driver is never punished
// for jobs the system did not show them.
function acceptanceRate(offers, acceptedOffers) {
  if (!offers || offers <= 0) return 100;
  return (acceptedOffers / offers) * 100;
}

// The 90% gate, compared in integers so 89.95% can never round up to a pass.
function meetsAcceptanceGate(offers, acceptedOffers) {
  if (!offers || offers <= 0) return true;
  return acceptedOffers * 100 >= MIN_ACCEPTANCE_RATE * offers;
}

function inWindow(ms, window) {
  return ms !== null && ms >= window.startMs && ms <= window.endMs;
}

// Promotion stats for one period from raw rows. `orders` are the driver's
// delivery_orders rows, `offers` their delivery_job_offers rows; both are
// filtered to the period window here (naive timestamps parsed as UTC), so
// callers may pass a wider set than the period itself.
//
//   Completed: status 'delivered', delivered_at in the window.
//   No-show:   status 'cancelled', cancelled_by 'driver', updated_at in
//              the window. delivery_orders has no cancelled_at column, so
//              updated_at is the proxy for when the driver cancelled
//              (cancelDriverOrder stamps it at cancellation time).
//   Offers:    offered_at in the window; accepted flag for the rate.
function statsFromRows(orders, offers, period) {
  const window = period && period.startMs !== undefined
    ? period
    : periodWindow(period.periodType, period.periodStart);

  let completed = 0;
  let noShows = 0;
  for (const row of orders || []) {
    if (!row) continue;
    if (row.status === 'delivered') {
      if (inWindow(parseTimestampMs(row.delivered_at), window)) completed += 1;
    } else if (row.status === 'cancelled' && row.cancelled_by === 'driver') {
      // No cancelled_at exists; updated_at is the cancellation-time proxy.
      if (inWindow(parseTimestampMs(row.updated_at), window)) noShows += 1;
    }
  }

  let offerCount = 0;
  let acceptedOffers = 0;
  for (const row of offers || []) {
    if (!row) continue;
    if (!inWindow(parseTimestampMs(row.offered_at), window)) continue;
    offerCount += 1;
    if (row.accepted === true) acceptedOffers += 1;
  }

  const rate = acceptanceRate(offerCount, acceptedOffers);
  const tierCents = tierBonusCents(window.periodType, completed);
  const promoPeriod = isPromoPeriod(window.periodType, window.periodStart);
  const eligible = promoPeriod
    && tierCents > 0
    && noShows === 0
    && meetsAcceptanceGate(offerCount, acceptedOffers);

  return {
    periodType: window.periodType,
    periodStart: window.periodStart,
    periodEnd: window.periodEnd,
    label: window.label,
    tiers: TIERS[window.periodType],
    promoPeriod,
    completed,
    offers: offerCount,
    acceptedOffers,
    // Rounded for display/storage; the gate above used exact integers.
    acceptanceRate: Math.round(rate * 100) / 100,
    noShows,
    tierBonusCents: tierCents,
    bonusCents: eligible ? tierCents : 0,
    nextTier: nextTierFor(window.periodType, completed),
    eligible,
  };
}

// ---------------------------------------------------------------------------
// DB helpers (sb = server/supabase.js). Everything touching the two new
// tables is guarded: if Jayson has not run the SQL yet, these return
// empty/zero instead of throwing.
// ---------------------------------------------------------------------------

// The driver's delivered/cancelled orders plus their job offers. Orders
// are fetched wide and filtered in statsFromRows so naive timestamps are
// judged as UTC here, not by the database session timezone. A missing
// offers table reads as no offers (acceptance 100%).
async function fetchPromoRows(sb, phone) {
  const orders = await sb.get('delivery_orders', {
    select: 'status,delivered_at,cancelled_by,updated_at',
    driver_phone: `eq.${phone}`,
    status: 'in.(delivered,cancelled)',
    order: 'updated_at.desc',
    limit: '10000',
  });
  let offers = [];
  try {
    offers = await sb.get('delivery_job_offers', {
      select: 'order_id,offered_at,accepted,accepted_at',
      driver_phone: `eq.${phone}`,
      order: 'offered_at.desc',
      limit: '10000',
    }) || [];
  } catch (e) {
    offers = []; // table may not exist yet
  }
  return { orders: orders || [], offers };
}

// Credited bonus rows for the driver, or null when the table cannot be
// read (not created yet) — callers treat null as "no bonuses yet".
async function fetchBonusRows(sb, phone) {
  try {
    const rows = await sb.get('delivery_promotion_bonuses', {
      select: 'period_type,period_start,orders_completed,acceptance_rate,no_shows,bonus_cents,credited_at',
      driver_phone: `eq.${phone}`,
      order: 'period_start.desc',
      limit: '1000',
    });
    return rows || [];
  } catch (e) {
    return null;
  }
}

function bonusKey(periodType, periodStart) {
  // period_start comes back as a date; normalise to its YYYY-MM-DD part.
  return `${periodType}|${String(periodStart).slice(0, 10)}`;
}

// Log the searching jobs shown to an on-duty driver as offers.
// Insert-ignore-duplicates on (order_id, driver_phone): a job shown on
// every 20-second poll is still one offer, stamped at first sight.
// Fire-and-forget from listOrders — this never throws and asks for no
// representation back, so it stays one cheap request per poll.
async function logJobOffers(sb, phone, orderIds) {
  try {
    const ids = [...new Set((orderIds || []).filter(Boolean))];
    if (!phone || !ids.length) return;
    const offeredAt = new Date().toISOString();
    await sb.request('POST', 'delivery_job_offers', {
      body: ids.map((orderId) => ({
        order_id: orderId,
        driver_phone: phone,
        offered_at: offeredAt,
        accepted: false,
      })),
      query: { on_conflict: 'order_id,driver_phone' },
      prefer: 'resolution=ignore-duplicates',
    });
  } catch (e) {
    // Table may not exist yet; offer logging must never break the job list.
  }
}

// Mark the driver's offer for this order accepted. If no offer row exists
// (accepted before ever being logged, or the table was created late),
// insert one already accepted so the acceptance still counts.
async function markOfferAccepted(sb, phone, orderId) {
  try {
    if (!phone || !orderId) return;
    const acceptedAt = new Date().toISOString();
    const updated = await sb.patch('delivery_job_offers',
      { accepted: true, accepted_at: acceptedAt },
      { order_id: `eq.${orderId}`, driver_phone: `eq.${phone}` });
    if (updated && updated.length) return;
    try {
      await sb.post('delivery_job_offers', {
        order_id: orderId,
        driver_phone: phone,
        offered_at: acceptedAt,
        accepted: true,
        accepted_at: acceptedAt,
      });
    } catch (e) {
      // A concurrent listOrders poll may have inserted the offer between
      // the patch and this insert; mark that row accepted instead.
      await sb.patch('delivery_job_offers',
        { accepted: true, accepted_at: acceptedAt },
        { order_id: `eq.${orderId}`, driver_phone: `eq.${phone}` });
    }
  } catch (e) {
    // Table may not exist yet; accepting a job must never fail over this.
  }
}

// Credit any finished promotion periods that earned a bonus and are not
// credited yet. Insert-ignore-duplicates on
// (driver_phone, period_type, period_start) makes repeat calls safe.
// Fully guarded: any failure (tables missing, orders unreadable) leaves
// the wallet/promotion read working with whatever is already credited.
// Returns a context {orders, offers, bonuses} for reuse by the caller,
// or null when there was nothing to check.
async function ensureCredits(sb, phone, nowMs = Date.now()) {
  try {
    if (!phone) return null;
    const periods = finishedPromoPeriods(nowMs);
    if (!periods.length) return null;
    const bonuses = await fetchBonusRows(sb, phone);
    if (bonuses === null) return { orders: null, offers: null, bonuses: null };
    const creditedKeys = new Set(bonuses.map((b) => bonusKey(b.period_type, b.period_start)));
    const pending = periods.filter((p) => !creditedKeys.has(bonusKey(p.periodType, p.periodStart)));
    if (!pending.length) return { orders: null, offers: null, bonuses };

    const { orders, offers } = await fetchPromoRows(sb, phone);
    for (const period of pending) {
      const stats = statsFromRows(orders, offers, period);
      if (stats.bonusCents <= 0) continue;
      const row = {
        driver_phone: phone,
        period_type: period.periodType,
        period_start: period.periodStart,
        orders_completed: stats.completed,
        // Stored as a 0–1 fraction (the Staff app reads this column and
        // displays it ×100); stats.acceptanceRate is percent for the API.
        acceptance_rate: Math.round((stats.acceptanceRate / 100) * 10000) / 10000,
        no_shows: stats.noShows,
        bonus_cents: stats.bonusCents,
        credited_at: new Date().toISOString(),
      };
      try {
        await sb.request('POST', 'delivery_promotion_bonuses', {
          body: row,
          query: { on_conflict: 'driver_phone,period_type,period_start' },
          prefer: 'resolution=ignore-duplicates',
        });
        bonuses.push(row);
      } catch (e) {
        // Leave it for the next read; never break the wallet over a credit.
      }
    }
    return { orders, offers, bonuses };
  } catch (e) {
    return null;
  }
}

// Total credited promotion bonuses in cents (0 when the table is missing).
async function sumBonusCents(sb, phone) {
  const bonuses = await fetchBonusRows(sb, phone);
  if (!bonuses) return 0;
  return bonuses.reduce((sum, b) => sum + (Number(b.bonus_cents) || 0), 0);
}

function shapeBonusRow(row) {
  return {
    periodType: row.period_type,
    periodStart: String(row.period_start).slice(0, 10),
    period_type: row.period_type,
    period_start: String(row.period_start).slice(0, 10),
    ordersCompleted: row.orders_completed,
    // Column stores a 0–1 fraction; the driver API speaks percent.
    acceptanceRate: row.acceptance_rate == null
      ? null
      : (Number(row.acceptance_rate) <= 1
        ? Math.round(Number(row.acceptance_rate) * 10000) / 100
        : Number(row.acceptance_rate)),
    noShows: row.no_shows,
    bonusCents: Number(row.bonus_cents) || 0,
    creditedAt: row.credited_at || null,
  };
}

// Full promotion state for the driver: current period, last finished
// period, and recent credited bonuses. Credits any finished periods first.
async function getPromotionState(sb, phone, nowMs = Date.now()) {
  const ctx = await ensureCredits(sb, phone, nowMs);
  let orders = ctx && ctx.orders;
  let offers = ctx && ctx.offers;
  let bonuses = ctx && ctx.bonuses;
  if (!orders || !offers) {
    const rows = await fetchPromoRows(sb, phone);
    orders = rows.orders;
    offers = rows.offers;
  }
  if (!bonuses) bonuses = await fetchBonusRows(sb, phone);

  const currentWindow = periodContaining(nowMs);
  const lastWindow = lastFinishedPeriod(nowMs);
  const current = { ...statsFromRows(orders, offers, currentWindow), state: 'running' };
  const creditedKeys = new Set((bonuses || []).map((b) => bonusKey(b.period_type, b.period_start)));
  const last = {
    ...statsFromRows(orders, offers, lastWindow),
    state: 'finished',
    credited: creditedKeys.has(bonusKey(lastWindow.periodType, lastWindow.periodStart)),
  };
  const recentBonuses = (bonuses || [])
    .slice()
    .sort((a, b) => String(b.period_start).localeCompare(String(a.period_start)))
    .slice(0, 10)
    .map(shapeBonusRow);

  return {
    tiers: current.tiers,
    weekdayTiers: TIERS.weekday,
    weekendTiers: TIERS.weekend,
    minAcceptanceRate: MIN_ACCEPTANCE_RATE,
    promoStart: PROMO_START,
    current,
    last,
    bonuses: recentBonuses,
  };
}

module.exports = {
  PROMO_START,
  PROMO_START_WEEKEND,
  PROMO_START_WEEKDAY,
  MIN_ACCEPTANCE_RATE,
  TIERS,
  PERIOD_LABELS,
  MAX_LOOKBACK_PERIODS,
  // pure helpers
  parseTimestampMs,
  sgtDateStr,
  addDays,
  dayOfWeek,
  periodWindow,
  isPromoPeriod,
  periodContaining,
  lastFinishedPeriod,
  finishedPromoPeriods,
  tierFor,
  tierBonusCents,
  nextTierFor,
  acceptanceRate,
  meetsAcceptanceGate,
  statsFromRows,
  // DB helpers
  fetchPromoRows,
  fetchBonusRows,
  logJobOffers,
  markOfferAccepted,
  ensureCredits,
  sumBonusCents,
  getPromotionState,
};
