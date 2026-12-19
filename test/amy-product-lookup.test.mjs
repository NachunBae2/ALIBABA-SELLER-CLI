import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ingest, update } from "../lib/amy/ledger.mjs";

let dir, callTool;
const account = "Sample Store", customer = "demo", name = "amy_product_lookup";
delete process.env.SELLER_ACCOUNT;
test.beforeEach(async t => {
  dir = mkdtempSync(join(tmpdir(), "amy-products-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  Object.assign(process.env, { AMY_ACCOUNT: account, AMY_REPORTS: dir, AMY_CUSTOMER: customer });
  ({ callTool } = await import(`../lib/amy/mcp-read.mjs?fixture=${encodeURIComponent(dir)}`));
});
const lookup = args => callTool(name, args);
const item = (product_id, inquiry_count = 1) => ({ product_id, inquiry_count });
const result = (items, unassigned_count = 0, state = "ok", total = items.length) => ({
  success: true, data: { source: "saved_inquiries", state, total, items, unassigned_count },
});
const missing = { success: false, reason: "no_data" };
const invalid = { success: false, reason: "bad_arguments" };
const big = "900719925474099312345";
function save(day, rows, extra = {}, seller = account, client = customer) {
  return update(dir, client, seller, db => ingest(db, {
    customer: client, account: seller, kind: "inquiries", from: "2025-01-01", to: "2025-01-31",
    observedAt: `2025-02-0${day}T00:00:00Z`, rows, complete: true, ...extra,
  }));
}

test("no DB creation, no fallback across account, customer or source", async () => {
  assert.deepEqual(await lookup(), missing);
  assert.deepEqual(readdirSync(dir), []);
  await save(1, [{ id: "foreign", product: "01" }], {}, "Other Store");
  await save(1, [{ id: "foreign", product: "01" }], {}, account, "other");
  assert.deepEqual(await lookup(), missing);
  await save(1, [{ id: "message", product: "01" }], { kind: "messages" });
  assert.deepEqual(await lookup(), missing);
  assert.deepEqual(await callTool(name, {}, "Other Store"), { success: false, reason: "account_mismatch" });
});

test("distinguishes unavailable, confirmed empty and partial data", async () => {
  await save(1, undefined, { state: "조회 실패" });
  assert.deepEqual(await lookup(), missing);
  await save(2, []);
  assert.deepEqual(await lookup(), result([]));
  await save(3, [{ id: "first", product: "01" }], { complete: false });
  assert.deepEqual(await lookup(), result([item("01")], 0, "partial"));
  await save(4, undefined, { state: "권한 제한" });
  assert.deepEqual(await lookup(), result([item("01")], 0, "partial"));
});

for (const [label, pages, state] of [
  ["missing first page", [{ page: 2 }], "partial"],
  ["missing middle page", [{ page: 1 }, { page: 3 }], "partial"],
  ["unknown completeness", [{ complete: undefined }], "partial"],
  ["provisional page", [{ provisional: true }], "partial"],
  ["separate sources", [{ source: "other" }, { page: 2 }], "partial"],
  ["separate periods", [{ from: "2025-01-02" }, { page: 2 }], "partial"],
  ["complete sequence in reverse order", [{ page: 2 }, { page: 1 }], "ok"],
]) {
  test("product coverage: " + label, async () => {
    for (const [i, meta] of pages.entries())
      await save(i + 1, [{ id: "row" + i, product: "01" }], meta);
    assert.deepEqual(await lookup({}), result([item("01", pages.length)], 0, state));
    assert.deepEqual(await lookup({ product_id: "absent" }), result([], 0, state));
    assert.deepEqual(await lookup({ offset: 1 }), result([], 0, state, 1));
  });
}

test("confirmed empty page needs no complete flag but cannot fill earlier gaps", async () => {
  await save(1, [], { complete: undefined });
  assert.deepEqual(await lookup(), result([]));
  await save(2, [], { page: 3, complete: undefined });
  assert.deepEqual(await lookup(), result([], 0, "partial"));
  await save(3, [], { page: 2, complete: undefined });
  assert.deepEqual(await lookup(), result([]));
});

test("current inquiries only, exact string IDs, paging, redaction and unchanged store", async () => {
  await save(1, [{ id: "foreign", product: "01" }], {}, "Other Store");
  await save(1, [{ id: "foreign", product: "01" }], {}, account, "other");
  await save(5, [{ id: "removed", product: "gone" }, { id: "first", product: "old" }]);
  const rows = [
    { id: "first", product: "01", buyer: "private", body: "private" },
    { id: "second", product: "01" }, { id: "third", product: 1 },
    { id: "big", product: big }, { id: "ten", product: "10" }, { id: "two", product: "2" },
    { id: "none" }, { id: "loss", product: Number(big) }, { id: "blank", product: " " },
  ];
  await save(6, rows);
  await save(7, rows);
  await save(7, [rows[0]], { page: 2 });
  await save(7, [rows[0]], { source: "alternate" });
  const file = join(dir, "amy.sqlite"), before = readFileSync(file);
  const all = [item("01", 2), item("1"), item("10"), item("2"), item(big)];
  assert.deepEqual(await lookup(), result(all, 3));
  assert.deepEqual(await lookup({ offset: 1, limit: 2 }), result(all.slice(1, 3), 3, "ok", 5));
  assert.deepEqual(await lookup({ offset: 5, limit: 100 }), result([], 3, "ok", 5));
  assert.deepEqual(await lookup({ product_id: "01" }), result([all[0]], 3));
  assert.deepEqual(await lookup({ product_id: "gone" }), result([], 3));
  assert.deepEqual(readFileSync(file), before);
  assert.deepEqual(readdirSync(dir), ["amy.sqlite"]);
  const more = Array.from({ length: 21 }, (_, i) => ({ id: "n" + i, product: "Z" + i }));
  await save(8, more, { page: 3 });
  const sorted = [...all, ...more.map(r => r.product).sort().map(key => item(key))];
  assert.deepEqual(await lookup({}), result(sorted.slice(0, 20), 3, "ok", 26));
  assert.deepEqual(await lookup({ offset: 20 }), result(sorted.slice(20), 3, "ok", 26));
});

test("reject invalid arguments without echoing input", async () => {
  for (const args of [null, [], { extra: "private" }, { product_id: "" }, { product_id: "a b" },
    { product_id: 1 }, { product_id: null }, { product_id: "1", offset: 0 }, { product_id: "1", limit: 1 },
    { offset: -1 }, { offset: 0.5 }, { offset: "0" }, { limit: 0 }, { limit: 101 }, { limit: 1.5 },
    { limit: null }, { limit: "2" }]) assert.deepEqual(await lookup(args), invalid);
});

test("paired app resolves the selected account and rejects other accounts", async t => {
  await save(8, [{ id: "sample", product: "01" }]);
  const { createBridge } = await import("../lib/codex-bridge.mjs");
  const bridge = await createBridge({ root: "workspace", agent: { accountsFile: "test/fixtures/seller-accounts.json" } });
  t.after(() => bridge.close());
  const { origin } = bridge;
  const headers = { origin, "content-type": "application/json" };
  const post = (path, body, extra) => fetch(origin + "/codex/" + path, {
    method: "POST", headers: { ...headers, ...extra }, body: JSON.stringify(body),
  });
  const pair = await post("pair", {}, { "x-seller-bridge": bridge.token });
  headers.cookie = pair.headers.get("set-cookie").split(";")[0];
  assert.equal((await post("amy-tool", { account: "Other Store", name })).status, 403);
  for (const [args, expected] of [[undefined, result([item("01")])], [{ product_id: "02" }, result([])],
    [{ limit: 0 }, invalid]]) {
    const response = await post("amy-tool", { account, name, args });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), expected);
  }
});
