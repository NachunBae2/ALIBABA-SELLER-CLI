import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setImmediate } from "node:timers/promises";
import { reader, run } from "../engine/onetalk_cli.mjs";
import { ONETALK, MESSAGE } from "../engine/onetalk_api.mjs";
import { apiRequest, ONETALK as commands } from "../lib/onetalk.mjs";
import { parseArgs } from "../lib/cli.mjs";
import shape from "./fixtures/inquiry-shape.json" with { type: "json" };

const subjects = MESSAGE + "/message/ajax/feedback/subjectList.htm";
const chats = ONETALK + "/message/pageListRecentConversation.htm";
const history = ONETALK + "/message/listRecentMessage.htm";
const inquiries = shape.inquiryToConversation.map((i, n) => ({ id: "q" + n, sender: { accountId: "a" + i } }));
const conversations = shape.conversations.map((_, i) => ({ cid: "c" + i, contactAccountId: "a" + i, contactAliId: String(i) }));
const body = "가".repeat(310) + " buyer@example.org +1 555 010 0000 end";
function mock(fail = () => false, pageLimit = 20) {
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
    const [count, empty] = shape.conversations[i];
    const size = Math.min(p.count, pageLimit);
    const messageList = Array.from({ length: Math.min(count - start, size) }, (_, j) => ({
      messageId: i + "-" + (start + j), messageType: start + j < empty ? 57 : 1,
      isAutoReply: j === 0, content: start + j < empty ? "" : body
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
