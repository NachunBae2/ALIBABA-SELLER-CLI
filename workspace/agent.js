(() => {
  const $ = id => document.getElementById(id);
  const create = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  // Keep raw HTML inert and prevent remote images from loading on render.
  const markdown = window.markdownit({ html: false, breaks: true });
  markdown.renderer.rules.image = (tokens, index) => markdown.utils.escapeHtml(tokens[index].content);
  markdown.validateLink = url => /^https?:\/\//i.test(url);
  markdown.renderer.rules.link_open = (tokens, index, options, env, renderer) => {
    tokens[index].attrSet('target', '_blank');
    tokens[index].attrSet('rel', 'noopener noreferrer');
    return renderer.renderToken(tokens, index, options);
  };
  const link = new URLSearchParams(location.hash.slice(1)).get('bridge') || sessionStorage.bridge;
  history.replaceState(null, '', '/');
  if (link) sessionStorage.bridge = link;
  const post = (route, body = {}) => fetch('/codex/' + route, {
    method: 'POST', headers: {
      'Content-Type': 'application/json', 'X-Seller-Bridge': link || '',
      'X-Seller-Device': localStorage.device || '',
    }, body: JSON.stringify(body),
  });
  const threads = JSON.parse(localStorage.sellerChats || '[]');
  const log = $('log'), question = $('question');
  let selected = threads[0], paired = false, busy = false, running;
  function save() {
    try { localStorage.sellerChats = JSON.stringify(threads); }
    catch { $('notice').textContent = '브라우저 저장 공간이 부족합니다.'; }
  }
  function settings(open) {
    $('chat').hidden = open;
    $('settings').hidden = !open;
    $('chatTab').setAttribute('aria-pressed', !open);
    $('settingsTab').setAttribute('aria-pressed', open);
    if (!open) log.scrollTop = log.scrollHeight;
  }
  $('chatTab').onclick = () => settings(false);
  $('settingsTab').onclick = $('access').onclick = () => settings(true);
  const sandbox = $('sandbox');
  sandbox.value = localStorage.sellerSandbox || 'danger-full-access';
  sandbox.onchange = () => {
    localStorage.sellerSandbox = sandbox.value;
    $('access').textContent = sandbox.selectedOptions[0].textContent + ' ▾';
  };
  sandbox.onchange();

  function controls() {
    $('pairing').hidden = paired;
    question.disabled = !paired || busy;
    $('send').disabled = question.disabled || !question.value.trim();
    $('send').hidden = busy;
    $('stop').hidden = !busy;
    $('stop').disabled = !running;
    sandbox.disabled = busy;
    for (const node of [$('list'), $('fresh'), $('clear'), ...$('recent').children]) node.disabled = busy || !paired;
  }
  async function status() {
    const response = await post('status');
    paired = response.ok;
    const seller = paired && (await response.json()).seller;
    $('connection').textContent = paired ? seller ? 'Alibaba 연결' : '기기 연결됨' : '연결 대기';
    $('state').textContent = (paired ? '로컬 브리지 연결됨' : '기기 연결 필요') +
      (seller ? ' · Alibaba OAuth 유효' : ' · Alibaba OAuth 미확인');
    if (paired) show(threads[0]);
    else controls();
  }
  $('pair').onclick = async () => {
    const label = crypto.randomUUID().slice(0, 6).toUpperCase();
    $('pair').disabled = true;
    $('notice').textContent = '화면 번호 ' + label + ' · 터미널 확인 대기 중';
    try {
      const response = await post('pair', { label });
      if (!response.ok) throw Error();
      localStorage.device = (await response.json()).device;
      await status();
      $('notice').textContent = '';
      question.focus();
    } catch { $('notice').textContent = '연결 실패 · 터미널에서 최신 링크를 확인하세요.'; }
    finally { $('pair').disabled = false; }
  };

  function menu() {
    $('recent').replaceChildren();
    $('list').replaceChildren(new Option('새 대화', '-1'));
    threads.forEach((thread, index) => {
      const title = thread.turns[0].question.slice(0, 60);
      const button = create('button', title);
      button.onclick = () => show(thread);
      button.setAttribute('aria-pressed', selected === thread);
      $('recent').append(button);
      $('list').add(new Option(title, index));
    });
    $('list').value = String(threads.indexOf(selected));
    controls();
  }
  function card(event) {
    const node = create('div', '', 'approval');
    const title = create('b', event.title);
    node.append(title, create('pre', event.preview));
    if (!event.id) {
      title.append(' · ' + (event.outcome || '종료됨'));
      return node;
    }
    for (const accept of [true, false]) {
      const button = create('button', accept ? '승인' : '거절', accept ? 'primary' : '');
      node.append(button);
      button.onclick = async () => {
        const buttons = node.querySelectorAll('button');
        buttons.forEach(b => b.disabled = true);
        try {
          const response = await post('decision', { id: event.id, accept });
          if (!response.ok) throw Error();
          event.outcome = accept ? '승인됨' : '거절됨';
          delete event.id;
          node.replaceWith(card(event));
        } catch { $('notice').textContent = '승인 처리 결과를 확인할 수 없습니다.'; }
      };
    }
    return node;
  }
  function renderTurn(turn) {
    const article = create('article');
    article.append(create('div', turn.question, 'user'), create('b', '◈  Codex'));
    log.append(article);
    const parts = new Map();
    const sources = new Map();
    function update(event) {
      if (event.type === 'approval') {
        article.append(card(event));
        return;
      }
      const tool = event.type === 'tool';
      const key = (tool ? 'tool' : 'text') + event.id;
      let part = parts.get(key);
      if (!part) {
        part = tool ? create('details') : create('div');
        if (!tool) part.className = 'answer';
        article.append(part);
        parts.set(key, part);
      }
      if (tool) {
        const status = ({ running: '실행 중', completed: '완료', failed: '실패' })[event.status] || event.status;
        const title = event.title.replace(/\s+/g, ' ').trim()
          .replace(/^node bin\/alibaba-seller\.mjs /, 'alibaba-seller ');
        const short = title.length > 60 ? title.slice(0, 59) + '…' : title;
        part.replaceChildren(create('summary', status + ' · ' + short),
          create('pre', [event.title, event.input, event.output].filter(Boolean).join('\n')));
      } else {
        const source = event.type === 'delta' ? (sources.get(key) || '') + event.text : event.text;
        sources.set(key, source);
        part.innerHTML = markdown.render(source);
      }
    }
    turn.events.forEach(update);
    return update;
  }
  function show(thread) {
    selected = thread;
    settings(false);
    menu();
    log.replaceChildren();
    if (!thread) log.append(create('h2', '무엇부터 살펴볼까요?'));
    else thread.turns.forEach(renderTurn);
    log.scrollTop = log.scrollHeight;
  }
  $('list').onchange = () => show(threads[$('list').value]);
  $('fresh').onclick = () => show();
  $('clear').onclick = () => {
    if (!confirm('브라우저 대화 내역을 모두 지울까요?')) return;
    threads.length = 0;
    save();
    show();
  };
  $('stop').onclick = async () => {
    $('stop').disabled = true;
    try { if (!(await post('stop', { id: running })).ok) throw Error(); }
    catch { $('notice').textContent = '중지 결과 미확인'; controls(); }
  };
  question.oninput = controls;
  question.onkeydown = event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      question.form.requestSubmit();
    }
  };
  question.form.onsubmit = async event => {
    event.preventDefault();
    if ($('send').disabled) return;
    busy = true;
    $('notice').textContent = '';
    if (!selected) {
      selected = { turns: [] };
      log.replaceChildren();
    } else threads.splice(threads.indexOf(selected), 1);
    threads.unshift(selected);
    const turn = { question: question.value, events: [] };
    question.value = '';
    selected.turns.push(turn);
    menu();
    const update = renderTurn(turn);
    log.scrollTop = log.scrollHeight;
    let done = false;
    function append(entry) {
      const follow = log.scrollHeight - log.clientHeight - log.scrollTop < 70;
      if (entry.type === 'approval') settings(false);
      const last = turn.events.at(-1);
      if (last && last.id === entry.id && last.type === 'delta' && entry.type === 'delta') {
        last.text += entry.text;
      } else if (entry.type === 'message' || entry.type === 'tool') {
        const index = turn.events.findIndex(e => e.id === entry.id &&
          (e.type === entry.type || (entry.type === 'message' && e.type === 'delta')));
        if (index < 0) turn.events.push(entry);
        else turn.events[index] = entry;
      } else turn.events.push(entry);
      update(entry);
      if (follow || entry.type === 'approval') log.scrollTop = log.scrollHeight;
    }
    try {
      const response = await post('turn', { question: turn.question, threadId: selected.threadId, sandbox: sandbox.value });
      if (!response.ok) {
        if (response.status === 403) paired = false;
        throw Error();
      }
      let buffer = '';
      for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
        const lines = (buffer + chunk).split('\n');
        buffer = lines.pop();
        for (const line of lines) {
          const entry = JSON.parse(line);
          if (entry.type === 'running') { running = entry.id; controls(); }
          else if (entry.type === 'thread') selected.threadId = entry.threadId;
          else if (entry.type === 'done') done = true;
          else if (entry.type === 'stopped') { append({ text: '중지됨' }); done = true; }
          else if (entry.type === 'error') throw Error();
          else append(entry);
        }
      }
      if (!done) throw Error();
    } catch { append({ text: '응답을 완료하지 못했습니다. Codex 로그인과 로컬 연결을 확인하세요.' }); }
    finally {
      for (const entry of turn.events) if (entry.type === 'approval') delete entry.id;
      busy = false;
      running = undefined;
      save();
      show(selected);
      question.focus();
    }
  };
  controls();
  status().catch(() => { $('notice').textContent = '브리지 연결 실패'; });
})();
