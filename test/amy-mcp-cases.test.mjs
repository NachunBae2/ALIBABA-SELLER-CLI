import test from "node:test";
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, statSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pythonCmd } from "../lib/platform.mjs";

const home = mkdtempSync(join(tmpdir(), "amy-cases-"));
test.after(() => rmSync(home, { recursive: true, force: true }));
const configs = mkdtempSync(join(tmpdir(),"amy-configs-"));
test.after(() => rmSync(configs,{recursive:true,force:true}));
const cli = join(home, "fixture.mjs");
const inbox = "amy_morning_inbox", review = "amy_case_review";
const dates = { start: "2025-01-01", end: "2025-01-07" };
const case_id = "case_0000000000000001", fresh = "case_0000000000000002";
const env = { ...process.env, NODE_ENV: "test", SELLER_CLI: cli, AMY_ACCOUNT: "sample",
  AMY_CUSTOMER: "fixture", AMY_REPORTS: home, AMY_COMPANY_ID: "one", SELLER_OPS_HOME: home };
writeFileSync(cli, `
import { writeFileSync } from "node:fs";
import { join } from "node:path";
const a = process.argv.slice(2), mode = process.env.FIXTURE;
if (a.slice(0,2).join(" ") !== "inquiries list" || !a.includes("--fresh")) process.exit(1);
if (mode === "deny") process.exit(77);
if (mode === "error") process.exit(1);
const folder = a[a.indexOf("--dump-dir")+1];
writeFileSync(join(folder,"manifest.json"), JSON.stringify({account:mode === "wrong" ? "other" : "sample",
  pages:[{key:"inquiries",status:"ok",records:1,coverage:[{complete:true,totalRows:mode==="unparsed" ? null : mode==="zero" ? 0 : 4}]}]}));
const row = {inquiry_id:"00123",created_us_pacific:"2025-01-01T00:00-08:00",unread:true,reply_status:1,
  buyer:"PRIVATE",cid:"PRIVATE",email:"PRIVATE@example.invalid"};
console.log(JSON.stringify(mode === "missing" ? {} : {inquiries:["zero","unparsed"].includes(mode) ? [] : [row,row,
  {...row,inquiry_id:"456",unread:false,reply_status:0,created_us_pacific:"2025-01-07T23:59-08:00"},
  {...row,inquiry_id:"789",created_us_pacific:"2024-12-31T23:59-08:00"}]}));
`);
const [exe,...pre] = pythonCmd();
const seed = spawnSync(exe,[...pre,"-B","-c",`
from seller_ops.store import Store
from pathlib import Path
import os
with Store("two") as s:
    pass
with Store("closed") as s:
    cid = "case_0000000000000003"
    s.put("case",cid,{"id":cid,"status":"closed","cid":"PRIVATE"})
with Store("one") as s:
    old = "2020-01-01T01:00:00Z"
    for key in ["phone", "PRIVATE"]:
        s.put("field", key, {"key": key, "patterns": []})
    s.put("flow", "f", {"id":"f","name":"PRIVATE","active":True,"version":1,
        "steps":[{"id":"PRIVATE","kind":"ask_missing"}]})
    for i in range(1,6):
        cid = "case_%016d" % i
        s.put("case",cid,{"id":cid,"status":"open","cid":"PRIVATE","updated_at":old,"created_at":old})
        if i == 2:
            continue
        for num,state in enumerate(["waiting", {1:"waiting",3:"needs_review",4:"completed",5:"waiting"}[i]]):
            rid = str(i)+str(num)
            s.put("run",rid,{"id":rid,"case_id":cid,"flow_id":"f","created_at":old,"state":state,
                "due_at":old,"next_action":"freight_check" if i==3 else "PRIVATE","current_step_id":"PRIVATE",
                "waiting_for":{"fields":["phone"]},"steps":[{"step_id":"PRIVATE","status":"completed","result":"PRIVATE"}]})
        if i == 5:
            s.put("confirmed_order","order",{"case_id":cid})
with Store("broken") as s:
    s.cx.execute("DROP TABLE messages")
with Store("corrupt") as s:
    db = s.db
db.write_bytes(b"PRIVATE")
`],{env,encoding:"utf8"});
assert.equal(seed.status,0,seed.stderr);
function call(name,args,extra={},company=extra.AMY_COMPANY_ID ?? "one") {
  const accounts = join(configs,Buffer.from(company).toString("hex")+".json");
  const config = JSON.stringify({sample:{companyId:company},other:{companyId:"two"}});
  if (!statSync(accounts,{throwIfNoEntry:false}) || readFileSync(accounts,"utf8") !== config)
    writeFileSync(accounts,config);
  return new Promise((resolve,reject) => {
    const child = execFile(process.execPath,["bin/alibaba-amy-mcp.mjs"],{env:{...env,AMY_ACCOUNTS_FILE:accounts,...extra},timeout:20000},
      (error,stdout,stderr) => {
        if (error) return reject(error);
        try {
          assert.doesNotMatch(stdout+stderr,/PRIVATE|amy-cases-|ops\.db|fields_present|masked|step_id|due_at|@/);
          resolve(JSON.parse(JSON.parse(stdout).result.content[0].text));
        } catch (err) { reject(err); }
      });
    child.stdin.end(JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}})+"\n");
  });
}
function snapshot() {
  return readdirSync(home,{recursive:true}).sort().map(name => {
    const path = join(home,name), stat = statSync(path);
    return [name,stat.mode,stat.mtimeMs,stat.isFile() && readFileSync(path)];
  });
}

