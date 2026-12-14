// Keep only closed-set choices and simulated status, never input text or credentials.
const SellerDemo = (() => {
  const routes = ['chat', 'ops-data', 'buyer-list', 'message-node', 'product-data', 'ads-data', 'settings'];
  function route(hash) {
    return routes.find(id => hash === '#' + id) || 'chat';
  }
  const topics = Object.freeze({
    messages: ['미답변 문의를 확인해 줘', '대화 내역을 수집하기 전이라 미답변 문의를 확인할 수 없습니다.'],
    products: ['상품 현황을 알려 줘', '상품을 동기화하기 전이라 판매 상태를 확인할 수 없습니다.'],
    performance: ['이번 주 성과를 요약해 줘', '이번 주 성과 자료가 없습니다. 수집 전인 지표는 0으로 집계하지 않습니다.'],
    clarify: ['화면 설정 요청', '어떤 항목을 어떻게 바꿀까요? 선택하고 확정한 항목만 이 판매자에게 반영됩니다.'],
    general: ['기타 요청', '요청을 구분하지 못했습니다. 문의, 상품 현황, 주간 성과 중 무엇이 궁금한가요?'],
  });
  function intent(text) {
    if (/설정|변경|바꿔|바꾸|기간|광고|흐름|시간대|복구/.test(text)) return 'clarify';
    if (/문의|메시지|답변/.test(text)) return 'messages';
    if (/상품|재고/.test(text)) return 'products';
    if (/주간|주|성과|매출|실적/.test(text)) return 'performance';
    return 'general';
  }

  // Both editors select the same closed set; review and termination are not editable.
  const steps = Object.freeze({ draft: '응답 초안', summary: '문의 요약' });
  const branches = Object.freeze({ all: '모든 문의', product: '제품 지정 문의', repeat: '재문의' });
  const flows = new Map();
  const flowOptions = { none: '없음' };
  for (const [step, action] of Object.entries(steps)) {
    for (const [branch, condition] of Object.entries(branches)) {
      const id = branch === 'all' && step === 'draft' ? 'review' : branch + '-' + step;
      flows.set(id, Object.freeze({ step, branch }));
      flowOptions[id] = id === 'review' ? '문의 검토 (모의)' : condition + ' · ' + action;
    }
  }
  function flowId(step, branch) {
    for (const [id, spec] of flows) {
      if (spec.step === step && spec.branch === branch) return id;
    }
    return null;
  }
  const fields = Object.freeze({
    period: { label: 'Ops Data · 집계 기간', options: { week: '최근 7일', month: '최근 30일' } },
    buyer: { label: 'Buyer List · 문의 단계', options: { all: '모든 단계', new: '신규 문의', follow: '후속 응대' } },
    flow: { label: 'Message Node · 메시지 흐름', options: flowOptions },
    product: { label: 'Product Data · 제품', options: { all: '전체 제품', first: '모의 제품 01', second: '모의 제품 02' } },
    ads: { label: 'Ads Data · 광고 지표', options: { both: '비용·전환', cost: '비용', conversion: '전환' } },
    timezone: { label: 'Settings · 공통 시간대', options: { seoul: '서울 (KST)', utc: 'UTC' } },
  });
  for (const field of Object.values(fields)) {
    Object.freeze(field.options);
    Object.freeze(field);
  }

  function graph(flow) {
    if (!flows.has(flow)) return { nodes: [], edges: [] };
    const { step, branch } = flows.get(flow);
    const split = branch !== 'all';
    return {
      step, branch,
      nodes: [
        { id: 'start', kind: 'trigger', label: '문의 도착' },
        ...(split ? [{ id: 'condition', kind: 'condition', label: branches[branch] }] : []),
        { id: step, kind: step, label: steps[step] },
        { id: 'review', kind: 'review', label: '담당자 검토' },
        { id: 'end', kind: 'end', label: '종료' },
      ],
      edges: [
        { from: 'start', to: split ? 'condition' : step },
        ...(split ? [
          { from: 'condition', to: step, when: 'match' },
          { from: 'condition', to: 'review', when: 'default' },
        ] : []),
        { from: step, to: 'review' }, { from: 'review', to: 'end' },
      ],
    };
  }

  // Each load returns a page of stable demo row IDs and an explicit completion flag.
  function collectionSession() {
    const pages = new Map();
    let busy = false;
    function collection(tab) {
      const page = pages.get(tab);
      const rows = [...(page?.rows || [])];
      const state = !page ? 'uncollected' : !page.complete ? 'partial' : rows.length ? 'complete' : 'zero';
      const label = {
        uncollected: '미수집', partial: rows.length ? '부분 · ' + rows.length + '건' : '부분',
        complete: '수집 완료 · ' + rows.length + '건', zero: '실제 0건',
      }[state];
      return { state, label, rows };
    }
    async function collect(load) {
      if (busy) return;
      busy = true;
      try {
        await Promise.all(routes.map(async tab => {
          const prior = pages.get(tab);
          if (prior?.complete) return;
          if (!prior) pages.set(tab, null);
          try {
            const { rows, complete } = await load(tab, prior !== undefined);
            if (!Array.isArray(rows) || typeof complete !== 'boolean' ||
                !rows.every(id => typeof id === 'string' && id.length)) return;
            pages.set(tab, { complete, rows: new Set([...(prior?.rows || []), ...rows]) });
          } catch {
            // An unavailable page cannot establish zero or invalidate earlier rows.
          }
        }));
      } finally {
        busy = false;
      }
    }
    return { collection, collect, status: () => ({
      busy, started: pages.size > 0, done: routes.every(tab => pages.get(tab)?.complete),
    }) };
  }

  function create() {
    const sellers = new Map(['studio', 'market'].map(id => [id, {
      history: [], checked: false, version: 0, previous: null,
      values: { period: 'week', buyer: 'all', flow: 'none', product: 'all', ads: 'both', timezone: 'seoul' },
    }]));
    let current = sellers.get('studio');
    let session = collectionSession();
    let pending = null;
    function preview(field, value, restore = false) {
      pending = null;
      if (typeof field !== 'string' || !Object.hasOwn(fields, field) ||
          typeof value !== 'string' || !Object.hasOwn(fields[field].options, value) ||
          value === current.values[field]) return null;
      pending = Object.freeze({ field, value, before: current.values[field], version: current.version, restore });
      return pending;
    }
    return {
      select(id) {
        pending = null;
        if (!sellers.has(id)) throw new Error('등록되지 않은 데모 판매자');
        // Late promises can only update their detached session, even on A → B → A.
        if (current !== sellers.get(id)) session = collectionSession();
        current = sellers.get(id);
      },
      collection(tab) { return session.collection(tab); },
      collect(load) { return session.collect(load); },
      collectionStatus() { return session.status(); },
      view() {
        return { checked: current.checked, history: current.history.map(id => [...topics[id]]) };
      },
      settings() {
        return { values: { ...current.values }, version: current.version,
          canRestore: !!current.previous, canRestoreFlow: current.previous?.field === 'flow',
          graph: graph(current.values.flow) };
      },
      preview(field, value) { return preview(field, value); },
      cancel() { pending = null; },
      restore() {
        return preview(current.previous?.field, current.previous?.value, true);
      },
      confirm(draft) {
        if (!pending || draft !== pending || draft.version !== current.version) return false;
        current.previous = draft.restore ? null : { field: draft.field, value: draft.before };
        current.values[draft.field] = draft.value;
        current.version++;
        pending = null;
        return true;
      },
      ask(id) {
        if (!Object.hasOwn(topics, id) || typeof id !== 'string') throw new Error('잘못된 주제');
        current.history.push(id);
        if (current.history.length > 30) current.history.shift();
      },
      clear() { current.history = []; },
      check(key, secret) {
        current.checked = key === 'demo-app' && secret === 'demo-secret';
        return current.checked;
      },
    };
  }
  return { create, intent, route, fields, graph, flowId, steps, branches };
})();
