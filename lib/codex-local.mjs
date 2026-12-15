import { spawn } from "node:child_process";
import { randomInt } from "node:crypto";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { homedir } from "node:os";
import { main } from "./cli.mjs";
import { askLocal, failures } from "./codex-ask.mjs";
import { createBridge } from "./codex-bridge.mjs";

const messages = {
  connected: "이 기기의 Codex에서 ChatGPT 로그인을 확인했습니다. 판매자 화면은 미연결입니다.",
  existing: "다른 인증 방식이 설정되어 있습니다. 기존 인증은 변경하지 않았습니다.",
  cancelled: "로그인 요청을 취소했습니다.",
  timeout: "로그인 확인 시간이 지났습니다.",
  failed: "Codex 로그인을 확인하지 못했습니다.",
};

// Unambiguous four characters: no 0/O, 1/I/L, 2/Z, 5/S, 6/G or 8/B to mistype.
const APPROVAL_ALPHABET = "ACDEFHJKMNPRTUVWXY3479";
// Input only counts once it arrives after this window: a keystroke or a paste that was already on
// its way before the code appears belongs to whatever the terminal did before this question.
const APPROVAL_WINDOW_MS = 150;
const APPROVAL_MAX_LINE = 16;
// Every code handed out in this process. A code is valid for exactly one request, so an earlier
// code can never approve a later question even when it is forced in.
const issuedApprovalCodes = new Set();

function isApprovalCode(value) {
  if (typeof value !== "string" || value.length !== 4) return false;
  for (const char of value) if (!APPROVAL_ALPHABET.includes(char)) return false;
  return true;
}

function freshApprovalCode() {
  for (let attempt = 0; attempt < 64; attempt++) {
    let code = "";
    for (let i = 0; i < 4; i += 1) code += APPROVAL_ALPHABET[randomInt(APPROVAL_ALPHABET.length)];
    if (!issuedApprovalCodes.has(code)) return code;
  }
  return null; // Never spin or recycle a code on repeated collisions.
}

// Terminal-only: one preview with control characters stripped and a fresh one-time code per
// request. The stream is parsed byte by byte here (no readline decoder, which keeps a keypress
// listener for the life of the process and flushes a partial line as 'line' on end). Only a line
// submitted with Enter that equals this request's code approves. A code typed without Enter, any
// byte that arrived before the prompt was displayed or inside the 150 ms arming window, an earlier
// code, y/yes, a line over 16 characters, an escape sequence, Ctrl-C, Ctrl-D, EOF, a stream error
// or an abort all reject this request only: the terminal is in raw mode, so Ctrl-C never stops the
// bridge. Settling happens once, drops every listener, restores raw mode and drains the stream, so
// a late or buffered keystroke cannot approve a later question.
export async function terminalApprove(question, signal, { input = process.stdin, output = process.stderr, code } = {}) {
  const preview = String(question).replace(/[\p{Cc}\p{Cf}]/gu, "").trim();
  const forced = code !== undefined && code !== null;
  // A code outside the alphabet could not have come from us and a code already issued belongs to
  // an earlier request; neither may approve anything.
  if (forced && (!isApprovalCode(code) || issuedApprovalCodes.has(code))) {
    output.write("Codex 질문 미리보기: " + preview + "\n");
    output.write("취소됨\n");
    return false;
  }
  const expected = forced ? code : freshApprovalCode();
  if (!expected || input.destroyed || input.readableEnded) {
    output.write("취소됨\n");
    return false;
  }
  issuedApprovalCodes.add(expected);
  const terminal = Boolean(input.isTTY);
  // Discard whatever an earlier prompt or a fast typist left buffered; nothing is replayed.
  const drain = () => {
    let buffered = false;
    for (;;) {
      let chunk;
      try { chunk = input.read?.(); } catch { return true; }
      if (chunk === null || chunk === undefined) return buffered;
      if (chunk.length) buffered = true;
    }
  };
  input.pause?.();
  const residualBefore = drain();
  if (signal?.aborted) {
    output.write("Codex 질문 미리보기: " + preview + "\n");
    output.write("취소됨\n");
    return false;
  }
  return await new Promise(resolve => {
    const undo = [];
    const listen = (target, event, handler) => {
      target.on(event, handler);
      undo.push(() => target.off(event, handler));
    };
    const previousRaw = input.isRaw === true;
    let settled = false;
    let armed = false;
    let line = "";
    let invalid = false;
    let armTimer = null;

    function settle(approved, message) {
      if (settled) return;
      settled = true;
      if (armTimer) {
        clearTimeout(armTimer);
        armTimer = null;
      }
      for (const off of undo.splice(0)) off();
      if (terminal && typeof input.setRawMode === "function") {
        try { input.setRawMode(previousRaw); } catch { /* the terminal is already gone */ }
      }
      input.pause?.();
      drain();
      if (approved === true) output.write("\n");
      else output.write((message || "취소됨") + "\n");
      resolve(approved === true);
    }

    function submit() {
      settle(!invalid && line.trim().toUpperCase() === expected);
    }

    function consume(chunk) {
      const text = Buffer.isBuffer(chunk) ? chunk.toString("latin1") : String(chunk);
      for (const char of text) {
        if (settled) return; // a pasted "CODE\nmore" is judged on its first line only
        const at = char.charCodeAt(0);
        if (char === "\u0003" || char === "\u0004") return settle(false); // Ctrl-C, Ctrl-D
        if (char === "\r" || char === "\n") {
          submit();
          continue;
        }
        if (char === "\u007f" || char === "\b") {
          if (line) {
            line = line.slice(0, -1);
            if (terminal) output.write("\b \b");
          }
          continue;
        }
        if (at >= 0x20 && at <= 0x7e) {
          if (line.length >= APPROVAL_MAX_LINE) return settle(false);
          line += char;
          if (terminal) output.write(char);
          continue;
        }
        invalid = true; // escape sequences, control bytes and non-ASCII can never match
      }
    }

    listen(input, "data", chunk => {
      if (settled) return;
      if (!armed) return settle(false, "취소됨 (표시 전에 들어온 입력)");
      consume(chunk);
    });
    listen(input, "end", () => { if (!settled) settle(false); });
    listen(input, "close", () => { if (!settled) settle(false); });
    listen(input, "error", () => { if (!settled) settle(false); });

    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
      undo.push(() => signal.removeEventListener("abort", onAbort));
    }
    function onAbort() { settle(false); }
    if (signal?.aborted) return onAbort();
    if (terminal) {
      try { input.setRawMode(true); } catch { return settle(false); }
    }
    output.write("Codex 질문 미리보기: " + preview + "\n");
    if (residualBefore) return settle(false, "취소됨 (표시 전에 들어온 입력)");
    // Drain terminal-driver typeahead before showing the code, not after it is visible.
    armTimer = setTimeout(() => {
      armTimer = null;
      if (settled) return;
      output.write("승인하려면 확인 코드 " + expected +
        " 를 입력하고 Enter (그 외 입력·Ctrl-C·Ctrl-D·표시 전 입력은 거부): ");
      armed = true;
    }, APPROVAL_WINDOW_MS);
    input.resume?.();
  });
}