test("inbox separates Pacific-date inquiries from all outstanding cases",async () => {
  const {data} = await call(inbox,dates);
  assert.equal(data.inquiries.count,2);
  assert.deepEqual(data.inquiries.items.map(r=>[r.inquiry_id,r.reply_status,r.read_status]),
    [["00123","answered","unread"],["456","unanswered","read"]]);
  assert.equal(data.cases.count,3);
  assert.deepEqual(data.cases.counts,{waiting:1,needs_review:1,unstarted:1,failed:0,order_draft:0,quote_draft:0,quote_ready:0});
  assert.equal(data.cases.items[0].last_message_at,"2020-01-01T01:00:00Z");
  assert.equal(data.cases.items.find(r=>r.status==="needs_review").next_action,"운임 확인");
  assert.equal(data.cases.items.find(r=>r.status==="needs_review").review_started_at,"2020-01-01T01:00:00Z");
  assert.deepEqual(data.cases.items.find(r=>r.status==="needs_review").overdue,{value:null,reason:"기한 자료 없음"});
  assert.equal((await call(inbox,{...dates,status:"신규"})).data.cases.state,"filtered");
  assert.equal((await call(inbox,{...dates,status:"대기"})).data.inquiries.state,"filtered");
});

test("case detail uses standard fields and kinds, including cases without history",async () => {
  const {data} = await call(review,{case_id});
  assert.equal(data.case_id,case_id);
  assert.deepEqual(data.missing_fields,["phone"]);
  assert.equal(data.current_stage,"ask_missing");
  assert.equal(data.waiting_reason,"배송지 답변 대기");
  assert.deepEqual(data.timeline.map(r=>[r.sequence,r.steps[0].kind]),[[1,"ask_missing"],[2,"ask_missing"]]);
  assert.deepEqual((await call(review,{case_id:fresh})).data.timeline,[]);
});

test("company scope, old schemas, missing and damaged files fail closed",async () => {
  for (const [company,reason] of [["two","case_not_found"],["","configuration_missing"],["../one","configuration_invalid"],
    ["absent","no_data"],["broken","query_failed"],["corrupt","query_failed"]]) {
    assert.deepEqual(await call(review,{case_id},{AMY_COMPANY_ID:company}),{success:false,reason});
  }
  assert.equal(readdirSync(home).includes("absent"),false);
});

test("independent failures, unknown data and actual zero are distinct",async () => {
  for (const [mode,state] of [["deny","permission_denied"],["error","cli_failed"],["wrong","account_mismatch"],["missing","no_data"],["zero","ok"]]) {
    const {data} = await call(inbox,dates,{FIXTURE:mode});
    assert.equal(data.inquiries.state,state);
    assert.equal(data.inquiries.count,mode==="zero" ? 0 : null);
    assert.equal(data.cases.count,3);
  }
  for (const [company,state] of [["","configuration_missing"],["two","ok"],["broken","query_failed"]]) {
    const {data} = await call(inbox,dates,{AMY_COMPANY_ID:company});
    assert.equal(data.inquiries.count,2);
    assert.equal(data.cases.state,state);
    assert.equal(data.cases.count,company==="two" ? 0 : null);
  }
});

test("reject invalid dates, status, IDs and scope overrides",async () => {
  for (const [name,args] of [[inbox,{...dates,start:"2025-02-30"}],[inbox,{...dates,status:"waiting"}],
    [inbox,{...dates,account:"other"}],[review,{case_id:""}],[review,{case_id:"00123"}],
    [review,{case_id,company_id:"two"}],[review,{case_id,path:"."}]]) {
    assert.match((await call(name,args)).reason,/^(bad_arguments|bad_date)$/);
  }
});

test("simultaneous readers leave database files unchanged",async () => {
  const before = snapshot();
  const results = await Promise.all([call(review,{case_id}),call(inbox,dates)]);
  assert.ok(results.every(r=>r.success));
  assert.deepEqual(snapshot(),before);
});

test("an exclusive lock fails safely without repair or retries that modify the store", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const lock = new DatabaseSync(join(home,"one","ops.db"));
  try {
    lock.exec("BEGIN EXCLUSIVE");
    assert.deepEqual(await call(review,{case_id}),{success:false,reason:"query_failed"});
  } finally {
    lock.close();
  }
  assert.equal((await call(review,{case_id})).success,true);
});

