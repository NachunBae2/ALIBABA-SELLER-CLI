import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const jsonl = rows => rows.map(row => JSON.stringify(row) + "\n").join("");

export async function save(path, data) {
  const tmp = path + "." + randomUUID() + ".tmp";
  await writeFile(tmp, data, { mode: 0o600, flag: "wx" });
  await rename(tmp, path);
}

async function cached(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (e) {
    if (e.code === "ENOENT" || e instanceof SyntaxError) return null;
    throw e;
  }
}

// A fresh run invalidates old checkpoints even if interrupted before overwriting them.
async function checkpoints(out, account, resume, privateRaw) {
  const manifest = join(out, ".inquiry-run.json");
  let run = resume && await cached(manifest);
  if (run && run.account !== digest(account)) throw new Error("--resume 계정 불일치");
  if (run && !!run.privateRaw !== privateRaw) throw new Error("--resume 원본 보존 옵션 불일치");
  if (run?.version !== 3) {
    run = { version: 3, privateRaw, account: digest(account), id: randomUUID() };
    await save(manifest, JSON.stringify(run));
  }
  const dir = join(out, privateRaw ? "private-conversations" : "conversations");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  return async (conv, history) => {
    const path = join(dir, digest([account, conv.cid, conv.contactAliId]) + ".json");
    const saved = resume && await cached(path);
    if (saved?.run === run.id && Array.isArray(saved.messages) &&
      (!privateRaw || saved.messages.every(m => m.raw && m.raw.messageId === m.message_id))) return saved.messages;
    const messages = (await history(conv)).map(m => ({
      message_id: m.messageId, message_type: m.messageType, send_type: m.sendType ?? null, ...m.markers,
      send_time: m.sendTime, is_auto_reply: m.isAutoReply, body: m.body, preview: m.preview,
      kind: m.kind, product_id: m.productId, card: m.card, ...(privateRaw ? { raw: m.raw } : {})
    }));
    await save(path, JSON.stringify({ run: run.id, messages }));
    return messages;
  };
}

async function collect(jobs, limit, load) {
  const completed = new Map();
  let queue = [...jobs];
  for (let attempt = 0; queue.length && attempt < 3; attempt++) {
    if (attempt) await delay(250 * 2 ** (attempt - 1));
    const failed = [];
    for (let start = 0; start < queue.length;) {
      const batch = queue.slice(start, start + limit);
      start += batch.length;
      const results = await Promise.allSettled(batch.map(([, conv]) => load(conv)));
      let throttle = false;
      results.forEach((result, i) => {
        if (result.status === "fulfilled") completed.set(batch[i][0], result.value);
        else {
          const e = result.reason;
          if (/^(ENOSPC|EROFS|EPERM|EACCES)$/.test(e.code)) throw e;
          failed.push(batch[i]);
          if (/\b(3\d\d|401|403|429)\b|login|limit|throttl|too many|로그인|제한/i.test(
            [e.status, e.httpStatus, e.code, e.message].join(" "))) throttle = true;
        }
      });
      if (throttle) limit = Math.max(1, Math.floor(limit / 2));
    }
    queue = failed;
  }
  return completed;
}

export async function exportInquiries({ account, out, concurrency = 10, resume, excludeSystem = false, privateRaw = false }, source) {
  if (!out || !account || !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 10)
    throw new Error("export: --account, --out, --concurrency 1~10 확인");
  await mkdir(out, { recursive: true, mode: 0o700 });
  const load = await checkpoints(out, account, resume, privateRaw);
  const byAccount = new Map();
  for await (const rows of source.conversationPages) {
    for (const c of rows) {
      if (c.contactAccountId == null || c.contactAliId == null || c.cid == null) continue;
      const key = String(c.contactAccountId);
      if (!byAccount.has(key)) byAccount.set(key, c);
    }
  }
  const jobs = new Map(), mapping = [];
  const privateInquiries = [];
  for await (const items of source.inquiryPages) {
    for (const item of items) {
      const conv = source.senderKeys.map(k => item.sender?.[k]).filter(v => v != null && v !== "")
        .map(v => byAccount.get(String(v))).find(Boolean);
      const key = conv ? String(conv.cid) : null;
      if (conv) jobs.set(key, conv);
      if (privateRaw) privateInquiries.push({ item, id: source.inquiryKey(item), buyer: conv ? String(conv.contactAliId) : null, cid: key });
      mapping.push({ inquiry_id: source.inquiryKey(item), conversation_key: key });
    }
  }
  const completed = await collect(jobs, concurrency, conv => load(conv, source.history));
  if (excludeSystem) {
    for (const [key, messages] of completed)
      completed.set(key, messages.filter(m => m.kind !== "system"));
  }
  const unique = new Map(), links = [];
  for (const row of mapping) {
    const messages = completed.get(row.conversation_key);
    row.complete = !!messages;
    row.message_count = messages?.length ?? 0;
    for (const m of messages ?? []) {
      unique.set(String(m.message_id), m);
      links.push({ inquiry_id: row.inquiry_id, message_id: m.message_id });
    }
  }
  const messages = [...unique.values()];
  const counts = field => Object.fromEntries(Object.entries(Object.groupBy(messages, m => m[field] ?? "unknown"))
    .map(([key, rows]) => [key, rows.length]));
  const summary = {
    inquiries: mapping.length, conversations: jobs.size, unique_messages: unique.size, links: links.length,
    message_type_counts: counts("message_type"), kind_counts: counts("kind"),
    empty_bodies: messages.filter(m => !m.body?.trim()).length,
    incomplete_conversations: [...jobs.keys()].filter(key => !completed.has(key)),
    unmatched_inquiries: mapping.filter(row => row.conversation_key == null).map(row => row.inquiry_id)
  };
  if (privateRaw) {
    await save(join(out, "inquiries-private.jsonl"), jsonl(privateInquiries));
    await save(join(out, "messages-private-raw.jsonl"), jsonl(messages.map(m => m.raw)));
    for (const m of messages) delete m.raw;
  }
  await save(join(out, "messages-unique.jsonl"), jsonl(messages));
  await save(join(out, "inquiry-messages.jsonl"), jsonl(links));
  await save(join(out, "inquiry-map.jsonl"), jsonl(mapping));
  await save(join(out, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
  const incomplete = summary.incomplete_conversations.length || summary.unmatched_inquiries.length;
  return { status: incomplete ? "incomplete" : "ok", ...summary };
}
