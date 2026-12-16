import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, statSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setImmediate } from "node:timers/promises";
import { reader, run } from "../engine/onetalk_cli.mjs";
import { ONETALK, MESSAGE } from "../engine/onetalk_api.mjs";
import { onetalkMain, apiRequest, ONETALK as commands } from "../lib/onetalk.mjs";
import { parseArgs } from "../lib/cli.mjs";
import shape from "./fixtures/inquiry-shape.json" with { type: "json" };

const subjects = MESSAGE + "/message/ajax/feedback/subjectList.htm";
const chats = ONETALK + "/message/pageListRecentConversation.htm";
const history = ONETALK + "/message/listRecentMessage.htm";
const inquiries = shape.inquiryToConversation.map((i, n) => ({ id: "q" + n, sender: { accountId: "a" + i } }));
const conversations = shape.conversations.map((_, i) => ({ cid: "c" + i, contactAccountId: "a" + i, contactAliId: String(i) }));
const body = "가".repeat(310) + " buyer@example.org +1 555 010 0000 end";
function mock(fail = () => false, pageLimit = 20, extra = []) {
  let active = 0;
  const state = { calls: [], peak: 0, contacts: [], requests: [] };
  async function form(url, p) {
    state.calls.push(url);
    if (url === subjects) {
      const start = (p.pagination.nextPage - 1) * 20;
      return { code: 200, data: { list: [inquiries.slice(start, start + 20)], pagination: { totalCount: inquiries.length } } };
    }
    if (url === chats) {
      const start = 10000 - p.limitTimeStamp;
      return { code: 200, data: { dataList: conversations.slice(start, start + 50),
        nextTimeStamp: 9950 - start, hasMore: start + 50 < conversations.length } };
    }
    assert.equal(url, history);
    assert.equal(p.forward, false);
    const i = Number(p.contactAliId), start = 10000 - p.pointTimeStamp;
    state.contacts.push(i);
    state.requests.push([p.count, p.pointTimeStamp]);
    state.peak = Math.max(state.peak, ++active);
    await setImmediate();
    active--;
    if (fail(i, start)) return { code: 429 };
    const [base, empty] = shape.conversations[i];
    const count = base + (extra[i]?.length ?? 0);
    const size = Math.min(p.count, pageLimit);
    const messageList = Array.from({ length: Math.min(count - start, size) }, (_, j) => ({
      messageId: i + "-" + (start + j), messageType: start + j < empty ? 57 : 1,
      isAutoReply: j === 0, content: start + j < empty ? "" : body,
      ...extra[i]?.[start + j - base]
    }));
    const hasMore = start + size < count;
    return { code: 200, data: { messageList, hasMore, nextPointTimeStamp: 10000 - start - size } };
  }
  state.r = reader({ form, mtop: form }, { now: () => 10000 });
  return state;
}

test("messages --all follows nextPointTimeStamp alone and stops on hasMore=false", async () => {
  const w = mock(undefined, 50);
  const result = await run("messages", { buyerAliId: "142", all: true }, w.r);
  assert.deepEqual(result.messages.map(m => m.messageId), Array.from({ length: 112 }, (_, i) => "142-" + i));
  assert.deepEqual(w.requests, [[50, 10000], [50, 9950], [50, 9900]]);
  assert.deepEqual(new Set(w.calls), new Set([chats, history]));
});

test("message cursor priority and legacy fallbacks", async () => {
  for (const [fields, expected] of [
    [{ nextPointTimeStamp: 1, nextTimeStamp: 2, pointTimeStamp: 3 }, 1],
    [{ nextTimeStamp: 2, pointTimeStamp: 3 }, 2],
    [{ pointTimeStamp: 3 }, 3],
    [{}, null]
  ]) {
    const r = reader({ form: async () => ({ code: 200, data: { messageList: [], ...fields } }) });
    assert.equal((await r.messages(conversations[0])).cursor, expected);
  }
});

