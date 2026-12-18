import { analysisRequest } from "./amy/jobs.mjs";
import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { DEFAULT_CONFIG } from "./cli.mjs";
import { validAccountKey } from "./amy/mcp-read.mjs";
import { appAdapter } from "./amy/app-adapter.mjs";

const random = () => randomBytes(32).toString("base64url");
const digest = value => createHash("sha256").update(value).digest("hex");

export async function agentApi({ agent, json, send, headers }) {
  const adapter = appAdapter(agent, await accounts());
  // Only IDs observed from this bridge's engine may be resumed.
  const threadOwners = new Map();
  let trusted, current, pending;
  const cookieName = "seller_" + random().slice(0, 10);
  async function accounts() {
    try {
      const config = JSON.parse(await readFile(agent.accountsFile ?? DEFAULT_CONFIG, "utf8"));
      return Object.keys(config).filter(validAccountKey);
    } catch { return []; }
  }
  async function handle(req, res, path) {
    if (req.method !== "POST") return send(res, 405);
    const device = req.headers.cookie?.split(/;\s*/).find(pair => pair.startsWith(cookieName + "="))?.slice(cookieName.length + 1);

    const body = await json(req, res);
    if (body === null) return;
    if (path === "/codex/pair") {
      const key = random();
      trusted = digest(key);
      return send(res, 200, {}, { "Set-Cookie": cookieName + "=" + key + "; Path=/codex/; HttpOnly; SameSite=Strict" });
    }
    if (!device || digest(device) !== trusted) return send(res, 403, { error: 'device' });
    agent.touch?.();
    if (path === "/codex/status") return send(res, 200, adapter.status(await accounts()));
    if (path === "/codex/bind") {
      const keys = await accounts();
      if (!adapter.bind(body.account, keys)) return send(res, 403, { error: "account_mismatch" });
      return send(res, 200, adapter.status(keys));
    }
    if (path === "/codex/amy-tool") return send(res, ...await adapter.read(body, await accounts()));
    if (path === "/codex/analysis") {
      if (!adapter.allows(body.account, await accounts())) return send(res, 403);
      try {
        return send(res, 200, await analysisRequest(agent,body));
      } catch { return send(res, 404); }
    }
    if (path === "/codex/decision") {
      if (!pending || body.id !== pending.id || typeof body.accept !== "boolean") return send(res, 409);
      pending.emit({ type: "decision", id: pending.id, accept: body.accept });
      pending.resolve(body.accept);
      pending = null;
      return send(res, 200, {});
    }
    if (path === "/codex/stop") {
      if (!current?.id || current.id !== body.id) return send(res, 409);
      current.abort();
      return send(res, 200, {});
    }
    if (path !== "/codex/turn") return send(res, 404);
    if (current) return send(res, 409);
    const controller = new AbortController();
    const { signal } = controller;
    current = controller;
    res.once("close", () => { if (!res.writableEnded) controller.abort(); });
    const timer = setTimeout(() => controller.abort(), 1800000);
    try {
      const { question, threadId, permission = "read", account = "", model = "", effort = "" } = body;
      const keys = await accounts();
      if (permission !== "read" ||
          typeof model !== "string" || !/^[a-zA-Z0-9._-]{0,80}$/.test(model) ||
          !["", "low", "medium", "high", "xhigh"].includes(effort) ||
          (account !== "" && !keys.includes(account))) return send(res, 400);
      if (!adapter.allows(account, keys)) return send(res, 403, { error: "account_mismatch" });
      if (signal.aborted) return res.end();
      if (typeof question !== "string" || !question.trim() || question.length > 16000 ||
          (threadId !== undefined && (typeof threadId !== "string" || !/^[\w-]{1,128}$/.test(threadId)))) return send(res, 400);
      if (threadId && threadOwners.get(threadId) !== account)
        return send(res, 403, { error: "thread_mismatch" });
      controller.id = random();
      res.writeHead(200, headers({ "Content-Type": "application/x-ndjson; charset=utf-8" }));
      const emit = event => {
        if (event.type === "thread" && !threadId) threadOwners.set(event.threadId, account);
        return res.write(JSON.stringify(event) + "\n");
      };
      emit({ type: "running", id: controller.id });
      signal.addEventListener("abort", () => {
        pending?.resolve(false);
        pending = null;
      }, { once: true });
      const decide = (title, preview, summary) => new Promise(resolve => {
        pending = { id: random(), resolve, emit };
        emit({ type: "approval", title, preview, summary, id: pending.id });
      });
      try {
        await adapter.turn({ question, threadId, permission, account, model, effort }, { signal, emit, decide }, keys);
      } catch {
        emit({ type: signal.aborted ? "stopped" : "error" });
      }
      res.end();
    } finally {
      clearTimeout(timer);
      pending?.resolve(false);
      pending = null;
      current = null;
    }
  }
  return { handle, close: () => current?.abort() };
}
