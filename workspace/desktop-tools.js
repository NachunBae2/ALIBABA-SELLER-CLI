export const tools = [
  ["amy_morning_inbox", "아침 문의함", /문의함|신규 문의|inbox/i],
  ["amy_read", "대기 업무", /대기|밀린|할 일/],
  ["amy_weekly_brief", "주간 요약", /주간|이번 주|weekly/i],
  ["amy_ads_review", "광고 분석", /광고|ads/i],
  ["amy_sales_funnel", "판매 흐름", /전환|퍼널|판매 흐름|funnel/i],
  ["amy_case_review", "케이스 검토", /케이스|case_/i],
];
// Sidebar order, icon and page name. Case review opens from a pending item instead.
export const shortcuts = [["문의","msg"], ["대기 업무","list"], ["주간 요약","week"], ["광고","ad"], ["판매 흐름","flow"]];
export const drafts = [
  ["첫 답장", /답장|회신|reply/i, "문의 감사합니다. 필요한 수량과 배송지를 알려주세요."],
  ["자료 전달", /자료|문서|파일|document|file/i, "전달할 제품 자료와 수신자를 확인해 주세요."],
  ["견적", /견적|quote/i, "제품, 수량, 단가와 운임을 확인한 뒤 견적을 작성합니다."],
];
export function intent(text) {
  for (const id of text.match(/\bamy_\w+\b/gi) ?? []) {
    const named = tools.find(([name]) => name === id.toLowerCase());
    if (named) return named;
  }
  const write = /보내|만들|만드|작성|전달|전송|발송|생성|\b(?:send|create|make|draft|write|forward)\b/i;
  const read = /조회|이력|목록|보여|확인|내역|현황|상태|\b(?:show|list|history|review)\b/i;
  if (write.test(text) && !read.test(text)) {
    const draft = [drafts[2], drafts[0], drafts[1]].find(([,pattern]) => pattern.test(text));
    if (draft) return draft;
  }
  return tools.find(([, ,pattern]) => pattern.test(text));
}

export function parameters(name, text, now = new Date()) {
  if (name === "amy_case_review") return {case_id: text.match(/\bcase_[0-9a-f]{16}\b/)?.[0]};
  if (name === "amy_read" || name === "amy_sales_funnel") return {};
  const end = new Intl.DateTimeFormat("sv-SE", {timeZone:"America/Los_Angeles"}).format(now);
  const start = new Date(Date.parse(end) - 6 * 86400000).toISOString().slice(0, 10);
  return {start, end};
}

export function approvalStep(state) {
  return new Map([["미리보기","승인 대기"], ["승인 대기","최종 확인"], ["최종 확인","모의 완료"]]).get(state);
}