export function terminalNotify(event) {
  const line = {
    answered: "답변 도착: 판매자 화면에서 확인하세요.",
    failed: event?.failure === "globalInstructions" || event?.failure === "globalOverride"
      ? failures[event.failure] : "Codex 응답을 확인하지 못했습니다.",
    cancelled: "요청을 취소했습니다.",
    expired: "시간이 초과되어 요청을 종료했습니다.",
    disconnected: "화면 연결이 끊겨 요청을 취소했습니다.",
  }[event?.type];
  if (line) process.stderr.write(line + "\n");
}

async function sellerConnected() {
  const account = process.env.SELLER_ACCOUNT;
  if (!account) return false;
  try {
    let status;
    await main(["auth", "status", "--account", account], {
      log: value => { status = JSON.parse(value); }, err: () => {},
    });
    return status?.expired === false && status.access_token !== "없음";
  } catch { return false; }
}

export function createSellerBridge({ port = 47631, deviceFile = join(homedir(), ".alibaba-seller", "paired-device.sha256"),
  approve = terminalApprove } = {}) {
  return createBridge({
    root: fileURLToPath(new URL("../workspace", import.meta.url)),
    agent: { port, deviceFile, connected: sellerConnected },
    approve,
  });
}

async function serveLocal(signal) {
  const bridge = await createSellerBridge();
  process.stderr.write("로컬 판매자 화면(이 기기 전용): " + bridge.url + "\n");
  process.stderr.write("이 링크는 다른 사람과 공유하지 마세요. 최초 기기 연결만 터미널에서 확인하세요. 기본 권한은 전체 접근입니다.\n");
  try {
    await new Promise(resolve => {
      if (signal.aborted) return resolve();
      signal.addEventListener("abort", resolve, { once: true });
    });
  } finally {
    await bridge.close();
  }
  return 0;
}

function openBrowser(url, onFailure) {
  const command = { darwin: "/usr/bin/open", linux: "xdg-open" }[process.platform];
  if (!command) return onFailure();
  const child = spawn(command, [url], { shell: false, stdio: "ignore", timeout: 15000 });
  child.once("error", onFailure);
  child.once("exit", code => { if (code !== 0) onFailure(); });
}

function browserUrl(value) {
  if (typeof value !== "string" || /[\s\\\x00-\x1f]/.test(value)) return null;
  const url = new URL(value);
  if (!["https://auth.openai.com", "https://chatgpt.com"].includes(url.origin) ||
      url.protocol !== "https:" || url.username || url.password || url.hash) return null;
  return url.href;
}

