import { fileURLToPath } from "node:url";
import { pythonCmd } from "./platform.mjs";
// OneTalk inbox commands.
// API commands (api/op): the CLI calls OneTalk's own HTTP endpoints with the account's saved login
// cookies (engine/onetalk_cli.mjs, no browser, no clicks): reply, send-card, send-file, send-product,
// template send/list, tags, conversations, messages, mark-read. A send goes out right away and the
// conversation is read back over the API to confirm the new message. --dry-run = plan only (nothing
// sent; template send still looks the template up, read-only, to show it exists and its length).
// inspect reads messages/customer-panel products; draft generates Copilot content over HTTP.
// Every send reserves a pending journal row before I/O and appends its outcome afterward (sendlog.mjs).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { appendSend, reserveSend } from "./sendlog.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const SEND_ENV = "ALIBABA_SELLER_ALLOW_SEND";
export const SEND_ENV_VALUE = "owner-approved";
export class Refused extends Error {
  constructor(message) { super(message); this.code = 77; }
}
export class DuplicateSend extends Error { constructor(message) { super(message); this.code = 78; } }

export function sendGate(spec, opt, env = process.env) {
  const sending = opt.send && !opt["dry-run"];
  if (sending && !spec.write) throw new Refused("--send 는 보내는 명령에만 쓴다");
  if (sending && env[SEND_ENV] !== SEND_ENV_VALUE)
    throw new Refused(`실발송 거부: --send 와 환경변수 ${SEND_ENV}=${SEND_ENV_VALUE} 가 둘 다 있어야 한다`);
}

// command -> {action, write: sends or changes something for the buyer, conversation: needs a target,
//             item: log label of a send}
export const ONETALK = {
  reply: { action: "reply", api: "text", write: true, conversation: true, item: "reply", help: "답장 --text '…' | --text-file f.txt" },
  "send-card": { action: "send-card", api: "card", write: true, conversation: true, item: "card", help: "명함 보내기(Exchange name card)" },
  "send-file": { action: "send-file", api: "file", write: true, conversation: true, item: "file", help: "파일 보내기 --path x.pdf (이미지는 사진으로 감)" },
  "send-product": { action: "send-product", api: "product", write: true, conversation: true, item: "product", help: "상품 카드 보내기 --product-id N | --product '검색어'" },
  buyer: { action: "buyer", op: "buyer", write: false, conversation: true, help: "바이어 등급 조회. 예: buyer --inquiry-id 123 (문의 ID; 대화 cid를 넣어도 자동 변환) 또는 --buyer-ali-id 456" },
  conversations: { action: "conversations", op: "conversations", write: false, help: "대화 목록(최근 순) [--count N] [--cursor T]: buyerAliId·level(없으면 null)·levelSource·안읽음 수·마지막 메시지 종류/시각" },
  export: { action: "export", op: "export", write: false, help: "문의별 전체 대화 저장 --out <폴더> [--concurrency 1~10] [--resume] [--exclude-system] [--private-raw: 개인정보 포함 원본 저장]" },
  messages: { action: "messages", op: "messages", write: false, conversation: true, help: "대화 읽기(읽음 처리 안 함) [--count N] [--all: 과거 끝까지, 페이지당 기본 50개] [--with-text: 원문·미리보기, 이메일·전화 가림]" },
  "mark-read": { action: "mark-read", op: "mark-read", write: true, conversation: true, item: "mark-read", help: "문의 읽음 처리 (--inquiry-id N | --trade-id N)" },
  "mark-unread": { action: "mark-unread", op: "mark-unread", write: true, conversation: true, item: "mark-unread", help: "문의 안읽음 표시 (--inquiry-id N | --trade-id N)" },
  "template send": { action: "template-send", api: "template", dryOp: "template-find", write: true, conversation: true, item: "template", help: "빠른 답장 템플릿 보내기 --template '이름'(정확히, 아니면 그 말로 시작·포함하는 1개)" },
  "tag add": { action: "tag-add", op: "tag-add", write: true, conversation: true, item: "tag-add", help: "대화에 태그 달기 --tag '이름' (내가 만든 태그·별표)" },
  "tag remove": { action: "tag-remove", op: "tag-remove", write: true, conversation: true, item: "tag-remove", help: "대화에서 태그 빼기 --tag '이름'" },
  inspect: { action: "inspect", op: "inspect", write: false, conversation: true, help: "API 조회: 본 상품(고객 패널)·조회 메시지 수·최근 대화 끝부분(이메일·전화 가림) [--count N]" },
  draft: { action: "draft", op: "draft", write: false, conversation: true, help: "AI 초안 API 생성만(전송 안 함) [--draft-kind reply|summary]" },
  inquiries: { action: "inquiries", op: "inquiries", write: false, help: "문의 목록 [--page N --size N --all --unanswered --unread]" },
  "template list": { action: "template-list", op: "templates", write: false, help: "빠른 답장 템플릿 목록(id·이름)" },
  "tags list": { action: "tags-list", op: "tags", write: false, help: "계정 태그 목록(이름·종류·색)" },
};

