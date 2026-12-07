// Message Admin AI auto-reply for drivers: OpenAI-compatible chat
// completions, driven by LLM_API_KEY / LLM_BASE_URL / LLM_MODEL. When no
// LLM_API_KEY is set, auto-reply is OFF: the message is stored, the
// conversation is flagged needs_admin, and nothing is invented. Never
// invent or hardcode an API key.
//
// Driver-facing presentation: automatic replies appear as plain "Admin"
// replies — no AI label, no mention that an AI answered. The staff app's
// Inbox still labels them "SG Delivery assistant · AI" so the admin can
// tell them apart (that labelling happens staff-side, from the sender
// value "assistant" stored on the message).

// Requests the AI must never act on: cancel / reassign / refund /
// payout-change. These get a "the admin will follow up" reply and the
// conversation is flagged needs_admin.
const ACTION_WORDS = /\b(cancel|refund|reassign|change (my |the )?(driver|payout|payment)|payout|withdraw)\b/i;

// Profile-change asks: change/update/edit + a profile detail. These get
// ONE fixed reply (below), are always flagged needs_admin, and are filed
// as a pending request in delivery_profile_requests. The AI never edits
// the driver's record itself.
const PROFILE_CHANGE_WORDS = /\b(change|update|edit|correct)\b.{0,60}\b(profile|name|phone|email|address|bank|plate|vehicle|licen[cs]e|password|nric|date of birth|dob|postal|gender|surname)\b/i;

const PROFILE_CHANGE_REPLY = 'Only the admin can change profile details. I have sent your request to the admin, who will follow up with you.';

const FOLLOW_UP_REPLY = 'Thanks — I have flagged this for the admin, who will follow up with you shortly.';

// Photo messages: the assistant cannot view photos. The driver gets
// this ONE fixed reply and the conversation is flagged needs_admin.
const PHOTO_REPLY = 'Thanks for sending the photo — I can\'t view photos here, so I\'ve flagged this for the admin, who will follow up with you shortly.';

function isProfileChange(body) {
  return PROFILE_CHANGE_WORDS.test(String(body || ''));
}

function needsAdminFlag(body) {
  return ACTION_WORDS.test(String(body || ''));
}

function llmConfig() {
  return {
    apiKey: process.env.LLM_API_KEY || '',
    baseUrl: (process.env.LLM_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, ''),
    model: process.env.LLM_MODEL || 'gpt-4o-mini',
  };
}

function orderSummary(orders) {
  return (orders || []).slice(0, 15).map((o, i) => {
    const num = o.sgNumber ? o.sgNumber : `#${i + 1}`;
    const fare = o.fare_cents != null ? `S$${(o.fare_cents / 100).toFixed(2)}` : (o.price != null ? `S$${Number(o.price).toFixed(2)}` : '');
    return `${num}: ${o.status || 'unknown'}, ${o.vehicle || ''} ${o.delivery_speed || ''}, ${o.pickup_address || ''} -> ${o.dropoff_address || ''}, ${fare}${o.payment_method ? `, paid by ${o.payment_method}` : ''}${o.customer_name ? `, customer ${o.customer_name}` : ''}`;
  }).join('\n');
}

async function getAiReply({ driver, orders, wallet, withdrawals, jobTypes, userMessage }) {
  const cfg = llmConfig();
  if (!cfg.apiKey) return null;
  const walletLine = wallet
    ? `Wallet: ${wallet.completedJobs || 0} completed jobs, earned S$${((wallet.earnedCents || 0) / 100).toFixed(2)}, available S$${((wallet.availableCents || 0) / 100).toFixed(2)}${wallet.pendingWithdrawalsCents ? `, S$${(wallet.pendingWithdrawalsCents / 100).toFixed(2)} withdrawal pending` : ''}.`
    : '';
  const withdrawalsLine = (withdrawals || []).length
    ? `Recent withdrawals: ${(withdrawals || []).slice(0, 5).map((w) => `S$${((w.amount_cents || 0) / 100).toFixed(2)} ${w.status || ''}`).join('; ')}.`
    : '';
  const jobTypesLine = jobTypes
    ? `Job types ON: ${(jobTypes.enabled || []).join(', ') || '(none)'}; unlocked: ${(jobTypes.unlocked || []).join(', ') || '(none)'}.`
    : '';
  const system = [
    'You are the SG Delivery assistant, answering a delivery driver in Singapore.',
    'Answer ONLY from the driver data below. Never invent an order, fare, driver, date or status that is not in the data.',
    'If the data does not answer the question, say you do not have that information and the admin will follow up.',
    'Never take actions: do not cancel, reassign, refund, change payouts, or change profile or bank details. For those requests, say the admin will follow up.',
    'Keep replies short, plain and helpful. Do not mention that you are an AI model; you are the SG Delivery assistant. Never tell the driver an AI is answering.',
    '',
    `Driver: ${driver.full_name || ''} (phone ${driver.phone || ''}, email ${driver.email || ''}, vehicle ${driver.mode_of_transport || ''}, plate ${driver.plate_number || ''}, ${driver.on_duty ? 'on duty' : 'off duty'})`,
    jobTypesLine,
    walletLine,
    withdrawalsLine,
    'Recent jobs (newest first):',
    orderSummary(orders) || '(no jobs yet)',
  ].join('\n');
  // 25s cap: a stalled LLM call must never hold a chat send hostage
  // (2026-12-07: a driver message sat on "Sending…" for minutes while
  // the reply call hung with no timeout at all).
  let res;
  try {
    res = await fetch(`${cfg.baseUrl}/chat/completions`, {
      method: 'POST',
      signal: AbortSignal.timeout(25000),
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify({
        model: cfg.model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: userMessage },
        ],
        temperature: 0.2,
        max_tokens: 300,
      }),
    });
  } catch (e) {
    // Log the failure (message only — never the key) so Render logs show
    // why a reply never arrived; the caller flags the chat for the admin.
    console.error('[ai] LLM request failed:', e && e.name ? `${e.name}: ${e.message || ''}` : String(e));
    throw e;
  }
  if (!res.ok) {
    console.error('[ai] LLM request failed: HTTP', res.status);
    const err = new Error(`LLM request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  const text = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  return text ? String(text).trim() : null;
}

module.exports = {
  ACTION_WORDS,
  PROFILE_CHANGE_WORDS,
  PROFILE_CHANGE_REPLY,
  FOLLOW_UP_REPLY,
  PHOTO_REPLY,
  isProfileChange,
  needsAdminFlag,
  llmConfig,
  getAiReply,
};
