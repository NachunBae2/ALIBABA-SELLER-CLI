(() => {
  const $ = id => document.getElementById(id);
  const workspace = SellerDemo.create();
  const keys = [$('appKey'), $('appSecret'), $('apiKey')];
  const pages = document.querySelectorAll('nav button');
  const question = $('question');
  const seller = $('seller');
  const provider = $('provider');
  const history = $('history');

  function scrub() {
    for (const input of keys) input.value = '';
    question.value = '';
    $('send').disabled = true;
    $('notice').textContent = '';
  }

  function render() {
    const state = workspace.view();
    provider.value = state.provider;
    $('status').textContent = state.checked ? '모의 확인 완료' : '모의 연결 전';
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

  for (const button of pages) {
    button.addEventListener('click', () => {
      scrub();
      for (const item of pages) {
        if (item === button) item.setAttribute('aria-current', 'page');
        else item.removeAttribute('aria-current');
        $(item.dataset.page).hidden = item !== button;
      }
      document.querySelector('h1').textContent = button.textContent;
      render();
      document.querySelector('h1').focus();
    });
  }

  for (const filters of document.querySelectorAll('.filters')) {
    for (const button of filters.children) {
      button.addEventListener('click', () => {
        for (const item of filters.children) item.setAttribute('aria-pressed', String(item === button));
        if (filters.parentElement.id === 'messages') {
          $('messages').querySelector('h2').textContent = button === filters.firstElementChild
            ? '받은 메시지가 없습니다' : '미답변 문의가 없습니다';
        } else {
          $('dashboard').querySelector('p').textContent = button.textContent + ' · 수집 전';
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
  provider.addEventListener('change', () => {
    scrub();
    workspace.provider(provider.value);
    render();
  });
  $('fill').addEventListener('click', () => {
    scrub();
    $('appKey').value = 'demo-app';
    $('appSecret').value = 'demo-secret';
    $('apiKey').value = 'demo-' + provider.value;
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
  window.addEventListener('pageshow', switchSeller);
  switchSeller();
})();
