import assert from "node:assert/strict";
import test from "node:test";
import { buildWeeklyBrief } from "../lib/amy/weekly-brief.mjs";

const request = { account: "sample", start: "2026-11-30", end: "2026-12-06" };
const row = {
  account: request.account, period_start: request.start, period_end: request.end, period_days: 7,
  new_inquiries: 3, tm_chats: 4, orders: 2, visitor_daily_sum_upper_bound: 19,
  ad_spend: 1.25, ad_spend_currency: "USD", ad_spend_by_currency: { USD: 1.25 },
};
const brief = (changes = {}) => buildWeeklyBrief({ weekly: [{ ...row, ...changes }] }, request);

test("weekly brief exposes only five metrics for the requested week", () => {
  assert.deepEqual(brief(), {
    account: "sample", period: { start: request.start, end: request.end, days: 7 },
    status: "complete",
    metrics: {
      new_inquiries: { value: 3, reason: null },
      tm_chats: { value: 4, reason: null },
      orders: { value: 2, reason: null },
      visitors: { value: 19, reason: null, basis: "일별 합(상한)" },
      ad_spend: { value: 1.25, reason: null, currency: "USD" },
    },
  });
});

test("zero orders and zero spend are observed, including non-USD spend", () => {
  const result = brief({ orders: 0, ad_spend: 0, ad_spend_currency: "CNY", ad_spend_by_currency: { CNY: 0 } });
  assert.equal(result.status, "complete");
  assert.equal(result.metrics.orders.value, 0);
  assert.deepEqual(result.metrics.ad_spend, { value: 0, currency: "CNY", reason: null });
});

test("partial measurements keep separate reasons including the visitor reason", () => {
  const result = brief({ new_inquiries: null, new_inquiries_reason: "capture_incomplete",
    visitor_daily_sum_upper_bound: null, visitor_daily_sum_reason: "daily_visitor_missing_or_duplicate",
    ad_spend: null, ad_spend_currency: null, ad_spend_by_currency: {}, ad_spend_reason: "source_missing" });
  assert.equal(result.status, "partial");
  assert.deepEqual(result.metrics.new_inquiries, { value: null, reason: "capture_incomplete" });
  assert.equal(result.metrics.visitors.reason, "daily_visitor_missing_or_duplicate");
  assert.deepEqual(result.metrics.ad_spend, { value: null, reason: "source_missing", currency: null });
  assert.equal(result.metrics.tm_chats.value, 4);
});

test("account mismatch is explicit", () => {
  assert.throws(() => brief({ account: "another" }), { code: "account_mismatch" });
});

test("timestamps must identify the same seven real calendar days", () => {
  for (const patch of [{ period_start: request.end }, { period_end: request.start }, { period_days: 6 }])
    assert.throws(() => brief(patch), { code: "period_mismatch" });
  for (const start of ["2026-12-01", "2026-11-31", "not-a-date"])
    assert.throws(() => buildWeeklyBrief({ weekly: [{ ...row, period_start: start }] }, { ...request, start }),
      { code: "period_mismatch" });
});

test("requires exactly one weekly object and valid typed measurements", () => {
  for (const weekly of [[], [row, row], [null], null, [{ ...row, orders: "0" }], [{ ...row, orders: NaN }]])
    assert.throws(() => buildWeeklyBrief({ weekly }, request), { code: "invalid_weekly" });
});

test("never combines currencies or accepts unverified spend", () => {
  for (const patch of [{ ad_spend_by_currency: { USD: 1, CNY: 2 } },
    { ad_spend_currency: "CNY" }, { ad_spend_currency: null }])
    assert.throws(() => brief(patch), { code: "currency_mismatch" });
});

test("untrusted extra fields and free text never reach the brief or exception", () => {
  const extra = { body: "private-body", token: "private-token", visitor_metric_basis: "private-body" };
  assert.deepEqual(buildWeeklyBrief({ ...extra, weekly: [{ ...row, ...extra }] }, request), brief());
  const result = brief({ orders: null, orders_reason: "private-token" });
  assert.equal(result.metrics.orders.reason, "unavailable");
  assert.throws(() => brief({ account: "private-token" }), error => !String(error).includes("private-token"));
});

test("mixed currency with no spend preserves the other four metrics without exposing amounts", () => {
  const result = brief({ ad_spend: null, ad_spend_currency: null, ad_spend_reason: "mixed_currency",
    ad_spend_by_currency: { USD: 1, KRW: 2000 } });
  assert.deepEqual(result, {
    ...brief(), status: "partial",
    metrics: { ...brief().metrics, ad_spend: { value: null, currency: null, reason: "mixed_currency" } },
  });
});

test("negative spend is invalid even when the breakdown agrees", () => {
  assert.throws(() => brief({ ad_spend: -5, ad_spend_by_currency: { USD: -5 } }), { code: "invalid_weekly" });
});

test("reported spend must match the single currency amount", () => {
  assert.throws(() => brief({ ad_spend: 5, ad_spend_by_currency: { USD: 9 } }), { code: "invalid_weekly" });
});

test("weekly account keys are nonempty and matched verbatim without disclosing mismatches", () => {
  const run = (account, actual) => buildWeeklyBrief({ weekly: [{ ...row, account: actual }] }, { ...request, account });
  for (const key of ["ShopA", "매장 A.1", " ShopA "]) assert.equal(run(key, key).account, key);
  for (const key of ["", null, 12]) assert.throws(() => run(key, key), { code: "account_mismatch" });
  assert.throws(() => run(" ShopA ", "ShopA"), { code: "account_mismatch", message: "account_mismatch" });
  assert.throws(() => run("ShopA", "shopa"), error =>
    error.code === "account_mismatch" && !/shopa/i.test(String(error)));
});

for (const [label, account] of [["three spaces", "   "], ["tab and newline", "\t\n"], ["full-width space", "\u3000"]]) {
  test("weekly brief rejects matching accounts containing only " + label, () => {
    assert.throws(() => buildWeeklyBrief({ weekly: [{ ...row, account }] }, { ...request, account }),
      { code: "account_mismatch", message: "account_mismatch" });
  });
}

for (const [reason, breakdown] of [
  ["unknown_currency", { "": 100, USD: 1 }],
  ["currency_unparsed", { CNY: 2, USD: 1 }],
]) {
  test("unmeasured multi-currency spend preserves " + reason, () => {
    const result = brief({ ad_spend: null, ad_spend_currency: null,
      ad_spend_reason: reason, ad_spend_by_currency: breakdown });
    assert.equal(result.status, "partial");
    assert.deepEqual(result.metrics.ad_spend, { value: null, currency: null, reason });
  });
}

test("only absent or unrecognized multi-currency reasons use the safe fallback", () => {
  for (const reason of [undefined, "", "private-text"]) {
    const result = brief({ ad_spend: null, ad_spend_currency: null,
      ad_spend_reason: reason, ad_spend_by_currency: { CNY: 2, USD: 1 } });
    assert.deepEqual(result.metrics.ad_spend, { value: null, currency: null, reason: "mixed_currency" });
  }
});
