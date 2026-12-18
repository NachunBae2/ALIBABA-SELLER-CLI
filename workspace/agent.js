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
  function icon(name) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const use = document.createElementNS(node.namespaceURI, 'use');
    use.setAttribute('href', '#' + name);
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
  let selected, paired = false, busy = false, running, all = false;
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
    for (const node of document.querySelectorAll('select, #recent button, #fresh, #attach, #options')) {
      node.disabled = busy || !paired || !bound;
    }
    $('account').disabled = !paired || binding || Boolean(bound) || $('account').options.length < 2;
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
  $('model').onchange = $('effort').onchange = () => {
    $('options').textContent = [$('model').selectedOptions[0].textContent,
      $('effort').value && $('effort').selectedOptions[0].textContent].filter(Boolean).join(' · ');
  };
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
  function menu() {
    $('title').textContent = selected ? title(selected) : '새 작업';
    question.placeholder = selected ? '답장하기' : 'Amy에게 물어보세요';
    $('recent').replaceChildren();
    const search = $('filter').value.trim().toLowerCase();
    const matches = threads.filter(t => bound && t.account === bound && title(t).toLowerCase().includes(search));
    $('all').hidden = matches.length <= 8;
    $('all').textContent = all ? '접기' : '모두 보기';
    for (const thread of matches.slice(0, all ? undefined : 8)) {
      const row = create('div', '', selected === thread ? 'row active' : 'row');
      const button = create('button', title(thread));
      button.onclick = () => {
        if (thread !== selected) {
          $('recent').dispatchEvent(new Event('thread-change'));
          show(thread);
        } else {
          if (!$('amy').hidden) $('analysisTab').click();
          closeDrawer();
        }
        setMobileView('amy');
      };
      const rename = create('button', '✎'), remove = create('button', '×');
      rename.setAttribute('aria-label', '이름 변경');
      remove.setAttribute('aria-label', '작업 삭제');
      rename.onclick = () => {
        const name = prompt('작업 이름', title(thread))?.trim();
        if (name) { thread.title = name.slice(0, 80); save(); menu(); }
      };
      remove.onclick = () => {
        if (!confirm('이 브라우저에서 작업을 삭제할까요?')) return;
        threads.splice(threads.indexOf(thread), 1);
        save();
        if (thread === selected) {
          $('recent').dispatchEvent(new Event('thread-change'));
          show();
        } else menu();
      };
      row.append(button, rename, remove);
      $('recent').append(row);
    }
    controls();
  }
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
  function renderTurn(turn) {
    const article = create('article');
    const stamp = (at, dateStyle) => at ? new Date(at).toLocaleString('ko-KR', { dateStyle, timeStyle:'short' }) : '';
    const steps = create('details'), heading = create('summary');
    steps.append(heading);
    steps.open = busy;
    function tick() {
      if (turn.interrupted) {
        heading.textContent = '중단됨(새로고침)';
        return;
      }
      const seconds = Math.floor(((turn.end || Date.now()) - turn.start) / 1000) || 0;
      const count = turn.events.filter(event => event.type === 'tool').length;
      const phase = count ? '도구 ' + count + '개' : busy ? '생각 중…' : '작업 완료';
      heading.textContent = phase + ' · ' + seconds + '초';
    }
    tick();
    const timer = busy ? setInterval(tick, 1000) : undefined;
    article.append(create('time', stamp(turn.start, 'medium')), create('div', turn.question, 'user'), steps);
    log.append(article);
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
        (tool ? steps : article).append(part);
        parts.set(key, part);
      }
      if (tool) {
        const status = ({ running: '실행 중', completed: '완료', failed: '실패' })[event.status] || event.status;
        const title = event.title.replace(/\s+/g, ' ').trim()
          .replace(/^node bin\/alibaba-seller\.mjs /, 'alibaba-seller ');
        const short = title.length > 60 ? title.slice(0, 59) + '…' : title;
        const summary = create('summary');
        const kind = /alibaba-seller/.test(title) ? 'shop' : event.kind === 'fileChange' ? 'file'
          : /browser|playwright|webSearch/i.test(title + event.kind) ? 'web' : 'cmd';
        summary.append(icon(kind), create('span', status + ' · ' + short));
        part.replaceChildren(summary,
          create('pre', [event.title, event.input, event.output].filter(Boolean).join('\n')));
      } else {
        const source = event.type === 'delta' ? (sources.get(key) || '') + event.text : event.text;
        sources.set(key, source);
        renderMarkdown(part, source);
        const failed = event.type !== 'delta' && /^(응답을 완료하지 못했습니다|기기 연결이 만료되었습니다|이 대화는 현재 연결에서|연결 계정이 다릅니다)/.test(event.text || '');
        part.classList?.toggle?.('error', failed);
      }
    }
    turn.events.forEach(update);
    if (!busy && sources.size) {
      const meta = create('div', '', 'meta');
      const copy = create('button');
      copy.setAttribute('aria-label', '답변 복사');
      copy.append(icon('copy'));
      copy.onclick = async () => {
        try { await navigator.clipboard.writeText([...sources.values()].join('\n')); copy.textContent = '복사됨'; }
        catch { copy.textContent = '복사 실패'; }
      };
      meta.append(copy, create('time', stamp(turn.end)));
      article.append(meta);
    }
    return { update, timer };
  }
  function show(thread, keepDashboard = false) {
    if (!keepDashboard && !$("amy").hidden) window.dispatchEvent(new Event("amy-close"));
    selected = thread;
    closeDrawer();
    if (thread?.account !== undefined) $('account').value = thread.account;
    question.value = '';
    menu();
    log.replaceChildren();
    if (!thread) {
      $('assistant')?.classList?.add('has-starter');
    } else {
      $('assistant')?.classList?.remove('has-starter');
      thread.turns.forEach(renderTurn);
    }
    log.scrollTop = log.scrollHeight;
  }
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
      question.form.requestSubmit();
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
      selected = { turns: [], account: $('account').value };
      log.replaceChildren();
    } else threads.splice(threads.indexOf(selected), 1);
    threads.unshift(selected);
    const turn = { start: Date.now(), question: question.value, events: [], inProgress: true };
    question.value = '';
    selected.turns.push(turn);
    save();
    menu();
    const { update, timer } = renderTurn(turn);
    log.scrollTop = log.scrollHeight;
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
      if (follow || entry.type === 'approval') log.scrollTop = log.scrollHeight;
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
      show(selected);
      question.focus();
    }
  };
  function setMobileView(view) {
    if (typeof document === 'undefined' || !document.body) return;
    document.body.dataset.mobileView = view;
    for (const button of document.querySelectorAll('.mobile-nav button')) {
      button.setAttribute('aria-pressed', String(button.dataset.mobileView === view));
    }
  }
  if (typeof window !== 'undefined') window.setMobileView = setMobileView;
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
  if (typeof window !== 'undefined') window.closeDrawer = closeDrawer;
  if (menuButton) menuButton.onclick = openDrawer;
  if (closeMenu) closeMenu.onclick = closeDrawer;
  if (shade) shade.onclick = closeDrawer;
  document.addEventListener?.('keydown', event => {
    if (event.key === 'Escape' && shade && !shade.hidden) { event.preventDefault?.(); closeDrawer(); return; }
    trapDrawerFocus(event);
  });
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    const drawerQuery = window.matchMedia('(max-width: 1040px)');
    drawerQuery.addEventListener?.('change', event => { if (!event.matches) closeDrawer(false); });
  }
  for (const button of document.querySelectorAll('.mobile-nav button')) {
    button.onclick = () => {
      const view = button.dataset.mobileView;
      if (!$('amy').hidden) $('analysisTab').click();
      if (view === 'insights') {
        setMobileView('insights');
        if ($('amy').hidden) $('analysisTab').click();
      } else {
        setMobileView(view);
      }
    };
  }
  for (const button of document.querySelectorAll('#starter button[data-prompt]')) {
    button.onclick = () => {
      if (question.disabled) return;
      setMobileView('amy');
      question.value = button.dataset.prompt;
      controls();
      question.form.requestSubmit();
    };
  }
  if ($('fresh')) {
    const freshClick = $('fresh').onclick;
    $('fresh').onclick = () => {
      setMobileView('amy');
      freshClick?.();
    };
  }
  controls();
  status().catch(() => { $('notice').textContent = '연결이 만료되었습니다. Amy를 다시 열어 주세요.'; });
})();
