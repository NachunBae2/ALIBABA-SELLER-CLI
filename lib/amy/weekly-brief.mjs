// Project the raw weekly command's single row into an offline, display-safe brief.
const reasons = new Set([
  "account_missing", "account_mismatch", "manifest_page_missing", "manifest_period_invalid",
  "capture_incomplete", "source_missing", "manifest_period_mismatch", "response_missing",
  "inquiry_total_missing", "inquiry_identity_or_date_missing", "inquiry_capture_incomplete",
  "order_identity_missing", "order_date_missing", "daily_visitor_missing_or_duplicate",
  "account_daily_period_incomplete", "account_raw_pagination_incomplete",
  "account_zero_conflicts_with_detail_spend", "currency_unverified", "currency_unparsed",
  "no_spend_rows", "unknown_currency", "mixed_currency", "non_usd_currency",
]);

function fail(code) {
  throw Object.assign(new Error(code), { code });
}

function calendarDay(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail("period_mismatch");
  const time = Date.parse(value);
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== value) fail("period_mismatch");
  return time / 86400000;
}

function measurement(value, reason, money = false) {
  if (value === null) return { value, reason: reasons.has(reason) ? reason : "unavailable" };
  if (!Number.isFinite(value) || (!money && (!Number.isSafeInteger(value) || value < 0))) fail("invalid_weekly");
  return { value, reason: null };
}

function adSpend(row) {
  const currency = row.ad_spend_currency ?? null;
  const breakdown = row.ad_spend_by_currency ?? {};
  if (typeof breakdown !== "object" || Array.isArray(breakdown)) fail("invalid_weekly");
  const codes = Object.keys(breakdown);
  if (row.ad_spend === null && codes.length > 1) {
    const reason = reasons.has(row.ad_spend_reason) ? row.ad_spend_reason : "mixed_currency";
    return { value: null, currency: null, reason };
  }
  if (codes.length > 1 || (currency !== null && (typeof currency !== "string" ||
      !/^[A-Z]{3}$/.test(currency) || (codes.length && codes[0] !== currency))) ||
      (row.ad_spend !== null && currency === null)) fail("currency_mismatch");
  const spend = measurement(row.ad_spend, row.ad_spend_reason, true);
  if (spend.value !== null && (spend.value < 0 ||
      (codes.length === 1 && breakdown[currency] !== spend.value))) fail("invalid_weekly");
  return { ...spend, currency };
}

export function buildWeeklyBrief(response, request) {
  const rows = response?.weekly;
  if (!Array.isArray(rows) || rows.length !== 1 || !rows[0] ||
      typeof rows[0] !== "object" || Array.isArray(rows[0])) fail("invalid_weekly");
  const [row] = rows;
  const { account, start, end } = request ?? {};
  if (typeof account !== "string" || !account.trim() || row.account !== account) fail("account_mismatch");
  if (row.period_days !== 7 || row.period_start !== start || row.period_end !== end ||
      calendarDay(end) - calendarDay(start) !== 6) fail("period_mismatch");

  const metrics = {
    new_inquiries: measurement(row.new_inquiries, row.new_inquiries_reason),
    tm_chats: measurement(row.tm_chats, row.tm_chats_reason),
    orders: measurement(row.orders, row.orders_reason),
    visitors: {
      ...measurement(row.visitor_daily_sum_upper_bound, row.visitor_daily_sum_reason),
      basis: "일별 합(상한)",
    },
    ad_spend: adSpend(row),
  };
  const partial = Object.values(metrics).some(metric => metric.value === null);
  return { account, period: { start, end, days: 7 }, status: partial ? "partial" : "complete", metrics };
}