test("messages --all across every inquiry including page 43", async (t) => {
  const { r } = mock(), ids = new Set(), cids = new Set(), empty = new Set();
  let found = 0, links = 0;
  for (const { id } of inquiries) {
    const res = await run("messages", { inquiryId: id, all: true }, r);
    if (res.status !== "ok") continue;
    found++;
    cids.add(res.conversation.buyerAliId);
    for (const m of res.messages) {
      links++;
      ids.add(m.messageId);
      if (m.messageType === 57) empty.add(m.messageId);
    }
  }
  const counts = [found, cids.size, ids.size, links, empty.size];
  t.diagnostic(JSON.stringify(counts));
  assert.deepEqual(counts, [843, 742, 9464, 11760, 443]);
});

test("default single page, masked full text and preview, reverse lookup past page 30", async () => {
  const { r } = mock();
  const req = { buyerAliId: "142" };
  const page = await run("messages", req, r);
  assert.equal(page.count, 20);
  assert.equal(page.messages[4].body, undefined);
  const full = await run("messages", { ...req, withText: true, all: true }, r);
  assert.equal(full.count, 112);
  assert.equal(full.messages[4].body, "가".repeat(310) + " [email] [phone] end");
  assert.equal(full.messages[4].preview, "가".repeat(300));
  assert.equal(full.messages[0].isAutoReply, true);
  assert.equal((await r.inquiryFor(conversations[60])).id, "q841");
});

function folder(t) {
  const out = mkdtempSync(join(tmpdir(), "inquiry-"));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  return out;
}
const read = (out, file) => readFileSync(join(out, file), "utf8");
const lines = (out, name) => read(out, name + ".jsonl").trimEnd().split("\n").map(JSON.parse);
const exportTo = (w, out, options = {}) => run("export", { account: "fixture", out, ...options }, w.r);

test("export once per list, exact IDs and links, only three read endpoints, resume", async (t) => {
  const out = folder(t), w = mock();
  const result = await exportTo(w, out);
  const { inquiries, conversations, unique_messages, links: linkCount, empty_bodies, incomplete_conversations } = result;
  t.diagnostic(JSON.stringify([inquiries, conversations, unique_messages, linkCount, empty_bodies, incomplete_conversations.length]));
  assert.equal(result.status, "ok");
  assert.deepEqual(new Set(w.calls), new Set([subjects, chats, history]));
  assert.equal(w.calls.filter(x => x === subjects).length, 43);
  assert.equal(w.calls.filter(x => x === chats).length, 15);
  assert.equal(w.contacts.length, shape.conversations.reduce((n, [count]) => n + Math.ceil(count / 20), 0));
  assert.equal(w.peak, 10);
  assert.ok(w.requests.every(([count]) => count === 50));
  const summary = JSON.parse(read(out, "summary.json"));
  assert.deepEqual(summary, { inquiries: 843, conversations: 742, unique_messages: 9464, links: 11760,
    message_type_counts: { 1: 9021, 57: 443 }, kind_counts: { text: 9021, card: 443 },
    empty_bodies: 443, incomplete_conversations: [], unmatched_inquiries: [] });
  const messages = lines(out, "messages-unique"), links = lines(out, "inquiry-messages"), map = lines(out, "inquiry-map");
  assert.equal(messages.length, 9464);
  assert.equal(new Set(messages.map(m => m.message_id)).size, 9464);
  assert.equal(messages.filter(m => !m.body).length, 443);
  assert.equal(messages.find(m => m.message_id === "142-0").message_type, 57);
  assert.equal(messages.find(m => m.message_id === "142-0").is_auto_reply, true);
  assert.ok(messages.every(m => m.preview === m.body.slice(0, 300)));
  assert.ok(messages.every(m => !m.body || m.body === "가".repeat(310) + " [email] [phone] end"));
  assert.equal(links.length, 11760);
  assert.equal(map.length, 843);
  const pairs = new Set(links.map(l => l.inquiry_id + "/" + l.message_id));
  shape.inquiryToConversation.forEach((i, n) => {
    const count = shape.conversations[i][0];
    assert.deepEqual(map[n], { inquiry_id: "q" + n, conversation_key: "c" + i, message_count: count, complete: true });
    for (let j = 0; j < count; j++) assert.ok(pairs.has("q" + n + "/" + i + "-" + j));
  });
  const interrupted = folder(t), broken = mock((i, start) => i === 142 && start === 20);
  assert.equal((await exportTo(broken, interrupted, { concurrency: 3 })).status, "incomplete");
  assert.equal(broken.peak, 3);
  assert.deepEqual(JSON.parse(read(interrupted, "summary.json")).incomplete_conversations, ["c142"]);
  assert.ok(broken.contacts.filter(i => i === 142).length >= 4);
  const resumed = mock();
  await exportTo(resumed, interrupted, { resume: true });
  assert.deepEqual([...new Set(resumed.contacts)], [142]);
  for (const run of [broken, resumed]) assert.deepEqual(new Set(run.calls), new Set([subjects, chats, history]));
  for (const file of ["summary.json", "messages-unique.jsonl", "inquiry-messages.jsonl", "inquiry-map.jsonl"])
    assert.ok(read(out, file) === read(interrupted, file), file);
});

