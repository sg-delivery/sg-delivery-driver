// AI Security Guard (2027-01-02, Jayson: defensive only — watch login
// tries and strange requests, block bad IPs, alert in the AI Office).
//
// In-memory only: Render free tier runs one instance, so per-IP /
// per-account counters live in this process and RESET on restart or
// redeploy. That is honest best-effort protection against brute force
// and probing, not a WAF. Existing DB-backed limits (password-reset
// hourly limits, driver email-OTP 5-attempt cap) stay as they are;
// this guard adds the missing login/unknown-action layer on top.
//
// Normal traffic is never rate-limited: driver 3s job refresh, 10s
// location updates, chat reads and every other signed-in polling
// action pass straight through. Only FAILED sensitive actions
// (login / register / password reset / OTP) and suspicious probes
// count toward a block.
//
// Events are masked (IP last octet hidden, account partly hidden) and
// never contain passwords, keys, tokens or NRIC.
"use strict";

const WINDOW_MS = 10 * 60 * 1000; // failures counted over 10 minutes
const MAX_FAILURES = 10; // 10 failed sensitive tries -> block
const BLOCK_MS = 15 * 60 * 1000; // blocked 15 minutes
const MAX_SUSPICIOUS = 5; // 5 probes in the window -> block
const MAX_EVENTS = 200; // ring buffer
const DELAY_AFTER = 5; // progressive delay starts after 5 failures

const SENSITIVE_ACTIONS = new Set([
  "loginAdmin",
  "loginCustomer",
  "loginDriver",
  "loginSubagent",
  "registerCustomer",
  "registerDriver",
  "registerSubagent",
  "requestPasswordReset",
  "completePasswordReset",
  "sendDriverEmailOtp",
  "verifyDriverEmailOtp",
]);

