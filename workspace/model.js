// Store only closed-set intents and simulated status, never input text or credentials.
const SellerDemo = (() => {
  const topics = Object.freeze({
    messages: ['미답변 문의를 확인해 줘', '데모 받은편지함에 미답변 문의가 없습니다.'],
    products: ['상품 현황을 알려 줘', '상품을 동기화하기 전이라 판매 상태를 확인할 수 없습니다.'],
    performance: ['이번 주 성과를 요약해 줘', '이번 주 성과 자료가 없습니다. 수집 전인 지표는 0으로 집계하지 않습니다.'],
    general: ['판매 운영 요약', '데모에서는 문의, 상품 현황, 주간 성과를 살펴볼 수 있습니다.'],
  });
  function intent(text) {
    if (/문의|메시지|답변/.test(text)) return 'messages';
    if (/상품|재고/.test(text)) return 'products';
    if (/주간|주|성과|매출|실적/.test(text)) return 'performance';
    return 'general';
  }

  function create() {
    const sellers = new Map(['studio', 'market'].map(id => [id, {
      history: [], provider: 'openai', checked: false,
    }]));
    let current = sellers.get('studio');
    return {
      select(id) {
        if (!sellers.has(id)) throw new Error('등록되지 않은 데모 판매자');
        current = sellers.get(id);
      },
      view() {
        return { ...current, history: current.history.map(id => [...topics[id]]) };
      },
      ask(id) {
        if (!Object.hasOwn(topics, id) || typeof id !== 'string') throw new Error('잘못된 주제');
        current.history.push(id);
        if (current.history.length > 30) current.history.shift();
      },
      clear() { current.history = []; },
      provider(id) {
        if (id !== 'openai' && id !== 'anthropic') throw new Error('잘못된 제공자');
        current.provider = id;
        current.checked = false;
      },
      check(key, secret, api) {
        current.checked = key === 'demo-app' && secret === 'demo-secret' && api === 'demo-' + current.provider;
        return current.checked;
      },
    };
  }
  return { create, intent };
})();
