import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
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

// Terminal-only: the question is echoed back once, control characters stripped, and only an explicit
// yes approves it. Aborts and everything else are a rejection.
export async function terminalApprove(question, signal) {
  const preview = String(question).replace(/[\p{Cc}\p{Cf}]/gu, "").trim();
  process.stderr.write("Codex 질문 미리보기: " + preview + "\n");
  if (signal.aborted) {
    process.stderr.write("취소됨\n");
    return false;
  }
  const input = createInterface({ input: process.stdin, output: process.stderr, historySize: 0, signal });
  let answer = null;
  try {
    answer = await new Promise(resolve => {
      const abort = () => resolve(null);
      signal.addEventListener("abort", abort, { once: true });
      input.question("이 질문을 Codex에 보낼까요? [y/N] ", value => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      });
    });
  } finally {
    input.close();
  }
  const approved = typeof answer === "string" && /^(?:y|yes)$/i.test(answer.trim());
  if (!approved) process.stderr.write("취소됨\n");
  return approved;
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
