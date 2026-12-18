import test from "node:test";
import assert from "node:assert/strict";
import { appAdapter } from "../lib/amy/app-adapter.mjs";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

test("startup choice reaches the tool as a trusted argument", async () => {
  const keys = ["first", "second"];
  const adapter = appAdapter({amyTool: async (name,args,account) => ({account})},keys);
  assert.ok(adapter.bind("second",keys));
  assert.deepEqual(await adapter.read({name:"amy_read",account:"second",args:{}},keys),[200,{account:"second"}]);
});

test("conflicting environment selection fails at startup", () => {
  const old = process.env.AMY_ACCOUNT;
  try {
    process.env.AMY_ACCOUNT = "first";
    assert.throws(() => appAdapter({amyAccount:"second"},["first","second"]),/account_mismatch/);
    assert.throws(() => appAdapter({},["second"]),/account_mismatch/);
  } finally {
    if (old === undefined) delete process.env.AMY_ACCOUNT;
    else process.env.AMY_ACCOUNT = old;
  }
});