function workflow(company) {
  const result = spawnSync(exe,[...pre,"-B","-c",`
from seller_ops.service import SellerOps
import sys
company = sys.argv[1]
ops = SellerOps(company)
def event(body, number=1):
    return ops.flow_run_event(dict(inquiry_id="a", cid="PRIVATE", message_id=str(number),
        sender="buyer", timestamp=f"2026-01-0{number}T00:00:00Z", body=body))
try:
    if company != "idle":
        flow = ops.flow_create("PRIVATE")["id"]
        if company in ("freight", "confirmed"):
            ops.flow_step_add(flow, "ask_missing", {"fields":["street","city","postal_code","country","recipient","phone"],
                "question":"Provide shipping details"})
            ops.flow_step_add(flow, "wait_for_reply", {"follow_up_after":172800})
        else:
            item = dict(name="a", qty=1, unit_price=10)
            if company != "failure":
                item["currency"] = "USD"
            ops.flow_step_add(flow, "create_order_draft", dict(items=[item], currency="USD",
                shipping_fee=dict(amount=5,currency="USD"), incoterm="FOB", valid_until="2026-02-01",
                create_quote=company=="quote"))
        ops.flow_activate(flow)
    if company in ("freight", "confirmed"):
        first = event("Please quote delivery for 3 samples to Toronto, Canada")
        assert first["run"]["state"] == "waiting"
        result = event("street: 10 King St, postal code: M5H 1A1, recipient: Ada Buyer, phone: +1 416 555 0100", 2)
        assert result["run"]["next_action"] == "freight_check"
        if company == "confirmed":
            order = ops.order_draft_create(result["run"]["case_id"],
                [dict(name="a", qty=1, unit_price=10, currency="USD")],
                dict(amount=5, currency="USD"), "FOB", "2026-02-01", "draft")
            ops.order_confirm(order["id"], "2026-01-03T00:00:00Z", "manual", "confirm")
    else:
        result = event("Please send me a price quote for 100 pcs")
        assert result.get("run", {}).get("state") == {"idle":None,"failure":"failed"}.get(company,"completed")
    print((result.get("run") or result)["case_id"])
finally:
    ops.close()
`,company],{env,encoding:"utf8"});
  assert.equal(result.status,0,result.stderr);
  return result.stdout.trim();
}

for (const [company,status,action] of [["draft","order_draft","주문 초안 확인"],["quote","quote_ready","견적 확인"],
  ["failure","failed","처리 실패 — 확인 필요"],["idle","unstarted","미착수"]]) {
  test("outstanding workflow "+company,async () => {
    const id = workflow(company);
    const before = snapshot();
    const {data:{cases}} = await call(inbox,{...dates,status:"대기"},{AMY_COMPANY_ID:company});
    assert.deepEqual(snapshot(),before);
    assert.equal(cases.count,1);
    assert.equal(Object.values(cases.counts).reduce((a,b)=>a+b,0),1);
    assert.equal(cases.counts[status],1);
    assert.equal(cases.items[0].case_id,id);
    assert.equal(cases.items[0].next_action,action);
  });
}
test("unparsed inquiry response is not a confirmed zero",async () => {
  const {data} = await call(inbox,dates,{FIXTURE:"unparsed"});
  assert.equal(data.inquiries.state,"query_failed");
  assert.equal(data.inquiries.count,null);
  assert.equal(data.cases.state,"ok");
});
test("freight review takes precedence over the following flow step",async () => {
  const id = workflow("freight");
  const {data} = await call(review,{case_id:id},{AMY_COMPANY_ID:"freight"});
  assert.equal(data.current_stage,"freight_check");
});

test("confirmed order retains freight history without an active freight review",async () => {
  const id = workflow("confirmed");
  const {data} = await call(review,{case_id:id},{AMY_COMPANY_ID:"confirmed"});
  assert.equal(data.deal_stage,"order_confirmed");
  assert.equal(data.timeline.at(-1).status,"completed");
  assert.equal(data.timeline.at(-1).steps.at(-1).kind,"freight_check");
  assert.notEqual(data.current_stage,"freight_check");
});

test("closed case without runs is excluded from outstanding work",async () => {
  const {data:{cases}} = await call(inbox,{...dates,status:"대기"},{AMY_COMPANY_ID:"closed"});
  assert.equal(cases.state,"ok");
  assert.equal(cases.count,0);
  assert.equal(cases.counts.unstarted,0);
});

test("amy_read returns the same stored queue without querying inquiries", async () => {
  const before = snapshot();
  const result = await call("amy_read",{});
  assert.equal(result.success,true);
  assert.deepEqual(result.data,(await call(inbox,{...dates,status:"대기"})).data.cases);
  assert.deepEqual(await call("amy_read",{account:"other"}),{success:false,reason:"bad_arguments"});
  assert.deepEqual(snapshot(),before);
});

test("case store uses the mapped company without an environment override",async () => {
  const result = await call(review,{case_id},{AMY_COMPANY_ID:undefined},"one");
  assert.equal(result.data?.case_id,case_id);
});
test("company overrides cannot replace missing or different mappings",async () => {
  assert.deepEqual(await call(review,{case_id},{AMY_COMPANY_ID:"two"},"one"),{success:false,reason:"account_mismatch"});
  assert.deepEqual(await call(review,{case_id},{AMY_COMPANY_ID:"one"},""),{success:false,reason:"configuration_missing"});
});