export function readText(opt) {
  if (opt["text-file"]) return readFileSync(opt["text-file"], "utf8");
  return opt.text ?? null;
}

export function validate(spec, opt) {
  if (spec.action === "draft" && opt["draft-kind"] && !["reply", "summary"].includes(opt["draft-kind"])) throw new Error("--draft-kind reply|summary");
  if (spec.action.startsWith("mark-") && !opt["inquiry-id"] && !opt["trade-id"]) throw new Error(`${spec.action}: 문의 지정 필요 --inquiry-id N | --trade-id N`);
  if (spec.conversation && !opt["inquiry-id"] && !opt["trade-id"] && !opt["buyer-ali-id"]) throw new Error("대화 지정: --inquiry-id N | --trade-id N | --buyer-ali-id N");
  const need = { reply: () => readText(opt), "send-file": () => opt.path, "send-product": () => opt["product-id"] || opt.product, "template-send": () => opt.template, "tag-add": () => opt.tag, "tag-remove": () => opt.tag }[spec.action];
  if (need && !need()) throw new Error(`${spec.action}: 필요한 값이 없다 (${spec.help})`);
  if (spec.action === "send-file" && !existsSync(opt.path)) throw new Error(`파일 없음: ${opt.path}`);
}

// Typed text and lookup keys never reach output, even inside an error tail.
export function redact(text, params) {
  const m = params.match || {};
  const secrets = [params.text, ...(m.aliIds || []), ...(m.cids || []), ...(m.names || []), ...(m.times || []).map(String)].filter((v) => v && String(v).length >= 2);
  return secrets.reduce((t, v) => t.replaceAll(String(v), "***"), text);
}

// Append the terminal send outcome. Its pending reservation was persisted before transport I/O.
export function logSend(spec, opt, account, res, { flow = null, now = new Date() } = {}) {
  const knownBeforeWrite = new Set(["conversation_not_found", "inquiry_not_found", "template_not_found", "template_empty", "tag_not_found", "product_not_found", "refused"]);
  const result = res.status === "ok" ? "success" :
    res.sentAttempted === false || knownBeforeWrite.has(res.status) ? "fail" : "ambiguous";
  return appendSend(account, {
    at: now.toISOString(), account: account.name, inquiryId: String(opt["inquiry-id"] ?? ""), tradeId: opt["trade-id"] ? String(opt["trade-id"]) : null,
    buyerAliId: res.buyerAliId ?? (opt["buyer-ali-id"] ? String(opt["buyer-ali-id"]) : null),
    flow, item: spec.item, text: spec.action === "reply" ? readText(opt) : spec.action === "template-send" ? opt.template : null,
    file: opt.path ? path.basename(opt.path) : null, productId: opt["product-id"] ? String(opt["product-id"]) : null, tag: opt.tag ?? null,
    result, status: res.status, readback: res.readback || null,
    cid: res.cid ?? null, idempotencyKey: res.idempotencyKey ?? null,
  });
}

function pendingEntry(spec, opt, account, preview, flow, now = new Date()) {
  return {
    at: now.toISOString(), account: account.name, inquiryId: String(opt["inquiry-id"] ?? ""), tradeId: opt["trade-id"] ? String(opt["trade-id"]) : null,
    buyerAliId: preview.buyerAliId ?? (opt["buyer-ali-id"] ? String(opt["buyer-ali-id"]) : null), flow, item: spec.item,
    text: spec.action === "reply" ? readText(opt) : spec.action === "template-send" ? opt.template : null,
    file: opt.path ? path.basename(opt.path) : null, productId: opt["product-id"] ? String(opt["product-id"]) : null, tag: opt.tag ?? null,
    cid: preview.cid ?? null, idempotencyKey: preview.idempotencyKey,
  };
}

