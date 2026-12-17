import {setTimeout as wait} from "node:timers/promises";
import {EventEmitter} from "node:events";
import {randomUUID} from "node:crypto";
import {createInterface} from "node:readline";
import {PassThrough} from "node:stream";

function endpoint(baseUrl, allowlist) {
  let url;
  try { url = new URL(baseUrl); }
  catch { throw Error("AMY_CHAT_BASE 주소 오류"); }
  if (!Array.isArray(allowlist) || !allowlist.some(entry =>
    entry === url.hostname || entry === url.origin)) throw Error("허용 목록 밖의 주소");
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
      url.search || url.hash || !["/", "/v1", "/v1/"].includes(url.pathname))
    throw Error("AMY_CHAT_BASE 주소 오류");
  return new URL("/v1/chat/completions", url);
}

// Retry-After takes precedence. retryAtMs is an absolute Unix time in milliseconds.
async function retryDelay(response) {
  const header = response.headers.get("Retry-After")?.trim();
  if (header) {
    if (/^\d+(?:\.\d+)?$/.test(header)) return Number(header)*1000;
    if (header.endsWith("GMT") && Number.isFinite(Date.parse(header)))
      return Math.max(0, Date.parse(header)-Date.now());
  }
  const body = await response.json().catch(()=>null);
  if (Number.isSafeInteger(body?.retryAtMs) && body.retryAtMs > 0)
    return Math.max(0, body.retryAtMs-Date.now());
  return Infinity;
}

// One ephemeral thread per launch. No account or tool transport.
export function createChatLauncher({baseUrl, model, apiKey, allowlist, paid, signal} = {}) {
  if (paid !== false) throw Error("무료 경로만 허용");
  const url = endpoint(baseUrl, allowlist);
  if (typeof model !== "string" || !model.trim()) throw Error("AMY_CHAT_MODEL 설정 필요");
  if (apiKey != null && (typeof apiKey !== "string" || /[\r\n]/.test(apiKey)))
    throw Error("API 키 설정 오류");

  return function launch(account, {signal: turnSignal} = {}) {
    if (account) throw Error("분석 전용 연결");
    const controller = new AbortController();
    const requestSignal = AbortSignal.any([controller.signal, signal, turnSignal].filter(Boolean));
    requestSignal.throwIfAborted();
    const child = new EventEmitter();
    const stdin = child.stdin = new PassThrough();
    const stdout = child.stdout = new PassThrough();
    const lines = createInterface({input:stdin, crlfDelay:Infinity});
    const threadId = randomUUID(), turnId = randomUUID();
    let step = 0, instructions;
    child.exitCode = null;
    function close() {
      if (child.exitCode !== null) return;
      child.exitCode = 0;
      controller.abort();
      lines.close();
      stdout.end();
      child.emit("close", 0);
    }
    child.kill = close;
    lines.once("close", close);
    requestSignal.addEventListener("abort", () => {
      if (child.exitCode !== null) return;
      if (requestSignal.reason?.name === "TimeoutError")
        stdout.write(JSON.stringify({jsonrpc:"2.0",id:null,error:{code:-32003,message:"timeout"}})+"\n");
      close();
    }, {once:true});

    function send(packet) {
      // Like a child process, reply after the caller has started reading stdout.
      queueMicrotask(() => {
        if (!requestSignal.aborted) stdout.write(JSON.stringify({jsonrpc:"2.0", ...packet}) + "\n");
      });
    }
    function fail(code) {
      send({id:null, error:{code, message:"AMY 응답 오류"}});
    }

    async function complete(text, retried=false) {
      const headers = {"Content-Type":"application/json"};
      if (apiKey) headers.Authorization = "Bearer " + apiKey;
      const response = await fetch(url, {
        method:"POST", headers, signal:requestSignal, redirect:"error",
        body:JSON.stringify({model, stream:false, messages:[
          {role:"system", content:instructions},
          {role:"user", content:text}
        ]})
      });
      if (!response.ok) {
        const status = response.status;
        const delay = status === 429 && !retried ? await retryDelay(response) : Infinity;
        if (!response.bodyUsed) await response.body?.cancel();
        if (delay <= 60000) {
          await wait(delay, undefined, {signal:requestSignal});
          return complete(text, true);
        }
        if (status === 401 || status === 403) return fail(-32001);
        if (status === 429) return fail(-32002);
        return fail(-32000);
      }
      const result = await response.json();
      const message = result?.choices?.[0]?.message;
      if (typeof message?.content !== "string" || !message.content.trim() ||
          message.tool_calls?.length || message.function_call) return fail(-32700);
      const item = {id:randomUUID(), type:"agentMessage", text:message.content};
      send({method:"item/completed", params:{threadId,turnId,item}});
      send({method:"turn/completed", params:{threadId,turn:{id:turnId,status:"completed"}}});
    }

    const sequence = ["initialize","initialized","account/read","thread/start","turn/start"];
    lines.on("line", line => {
      try {
        const {id, method, params} = JSON.parse(line);
        if (method === "turn/interrupt") return close();
        if (!method || method !== sequence[step++]) return fail(-32601);
        switch (method) {
          case "initialize": return send({id,result:{}});
          case "initialized": return;
          case "account/read": return send({id,result:{requiresOpenaiAuth:false}});
          case "thread/start":
            if (!params.ephemeral || params.sandbox !== "read-only" || params.dynamicTools?.length ||
                params.model !== model || typeof params.developerInstructions !== "string") return fail(-32602);
            instructions = params.developerInstructions;
            return send({id,result:{thread:{id:threadId}}});
          case "turn/start":
            if (params.threadId !== threadId || params.model !== model ||
                params.input?.length !== 1 || params.input[0].type !== "text" ||
                typeof params.input[0].text !== "string") return fail(-32602);
            send({id,result:{turn:{id:turnId}}});
            complete(params.input[0].text).catch(error => fail(error instanceof SyntaxError ? -32700 : -32000));
        }
      } catch { fail(-32600); }
    });
    return child;
  };
}
