import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtemp,readdir,rm,stat} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";

// Commands that never touch the store must stay silent: an eager node:sqlite import prints its
// ExperimentalWarning on stderr at startup, which test/codex-local.test.mjs requires to be empty.
const jobs=pathToFileURL(fileURLToPath(new URL("../lib/amy/jobs.mjs",import.meta.url))).href;

test("importing the job runner leaves stderr silent until a store is used",()=>{
  const child=spawnSync(process.execPath,["--input-type=module","-e",`await import(${JSON.stringify(jobs)})`],
    {encoding:"utf8",timeout:20000});
  assert.equal(child.signal,null);
  assert.equal(child.status,0);
  assert.equal(child.stdout,"");
  assert.equal(child.stderr,"");
});

test("withStore still creates and uses the private database",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"amy-store-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const {withStore}=await import("../lib/amy/store.mjs");
  await withStore(dir,sql=>{ sql.exec("CREATE TABLE IF NOT EXISTS probe(value TEXT)"); });
  assert.ok((await readdir(dir)).includes("amy.sqlite"));
  // Windows stat does not expose POSIX owner/group/other permissions.
  if (process.platform !== "win32") {
    assert.equal((await stat(join(dir,"amy.sqlite"))).mode&0o777,0o600);
  }
  const rows=await withStore(dir,sql=>sql.prepare("SELECT 1 AS ok").get().ok);
  assert.equal(rows,1);
});