// API request for engine/onetalk_cli.mjs. Reply text and file path travel on stdin only.
export function apiRequest(spec, opt) {
  if (spec.action === "export") {
    if (!opt.out?.trim()) throw new Error("export: --out <폴더> 필요");
    const concurrency = Number(opt.concurrency ?? 10);
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 10) throw new Error("--concurrency 1~10 정수 필요");
    return { out: opt.out, concurrency, resume: !!opt.resume, ...(opt["private-raw"] ? { privateRaw: true } : {}),
      ...(opt["exclude-system"] ? { excludeSystem: true } : {}) };
  }
  const req = spec.write ? { operation: spec.item } : {};
  if (opt["buyer-ali-id"]) req.buyerAliId = String(opt["buyer-ali-id"]);
  if (opt["inquiry-id"]) req.inquiryId = String(opt["inquiry-id"]);
  if (opt["trade-id"]) req.tradeId = String(opt["trade-id"]);
  if (opt["max-pages"]) req.maxPages = Number(opt["max-pages"]);
  if (opt.count) req.count = Number(opt.count);
  if (opt.cursor) req.cursor = Number(opt.cursor);
  if (opt.page) req.page = Number(opt.page);
  if (opt.size) req.size = Number(opt.size);
  if (opt.all) req.all = true;
  if (opt.unanswered) req.unanswered = true;
  if (opt.unread) req.unread = true;
  if (opt["confirm-token"]) req.confirmToken = String(opt["confirm-token"]);
  if (opt["with-text"]) req.withText = true;
  if (spec.action === "draft" && opt["draft-kind"]) req.draftKind = opt["draft-kind"];
  if (opt.tag) req.tag = String(opt.tag);
  if (spec.api) {
    req.kind = spec.api;
    if (spec.api === "text") req.text = readText(opt);
    if (spec.api === "product") {
      if (opt["product-id"]) req.productId = String(opt["product-id"]);
      if (opt.product) req.product = String(opt.product);
    }
    if (spec.api === "file") req.path = path.resolve(opt.path);
    if (spec.api === "template") req.template = String(opt.template);
  }
  return req;
}

export function apiPlan(spec, req) {
  const { text, path: file, ...rest } = req;
  return { status: "dry_run", op: spec.op || "send", ...rest, ...(text != null ? { textLength: text.length } : {}), ...(file ? { file: path.basename(file) } : {}) };
}

// Saved login cookies (engine/cookie_store.py, written by `alibaba-data login`) go straight from
// that process's stdout pipe to the API engine's stdin: never printed, never on disk here.
export function loadCookies(account, configPath, { spawn = spawnSync } = {}) {
  const store = path.join(ROOT, "engine", "cookie_store.py");
  const missing = { status: "error", error: `저장된 로그인 쿠키 없음: alibaba-data login --account ${account.name}` };
  const [exe, ...pre] = pythonCmd();
  const r = spawn(exe, [...pre, store, "load", account.name, "--config", configPath], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 120000 });
  let cookies = null;
  try { cookies = JSON.parse(String(r.stdout || "").trim().split("\n").pop()); } catch (e) { cookies = null; }
  if (r.status === 0 && Array.isArray(cookies) && cookies.length) return { cookies };
  return { fail: Object.defineProperty(missing, "exitCode", { value: 2, enumerable: false }) };
}

export function runApi(op, req, account, configPath, { spawn = spawnSync } = {}) {
  const { cookies, fail } = loadCookies(account, configPath, { spawn });
  if (fail) return fail;
  let r;
  const fullHistory = op === "messages" && req.all;
  try {
    r = spawn(process.execPath, [path.join(ROOT, "engine", "onetalk_cli.mjs"), op],
      { input: JSON.stringify({ cookies, request: req }), encoding: "utf8", stdio: ["pipe", "pipe", "pipe"],
        timeout: op === "export" || fullHistory ? 0 : 300000,
        ...(fullHistory ? { maxBuffer: 64 * 1024 * 1024 } : {}) });
  } catch (error) {
    return { status: "api_failed", sentAttempted: true, detail: redact(String(error?.message || error).slice(-300), { text: req.text, match: { aliIds: [req.buyerAliId] } }) };
  }
  const line = String(r.stdout || "").trim().split("\n").pop();
  try { return Object.defineProperty(JSON.parse(line), "exitCode", { value: r.status, enumerable: false }); } catch (e) {
    return { status: "api_failed", sentAttempted: true, detail: redact(String(r.stderr || r.error || "").slice(-300), { text: req.text, match: { aliIds: [req.buyerAliId] } }) };
  }
}

// --transport accio: conversations, messages, buyer from the Accio Work gateway's IM tools
// (engine/accio_gateway.py inquiry <op>, same JSON as onetalk_cli; what the tools lack stays null).
export const ACCIO_OPS = ["conversations", "messages", "buyer"];

