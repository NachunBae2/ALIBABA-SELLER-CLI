(() => {
  const $ = id => document.getElementById(id);
  const workspace = SellerDemo.create();
  const keys = [$('appKey'), $('appSecret')];
  const pages = document.querySelectorAll('nav a');
  const menu = $('menu');
  const question = $('question');
  const seller = $('seller');
  const history = $('history');

  function scrub() {
    for (const input of keys) input.value = '';
    question.value = '';
    $('send').disabled = true;
    $('notice').textContent = '';
  }

  function render() {
    const state = workspace.view();
    $('status').textContent = state.checked ? 'Alibaba 모의 확인' : 'Alibaba 미연결';
    $('context').textContent = seller.selectedOptions[0].textContent + ' · 판매 운영 데모';
    $('intro').hidden = state.history.length !== 0;
    history.hidden = !state.history.length;
    $('reset').hidden = $('chat').hidden || !state.history.length;
    history.replaceChildren();
    for (const pair of state.history) {
      for (const text of pair) {
        const line = document.createElement('p');
        line.textContent = text;
        history.append(line);
      }
    }
    history.scrollTop = history.scrollHeight;
  }

  function navigate() {
    scrub();
    menu.setAttribute('aria-expanded', 'false');
    const active = SellerDemo.route(location.hash);
    const title = document.querySelector('h1');
    for (const link of pages) {
      const id = link.hash.slice(1);
      $(id).hidden = id !== active;
      if (id === active) {
        link.setAttribute('aria-current', 'page');
        title.textContent = link.textContent;
      } else link.removeAttribute('aria-current');
    }
    render();
    title.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
  menu.addEventListener('click', () => {
    menu.setAttribute('aria-expanded', String(menu.getAttribute('aria-expanded') !== 'true'));
  });
  $('navigation').addEventListener('click', event => {
    if (event.target.closest('a')?.hash === location.hash) {
      event.preventDefault();
      navigate();
    }
  });
  window.addEventListener('hashchange', navigate);

  for (const filters of document.querySelectorAll('.filters')) {
    for (const button of filters.children) {
      button.addEventListener('click', () => {
        for (const item of filters.children) item.setAttribute('aria-pressed', String(item === button));
        if (filters.parentElement.id === 'message-node') {
          const flow = button === filters.firstElementChild;
          $('message-node').querySelector('h2').textContent = flow
            ? '설정된 메시지 흐름이 없습니다' : button.textContent + ' · 수집 전';
          $('message-node').querySelector('p').textContent = flow
            ? '등록된 노드와 연결 없음' : '대화 내역 미연결';
        } else {
          $('ops-data').querySelector('p').textContent = button.textContent + ' · 수집 전';
        }
      });
    }
  }
  function switchSeller() {
    scrub();
    workspace.select(seller.value);
    for (const first of document.querySelectorAll('.filters button:first-child')) first.click();
    render();
  }
  seller.addEventListener('change', switchSeller);
  $('fill').addEventListener('click', () => {
    scrub();
    $('appKey').value = 'demo-app';
    $('appSecret').value = 'demo-secret';
  });
  $('check').addEventListener('click', () => {
    const ok = workspace.check(...keys.map(input => input.value));
    scrub();
    render();
    $('notice').textContent = ok ? '모의 확인 완료 · 외부 연결 없음' : '테스트 값만 허용됩니다.';
  });

  function ask(topic) {
    workspace.ask(topic);
    scrub();
    render();
    question.focus();
  }
  for (const button of document.querySelectorAll('[data-topic]')) {
    button.addEventListener('click', () => ask(button.dataset.topic));
  }
  $('reset').addEventListener('click', () => {
    workspace.clear();
    scrub();
    render();
    question.focus();
  });
  question.addEventListener('input', () => { $('send').disabled = !question.value.trim(); });
  $('send').addEventListener('click', () => ask(SellerDemo.intent(question.value)));
  question.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      $('send').click();
    }
  });
  window.addEventListener('pagehide', scrub);
  window.addEventListener('pageshow', event => {
    if (event.persisted) {
      switchSeller();
      navigate();
    }
  });
  switchSeller();
  navigate();
})();
