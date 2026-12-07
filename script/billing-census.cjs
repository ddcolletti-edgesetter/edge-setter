#!/usr/bin/env node
/**
 * READ-ONLY census: what billing state exists before Pro checkout launches?
 *
 *   node script/billing-census.cjs <edge_setter.db> [--no-stripe] [--max-pages=50]
 *
 * Prints one JSON document to stdout (progress lines go to stderr). Counts and
 * dates only: no emails, names, ids, amounts or metadata are printed.
 *
 * DATABASE. waitlist, users, event_log and processed_webhook_events live in
 * edge_setter.db (server/storage.ts), not pipeline.db. On Render that is
 * /var/data/edge_setter.db (DATA_DIR). The file is opened with
 * { readonly: true, fileMustExist: true } and PRAGMA query_only. The script
 * imports no app module: importing server/storage.ts opens the DB read-write
 * and runs migrations.
 *
 * STRIPE. Only if STRIPE_SECRET_KEY is set (and --no-stripe is not given):
 * GET-only list calls straight to api.stripe.com (no SDK) for charges,
 * payment_intents, subscriptions (status=all, so canceled ones count) and
 * checkout sessions. A key only sees its own mode: an sk_test key lists test
 * objects, an sk_live key lists live objects, so the livemode split shows which
 * one you ran with. Listing stops after --max-pages pages of 100 per resource,
 * and "truncated": true says when that happened.
 * Only the first 7 characters of the key are printed.
 */
const Database = require("better-sqlite3");

const HELP = `usage: node script/billing-census.cjs <edge_setter.db> [--no-stripe] [--max-pages=50]

Read-only billing census. Prints JSON (counts and dates only) to stdout.

  <edge_setter.db>   path to the app database (Render: /var/data/edge_setter.db)
  --no-stripe        skip the Stripe API even if STRIPE_SECRET_KEY is set
  --max-pages=N      at most N pages of 100 per Stripe resource (default 50)
  --help             show this help

Reads env: STRIPE_SECRET_KEY (first 7 chars printed), STRIPE_PRO_PRICE_ID and
STRIPE_WEBHOOK_SECRET (printed as true/false only).`;

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  console.log(HELP);
  process.exit(0);
}
const dbPath = args.find((a) => !a.startsWith("--"));
if (!dbPath) {
  console.error(HELP);
  process.exit(2);
}
const flag = (name) => args.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");
const NO_STRIPE = args.includes("--no-stripe");
const MAX_PAGES = Number(flag("max-pages") ?? 50);
if (!Number.isInteger(MAX_PAGES) || MAX_PAGES < 1) {
  console.error(`--max-pages must be a positive integer: ${flag("max-pages")}`);
  process.exit(2);
}

const log = (msg) => console.error(`[billing-census] ${msg}`);

/* ── database ────────────────────────────────────────────────────────────── */

const db = new Database(dbPath, { readonly: true, fileMustExist: true });
db.pragma("query_only = ON");

const tableExists = (name) =>
  !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
const columns = (table) => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));

/**
 * Count plus first/last of a date column. datetime() parses both
 * CURRENT_TIMESTAMP ("YYYY-MM-DD HH:MM:SS") and ISO ("...T...Z") values, so
 * mixed formats order correctly; values it cannot parse are counted, not used.
 */
