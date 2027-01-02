// Safe holding reply for Message Admin when the LLM auto-reply cannot
// answer (no LLM_API_KEY configured, timeout, or provider error).
// One holding reply per conversation burst: if the last non-participant
// message is already this holding reply, do not send another — the
// conversation stays flagged needs_admin until a human admin (or a
// real AI answer) replies, which resets the burst. The text states no
// order facts, so nothing is invented. Driver-facing it appears as a
// plain "Admin" reply (sender "assistant", no AI label in the text).
const HOLDING_REPLY =
  'Thanks for your message. We received it and the admin will follow up with you here shortly.';

function isHoldingReply(body) {
  return String(body || '').trim() === HOLDING_REPLY;
}

// messages: chronological [{ sender, body }]; participant senders are
// 'participant' (customer/driver services) or 'customer'/'driver'
// (Staff service). Anything else ('assistant'/'ai'/'admin') ends a burst.
function shouldSendHoldingReply(messages) {
  const rows = Array.isArray(messages) ? messages : [];
  for (let i = rows.length - 1; i >= 0; i--) {
    const sender = rows[i] && rows[i].sender;
    if (sender === 'participant' || sender === 'customer' || sender === 'driver') continue;
    // Last reply-side message decides: holding already sent -> stay quiet.
    return !isHoldingReply(rows[i] && rows[i].body);
  }
  return true;
}

module.exports = { HOLDING_REPLY, isHoldingReply, shouldSendHoldingReply };
