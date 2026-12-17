#!/usr/bin/env node
// AMY_ACCOUNT, AMY_CUSTOMER and AMY_REPORTS are fixed when the server starts.
import { createInterface } from "node:readline";
import { tools, callTool } from "../lib/amy/mcp-read.mjs";

async function dispatch({ method, params }) {
  if (method === "initialize") return {
    protocolVersion: params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} },
    serverInfo: { name: "alibaba-amy", version: "1.0.0" },
  };
  if (method === "ping") return {};
  if (method === "tools/list") return { tools };
  if (method === "tools/call") {
    const value = await callTool(params?.name, params?.arguments);
    return { content: [{ type: "text", text: JSON.stringify(value) }], isError: !value.success };
  }
}

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  let request;
  try { request = JSON.parse(line); }
  catch {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse_error" } }));
    continue;
  }
  if (request?.id === undefined) continue;
  if (typeof request.id !== "string" && !Number.isFinite(request.id)) {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "invalid_request" } }));
    continue;
  }
  if (request.method === "initialize" && request.params?.protocolVersion !== undefined &&
      typeof request.params.protocolVersion !== "string") {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: request.id, error: { code: -32602, message: "invalid_params" } }));
    continue;
  }
  const result = await dispatch(request);
  const response = result === undefined ? { error: { code: -32601, message: "method_not_found" } } : { result };
  console.log(JSON.stringify({ jsonrpc: "2.0", id: request.id, ...response }));
}