function dateSpan(table, column, where = "1 = 1", params = []) {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n,
              MIN(datetime(${column})) AS first,
              MAX(datetime(${column})) AS last,
              SUM(CASE WHEN ${column} IS NOT NULL AND datetime(${column}) IS NULL THEN 1 ELSE 0 END) AS unparseable,
              SUM(CASE WHEN ${column} IS NULL THEN 1 ELSE 0 END) AS missing
         FROM ${table} WHERE ${where}`,
    )
    .get(...params);
  return {
    count: row.n,
    first: row.first ? `${row.first.replace(" ", "T")}Z` : null,
    last: row.last ? `${row.last.replace(" ", "T")}Z` : null,
    ...(row.unparseable ? { unparseable_dates: row.unparseable } : {}),
    ...(row.missing ? { missing_dates: row.missing } : {}),
  };
}

const missing = (table) => ({ table_missing: true, table });

function waitlistSection() {
  if (!tableExists("waitlist")) return missing("waitlist");
  return dateSpan("waitlist", "created_at");
}

function usersSection() {
  if (!tableExists("users")) return missing("users");
  const cols = columns("users");
  const has = (c) => cols.has(c);
  const col = (c) => (has(c) ? `COALESCE(${c}, '(null)')` : "'(no column)'");
  const notNull = (c) => (has(c) ? `SUM(CASE WHEN ${c} IS NOT NULL AND TRIM(${c}) <> '' THEN 1 ELSE 0 END)` : "NULL");

  const totals = db
    .prepare(
      `SELECT COUNT(*) AS total,
              ${notNull("stripe_customer_id")} AS with_stripe_customer_id,
              ${notNull("stripe_subscription_id")} AS with_stripe_subscription_id
         FROM users`,
    )
    .get();
  const by = (expr) =>
    Object.fromEntries(
      db.prepare(`SELECT ${expr} AS k, COUNT(*) AS n FROM users GROUP BY k ORDER BY n DESC, k`).all().map((r) => [r.k, r.n]),
    );
  const combined = db
    .prepare(
      `SELECT ${col("plan")} AS plan, ${col("access_status")} AS access_status, ${col("billing_status")} AS billing_status,
              COUNT(*) AS count
         FROM users GROUP BY 1, 2, 3 ORDER BY count DESC, 1, 2, 3`,
    )
    .all();
  return {
    total: totals.total,
    with_stripe_customer_id: totals.with_stripe_customer_id,
    with_stripe_subscription_id: totals.with_stripe_subscription_id,
    by_plan: by(col("plan")),
    by_access_status: by(col("access_status")),
    by_billing_status: by(col("billing_status")),
    by_plan_access_billing: combined,
    created_at: has("created_at") ? dateSpan("users", "created_at") : null,
  };
}

function webhookSection() {
  if (!tableExists("processed_webhook_events")) return missing("processed_webhook_events");
  return dateSpan("processed_webhook_events", "processed_at");
}

// Server names (routes.ts logEvent): checkout_started, subscription_started,
// subscription_canceled, payment_failed, billing_portal_opened,
// success_page_view, beta_access_granted. The client may log others (e.g.
// checkout_click, pro_visit, paywall_modal_open), so match by pattern.
const BILLING_EVENT_PATTERN = /checkout|billing|subscri|payment|stripe|invoice|refund|pro_visit|paywall|success_page|upgrade|beta_access/i;

function eventLogSection() {
  if (!tableExists("event_log")) return missing("event_log");
  const names = db
    .prepare("SELECT event_name AS name FROM event_log GROUP BY event_name ORDER BY event_name")
    .all()
    .map((r) => r.name)
    .filter((name) => typeof name === "string" && BILLING_EVENT_PATTERN.test(name));
  return {
    match_pattern: BILLING_EVENT_PATTERN.source,
    total_event_log_rows: db.prepare("SELECT COUNT(*) AS n FROM event_log").get().n,
    events: Object.fromEntries(names.map((name) => [name, dateSpan("event_log", "created_at", "event_name = ?", [name])])),
  };
}

/* ── stripe (GET only) ───────────────────────────────────────────────────── */

const STRIPE_RESOURCES = [
  { key: "charges", path: "/v1/charges", query: {} },
  { key: "payment_intents", path: "/v1/payment_intents", query: {} },
  // The default list leaves canceled subscriptions out.
  { key: "subscriptions", path: "/v1/subscriptions", query: { status: "all" } },
  { key: "checkout_sessions", path: "/v1/checkout/sessions", query: {} },
];

async function stripeGet(secret, path, query) {
  const url = new URL(`https://api.stripe.com${path}`);
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  const res = await fetch(url, {
    method: "GET",
    headers: { Authorization: `Bearer ${secret}`, "Stripe-Version": "2024-06-20" },
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    // Stripe error type/code only; the message can echo request details.
    const err = new Error(`HTTP ${res.status}`);
    err.stripe = { http_status: res.status, type: body?.error?.type ?? null, code: body?.error?.code ?? null };
    throw err;
  }
  return body;
}

const isoFromUnix = (s) => (typeof s === "number" ? new Date(s * 1000).toISOString() : null);

async function stripeResource(secret, resource) {
  let startingAfter = null;
  let pages = 0;
  let truncated = false;
  let total = 0;
  const livemode = { live: 0, test: 0 };
  const status = {};
  let first = null;
  let last = null;
  for (;;) {
    const query = { ...resource.query, limit: "100", ...(startingAfter ? { starting_after: startingAfter } : {}) };
    const page = await stripeGet(secret, resource.path, query);
    pages += 1;
    const data = Array.isArray(page?.data) ? page.data : [];
    for (const obj of data) {
      total += 1;
      livemode[obj.livemode ? "live" : "test"] += 1;
      const s = obj.status ?? "(none)";
      status[s] = (status[s] ?? 0) + 1;
      if (typeof obj.created === "number") {
        if (first == null || obj.created < first) first = obj.created;
        if (last == null || obj.created > last) last = obj.created;
      }
    }
    if (!page?.has_more || data.length === 0) break;
    if (pages >= MAX_PAGES) {
      truncated = true;
      break;
    }
    startingAfter = data[data.length - 1].id;
  }
  return { total, livemode, status, first_created: isoFromUnix(first), last_created: isoFromUnix(last), pages, truncated };
}

async function stripeSection() {
  const secret = process.env.STRIPE_SECRET_KEY?.trim() ?? "";
  const env = {
    STRIPE_SECRET_KEY_set: secret.length > 0,
    STRIPE_SECRET_KEY_prefix: secret ? secret.slice(0, 7) : null,
    STRIPE_PRO_PRICE_ID_set: !!process.env.STRIPE_PRO_PRICE_ID?.trim(),
    STRIPE_WEBHOOK_SECRET_set: !!process.env.STRIPE_WEBHOOK_SECRET?.trim(),
  };
  if (!secret) return { env, skipped: "STRIPE_SECRET_KEY not set" };
  if (NO_STRIPE) return { env, skipped: "--no-stripe" };
  if (typeof fetch !== "function") return { env, skipped: "global fetch unavailable (Node 18+ required)" };

  const resources = {};
  for (const resource of STRIPE_RESOURCES) {
    log(`stripe: listing ${resource.key}`);
    try {
      resources[resource.key] = await stripeResource(secret, resource);
    } catch (e) {
      resources[resource.key] = { error: e.stripe ?? { message: "request failed" } };
    }
  }
  return { env, max_pages_per_resource: MAX_PAGES, resources };
}

/* ── main ────────────────────────────────────────────────────────────────── */

(async () => {
  log(`reading ${dbPath} (readonly, query_only)`);
  const out = {
    generated_at: new Date().toISOString(),
    database: { file: require("path").basename(dbPath), readonly: true, query_only: db.pragma("query_only", { simple: true }) === 1 },
    waitlist: waitlistSection(),
    users: usersSection(),
    processed_webhook_events: webhookSection(),
    event_log: eventLogSection(),
  };
  db.close();
  out.stripe = await stripeSection();
  console.log(JSON.stringify(out, null, 2));
})().catch((e) => {
  console.error(`[billing-census] failed: ${e.message}`);
  process.exit(1);
});