export function accioRefusal(spec, opt) {
  if (!ACCIO_OPS.includes(spec.op)) return spec.write ? "보내기·표시 바꾸기는 게이트웨이로 하지 않는다(쓰기 도구 안 부름)" : "게이트웨이에 맞는 읽기 도구 없음";
  if (opt["inquiry-id"] || opt["trade-id"]) return "게이트웨이에 문의 목록 도구가 없어 --buyer-ali-id 로만 대화를 찾는다";
  if (spec.op === "messages" && opt.all) return "전체 메시지 조회는 --transport api 사용";
  if (opt["with-text"]) return "게이트웨이 메시지에 유형(messageType)이 없어 글 메시지만 골라 가릴 수 없다";
  return null;
}

export function runAccio(op, req, { spawn = spawnSync } = {}) {
  const [exe, ...pre] = pythonCmd();
  const r = spawn(exe, [...pre, path.join(ROOT, "engine", "accio_gateway.py"), "inquiry", op],
    { input: JSON.stringify({ request: req }), encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], timeout: 300000 });
  const line = String(r.stdout || "").trim().split("\n").pop();
  try { return Object.defineProperty(JSON.parse(line), "exitCode", { value: r.status, enumerable: false }); } catch (e) {
    return { status: "accio_failed", detail: String(r.stderr || r.error || "").slice(-300) };
  }
}

function apiMain(spec, opt, { account, configPath, spawn, log, flow }) {
  const req = apiRequest(spec, opt);
  if (spec.write || spec.op === "export") req.account = account.name;
  if (spec.write) req.strictInquiry = true;
  const dry = spec.write && (!opt.send || opt["dry-run"]);
  if (dry) {
    // a dry run with a read-only lookup (template send: does the template exist, how long is it)
    const preview = runApi("preview", req, account, configPath, spawn ? { spawn } : {});
    log(JSON.stringify(preview, null, 1));
    log("dry-run: 미리보기만, 발송하려면 --send와 표시된 --confirm-token이 필요하다");
    return preview.status === "dry_run" ? 0 : [2, 64].includes(preview.exitCode) ? preview.exitCode : 1;
  }
  if (spec.write) {
    const preview = runApi("preview", req, account, configPath, spawn ? { spawn } : {});
    if (!opt["confirm-token"] || opt["confirm-token"] !== preview.confirmToken) throw new Refused("확인 토큰이 없거나 현재 수신처·본문과 다르다");
    if (!preview.idempotencyKey) throw new Refused("미리보기에 idempotencyKey가 없어 실발송을 거부한다");
    if (!reserveSend(account, pendingEntry(spec, opt, account, preview, flow))) throw new DuplicateSend("같은 대상과 내용의 진행 중/성공/불명확 발송 기록이 있다");
    Object.assign(req, { resolvedCid: preview.cid, maskedBuyerAliId: preview.buyerAliId, idempotencyKey: preview.idempotencyKey,
      confirmToken: preview.confirmToken, resolvedProductId: preview.productId, templateBodySha256: preview.templateBodySha256 });
  }
  const res = opt.transport === "accio" ? runAccio(spec.op, req, spawn ? { spawn } : {})
    : runApi(spec.op || "send", req, account, configPath, spawn ? { spawn } : {});
  if (spec.op === "export" && res.exitCode === 2) {
    log(JSON.stringify({ ...res, exitCode: 2 }));
    return 2;
  }
  log(JSON.stringify(res, null, 1));
  if (spec.action === "draft" && opt.out && typeof res.draft === "string") writeFileSync(opt.out, res.draft, "utf8");
  if (spec.write) logSend(spec, opt, account, { ...res, cid: req.resolvedCid, buyerAliId: req.maskedBuyerAliId, idempotencyKey: req.idempotencyKey }, { flow });
  if (spec.op === "buyer" && res.status === "no_buyer_info" && res.exitCode === 0) return 0;
  return res.status === "ok" ? 0 : [2, 64].includes(res.exitCode) ? res.exitCode : 1;  // login missing or expired, bad argument
}

export function onetalkMain(spec, opt, { account, configPath, enginePath, spawn, log = console.log, err = console.error, flow = null, conversation = null, env = process.env }) {
  // This gate intentionally precedes validation, cookie load and inquiry lookup.
  sendGate(spec, opt, env);
  if (opt.transport === "accio") {
    const why = accioRefusal(spec, opt);
    if (why) { err(`--transport accio 안 됨(${spec.action}): ${why}`); return 64; }
  }
  validate(spec, opt);
  return apiMain(spec, opt, { account, configPath, spawn, log, flow });
}
