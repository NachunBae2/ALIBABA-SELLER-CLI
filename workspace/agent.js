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
  if (typeof markdown.parse === 'function') {
    const parseMarkdown = markdown.parse.bind(markdown);
    markdown.parse = (source, env) => {
      const tokens = parseMarkdown(source, env);
      for (const token of tokens) {
        if (!token.attrs?.some(attr => attr[0] === 'style')) continue;
        const style = token.attrs.find(attr => attr[0] === 'style')[1];
        token.attrs = token.attrs.filter(attr => attr[0] !== 'style');
        const align = /text-align:\s*(left|center|right)/.exec(style);
        if (align) {
          const existing = token.attrs.find(attr => attr[0] === 'class')?.[1] ?? '';
          token.attrs = token.attrs.filter(attr => attr[0] !== 'class');
          token.attrs.push(['class', `${existing} md-align-${align[1]}`.trim()]);
        }
      }
      return tokens;
    };
  }
  markdown.renderer.rules.image = (tokens, index) => markdown.utils.escapeHtml(tokens[index].content);
  markdown.validateLink = url => /^https?:\/\//i.test(url);
  markdown.renderer.rules.link_open = (tokens, index, options, env, renderer) => {
    tokens[index].attrSet('target', '_blank');
    tokens[index].attrSet('rel', 'noopener noreferrer');
    return renderer.renderToken(tokens, index, options);
  };
  function icon(name, size = '') {
    const node = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const use = document.createElementNS(node.namespaceURI, 'use');
    node.setAttribute('class', ('i ' + size).trim());
    node.setAttribute('aria-hidden', 'true');
    use.setAttribute('href', '#i-' + name);
    node.append(use);
    return node;
  }
  const link = new URLSearchParams(location.hash.slice(1)).get('bridge');
  history.replaceState(null, '', '/');
  sessionStorage.removeItem('bridge');
  localStorage.removeItem('device');
  const post = (route, body = {}) => fetch('/codex/' + route, {
    method: 'POST', headers: {
      'Content-Type': 'application/json', ...(route === 'pair' && { 'X-Seller-Bridge': link }),
    }, body: JSON.stringify(body),
  });
  const threads = JSON.parse(localStorage.sellerChats || '[]');
  const log = $('log'), question = $('question');
  let selected, viewName, menuThread, paired = false, busy = false, running, all = false;
  let bound = '', binding = false;
  let saveTimer;
  function save() {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    try { localStorage.sellerChats = JSON.stringify(threads); }
    catch { $('notice').textContent = '브라우저 저장 공간이 부족합니다.'; }
  }
  // Bound the unsaved interval even when deltas arrive continuously.
  function scheduleSave() {
    saveTimer ??= setTimeout(save, 250);
  }
  function flush() {
    if (saveTimer !== undefined) save();
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });
  window.addEventListener('pagehide', flush);
  window.addEventListener('beforeunload', flush);

  function closeApprovals(turn) {
    for (const entry of turn.events) if (entry.type === 'approval') delete entry.id;
  }
  const interrupted = threads.find(thread => thread.turns.at(-1)?.inProgress);
  if (interrupted) {
    const turn = interrupted.turns.at(-1);
    delete turn.inProgress;
    turn.interrupted = true;
    closeApprovals(turn);
    save();
  }
  function controls() {
    question.disabled = !paired || busy || !bound || $('account').value !== bound;
    $('send').disabled = question.disabled || !question.value.trim();
    $('send').hidden = busy;
    $('stop').hidden = !busy;
    $('stop').disabled = !running;
    for (const node of document.querySelectorAll('select, #recent button, #fresh, #attach, #drafts button, #options, #title, #threadMore, #cards button')) {
      node.disabled = busy || !paired || !bound;
    }
    if (!selected) $('title').disabled = true;
    // The read shortcuts explain a missing account themselves, so only a running task blocks them.
    for (const node of document.querySelectorAll('#quick button')) node.disabled = busy || !$('confirm').hidden;
    $('account').disabled = !paired || binding || Boolean(bound) || $('account').options.length < 2;
    $('accountPick').disabled = $('account').disabled;
    $('accountPick').replaceChildren(create('span', bound || '계정 선택'), ...(bound ? [] : [icon('fold', 's16')]));
    $('accountMark').textContent = bound.slice(0, 1) || '?';
  }
  async function status() {
    if (link && !(await post('pair')).ok) throw Error();
    const response = await post('status');
    if (!response.ok) throw Error();
    const { accounts, account } = await response.json();
    $('account').add(new Option('계정 선택', ''));
    for (const key of accounts) $('account').add(new Option(key, key));
    bound = accounts.includes(account) ? account : '';
    $('account').value = bound;
    paired = true;
    if (bound) {
      $('account').amyBound = bound;
      $('account').dispatchEvent(new Event('amy-bound'));
    }
    if (!bound) $('notice').textContent = accounts.length ? '계정을 먼저 고르세요. 앱을 재시작할 때까지 고정됩니다.' : '등록된 계정이 없습니다. 계정을 설정하고 Amy를 다시 열어 주세요.';
    show(bound && interrupted?.account === bound ? interrupted : undefined);
    setInterval(() => post('status').catch(() => {}), 300000);
  }
  $('filter').oninput = () => menu();
  $('all').onclick = () => { all = !all; menu(); };
  $('allResults').onclick = () => {
    all = true;
    $('filter').value = '';
    menu();
    showSide();
    foldRecent(false);
    $('recent').children[0]?.children[0].focus();
  };
  const modelName = () => $('model').value || '기본 모델';
  function options() {
    $('options').replaceChildren(create('span', modelName()),
      ...($('effort').value ? [create('em', $('effort').selectedOptions[0].textContent)] : []));
    $('options').setAttribute('aria-label', '모델 ' + modelName());
    for (const item of $('modelList').children) item.setAttribute('aria-checked', String(item.modelValue === $('model').value));
  }
  for (const option of $('model').options ?? []) {
    const item = create('button', '', 'mi'), label = create('span', option.textContent);
    item.type = 'button';
    item.modelValue = option.value;
    item.setAttribute('role', 'radio');
    if (!option.value) label.append(create('small', 'Codex 설정에 정한 모델을 씁니다.'));
    item.append(label, icon('check'));
    item.onclick = () => { $('model').value = option.value; options(); };
    $('modelList').append(item);
  }
  $('effort').onchange = options;
  options();
  $('attach').onclick = () => $('fileInput').click();
  $('fileInput').onchange = async e => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    const text = file.size <= 64000 && /\.(txt|md|csv|json)$/i.test(file.name)
      ? '\n[' + file.name + ']\n' + await file.text() : '';
    if (!text || question.value.length + text.length > question.maxLength) {
      $('notice').textContent = '텍스트 파일만 질문과 합쳐 16,000자까지 첨부할 수 있습니다.';
      return;
    }
    question.value += text;
    controls();
    question.focus();
  };
  const title = thread => thread.title || thread.turns[0].question.trim().replace(/\s+/g, ' ').slice(0, 42);
  function dated(at) {
    return at ? new Date(at).toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' }) : '';
  }
  function open(thread) {
    if (thread !== selected) {
      $('recent').dispatchEvent(new Event('thread-change'));
      show(thread);
    } else {
      if (!$('amy').hidden) $('analysisTab').click();
      closeDrawer();
    }
  }
  // Newest three saved conversations, previewed from their own question and answer text.
  function results(mine) {
    $('results').hidden = !mine.length;
    $('allResults').hidden = mine.length <= 3;
    $('cards').replaceChildren(...mine.slice(0, 3).map(thread => {
      const turn = thread.turns.at(-1), text = turn?.events.findLast(event => event.text)?.text;
      const item = create('button', '', text ? 'result' : 'result quiet');
      const page = create('div', '', 'page'), body = create('div'), caption = create('span', '', 'caption');
      renderMarkdown(body, (text || '저장된 답변이 없습니다.').slice(0, 600));
      page.setAttribute('inert', '');
      page.setAttribute('aria-hidden', 'true');
      page.append(create('b', title(thread)), body);
      caption.append(create('span', title(thread)), create('time', dated(turn?.end || turn?.start)));
      item.type = 'button';
      item.append(page, caption);
      item.onclick = () => open(thread);
      return item;
    }));
  }
  // Keep shortcut reads scoped to the chat even while startView clears selected.
  const readScopes = new WeakMap();
  function menu() {
    if (selected) {
      if (!readScopes.has(selected)) readScopes.set(selected, {});
      window.readScope = readScopes.get(selected);
    }
    const mine = threads.filter(thread => bound && thread.account === bound);
    $('title').textContent = selected ? title(selected) : viewName || '새 작업';
    $('threadMore').hidden = !selected;
    question.placeholder = selected || viewName ? '답글' : '오늘 어떤 업무를 맡길까요?';
    $('recent').replaceChildren();
    const search = $('filter').value.trim().toLowerCase();
    const matches = mine.filter(thread => title(thread).toLowerCase().includes(search));
    $('all').hidden = matches.length <= 8;
    $('all').textContent = all ? '접기' : '모두 보기';
    $('noRecent').hidden = Boolean(matches.length);
    $('noRecent').textContent = search ? '검색과 맞는 작업이 없습니다.' : '저장된 작업이 없습니다.';
    for (const thread of matches.slice(0, all ? undefined : 8)) {
      const row = create('div', '', selected === thread ? 'row active' : 'row');
      const button = create('button', title(thread)), more = create('button', '', 'more');
      button.onclick = () => open(thread);
      more.append(icon('dots'));
      more.setAttribute('aria-label', title(thread) + ' 옵션');
      more.setAttribute('aria-haspopup', 'menu');
      more.setAttribute('aria-expanded', 'false');
      more.setAttribute('data-menu', 'threadMenu');
      more.onclick = () => { menuThread = thread; };
      if (selected === thread) button.setAttribute('aria-current', 'page');
      row.append(button, more);
      $('recent').append(row);
    }
    results(mine);
    controls();
  }
  function rename(thread) {
    const name = prompt('작업 이름', title(thread))?.trim();
    if (name) { thread.title = name.slice(0, 80); save(); menu(); }
  }
  $('threadMore').onclick = () => { menuThread = selected; };
  $('title').onclick = () => { if (selected) rename(selected); };
  $('rename').onclick = () => rename(menuThread);
  $('remove').onclick = () => {
    if (!confirm('이 브라우저에서 작업을 삭제할까요?')) return;
    threads.splice(threads.indexOf(menuThread), 1);
    save();
    if (menuThread === selected) {
      $('recent').dispatchEvent(new Event('thread-change'));
      show();
    } else menu();
  };
  function card(event) {
    const node = create('div', '', 'approval');
    const title = create('b', event.title);
    node.append(title);
    const preview = create('pre', event.preview);
    if (event.summary) {
      const details = create('details');
      details.append(create('summary', '원문 명령'), preview);
      node.append(create('div', event.summary), details);
    } else node.append(preview);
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
        } catch {
          if (!event.outcome) $('notice').textContent = '승인 처리 결과를 확인할 수 없습니다.';
        }
      };
    }
    return node;
  }
  function renderMarkdown(part, source) {
    if (typeof markdown.render === 'function') part.innerHTML = markdown.render(source);
    else part.textContent = String(source ?? '');
    for (const table of part.querySelectorAll?.('table') ?? []) {
      const box = create('div', '', 'answer-table');
      table.replaceWith(box);
      box.append(table);
    }
  }
  // A copy control shared by saved answers and read results.
  function copyButton(text) {
    const copy = create('button', '', 'ib small');
    copy.type = 'button';
    copy.title = '답변 복사';
    copy.setAttribute('aria-label', '답변 복사');
    copy.append(icon('copy', 's16'));
    copy.onclick = async () => {
      let done = '복사됨';
      try { await navigator.clipboard.writeText(text()); } catch { done = '복사 실패'; }
      copy.replaceChildren(create('span', done));
      setTimeout(() => copy.replaceChildren(icon('copy', 's16')), 2000);
      return done;
    };
    return copy;
  }
  const isFailure = text => /^(응답을 완료하지 못했습니다|기기 연결이 만료되었습니다|이 대화는 현재 연결에서|연결 계정이 다릅니다)/.test(text || '');
  const verbs = { shop: '조회 명령 실행', file: '파일 변경', web: '웹 확인', cmd: '명령 실행' };
  function renderTurn(turn) {
    const article = create('article');
    const stamp = (at, dateStyle) => at ? new Date(at).toLocaleString('ko-KR', { dateStyle, timeStyle:'short' }) : '';
    const steps = create('details', '', busy ? 'steps run' : 'steps'), heading = create('summary');
    const label = create('span'), panel = create('div', '', 'pn');
    heading.append(label, icon('next', 's12'));
    steps.append(heading, panel);
    steps.open = busy;
    function tick() {
      if (turn.interrupted) {
        label.textContent = '중단됨(새로고침)';
        return;
      }
      const seconds = Math.floor(((turn.end || Date.now()) - turn.start) / 1000) || 0;
      const count = turn.events.filter(event => event.type === 'tool').length;
      const phase = count ? '도구 ' + count + '개' : busy ? '생각 중…' : '작업 완료';
      label.textContent = phase + ' · ' + seconds + '초';
    }
    tick();
    const timer = busy ? setInterval(tick, 1000) : undefined;
    article.append(create('div', turn.question, 'user'), create('time', stamp(turn.start, 'medium')), steps);
    const parts = new Map();
    const approvals = new Map();
    const sources = new Map();
    function update(event) {
      if (event.type === 'approval') {
        const node = card(event);
        if (event.id) approvals.set(event.id, { event, node });
        article.append(node);
        return;
      }
      if (event.type === 'decision') {
        const pending = approvals.get(event.id);
        if (pending) {
          pending.event.outcome = event.accept ? '승인됨' : '거절됨';
          delete pending.event.id;
          pending.node.replaceWith(card(pending.event));
          approvals.delete(event.id);
        }
        return;
      }
      const tool = event.type === 'tool';
      const key = (tool ? 'tool' : 'text') + event.id;
      let part = parts.get(key);
      if (!part) {
        part = tool ? create('details') : create('div');
        if (!tool) part.className = 'answer';
        (tool ? panel : article).append(part);
        parts.set(key, part);
      }
      if (tool) {
        const title = event.title.replace(/\s+/g, ' ').trim()
          .replace(/^node bin\/alibaba-seller\.mjs /, 'alibaba-seller ');
        const summary = create('summary');
        const kind = /alibaba-seller/.test(title) ? 'shop' : event.kind === 'fileChange' ? 'file'
          : /browser|playwright|webSearch/i.test(title + event.kind) ? 'web' : 'cmd';
        const suffix = { running: ' 중', completed: '함' }[event.status] ?? '';
        summary.append(create('span', verbs[kind] + suffix), create('q', title),
          ...(suffix ? [] : [create('span', event.status === 'failed' ? '실패' : event.status, 'bad')]), icon('next', 's12'));
        part.replaceChildren(summary,
          create('pre', [event.title, event.input, event.output].filter(Boolean).join('\n')));
      } else {
        const source = event.type === 'delta' ? (sources.get(key) || '') + event.text : event.text;
        sources.set(key, source);
        renderMarkdown(part, source);
        part.classList?.toggle?.('error', event.type !== 'delta' && isFailure(event.text));
      }
    }
    turn.events.forEach(update);
    if (!busy && (sources.size || turn.interrupted)) {
      const meta = create('div', '', 'meta');
      if (sources.size) meta.append(copyButton(() => [...sources.values()].join('\n')));
      if (turn === selected?.turns.at(-1) && (turn.interrupted || turn.events.some(event => event.text === '중지됨' || isFailure(event.text)))) {
        const retry = create('button', '', 'pb retry');
        retry.type = 'button';
        retry.append(icon('redo', 's16'), create('span', '다시 시도'));
        retry.onclick = () => {
          if (question.disabled) return;
          question.value = turn.question;
          controls();
          question.form.requestSubmit();
        };
        meta.append(retry);
      }
      meta.append(create('time', stamp(turn.end)));
      article.append(meta);
    }
    return { article, update, timer };
  }
  function atBottom() {
    $('toBottom').hidden = !(log.scrollHeight - log.clientHeight - log.scrollTop > 40);
    $('copyLast').hidden = !log.querySelector?.('.meta [aria-label="답변 복사"]');
  }
  function toEnd() {
    log.scrollTop = log.scrollHeight;
    atBottom();
  }
  log.onscroll = atBottom;
  $('toBottom').onclick = toEnd;
  $('copyLast').onclick = async () => {
    const label = $('copyLast').children[1];
    label.textContent = await [...log.querySelectorAll('.meta [aria-label="답변 복사"]')].at(-1).onclick();
    setTimeout(() => { label.textContent = '답변 복사'; }, 2000);
  };
  // The first screen and the conversation share one composer; this class is the only switch.
  function starter(visible) {
    $('assistant').classList?.toggle('has-starter', visible);
  }
  function show(thread, keepReadScope = false) {
    if (!thread && !keepReadScope) window.readScope = undefined;
    if (!$('amy').hidden) window.dispatchEvent(new Event('amy-close'));
    selected = thread;
    viewName = undefined;
    closeDrawer();
    if (thread?.account !== undefined) $('account').value = thread.account;
    question.value = '';
    menu();
    log.replaceChildren(...(thread ? thread.turns.map(turn => renderTurn(turn).article) : []));
    starter(!thread);
    toEnd();
  }
  // Read results open a conversation view without creating a saved chat.
  window.startView = () => {
    const draft = question.value;
    show(undefined, true);
    question.value = draft;
    controls();
  };
  window.openView = name => {
    viewName = name;
    starter(false);
    menu();
  };
  window.copyButton = copyButton;
  window.toEnd = toEnd;
  $('fresh').onclick = () => { question.value = ''; show(); question.focus(); };
  $('account').onchange = async () => {
    const account = $('account').value;
    if (!paired || bound || binding || !account) {
      $('account').value = bound;
      return;
    }
    binding = true;
    controls();
    try {
      const response = await post('bind', { account });
      if (!response.ok) throw Error();
      const result = await response.json();
      if (result.account !== account) throw Error();
      bound = account;
      $('account').amyBound = bound;
      $('account').dispatchEvent(new Event('amy-bound'));
      $('notice').textContent = '';
    } catch {
      $('notice').textContent = '계정 선택을 저장하지 못했습니다. 화면을 새로고침하세요.';
    } finally {
      binding = false;
      $('account').value = bound;
      menu();
    }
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
      if (!event.repeat) question.form.requestSubmit();
    }
  };
  question.form.onsubmit = async event => {
    event.preventDefault();
    if ($('send').disabled) return;
    if (!bound || $('account').value !== bound) {
      $('notice').textContent = '작업할 셀러 계정을 선택하세요.';
      $('account').focus();
      return;
    }
    busy = true;
    $('notice').textContent = '';
    if (!selected) {
      $('recent').dispatchEvent(new Event('new-chat'));
      selected = { turns: [], account: $('account').value };
    } else threads.splice(threads.indexOf(selected), 1);
    threads.unshift(selected);
    const turn = { start: Date.now(), question: question.value, events: [], inProgress: true };
    question.value = '';
    selected.turns.push(turn);
    save();
    menu();
    starter(false);
    // Only the superseded chat answer loses its retry; read results keep their own.
    for (const node of log.querySelectorAll?.('article:not(.tool-card) .retry') ?? []) node.remove();
    const { article, update, timer } = renderTurn(turn);
    log.append(article);
    toEnd();
    let done = false;
    function append(entry) {
      const follow = log.scrollHeight - log.clientHeight - log.scrollTop < 70;
      if (entry.type === 'approval') closeDrawer();
      const last = turn.events.at(-1);
      if (last && last.id === entry.id && last.type === 'delta' && entry.type === 'delta') {
        last.text += entry.text;
      } else if (entry.type === 'message' || entry.type === 'tool') {
        const index = turn.events.findIndex(e => e.id === entry.id &&
          (e.type === entry.type || (entry.type === 'message' && e.type === 'delta')));
        if (index < 0) turn.events.push(entry);
        else turn.events[index] = entry;
      } else turn.events.push(entry);
      scheduleSave();
      update(entry);
      if (follow || entry.type === 'approval') toEnd();
    }
    try {
      const response = await post('turn', { question: turn.question, threadId: selected.threadId, permission: $('permission').value,
        account: $('account').value, model: $('model').value, effort: $('effort').value });
      if (!response.ok) {
        if (response.status === 403) {
          const refusal = await response.json().catch(() => ({}));
          if (refusal.error === 'thread_mismatch') {
            append({ text: '이 대화는 현재 연결에서 이어갈 수 없습니다. 새 대화를 시작하세요.' });
          } else if (refusal.error === 'account_mismatch') {
            append({ text: '연결 계정이 다릅니다. 계정 설정을 확인하고 Amy를 다시 열어 주세요.' });
          } else {
            paired = false;
            append({ text: '기기 연결이 만료되었습니다. Amy를 다시 열어 주세요.' });
          }
          return;
        }
        throw Error();
      }
      let buffer = '';
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      try {
        while (true) {
          const { done: streamDone, value: chunk } = await reader.read();
          if (streamDone) break;
          const lines = (buffer + chunk).split('\n');
          buffer = lines.pop();
          for (const line of lines) {
            const entry = JSON.parse(line);
            if (entry.type === 'running') { running = entry.id; controls(); }
            else if (entry.type === 'thread') {
              selected.threadId = entry.threadId;
              save();
            } else if (entry.type === 'decision') {
              update(entry);
              scheduleSave();
            } else if (entry.type === 'done') {
              if (entry.denied && !turn.events.some(e => e.outcome === '거절됨')) {
                append({ type: 'message', id: 'denied', text: '승인 조건을 충족하지 않아 작업을 중지했습니다.' });
              }
              done = true;
            }
            else if (entry.type === 'stopped') { append({ text: '중지됨' }); done = true; }
            else if (entry.type === 'error') throw Error();
            else append(entry);
          }
        }
      } catch (error) {
        try { await reader.cancel(); } catch { /* Preserve the original stream error. */ }
        throw error;
      } finally {
        reader.releaseLock();
      }
      if (!done) throw Error();
    } catch { append({ text: '응답을 완료하지 못했습니다. Codex 로그인과 로컬 연결을 확인하세요.' }); }
    finally {
      closeApprovals(turn);
      clearInterval(timer);
      delete turn.inProgress;
      turn.end = Date.now();
      busy = false;
      running = undefined;
      save();
      // Swap only this turn so read results in the same view stay on screen.
      const finished = renderTurn(turn).article;
      log.replaceChildren(...[...log.children].map(node => node === article ? finished : node));
      menu();
      toEnd();
      question.focus();
    }
  };
  const shade = $('shade'), closeMenu = $('closeMenu'), menuButton = $('menu');
  let drawerFocus = null;
  function setDrawer(open, restoreFocus = true) {
    if (!shade) return;
    const wasOpen = !shade.hidden;
    if (open === wasOpen) return;
    shade.hidden = !open;
    const sidebar = document.querySelector?.('aside');
    const mainEl = document.querySelector?.('main');
    if (open) {
      drawerFocus = document.activeElement || menuButton;
      sidebar?.setAttribute?.('role', 'dialog');
      sidebar?.setAttribute?.('aria-modal', 'true');
      mainEl?.setAttribute?.('inert', '');
      closeMenu?.focus?.();
    } else {
      sidebar?.removeAttribute?.('role');
      sidebar?.removeAttribute?.('aria-modal');
      mainEl?.removeAttribute?.('inert');
      const target = drawerFocus && drawerFocus.isConnected !== false ? drawerFocus : menuButton;
      if (restoreFocus) target?.focus?.();
      drawerFocus = null;
    }
  }
  function openDrawer() { setDrawer(true); }
  function closeDrawer(restoreFocus = true) { setDrawer(false, restoreFocus); }
  function trapDrawerFocus(event) {
    if (event.key !== 'Tab' || !shade || shade.hidden) return;
    const sidebar = document.querySelector?.('aside');
    if (!sidebar) return;
    const list = [...sidebar.querySelectorAll('button, a[href], input, select, textarea, summary, [tabindex]:not([tabindex="-1"])')]
      .filter(node => !node.disabled && !node.hidden && node.getClientRects?.().length);
    if (!list.length) { event.preventDefault?.(); closeMenu?.focus?.(); return; }
    const first = list[0], last = list.at(-1), active = document.activeElement;
    if (!sidebar.contains?.(active)) {
      event.preventDefault?.();
      (event.shiftKey ? last : first).focus?.();
    } else if (event.shiftKey && active === first) {
      event.preventDefault?.();
      last.focus?.();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault?.();
      first.focus?.();
    }
  }
  window.closeDrawer = closeDrawer;
  const narrow = () => Boolean(window.matchMedia?.('(max-width: 767px)').matches);
  function showSide() {
    document.body?.classList?.remove('side-closed');
    if (narrow()) openDrawer();
  }
  window.openAccount = () => {
    if ($('account').disabled) return;
    showSide();
    $('account').focus();
    try { $('account').showPicker(); } catch { /* The focused select is still usable from the keyboard. */ }
  };
  if (menuButton) menuButton.onclick = () => { showSide(); if (!narrow()) $('collapse').focus(); };
  $('collapse').onclick = () => { document.body.classList.add('side-closed'); menuButton.focus(); };
  function foldRecent(closed) {
    $('recentBox').hidden = closed;
    $('recentFold').setAttribute('aria-expanded', String(!closed));
  }
  $('recentFold').onclick = () => foldRecent(!$('recentBox').hidden);
  // Menus: one open at a time, positioned against the control that opened them.
  let opener;
  function closeMenus(focus) {
    if (!opener) return;
    const from = opener, box = $(from.dataset.menu);
    opener = undefined;
    box.hidden = true;
    box.removeAttribute('style');
    from.setAttribute('aria-expanded', 'false');
    if (focus) from.focus();
  }
  const menuItems = () => [...$(opener.dataset.menu).querySelectorAll('button:enabled, select:enabled')]
    .filter(node => node.getClientRects().length);
  function openMenu(from) {
    closeMenus();
    if (from.dataset.menu === 'accountMenu') {
      $('accountMenu').replaceChildren(...[...$('account').options].filter(option => option.value).map(option => {
        const item = create('button', option.value, 'mi');
        item.type = 'button';
        item.setAttribute('role', 'menuitem');
        item.onclick = () => { $('account').value = option.value; $('account').dispatchEvent(new Event('change')); };
        return item;
      }));
    }
    const box = $(from.dataset.menu), anchor = from.getBoundingClientRect();
    opener = from;
    box.hidden = false;
    from.setAttribute('aria-expanded', 'true');
    const x = from.dataset.at === 'right' ? anchor.right - box.offsetWidth : anchor.left;
    const below = anchor.bottom + 4;
    const y = below + box.offsetHeight > innerHeight - 8 ? Math.max(8, anchor.top - box.offsetHeight - 4) : below;
    box.style.left = Math.max(8, Math.min(x, innerWidth - box.offsetWidth - 8)) + 'px';
    box.style.top = y + 'px';
    menuItems()[0]?.focus({ preventScroll: true });
  }
  function menuKeys(event) {
    if (event.key === 'Tab') { closeMenus(true); return false; }
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step || event.target.tagName === 'SELECT') return false;
    event.preventDefault();
    const list = menuItems();
    list.at((list.indexOf(document.activeElement) + step) % list.length).focus();
    return true;
  }
  document.addEventListener('click', event => {
    const from = event.target.closest?.('[data-menu]');
    if (from) {
      if (from === opener) closeMenus(true); else openMenu(from);
    } else if (opener && (!event.target.closest?.('.menu') || event.target.closest('button'))) {
      closeMenus(event.target.closest('#models, #permissions') !== null);
    }
  });
  window.addEventListener('resize', () => closeMenus());
  if (closeMenu) closeMenu.onclick = closeDrawer;
  if (shade) shade.onclick = closeDrawer;
  document.addEventListener?.('keydown', event => {
    if (event.key === 'Escape' && (opener || !shade.hidden)) {
      event.preventDefault();
      if (opener) closeMenus(true); else closeDrawer();
      return;
    }
    if (opener && menuKeys(event)) return;
    if ((event.metaKey || event.ctrlKey) && !question.disabled) {
      const key = event.key.toLowerCase();
      if (key === 'k' && !event.shiftKey) { event.preventDefault(); showSide(); $('filter').focus(); }
      if (key === 'o' && event.shiftKey) { event.preventDefault(); $('fresh').click(); }
    }
    trapDrawerFocus(event);
  });
  window.matchMedia?.('(max-width: 767px)').addEventListener('change', event => { if (!event.matches) closeDrawer(false); });
  try { $('tip').hidden = localStorage.amyTip === 'seen'; } catch { /* Keep the notice hidden. */ }
  $('tipDone').onclick = () => {
    $('tip').hidden = true;
    localStorage.amyTip = 'seen';
    question.focus();
  };
  controls();
  status().catch(() => { $('notice').textContent = '연결이 만료되었습니다. Amy를 다시 열어 주세요.'; });
})();
