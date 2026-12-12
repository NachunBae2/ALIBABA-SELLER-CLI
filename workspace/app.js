(() => {
  const $ = id => document.getElementById(id);
  const workspace = SellerDemo.create();
  const keys = [$('appKey'), $('appSecret')];
  const pages = document.querySelectorAll('nav a');
  const menu = $('menu');
  const question = $('question');
  const seller = $('seller');
  const history = $('history');
  const { fields } = SellerDemo;
  const editor = $('editor');
  const field = $('field');
  const choice = $('choice');
  let draft = null;

  function discard() {
    workspace.cancel();
    draft = null;
    if (editor.open) editor.close();
  }

  function scrub() {
    discard();
    $('applied').textContent = '';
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

  const label = (key, value) => fields[key].options[value];
  const path = graph => graph.nodes.map(node => node.label).join(' → ');
  for (const [id, spec] of Object.entries(fields)) field.add(new Option(spec.label, id));

  function showPreview(next) {
    draft = next;
    $('confirm').disabled = !draft;
    $('confirm').textContent = draft?.restore ? '복구 확정' : '확정';
    $('preview').textContent = !draft ? '미리보기 · 변경 항목과 값을 선택해 주세요.' :
      label(draft.field, draft.before) + ' → ' + label(draft.field, draft.value);
    if (draft?.field === 'flow' && draft.value !== 'none') {
      $('preview').textContent += ' · ' + path(SellerDemo.graph(draft.value)) + ' (발송 없음)';
    }
  }
  function loadChoices(restore = null) {
    if (!restore) workspace.cancel();
    showPreview(restore);
    choice.replaceChildren(new Option('값 선택', ''));
    choice.disabled = !field.value;
    if (!field.value) return;
    const current = workspace.settings().values[field.value];
    for (const [id, text] of Object.entries(fields[field.value].options)) {
      if (id !== current) choice.add(new Option(text, id));
    }
    if (restore) choice.value = restore.value;
    else $('preview').textContent = '현재 · ' + label(field.value, current);
  }
  function openDraft() {
    const state = workspace.settings();
    $('draftSeller').textContent = seller.selectedOptions[0].textContent + ' · 버전 ' + state.version + ' · 새로고침 시 초기화';
    $('restore').disabled = !state.canRestore;
    field.value = '';
    loadChoices();
    editor.showModal();
  }
  $('draft').addEventListener('click', openDraft);
  field.addEventListener('change', () => loadChoices());
  choice.addEventListener('change', () => showPreview(workspace.preview(field.value, choice.value)));
  $('restore').addEventListener('click', () => {
    const previous = workspace.restore();
    if (!previous) return;
    field.value = previous.field;
    loadChoices(previous);
  });
  $('cancel').addEventListener('click', discard);
  editor.addEventListener('cancel', discard);
  $('confirm').addEventListener('click', () => {
    if (!workspace.confirm(draft)) {
      showPreview(null);
      $('preview').textContent = '초안이 만료됐습니다. 다시 선택해 주세요.';
      return;
    }
    $('applied').textContent = fields[draft.field].label + ' · ' + label(draft.field, draft.value) +
      (draft.restore ? ' 복구 완료' : ' 적용 완료');
    discard();
    applySettings();
  });

  function applySettings() {
    const { values } = workspace.settings();
    const timezone = label('timezone', values.timezone);
    $('timezone').textContent = timezone;
    $('buyer-list').querySelector('p').textContent = label('buyer', values.buyer) + ' · 수집 전';
    $('product-data').querySelector('p').textContent = label('product', values.product) + ' · 노출·클릭·문의 수집 전';
    $('ads-data').querySelector('p').textContent = '캠페인별 ' + label('ads', values.ads) + ' · ' + timezone + ' · 읽기 전용';
    document.querySelector('[data-period="' + values.period + '"]').click();
    $('message-node').querySelector('.filters button').click();
  }

  for (const filters of document.querySelectorAll('.filters')) {
    for (const button of filters.children) {
      button.addEventListener('click', () => {
        for (const item of filters.children) item.setAttribute('aria-pressed', String(item === button));
        if (filters.parentElement.id === 'message-node') {
          const flow = button === filters.firstElementChild;
          const graph = workspace.settings().graph;
          if (flow && graph.nodes.length) {
            $('message-node').querySelector('h2').textContent = '문의 검토 (모의) · 발송 없음';
            $('message-node').querySelector('p').textContent = path(graph);
            return;
          }
          $('message-node').querySelector('h2').textContent = flow
            ? '설정된 메시지 흐름이 없습니다' : button.textContent + ' · 수집 전';
          $('message-node').querySelector('p').textContent = flow
            ? '등록된 노드와 연결 없음' : '대화 내역 미연결';
        } else {
          const timezone = label('timezone', workspace.settings().values.timezone);
          $('ops-data').querySelector('p').textContent = button.textContent + ' · ' + timezone + ' · 수집 전';
        }
      });
    }
  }
  function switchSeller() {
    scrub();
    workspace.select(seller.value);
    applySettings();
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
    if (topic === 'clarify') openDraft();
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
