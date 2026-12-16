import {createChatLauncher} from "../lib/amy/chat-launcher.mjs";
import {amyJudge, purposes} from "../lib/amy/funnel.mjs";
import {current, empty, hash, ingest} from "../lib/amy/ledger.mjs";
import {analyze} from "../lib/amy/report.mjs";

// Only fixed synthetic conversations. The flag selects the judge, never the data.
const cases = [
  {id:"bulk", orders:[3,9], messages:[
    [1,"buyer","자체 브랜드로 유통할 용기 샘플 2개를 구매하려고 합니다."],
    [2,"seller","샘플은 두 개에 20유로로 내일 출고할 수 있습니다."],
    [5,"buyer","샘플을 검토했습니다. 다음 본 발주 3000개를 6월 말까지 받을 때 도매 단가를 알려 주세요."],
    [6,"seller","3000개는 개당 2유로이고 6월 20일 출고 가능합니다."],
    [7,"buyer","그 조건으로 본 발주를 진행하겠습니다. 주문서를 부탁합니다."]]},
  {id:"visit", orders:[3], messages:[
    [1,"buyer","수입 도매용 용기 샘플 2개 견적을 주세요."],
    [2,"seller","샘플 2개에 20유로이며 내일 발송합니다."],
    [5,"buyer","샘플 확인 후 다음 주문도 관심이 있습니다. 일단 공장 방문을 준비할 수 있을까요? 발주 조건은 아직 미정입니다."],
    [6,"seller","방문 일정을 먼저 확인하겠습니다."]]},
  ...["키트","용기","상자","라벨"].map((product,i)=>({
    id:"follow-"+i,orders:[3],messages:[
      [1,"buyer","재판매 시장 시험에 쓸 "+product+" 샘플 한 세트를 구매합니다."],
      [2,"seller","한 세트는 20유로입니다. 내일 발송 가능합니다."],
      [7+i,"buyer","구매한 "+product+"의 다른 색상도 시험해 보고 싶습니다. 샘플 가격은 같나요?"]]
  })),
  // Two early but active buyers, one later reply, then a three-way tie at rank 10.
  ...["용기","상자","라벨","파우치","포장지","뚜껑"].map((product,i)=>({
    id:"quote-"+i, orders:[], deadline:true, messages:[
      [1,"buyer","자체 브랜드 제작용 "+product+" 500개를 6월 25일까지 받고 싶습니다. 견적과 납기를 알려 주세요."],
      [2,"seller","500개는 개당 2유로입니다. 6월 20일 출고할 수 있습니다."],
      ...(i<2?[[3,"buyer","인쇄 규격도 확인해 주세요."]]:[]),
      [[9,8,12,10,10,10][i],"buyer","포장 포함 총액과 운임도 알려 주세요."],
      [13,"seller","포장 포함 총액은 1000유로, 운임은 40유로입니다."]]
  })),
  ...["분말","오일"].map((item,i)=>({
    id:"quantity-only-"+i, orders:[], messages:[
      [1,"buyer","기업 구매팀에서 "+item+" 원료 80kg을 조달합니다. 단가를 알려 주세요. 일정은 정하지 않았습니다."],
      [2,"seller","80kg이면 kg당 3유로입니다."]]
  })),
  {id:"personal",orders:[],messages:[
    [1,"buyer","개인 소장용 한 개만 살 수 있을까요?"],
    [2,"seller","현재 한 개 판매는 어렵습니다."]]}
];

const at = day => new Date(Date.UTC(2025,4,day,3)).toISOString();
function fixture() {
  const db = empty("synthetic","rehearsal");
  const rows = {messages:[],orders:[],funds:[]};
  for (const {id:buyer, messages, orders} of cases) {
    for (const [day,role,body] of messages) {
      rows.messages.push({id:buyer+"-m"+day,buyer,at:at(day),role,format:"text",body});
    }
    orders.forEach((day,i) => {
      const order = buyer+"-o"+i;
      const common = {buyer,at:at(day),currency:"EUR",minor:i ? 600000 : 2000};
      rows.orders.push({...common,id:order,sample:i===0,bulk:i>0});
      rows.funds.push({...common,id:order+"-t",order,type:"payment"});
    });
  }
  for (const [kind,items] of Object.entries(rows)) {
    ingest(db,{customer:db.customer,account:db.account,kind,rows:items,
      from:"2025-05-01",to:"2025-05-31",observedAt:at(31),zone:"UTC"});
  }
  return db;
}

function syntheticJudge(db) {
  const fixtures = new Map(cases.map(c=>[c.id,c]));
  const byRef = new Map(current(db).map(e=>[e.ref,fixtures.get(e.buyer)]));
  return {model:"synthetic-v1",anonymize:text=>text,async decide({events}){
    const messages = events.filter(e=>e.kind==="messages");
    const sample = byRef.get(messages[0].ref);
    const paid = sample.orders.length>0;
    const qualified = sample.id!=="personal";
    const stages = [], signals = [];
    function add(stage,index,reason,verdict="confirmed"){
      stages.push({stage,ref:messages[index].ref,sentence:1,reason,verdict});
    }
    if (qualified) add(4,1,"구체 단가 제시");
    if (paid) {
      signals.push("후속 문의");
      add(7,2,"구매 후 재문의");
    } else if (qualified) {
      signals.push("구체 수량");
      if (sample.deadline) signals.push("시한");
    }
    if (sample.id==="bulk") add(8,2,"다음 도매 발주 조건 협의");
    if (sample.id==="visit") add(8,2,"방문 준비 단계","inferred");
    const purpose = sample.id==="bulk" || sample.deadline ? 0 : sample.id==="visit" ? 1 : paid ? 2 : 3;
    return {verdict:"confirmed",qualified,primary:qualified?purposes[purpose]:null,
      secondary:[],evidence:messages[0].ref,stages,signals,conditions:[],
      request:"",reply:"",summary:"",gap:"",next:""};
  }};
}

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
  const judge = amyJudge({model,launch,paid:false,route:"Hermes+Qoder",anonymize:text=>text});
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
  if (reviews.status==="연결 불가") {
    console.log(JSON.stringify({status:reviews.status}));
    process.exitCode=1;
    return;
  }
  const ranked = new Map(reviews.candidates.map(row=>[row.id,row]));
  const results = people.map(m=>({
    ...(ranked.has(m.id)?summarize(ranked.get(m.id)):{}),
    signals:m.label?.signals ?? [],
    case:ids.get(m.id),state:m.state,failureCode:m.failureCode,qualified:m.qualified,purchase:m.purchase,repeat:m.repeat,
    bulkVerdicts:m.label?.stages.filter(s=>s.stage===8).map(s=>s.verdict) ?? []
  }));
  console.log(JSON.stringify({
    status:reviews.status, warning:reviews.warning, target,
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
