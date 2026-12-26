// Auto-cancel unaccepted ("searching") orders after 24 hours.
// Deadline is 24h after the LATER of creation and pickup time, so a
// booking made today for a future scheduled pickup is never cancelled
// before its pickup time + 24h. Pickup window end, when present, is the
// latest pickup moment and therefore wins over its start.
const AUTO_CANCEL_AFTER_MS = 24 * 60 * 60 * 1000;
const AUTO_CANCEL_REASON = 'No driver accepted within 24 hours';
const SWEEP_THROTTLE_MS = 60 * 1000;
let lastSweepAt = 0;
let sweepInFlight = null;

function parseTime(value) {
  if (!value) return null;
  let text = String(value).trim();
  // Supabase naive timestamps in this project are UTC.
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(text)) {
    text = text.replace(' ', 'T') + 'Z';
  }
  const t = Date.parse(text);
  return Number.isFinite(t) ? t : null;
}

function autoCancelDeadline(row) {
  const times = [row.created_at, row.scheduled_at, row.pickup_at,
    row.pickup_window_start, row.pickup_window_end]
    .map(parseTime).filter((t) => t != null);
  if (!times.length) return null;
  return Math.max(...times) + AUTO_CANCEL_AFTER_MS;
}

function isAutoCancelDue(row, nowMs = Date.now()) {
  if (!row || row.status !== 'searching') return false;
  if (row.driver_phone || row.driver_name || row.accepted_at) return false;
  const deadline = autoCancelDeadline(row);
  return deadline != null && nowMs >= deadline;
}

function needsCardRefund(row) {
  const method = String(row.payment_method || '').toLowerCase();
  const status = String(row.payment_status || '').toLowerCase();
  return method === 'card' && ['paid', 'completed', 'succeeded'].includes(status);
}

function autoCancelPatch(row, nowMs = Date.now()) {
  return {
    status: 'cancelled',
    cancelled_by: 'system',
    cancel_reason: AUTO_CANCEL_REASON,
    // No HitPay refund call exists in these apps. Flag paid card orders
    // plainly for manual refund instead of pretending money was returned.
    ...(needsCardRefund(row) ? { payment_status: 'refund_needed' } : {}),
    updated_at: new Date(nowMs).toISOString(),
  };
}

// adapter: { listSearching(), cancelIfSearching(row, patch) -> updatedRows }
async function sweepExpiredOrders(adapter, nowMs = Date.now()) {
  const rows = await adapter.listSearching();
  const cancelled = [];
  for (const row of rows || []) {
    if (!isAutoCancelDue(row, nowMs)) continue;
    // Atomic status guard in adapter: a driver accepting at the same
    // moment wins, because that patch no longer matches "searching".
    const updated = await adapter.cancelIfSearching(row, autoCancelPatch(row, nowMs));
    if (updated && updated.length) cancelled.push(row.id);
  }
  return cancelled;
}

// Lazy sweep for order-fetch paths. Throttled and never breaks a fetch.
async function sweepExpiredOrdersSafely(adapter, nowMs = Date.now()) {
  if (sweepInFlight) return sweepInFlight;
  if (nowMs - lastSweepAt < SWEEP_THROTTLE_MS) return [];
  lastSweepAt = nowMs;
  sweepInFlight = sweepExpiredOrders(adapter, nowMs)
    .catch((e) => {
      console.error('[auto-cancel] sweep failed:', e && e.message || e);
      return [];
    })
    .finally(() => { sweepInFlight = null; });
  return sweepInFlight;
}

function startAutoCancelInterval(adapter, intervalMs = 5 * 60 * 1000) {
  const timer = setInterval(() => { sweepExpiredOrdersSafely(adapter); }, intervalMs);
  if (timer.unref) timer.unref();
  // Also sweep shortly after boot (Render wake-up).
  const boot = setTimeout(() => { sweepExpiredOrdersSafely(adapter); }, 5000);
  if (boot.unref) boot.unref();
  return timer;
}

module.exports = {
  AUTO_CANCEL_AFTER_MS,
  AUTO_CANCEL_REASON,
  parseTime,
  autoCancelDeadline,
  isAutoCancelDue,
  needsCardRefund,
  autoCancelPatch,
  sweepExpiredOrders,
  sweepExpiredOrdersSafely,
  startAutoCancelInterval,
};
