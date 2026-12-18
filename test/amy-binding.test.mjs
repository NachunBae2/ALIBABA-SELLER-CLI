import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

delete process.env.AMY_ACCOUNT;
const { appAdapter } = await import("../lib/amy/app-adapter.mjs");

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

test("visible analytics waits for binding, not raw selection", async () => {
  const events = new EventTarget();
  const account = Object.assign(events,{value:"second"});
  const node = {hidden:true,append(){},replaceChildren(){},setAttribute(){}};
  const elements = {account,amy:Object.assign(new EventTarget(),node),analysisTab:{...node},title:{...node}};
  const calls = [];
  const src = readFileSync("workspace/amy.js","utf8").replace(/^import .*;/,"");
  runInNewContext(src,{Event,window:new EventTarget(),document:{getElementById:id=>elements[id],createElement:()=>({...node})},
    fetch:async (url,init)=>{calls.push(JSON.parse(init.body));return {ok:true,json:async()=>({customers:[]})};}});
  events.dispatchEvent(new Event("change"));
  elements.analysisTab.onclick();
  assert.equal(calls.length,0);
  account.amyBound = "second";
  events.dispatchEvent(new Event("amy-bound"));
  assert.deepEqual(calls,[{account:"second"}]);
});

test("both capture launchers override inherited accounts", () => {
  const script = readFileSync("scripts/capture-seller-agent.py","utf8");
  assert.equal(script.match(/'AMY_ACCOUNT': 'Studio Seoul'/g)?.length,2);
});