test("export options and concurrency validation", () => {
  const { opt } = parseArgs(["export", "--out", "dir", "--concurrency", "4", "--resume"]);
  assert.deepEqual(apiRequest(commands.export, opt),
    { out: "dir", concurrency: 4, resume: true });
  assert.throws(() => apiRequest(commands.export, { out: "dir", concurrency: "11" }), /concurrency/);
});

test("stalled cursor fails without dropping history silently", async () => {
  const { r } = mock();
  r.messages = async () => ({ rows: [{ messageId: "x" }], cursor: 42, more: true });
  await assert.rejects(run("messages", { buyerAliId: "142", all: true }, r), /cursor/);
});

test("login failure halves concurrency, retries only the failed conversation, preserves overlap", async t => {
  const out = folder(t), w = mock(), seen = [];
  w.r.inquiries = async () => ({ items: inquiries.slice(10, 22), total: 12 });
  let active = 0, reducedPeak = 0;
  w.r.messages = async (conv, count, cursor) => {
    const id = conv.cid;
    seen.push(id);
    active++;
    if (seen.length > 10) reducedPeak = Math.max(reducedPeak, active);
    const first = seen.length === 1;
    await setImmediate();
    active--;
    if (first) throw Object.assign(new Error("redirect"), { status: 302 });
    return { rows: [{ messageId: id }], cursor: cursor ? null : 123 };
  };
  const result = await exportTo(w, out, { concurrency: 4 });
  assert.equal(result.status, "ok");
  assert.equal(result.links, 12);
  assert.equal(seen.length, 25);
  assert.equal(seen.filter(id => id === seen[0]).length, 3);
  assert.equal(reducedPeak, 2);
  await assert.rejects(exportTo(w, out, { resume: true, account: "another" }), /계정/);
});

test("export summarizes masked cards, files and notices and retains structured fields", async t => {
  const out = folder(t);
  const w = mock();
  w.r.inquiries = async () => ({ items: inquiries.slice(0, 1), total: 1 });
  const rows = [
    { messageType: 2000, content: JSON.stringify({ productId: "11000000000001", title: "Tea", orderID: 42, empty: " " }),
      ext: { cardInfo: { email: "buyer@example.org", phone: "+1 555 010 0000" } } },
    { messageType: 2000, content: { cardType: 2000, params: { ids: "11000000000002" } } },
    { messageType: 53, content: { cardType: 12, params: { name: "tea.pdf" } } },
    { messageType: "9998", cardInfo: '{"notice":"updated"}' },
    { messageType: 777 },
    { messageType: 2000, content: { ids: "11000000000003" } }
  ];
  w.r.messages = async () => ({ rows: rows.map((m, messageId) => ({ ...m, messageId: String(messageId) })) });
  const result = await exportTo(w, out, { concurrency: 2 });
  const messages = lines(out, "messages-unique");
  assert.equal(messages[0].body, "title=Tea · email=[email] · phone=[phone]");
  assert.equal(messages[0].preview, messages[0].body);
  assert.equal(messages[0].card.content.orderID, 42);
  assert.deepEqual(messages[0].card.ext.cardInfo, { email: "[email]", phone: "[phone]" });
  assert.deepEqual([0, 1, 5].map(i => messages[i].product_id), ["11000000000001", "11000000000002", "11000000000003"]);
  assert.match(messages[2].body, /name=tea.pdf/);
  assert.equal(messages[3].body, "notice=updated");
  assert.deepEqual(messages.map(m => m.kind), ["card", "card", "file", "system", "unknown", "card"]);
  assert.equal(result.kind_counts.unknown, 1);
});