// Probe patterns that never appear in a real booking/chat/login.
// Scanned only in the URL and in short string values / keys, so base64
// photos and long chat text are never inspected.
const SUSPICIOUS_PATTERNS = [
  /\.\.\//, // path traversal
  /%2e%2e/i,
  /\/etc\/passwd/i,
  /(^|[\/\s"'])(\.env|wp-admin|wp-login|phpmyadmin|\.git\/)/i,
  /\bunion\s+(all\s+)?select\b/i,
  /\bor\s+1\s*=\s*1\b/i,
  /;\s*(drop|delete|truncate)\s+table\b/i,
  /\bxp_cmdshell\b/i,
  /<\s*script\b/i,
  /javascript\s*:/i,
  /\$\{\s*jndi\s*:/i, // log4shell probe
];

function maskIp(ip) {
  const s = String(ip || "").replace(/^::ffff:/, "");
  if (/^\d+\.\d+\.\d+\.\d+$/.test(s)) return s.replace(/\.\d+$/, ".•••");
  if (s.includes(":")) return s.split(":").slice(0, 3).join(":") + ":•••";
  return "unknown";
}

function maskAccount(value) {
  const s = String(value || "").trim();
  if (!s) return "";
  if (s.includes("@")) {
    const [name, domain] = s.split("@");
    return `${name.slice(0, 2)}•••@${domain}`;
  }
  const digits = s.replace(/\D/g, "");
  if (digits.length >= 7) return `•••${digits.slice(-2)}`;
  return `${s.slice(0, 2)}•••`;
}

function accountFromBody(body) {
  if (!body || typeof body !== "object") return "";
  for (const key of ["loginId", "email", "phone", "username", "identifier"]) {
    if (typeof body[key] === "string" && body[key].trim()) return body[key].trim().toLowerCase();
  }
  return "";
}

function scanForSuspicious(value, depth = 0) {
  if (depth > 3 || value == null) return false;
  if (typeof value === "string") {
    if (value.length > 2000) return false; // photos / long text: skip
    return SUSPICIOUS_PATTERNS.some((re) => re.test(value));
  }
  if (Array.isArray(value)) return value.slice(0, 20).some((v) => scanForSuspicious(v, depth + 1));
  if (typeof value === "object") {
    return Object.entries(value)
      .slice(0, 40)
      .some(([k, v]) => SUSPICIOUS_PATTERNS.some((re) => re.test(k)) || scanForSuspicious(v, depth + 1));
  }
  return false;
}

function createSecurityGuard(options = {}) {
  const now = options.now || (() => Date.now());
  const failures = new Map(); // key -> [timestamps]
  const suspicious = new Map(); // ip -> [timestamps]
  const blocks = new Map(); // ip -> { until, reason }
  const events = []; // newest last

  function prune(map, key, at) {
    const list = (map.get(key) || []).filter((t) => at - t < WINDOW_MS);
    if (list.length) map.set(key, list);
    else map.delete(key);
    return list;
  }

  function logEvent(type, ip, account, action, detail) {
    events.push({
      at: new Date(now()).toISOString(),
      type,
      ip: maskIp(ip),
      account: maskAccount(account),
      action: action || "",
      detail: detail || "",
    });
    if (events.length > MAX_EVENTS) events.splice(0, events.length - MAX_EVENTS);
  }

  function blockIp(ip, reason, account, action) {
    const until = now() + BLOCK_MS;
    blocks.set(ip, { until, reason });
    logEvent("blocked", ip, account, action, reason);
    return until;
  }

  function blockedUntil(ip) {
    const b = blocks.get(ip);
    if (!b) return 0;
    if (b.until <= now()) {
      blocks.delete(ip);
      return 0;
    }
    return b.until;
  }

  // Progressive delay before a sensitive action is even tried:
  // 0 up to 5 failures, then +0.5s each, capped at 3s.
  function delayMsFor(ip, account) {
    const at = now();
    const count = Math.max(
      prune(failures, `ip:${ip}`, at).length,
      account ? prune(failures, `acct:${account}`, at).length : 0,
    );
    if (count < DELAY_AFTER) return 0;
    return Math.min((count - DELAY_AFTER + 1) * 500, 3000);
  }

  function recordFailure(ip, account, action) {
    const at = now();
    const ipList = prune(failures, `ip:${ip}`, at);
    ipList.push(at);
    failures.set(`ip:${ip}`, ipList);
    let acctList = [];
    if (account) {
      acctList = prune(failures, `acct:${account}`, at);
      acctList.push(at);
      failures.set(`acct:${account}`, acctList);
    }
    logEvent("failed-login", ip, account, action, `${Math.max(ipList.length, acctList.length)} fails in 10 min`);
    if (ipList.length >= MAX_FAILURES || acctList.length >= MAX_FAILURES) {
      blockIp(ip, "Too many failed login tries", account, action);
    }
  }

  function recordSuccess(ip, account) {
    // A real login clears that account's failure history (the person
    // remembered their password) but not the IP's — an attacker
    // guessing many accounts from one IP stays counted.
    if (account) failures.delete(`acct:${account}`);
  }

  function recordSuspicious(ip, action, detail) {
    const at = now();
    const list = prune(suspicious, ip, at);
    list.push(at);
    suspicious.set(ip, list);
    logEvent("suspicious", ip, "", action, detail || "Strange request pattern");
    if (list.length >= MAX_SUSPICIOUS) blockIp(ip, "Repeated strange requests", "", action);
  }

  function summary() {
    const at = now();
    const hourAgo = at - 60 * 60 * 1000;
    const recent = events.filter((e) => Date.parse(e.at) >= hourAgo);
    const blocked = [...blocks.entries()]
      .filter(([, b]) => b.until > at)
      .map(([ip, b]) => ({ ip: maskIp(ip), until: new Date(b.until).toISOString(), reason: b.reason }));
    return {
      blockedCount: blocked.length,
      blocked,
      failedLoginsLastHour: recent.filter((e) => e.type === "failed-login").length,
      suspiciousLastHour: recent.filter((e) => e.type === "suspicious").length,
      events: [...events].reverse().slice(0, 50),
      note: "Staff server guard only. Counts reset when the server restarts.",
    };
  }

  // Express middleware. Mount AFTER express.json (needs req.body) and
  // before the /api/:action dispatcher. req.ip is the real client IP
  // because every service sets `trust proxy: 1` for Render's one hop.
  function middleware(req, res, next) {
    const ip = req.ip || req.socket?.remoteAddress || "unknown";
    const action = req.path.startsWith("/api/") ? req.path.slice(5).split("/")[0] : "";

    if (req.path === "/api/health" || !req.path.startsWith("/api/")) return next();

    const until = blockedUntil(ip);
    if (until && req.path.startsWith("/api/")) {
      const mins = Math.max(1, Math.ceil((until - now()) / 60000));
      return res.status(429).json({
        ok: false,
        error: `Too many tries. Please wait ${mins} minute${mins === 1 ? "" : "s"} and try again.`,
        retryAfterSeconds: Math.ceil((until - now()) / 1000),
      });
    }

    // Strange-request scan: URL always, body only for non-photo-sized
    // payloads. A single probe is logged and refused; repeats block.
    const probe =
      SUSPICIOUS_PATTERNS.some((re) => re.test(decodeURIComponentSafe(req.originalUrl || req.path))) ||
      (req.method === "POST" && scanForSuspicious(req.body));
    if (probe) {
      recordSuspicious(ip, action, "Blocked strange request");
      return res.status(400).json({ ok: false, error: "Request not accepted." });
    }

    if (!SENSITIVE_ACTIONS.has(action)) return next(); // normal polling etc.

    const account = accountFromBody(req.body);
    const delay = delayMsFor(ip, account);

    // Watch the dispatcher's answer: ok:false on a sensitive action
    // counts as a failed try, ok:true clears the account history.
    const originalJson = res.json.bind(res);
    res.json = (body) => {
      if (body && body.ok === false) recordFailure(ip, account, action);
      else if (body && body.ok === true) recordSuccess(ip, account);
      return originalJson(body);
    };

    if (delay > 0) setTimeout(next, delay);
    else next();
  }

  return {
    middleware,
    recordFailure,
    recordSuccess,
    recordSuspicious,
    blockedUntil,
    delayMsFor,
    summary,
    _events: events,
  };
}

function decodeURIComponentSafe(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

// Security headers for every response. No CSP: the client loads map
// tiles/fonts from CDNs and a wrong CSP would break the app — the
// other headers are safe. SAMEORIGIN (not DENY) because the Staff
// app is embedded in Muse spaces.
function securityHeaders(req, res, next) {
  res.set("X-Content-Type-Options", "nosniff");
  res.set("X-Frame-Options", "SAMEORIGIN");
  res.set("Referrer-Policy", "strict-origin-when-cross-origin");
  res.set("Permissions-Policy", "camera=(self), microphone=(), geolocation=(self)");
  next();
}

// Oversized / malformed JSON: plain 413/400 instead of Express HTML,
// and counted as a suspicious probe.
function jsonErrorHandler(guard) {
  return (err, req, res, next) => {
    if (err && err.type === "entity.too.large") {
      guard.recordSuspicious(req.ip || "unknown", "", "Oversized payload refused");
      return res.status(413).json({ ok: false, error: "File too large. Please send a smaller photo." });
    }
    if (err && err.type === "entity.parse.failed") {
      return res.status(400).json({ ok: false, error: "Request not accepted." });
    }
    return next(err);
  };
}

const guard = createSecurityGuard();

module.exports = {
  createSecurityGuard,
  guard,
  securityHeaders,
  jsonErrorHandler,
  maskIp,
  maskAccount,
  scanForSuspicious,
  SENSITIVE_ACTIONS,
  MAX_FAILURES,
  BLOCK_MS,
};
