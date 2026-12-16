import { fork } from "node:child_process";
import { createServer, connect } from "node:net";
import { mkdir, unlink, lstat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createSellerBridge, openBrowser } from "./codex-local.mjs";

const dir = join(homedir(), ".alibaba-seller", "app");
const socket = join(dir, "open.sock");

// Only the owner can request a new window. Links stay in the server process.
export async function openApp() {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const info = await lstat(dir);
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077)) return 77;
  const existing = await new Promise(resolve => {
    const client = connect(socket);
    client.on("error", () => resolve(false));
    client.once("data", () => resolve(true));
    client.setTimeout(3000, () => client.destroy());
    client.once("close", () => resolve(false));
  });
  if (existing) return 0;
  const child = fork(new URL(import.meta.url), [], { detached: true, stdio: "ignore" });
  return new Promise(resolve => {
    const fail = () => {
      console.error("기본 브라우저와 포트 47631을 확인하세요.");
      resolve(1);
    };
    child.once("error", fail);
    child.once("exit", fail);
    child.once("message", () => {
      child.off("exit", fail);
      child.disconnect();
      child.unref();
      resolve(0);
    });
  });
}

async function run() {
  let active = Date.now();
  const touch = () => { active = Date.now(); };
  const bridge = await createSellerBridge({ touch });
  // Binding the fixed port first prevents concurrent launches removing a live socket.
  const stale = await lstat(socket).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (stale?.isSocket()) await unlink(socket);
  const control = createServer(client => {
    client.on("error", () => {});
    touch();
    openBrowser(bridge.newLink(), () => client.destroy(), () => client.end("ok"));
  });
  control.listen(socket, () => {
    openBrowser(bridge.url, () => process.exit(1), () => process.send(true));
  });
  setInterval(() => {
    if (Date.now() - active > 3600000) {
      control.close();
      void bridge.close();
    }
  }, 60000).unref();
}

if (process.send && process.argv[1] === import.meta.filename) run().catch(() => process.exit(1));
