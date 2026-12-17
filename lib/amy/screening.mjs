// Only timestamped events in this member's validated snapshot earn points.
export const criteria = [
  ["purpose", "사업 목적 확인", 35],
  ["negotiation", "구체적 협의", 15],
  ["payment", "실결제", 20],
  ["response", "구매 후 반응", 10],
  ["bulk", "본 오더 논의", 10],
  ["repeat", "실재구매", 10]
];

const dated = event => event.ref && Number.isFinite(Date.parse(event.at));
const byId = (a,b) => String(a.id).localeCompare(String(b.id), "en");
function compareRank(a, b) {
  return b.score - a.score ||
    b.buyerMessageDays - a.buyerMessageDays ||
    (b.lastBuyerDate ?? "").localeCompare(a.lastBuyerDate ?? "") ||
    byId(a, b);
}

function scoreMember(member) {
  const {label, orders} = member;
  const confirmed = label?.verdict === "confirmed";
  const purpose = confirmed && member.qualified && label.primary && label.evidence
    ? [{ref:label.evidence, at:label.evidenceAt, reason:label.primary}] : [];

  // A stage may first be inferred and later confirmed. Preserve all confirmed
  // references, including ones after the first reach displayed in the funnel.
  const stage = n => confirmed ? (label.stages ?? [])
    .filter(e => e.stage === n && e.verdict === "confirmed" && dated(e))
    .map(({ref,at,sentence,reason}) => ({ref,at,sentence,reason})) : [];

  const paid = new Map();
  for (const order of orders) {
    if (!order.ref || !(order.balance > 0)) continue;
    const events = (order.events ?? []).filter(e => dated(e) && e.minor > 0 &&
      (e.type === "payment" || e.type === "receipt"));
    if (events.length) paid.set(order.ref, events.map(({ref,at,type}) => ({
      ref, at, order:order.ref, reason:type === "payment" ? "결제" : "수금"
    })));
  }
  const payments = [...paid.values()].flat();
  const evidence = {
    purpose:purpose.filter(dated),
    negotiation:stage(4),
    payment:payments,
    response:stage(7).filter(e => payments.some(p => Date.parse(p.at) < Date.parse(e.at))),
    bulk:stage(8),
    repeat:paid.size >= 2 ? payments : []
  };
  const points = criteria.map(([key, title, max]) => ({
    key, title, max, earned:evidence[key].length ? max : 0, evidence:evidence[key]
  }));
  const score = points.reduce((total, row) => total + row.earned, 0);
  return {score, points};
}

export function reviews(members) {
  const unique = new Map(members.map(m=>[m.id,m]));
  const eligible = [], pending = [];
  // Failed non-purchasers can also be missing from the union because qualification failed.
  for (const member of unique.values()) {
    if(member.reviewHold){
      pending.push({id:member.id,rank:"보류",status:"검토 필요",reviewHold:member.reviewHold});
      continue;
    }
    if (["미판정","실패","검토 필요"].includes(member.state)) {
      const unjudged=member.state==="미판정";
      pending.push({id:member.id, status:unjudged?"미판정":member.failureCode==="schema"?"검토 필요":"판정 실패", rank:"보류",
        failureCode:member.failureCode ?? (unjudged?"미판정":"원인 미확인")});
      continue;
    }
    if (member.qualified || member.purchase) eligible.push(member);
  }
  const failures=pending.filter(m=>!m.reviewHold);
  const holds=pending.length-failures.length;
  if (failures.length && failures.length===unique.size)
    return {status:"연결 불가", candidates:[], pending};
  const causes = Object.entries(Object.groupBy(failures,m=>m.failureCode))
    .map(([code,rows])=>code+" "+rows.length+"명").join(", ");
  const warning = [
    failures.length && `불완전(AI 판정 ${failures.length}명 실패: ${causes})`,
    holds && `항목 제외로 ${holds}명 보류 · 근거 검토 필요`
  ].filter(Boolean).join(" / ") || undefined;
  const candidates = eligible.map(m => {
    const priority = [...(m.repeat ? ["재결제"] : []), ...m.label?.signals ?? []];
    return {id:m.id, purchase:m.purchase, ordered:m.orders.length > 0,
      buyerMessageDays:m.buyerMessageDays ?? 0, lastBuyerDate:m.lastBuyerDate ?? null,
      priority, priorityScore:priority.length + Number(!!m.repeat)*2, ...scoreMember(m)};
  }).sort(compareRank);

  const distribution = Object.entries(Object.groupBy(candidates, c => c.score))
    .map(([score, group]) => ({score:Number(score), count:group.length}))
    .sort((a,b) => b.score - a.score);

  // Keep the original follow-up shortlist independent of the 100-point ranking.
  const priority = candidates.toSorted((a,b) => b.priorityScore - a.priorityScore || byId(a,b));
  const top = [
    ...priority.filter(c => c.purchase && c.priority.includes("후속 문의")).slice(0,5),
    ...priority.filter(c => !c.ordered && c.priority.includes("구체 수량") && c.priority.includes("시한")).slice(0,5)
  ];
  return {status:warning?"불완전":"완료", warning, pending, candidates, distribution, top10:candidates.slice(0,10), top};
}
