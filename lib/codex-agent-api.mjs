import { createHash, randomBytes } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { agentTurn } from "./codex-agent.mjs";

const random = () => randomBytes(32).toString("base64url");
const digest = value => createHash("sha256").update(value).digest("hex");

export async function agentApi({ agent, approve, json, send, headers }) {
  let trusted, current, pending;
  if (agent.deviceFile) {
    try { trusted = await readFile(agent.deviceFile, "utf8"); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  async function handle(req, res, path) {
    if (req.method !== "POST") return send(res, 405);
    const device = req.headers["x-seller-device"];

    const body = await json(req, res);
    if (body === null) return;
    if (path !== "/codex/pair" && (!device || digest(device) !== trusted)) return send(res, 403);
    if (path === "/codex/status") return send(res, 200, { seller: await agent.connected?.() ?? false });
    if (path === "/codex/decision") {
      if (!pending || body.id !== pending.id || typeof body.accept !== "boolean") return send(res, 409);
      pending.resolve(body.accept);
      pending = null;
      return send(res, 200, {});
    }
    if (path === "/codex/stop") {
      if (!current?.id || current.id !== body.id) return send(res, 409);
      current.abort();
      return send(res, 200, {});
    }
    if (!["/codex/pair", "/codex/turn"].includes(path)) return send(res, 404);
    if (current) return send(res, 409);
    const controller = new AbortController();
    const { signal } = controller;
    current = controller;
    res.once("close", () => { if (!res.writableEnded) controller.abort(); });
    const timer = setTimeout(() => controller.abort(), path === "/codex/pair" ? 120000 : 1800000);
    try {
      if (path === "/codex/pair") {
        const label = String(body.label || "").match(/^[A-F0-9]{6}$/)?.[0] || "";
        if (!label || await approve("기기 연결 " + label + " · 화면 번호 일치 확인 · 전체 접근 가능", signal) !== true ||
            signal.aborted) return send(res, 403);
        const key = random();
        if (agent.deviceFile) {
          await mkdir(dirname(agent.deviceFile), { recursive: true, mode: 0o700 });
          await writeFile(agent.deviceFile, digest(key), { mode: 0o600 });
        }
        trusted = digest(key);
        return send(res, 200, { device: key });
      }
      const { question, threadId, sandbox = "danger-full-access" } = body;
      if (typeof question !== "string" || !question.trim() || question.length > 16000 ||
          (threadId !== undefined && (typeof threadId !== "string" || !/^[\w-]{1,128}$/.test(threadId))) ||
          !["danger-full-access", "workspace-write", "read-only"].includes(sandbox)) return send(res, 400);
      controller.id = random();
      res.writeHead(200, headers({ "Content-Type": "application/x-ndjson; charset=utf-8" }));
      const emit = event => res.write(JSON.stringify(event) + "\n");
      emit({ type: "running", id: controller.id });
      signal.addEventListener("abort", () => {
        pending?.resolve(false);
        pending = null;
      }, { once: true });
      const decide = (title, preview) => new Promise(resolve => {
        pending = { id: random(), resolve };
        emit({ type: "approval", title, preview, id: pending.id });
      });
      try {
        await agentTurn({ question, threadId, sandbox }, { signal, emit, decide, launch: agent.launch });
      } catch {
        emit({ type: signal.aborted ? "stopped" : "error" });
      }
      res.end();
    } finally {
      clearTimeout(timer);
      current = null;
    }
  }
  return { handle, close: () => current?.abort() };
}
