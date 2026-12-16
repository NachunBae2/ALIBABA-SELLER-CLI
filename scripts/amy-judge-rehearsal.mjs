import {createChatLauncher} from "../lib/amy/chat-launcher.mjs";
import {amyJudge} from "../lib/amy/funnel.mjs";
import {at,cases,fixture,syntheticJudge} from "./amy-fixture.mjs";
import {hash} from "../lib/amy/ledger.mjs";
import {analyze} from "../lib/amy/report.mjs";

// Only this fixed-fixture script can extend its own loopback allowlist.
function rehearsalAllowlist(value) {
  const allowed = ["127.0.0.1"];
  if (!value?.trim()) return allowed;
  for (const part of value.split(",")) {
    const entry = part.trim();
    const url = new URL(entry);
    // Require serialized origins, rejecting even paths that normalize away.
    if (url.protocol !== "https:" || entry !== url.origin || entry.includes("*"))
      throw Error("AMY_CHAT_ALLOW 형식 오류");
    allowed.push(url.origin);
  }
  return allowed;
}

function rehearsalJudge() {
  const {AMY_CHAT_BASE:baseUrl,AMY_CHAT_MODEL:model,AMY_CHAT_API_KEY:apiKey} = process.env;
  if (!baseUrl?.trim() || !model?.trim()) {
    console.error("AMY_CHAT_BASE 및 AMY_CHAT_MODEL 설정 필요");
    process.exitCode=2;
    return;
  }
  const allowlist = rehearsalAllowlist(process.env.AMY_CHAT_ALLOW);
  const launch = createChatLauncher({baseUrl,model,apiKey,allowlist,paid:false});
  // Identity transform is confined to the fixed, synthetic conversations above.
  const timeoutMs=process.env.AMY_CHAT_TIMEOUT_MS===undefined?undefined:Number(process.env.AMY_CHAT_TIMEOUT_MS);
  const judge = amyJudge({model,launch,timeoutMs,paid:false,route:"Hermes+Qoder",anonymize:text=>text});
  return {judge,target:{hostname:new URL(baseUrl).hostname,model}};
}

async function main() {
  const db = fixture();
  const {judge,target} = process.argv.includes("--synthetic-judge")
    ? {judge:syntheticJudge(db)} : rehearsalJudge() ?? {};
  if (!judge) return;
  const run = await analyze(db,{judge,now:at(31),stopOnFirstConnectionError:true});
  const {people,reviews} = run.confirmed;
  const ids = new Map(cases.map(c=>[hash([db.scope,c.id]).slice(0,12),c.id]));
  // Never print provider text, request options or message bodies.
  const summarize = row => ({
    case:ids.get(row.id), id:row.id, score:row.score, buyerMessageDays:row.buyerMessageDays,
    lastBuyerDate:row.lastBuyerDate, points:Object.fromEntries(row.points.map(p=>[p.key,p.earned]))
  });
  const {failureCounts,schemaFieldCounts,schemaAttemptCounts}=run;
  const diagnostics={failureCounts,schemaFieldCounts,schemaAttemptCounts,
    stageDiagnostics:run.stageDiagnostics,droppedStageCount:run.droppedStageCount};
  if (reviews.status==="연결 불가") {
    console.log(JSON.stringify({status:reviews.status,...diagnostics}));
    process.exitCode=1;
    return;
  }
  const ranked = new Map(reviews.candidates.map(row=>[row.id,row]));
  const results = people.map(m=>({
    ...(ranked.has(m.id)?summarize(ranked.get(m.id)):{}),
    signals:m.label?.signals ?? [],
    case:ids.get(m.id),state:m.state,failureCode:m.failureCode,schemaFields:m.schemaFields,qualified:m.qualified,purchase:m.purchase,repeat:m.repeat,
    bulkVerdicts:m.label?.stages.filter(s=>s.stage===8).map(s=>s.verdict) ?? []
  }));
  console.log(JSON.stringify({
    status:reviews.status, warning:reviews.warning, target, ...diagnostics,
    signalMismatches:run.signalMismatches.map(row=>({...row,case:ids.get(row.id)})),
    pending:reviews.pending.map(row=>({...row,case:ids.get(row.id)})),
    cases:results, distribution:reviews.distribution, top10:reviews.top10.map(summarize),
    shortlist:{
      purchased:reviews.top.filter(r=>r.purchase).map(summarize),
      unordered:reviews.top.filter(r=>!r.ordered).map(summarize)
    }
  },null,2));
  if (results.some(r=>r.state==="실패" || r.state==="검토 필요")) process.exitCode=1;
}

main().catch(error=>{
  if (["auth","rate_limit"].includes(error?.code)) {
    console.error("연결 불가: "+error.code);
    process.exitCode=2;
    return;
  }
  console.error("리허설 실행 실패 · 무료 경로의 허용 목록과 모델 설정을 확인하세요.");
  process.exitCode=1;
});
