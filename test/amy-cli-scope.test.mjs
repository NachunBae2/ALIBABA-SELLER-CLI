import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pythonCmd } from "../lib/platform.mjs";

const home = mkdtempSync(join(tmpdir(),"amy-cli-"));
test.after(() => rmSync(home,{recursive:true,force:true}));
const config = join(home,"accounts.json");
writeFileSync(config,JSON.stringify({a:{loginId:"a"},b:{loginId:"b"}}));
const env = {...process.env, SELLER_ACCOUNT:"a"};
for (const args of [["auth","check","--account","b"],["auth","check","--all"],["session","status","--account=b"]]) {
  test("bound seller refuses "+args.join(" "), () => {
    const result = spawnSync(process.execPath,["bin/alibaba-seller.mjs",...args,"--config",config],{env,encoding:"utf8"});
    assert.equal(result.status,77,result.stderr);
    assert.match(result.stderr,/account_mismatch/);
  });
}
test("account loaders reject a foreign name before reading credentials", () => {
  const [python,...pre] = pythonCmd();
  for (const [exe,args] of [
    [process.execPath,["--input-type=module","-e",'import {loadAccount} from "./lib/cli.mjs"; loadAccount(process.argv[1],"b")',config]],
    [python,[...pre,"-B","-c",'import sys; sys.path.insert(0,"engine"); from seller_central_raw import load_account; load_account(sys.argv[1],"b")',config]],
  ]) {
    const result = spawnSync(exe,args,{env,encoding:"utf8"});
    assert.match(result.stderr,/account_mismatch/);
  }
});

test("bound seller still accepts its own configured key", () => {
  const result = spawnSync(process.execPath,["--input-type=module","-e",
    'import {loadAccount} from "./lib/cli.mjs"; console.log(loadAccount(process.argv[1],"a").name)',config],{env,encoding:"utf8"});
  assert.equal(result.status,0,result.stderr);
  assert.equal(result.stdout.trim(),"a");
});
