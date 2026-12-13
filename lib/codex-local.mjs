import { spawn } from "node:child_process";
import { randomInt } from "node:crypto";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { allowedEnvironment, askLocal, runIsolatedAsk } from "./codex-ask.mjs";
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

function freshApprovalCode() {
  let code = "";
  for (let i = 0; i < 4; i += 1) code += APPROVAL_ALPHABET[randomInt(APPROVAL_ALPHABET.length)];
  return code;
}

// Terminal-only: the question is echoed back once with control characters stripped, together with a
// fresh one-time code. Only a first line that equals that code approves; any other line (y, yes, an
// earlier code), Ctrl-C, EOF, a stream error or an abort rejects this request. Resolving exactly
// once and releasing the terminal means late or buffered keystrokes can never approve a later
// question, and Ctrl-C here ends only this request, not the bridge.
export async function terminalApprove(question, signal, { input = process.stdin, output = process.stderr, code } = {}) {
  const preview = String(question).replace(/[\p{Cc}\p{Cf}]/gu, "").trim();
  const expected = typeof code === "string" && code ? code : freshApprovalCode();
  const wanted = expected.trim().toLowerCase();
  const terminal = Boolean(input.isTTY);
  output.write("Codex 질문 미리보기: " + preview + "\n");
  if (signal?.aborted) {
    output.write("취소됨\n");
    return false;
  }
  return await new Promise(resolve => {
    // readline keeps a keypress decoder on the stream it reads for the life of the process, so it
    // reads a throwaway stream fed from input; input itself ends up with no listeners and no flow,
    // exactly as it was found between prompts. Creating it first puts the terminal in raw mode, so
    // a Ctrl-C typed the instant the prompt appears is still this prompt's SIGINT, not a process
    // signal that would stop the bridge.
    const source = new PassThrough();
    source.isTTY = terminal;
    source.setRawMode = mode => input.setRawMode?.(mode);
    const undo = [];
    const listen = (target, event, handler) => {
      target.on(event, handler);
      undo.push(() => target.off(event, handler));
    };
    const rl = createInterface({ input: source, output, terminal, historySize: 0 });
    let settled = false;
    function settle(approved) {
      if (settled) return;
      settled = true;
      for (const off of undo.splice(0)) off();
      rl.close();
      input.pause?.();
      source.destroy();
      if (approved !== true) output.write("취소됨\n");
      resolve(approved === true);
    }
    listen(rl, "line", line => settle(typeof line === "string" && line.trim().toLowerCase() === wanted));
    listen(rl, "SIGINT", () => settle(false));
    listen(rl, "close", () => settle(false));
    listen(input, "data", chunk => { if (!settled) source.write(chunk); });
    listen(input, "end", () => { if (!settled) source.end(); });
    listen(input, "error", () => settle(false));
    // A stream that an earlier prompt paused stays paused unless it is resumed explicitly; late
    // keystrokes then arrive here as this prompt's first line, which is judged like any other.
    input.resume?.();
    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
      undo.push(() => signal.removeEventListener("abort", onAbort));
    }
    function onAbort() { settle(false); }
    output.write("승인하려면 확인 코드 " + expected + " 를 입력하세요 (그 외 입력·Ctrl-C·EOF는 거부): ");
  });
}

export function terminalNotify(event) {
  const line = {
    answered: "답변 도착: 판매자 화면에서 확인하세요.",
    failed: "Codex 응답을 확인하지 못했습니다.",
    cancelled: "요청을 취소했습니다.",
    expired: "시간이 초과되어 요청을 종료했습니다.",
    disconnected: "화면 연결이 끊겨 요청을 취소했습니다.",
  }[event?.type];
  if (line) process.stderr.write(line + "\n");
}

async function serveLocal(signal) {
  if (!allowedEnvironment(process.env)) {
    process.stderr.write("외부 인증 또는 연결 설정이 있어 실행하지 않았습니다.\n");
    return 77;
  }
  const bridge = await createBridge({
    root: fileURLToPath(new URL("../workspace", import.meta.url)),
    ask: runIsolatedAsk,
    approve: terminalApprove,
    notify: terminalNotify,
  });
  process.stderr.write("로컬 판매자 화면(이 기기 전용): " + bridge.url + "\n");
  process.stderr.write("이 링크는 다른 사람과 공유하지 마세요. 질문 승인은 이 터미널에서만 할 수 있습니다.\n");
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
  if (process.env.OPENAI_API_KEY || process.env.CODEX_API_KEY) {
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
    process.stderr.write((args[0] === "ask" ? "Codex 응답을 확인하지 못했습니다." : messages.failed) + "\n");
    return 1;
  } finally {
    process.off("SIGINT", abort);
    process.off("SIGTERM", abort);
  }
}