test("export replay includes five system types by default and filters links on resume", async t => {
  const out = folder(t), extra = conversations.map(() => []);
  // 204 notices in twice-linked chats and 935 in singly-linked chats.
  const byLinks = Object.groupBy(extra, (_, i) => shape.inquiryToConversation.filter(x => x === i).length);
  const types = { 9999: 1078, 9998: 28, 9530: 21, 9508: 9, 9517: 3 };
  let n = 0;
  for (const [type, count] of Object.entries(types)) {
    for (let j = 0; j < count; j++, n++) {
      const pool = byLinks[n < 204 ? 2 : 1];
      pool[n % pool.length].push({ messageType: Number(type), content: "" });
    }
  }
  const w = mock(undefined, 50, extra);
  const all = await exportTo(w, out, { concurrency: 2 });
  assert.deepEqual([all.unique_messages, all.links], [10603, 13103]);
  assert.deepEqual(all.message_type_counts, { 1: 9021, 57: 443, ...types });
  assert.equal(all.kind_counts.system, 1139);
  assert.equal(all.empty_bodies, 1582);
  assert.equal(lines(out, "messages-unique").length, 10603);
  assert.equal(lines(out, "inquiry-messages").length, 13103);
  const { opt } = parseArgs(["export", "--out", out, "--resume", "--exclude-system", "--concurrency", "2"]);
  const resumed = mock(undefined, 50, extra);
  const filtered = await exportTo(resumed, out, apiRequest(commands.export, opt));
  assert.deepEqual([filtered.unique_messages, filtered.links], [9464, 11760]);
  assert.deepEqual(resumed.contacts, []);
  assert.deepEqual(filtered.kind_counts, { text: 9021, card: 443 });
  assert.equal(filtered.empty_bodies, 443);
  assert.equal(lines(out, "inquiry-map").reduce((n, row) => n + row.message_count, 0), 11760);
  assert.ok(lines(out, "messages-unique").every(m => m.kind !== "system"));
  assert.equal(lines(out, "inquiry-messages").length, 11760);
});

test("export missing login returns 2 and one line with account-specific recovery", () => {
  const logs = [];
  const code = onetalkMain(commands.export, { out: "dir" }, {
    account: { name: "fixture" }, configPath: "unused", log: line => logs.push(line),
    spawn: () => ({ status: 0, stdout: "[]" })
  });
  assert.equal(code, 2);
  assert.equal(logs.join("\n").split("\n").length, 1);
  assert.equal(JSON.parse(logs[0]).exitCode, 2);
  assert.match(JSON.parse(logs[0]).error, /alibaba-data login --account fixture/);
});