// One managed login and at most one outstanding request. Never forward raw RPC data or errors.
export function managedLogin(child, mode, { signal, open, display, timeout = 180000 }) {
  return new Promise(resolve => {
    let waiting = 1;
    let loginId = null;
    let finished = false;
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    const timer = setTimeout(() => finish("timeout"), timeout);
    const abort = () => finish("cancelled");
    const fail = () => finish("failed");
    function send(packet) {
      child.stdin.write(JSON.stringify(packet) + "\n");
    }
    function finish(outcome) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      if (loginId && child.stdin.writable) {
        send({ id: 5, method: "account/login/cancel", params: { loginId } });
      }
      lines.close();
      child.stdin.end();
      const stop = setTimeout(() => child.kill("SIGKILL"), 1500);
      stop.unref();
      child.once("close", () => clearTimeout(stop));
      resolve(outcome);
    }
    function readAccount(id) {
      waiting = id;
      send({ id, method: "account/read", params: { refreshToken: false } });
    }
    function handle(packet) {
      if (finished) return;
      if (packet.method === "account/login/completed") {
        if (!loginId || waiting !== null || packet.params?.loginId !== loginId) return;
        loginId = null;
        if (packet.params.success !== true) return fail();
        return readAccount(4);
      }
      if (waiting === null || packet.id !== waiting || packet.method) return;
      const result = packet.result;
      if (packet.error || !result) return fail();
      if (waiting === 1) {
        send({ method: "initialized" });
        return readAccount(2);
      }
      if (waiting === 2 || waiting === 4) {
        if (result.account?.type === "chatgpt") return finish("connected");
        if (waiting === 4 || result.account === undefined) return fail();
        if (result.account !== null) return finish("existing");
        waiting = 3;
        return send({ id: 3, method: "account/login/start", params: { type: mode } });
      }
      if (typeof result.loginId !== "string" || !result.loginId) return fail();
      loginId = result.loginId;
      waiting = null;
      if (result.type !== mode) return fail();
      if (mode === "chatgpt") {
        const url = browserUrl(result.authUrl);
        if (!url) return fail();
        open(url, fail);
      } else {
        if (result.verificationUrl !== "https://auth.openai.com/codex/device" ||
            typeof result.userCode !== "string" || !/^[A-Z0-9-]{4,32}$/.test(result.userCode)) return fail();
        display(result.verificationUrl, result.userCode);
      }
    }
    lines.on("line", line => {
      try { handle(JSON.parse(line)); } catch { fail(); }
    });
    for (const source of [child, child.stdin, lines]) source.on("error", fail);
    child.once("close", fail);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) return abort();
    send({ id: 1, method: "initialize", params: {
      clientInfo: { name: "seller_local", title: "Seller Local", version: "0.1.0" },
    } });
  });
}

export async function codexLocal(args) {
  if (!process.stdin.isTTY || !process.stdout.isTTY || !process.stderr.isTTY ||
      process.env.SSH_CONNECTION || process.env.SSH_TTY || process.env.SSH_CLIENT || process.env.CI) return 77;
  if (args.length !== 1 || !["browser", "device", "ask", "serve"].includes(args[0])) {
    process.stderr.write("alibaba-seller codex-local browser | device | ask | serve\n");
    return 64;
  }
  if (args[0] === "browser" && !["linux", "darwin"].includes(process.platform)) {
    process.stderr.write("이 환경에서는 기기 코드 방식(device)만 지원합니다.\n");
    return 64;
  }
  if (args[0] !== "serve" && (process.env.OPENAI_API_KEY || process.env.CODEX_API_KEY)) {
    process.stderr.write(messages.existing + "\n");
    return 77;
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  process.once("SIGINT", abort);
  process.once("SIGTERM", abort);
  try {
    if (args[0] === "ask") return await askLocal(controller.signal);
    if (args[0] === "serve") return await serveLocal(controller.signal);
    const child = spawn("codex", ["app-server", "--listen", "stdio://"], {
      shell: false, stdio: ["pipe", "pipe", "ignore"],
    });
    const outcome = await managedLogin(child, args[0] === "browser" ? "chatgpt" : "chatgptDeviceCode", {
      signal: controller.signal, open: openBrowser,
      display: (url, code) => process.stderr.write(url + " · 일회용 기기 코드(공유 금지): " + code + "\n"),
    });
    process.stderr.write(messages[outcome] + "\n");
    return outcome === "connected" ? 0 : 1;
  } catch {
    if (args[0] === "serve") {
      process.stderr.write("로컬 브리지를 시작하지 못했습니다. 포트 47631과 페어링 파일 권한을 확인하세요.\n");
      return 1;
    }
    process.stderr.write((args[0] === "ask" ? "Codex 응답을 확인하지 못했습니다." : messages.failed) + "\n");
    return 1;
  } finally {
    process.off("SIGINT", abort);
    process.off("SIGTERM", abort);
  }
}