test("private raw is explicit, separate, owner-only and preserved across resume", async t => {
  const out = folder(t), w = mock();
  w.r.inquiries = async () => ({ items: inquiries.slice(0, 1), total: 1 });
  const rows = [
    { messageId: "90071992547409931", messageType: 1, content: body, isAutoReply: false,
      ext: { syntheticAgent: "robot", nested: [null, 0, false] }, custom: "fixture-only" },
    { messageId: "2", messageType: 2000, content: { productId: "123", notes: ["fixture-only"] } }
  ];
  w.r.messages = async () => ({ rows });
  const raw = "messages-private-raw";
  await exportTo(w, out);
  assert.ok(!existsSync(join(out, raw + ".jsonl")));
  assert.ok(!existsSync(join(out, "private-conversations")));
  assert.throws(() => parseArgs(["export", "--private-raw=false"]), /private-raw/);
  const { opt } = parseArgs(["export", "--out", out, "--private-raw"]);
  const req = apiRequest(commands.export, opt);
  assert.equal(req.privateRaw, true);
  await assert.rejects(exportTo(w, out, { ...req, resume: true }), /옵션 불일치/);
  const result = await exportTo(w, out, req);
  assert.deepEqual(lines(out, raw), rows);
  // Windows stat does not expose POSIX owner/group/other permissions.
  if (process.platform !== "win32") {
    assert.equal(statSync(join(out, raw + ".jsonl")).mode & 0o777, 0o600);
    assert.equal(statSync(join(out, "private-conversations")).mode & 0o777, 0o700);
  }
  assert.doesNotMatch(JSON.stringify(result) + read(out, "messages-unique.jsonl"), /buyer@example.org|syntheticAgent/);
  assert.deepEqual(lines(out, "messages-unique").map(m => m.message_id), rows.map(m => m.messageId));
  w.r.messages = async () => { throw new Error("unexpected fetch"); };
  await exportTo(w, out, { ...req, resume: true });
  assert.deepEqual(lines(out, raw), rows);
  await assert.rejects(exportTo(w, out, { resume: true }), /옵션 불일치/);
});

test("masked export keeps separate OneTalk response markers and only login presence across resume", async t => {
  const out = folder(t), w = mock();
  w.r.inquiries = async () => ({ items: inquiries.slice(0, 1), total: 1 });
  const rows = [
    { messageId: "1", messageType: 1, messageSendType: "send", autoReply: false, content: body,
      extension: { basicMessageInfo: { autoReply: true, entranceSource: "AIVisitorReception",
        operateLoginId: "operator-private", extParams: {
          autoReception: true, autoReceptionType: "AI", autoReceptionSubType: "first", autoQuote: false,
          autoRcptBuyerDisplayText: "help@example.org?", autoRcptBuyerDisplayIcon: "https://example.org/icon?token=private",
          operationType: "reply", other: "secret-field"
        } } } },
    { messageId: "2", messageType: 9999, messageSendType: "system" },
    { messageId: "3", messageType: 1, extension: { basicMessageInfo: { autoReply: false,
      extParams: { autoQuote: 0, autoReception: false, operationType: { name: "secret-field" } } } } }
  ];
  w.r.messages = async () => ({ rows });
  await exportTo(w, out);
  const messages = lines(out, "messages-unique");
  const expected = {
    send_type: "send", is_auto_reply: false, auto_reply: false, basic_auto_reply: true,
    entrance_source: "AIVisitorReception", auto_reception: true, auto_reception_type: "AI",
    auto_reception_sub_type: "first", auto_quote: false, has_operate_login_id: true,
    auto_rcpt_buyer_display_text: "[email]?", auto_rcpt_buyer_display_icon: "https://example.org/icon",
    operation_type: "reply"
  };
  for (const [key, value] of Object.entries(expected)) {
    assert.equal(messages[0][key], value, key);
    assert.equal(messages[1][key], key === "send_type" ? "system" : key === "has_operate_login_id" ? false : null, key);
  }
  assert.equal(messages[2].auto_quote, 0);
  assert.equal(messages[2].auto_reception, false);
  assert.equal(messages[2].basic_auto_reply, false);
  assert.equal(messages[2].operation_type, null);
  assert.doesNotMatch(JSON.stringify(messages), /operator-private|secret-field|token=|@example/);
  w.r.messages = async () => { throw new Error("unexpected fetch"); };
  await exportTo(w, out, { resume: true });
  assert.deepEqual(lines(out, "messages-unique"), messages);
});
