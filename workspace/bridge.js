// Local bridge client. Only usable when this page was opened from the one-time link printed by
// `alibaba-seller codex-local serve` on 127.0.0.1. The token lives in this closure only: no storage,
// no markup, no logs, and every request goes to the same origin with credentials omitted.
(() => {
  const question = document.getElementById('codexQuestion');
  const previewButton = document.getElementById('codexPreview');
  const sendButton = document.getElementById('codexSend');
  const cancelButton = document.getElementById('codexCancel');
  const previewText = document.getElementById('codexPreviewText');
  const status = document.getElementById('codexStatus');
  const answer = document.getElementById('codexAnswer');
  const codexRow = document.getElementById('codexRow');
  if (!question || !previewButton || !sendButton || !cancelButton) return;

  const unavailable = '로컬 브리지에서 열지 않아 사용할 수 없습니다 · 터미널에서 alibaba-seller codex-local serve';
  function disable() {
    for (const element of [question, previewButton, sendButton, cancelButton]) element.disabled = true;
    status.textContent = unavailable;
  }

  const match = /^#bridge=([A-Za-z0-9_-]{43})$/.exec(location.hash);
  if (location.protocol !== 'http:' || location.hostname !== '127.0.0.1' || !match) {
    disable();
    return;
  }
  const token = match[1];
  history.replaceState(null, '', location.pathname + location.search);

  const state = codexRow?.querySelector('dd');
  if (state) state.textContent = '로컬 브리지 · 터미널 승인 필요';
  question.disabled = false;
  previewButton.disabled = false;

  const messages = {
    'awaiting-approval': '터미널 승인 대기 중 · 이 기기 터미널에 표시된 4자리 확인 코드를 입력하고 Enter를 누르면 보냅니다. 다른 입력·Ctrl-C·Ctrl-D는 거절합니다.',
    running: 'Codex가 답변을 작성하고 있습니다',
    answered: '답변 도착',
    rejected: '거절됨',
    cancelled: '취소됨',
    expired: '시간 초과',
  };
  const lost = '브리지 연결 끊김';
  let previewed = null;
  // The attempt lives from the first Send click: it is the lock, the cancel target and the poll owner
  // even before the create POST has returned an id. `generation` marks which attempt a response belongs
  // to, so a slow reply from an older attempt can never touch the current one.
  let active = null;
  let generation = 0;

  function syncSend() {
    sendButton.disabled = !!active || previewed === null || previewed !== question.value || !question.value.trim();
  }

  function stop() {
    if (active?.timer) clearTimeout(active.timer);
    active = null;
    cancelButton.disabled = true;
    syncSend();
  }

  function settle(message) {
    stop();
    if (message !== null) status.textContent = message;
  }

  async function request(path, options) {
    return fetch(path, {
      method: options.method,
      credentials: 'omit',
      cache: 'no-store',
      headers: options.body === undefined
        ? { 'x-seller-bridge': token }
        : { 'x-seller-bridge': token, 'content-type': 'application/json' },
      ...(options.body === undefined ? {} : { body: options.body }),
    });
  }

  function owns(attempt, id) {
    return active === attempt && attempt.generation === generation && attempt.id === id;
  }

  // A cancelled-before-id attempt still owns its cancel call, but never owns a poll or an answer.
  function belongs(attempt, id) {
    return owns(attempt, id) && !attempt.abandoned;
  }

  // One GET at a time per attempt: a second call reuses the request already in flight instead of
  // racing it, so a late 410 cannot overtake the answer.
  function poll() {
    const attempt = active;
    if (!attempt || attempt.id === null || attempt.abandoned) return Promise.resolve();
    if (attempt.poll) return attempt.poll;
    const id = attempt.id;
    const run = (async () => {
      let response;
      try {
        response = await request('/codex/requests/' + id, { method: 'GET' });
      } catch {
        if (belongs(attempt, id)) settle(lost);
        return;
      }
      if (!belongs(attempt, id)) return;
      if (response.status === 410) return settle('이미 전달된 요청입니다');
      if (response.status !== 200) return settle(lost);
      let body;
      try {
        body = await response.json();
      } catch {
        if (belongs(attempt, id)) settle(lost);
        return;
      }
      if (!belongs(attempt, id)) return;
      if (body.state === 'answered') {
        answer.textContent = typeof body.answer === 'string' ? body.answer : '';
        return settle(messages.answered);
      }
      if (body.state === 'failed') return settle(typeof body.message === 'string' && body.message ? body.message : lost);
      if (messages[body.state] && body.state !== 'awaiting-approval' && body.state !== 'running') {
        return settle(messages[body.state]);
      }
      status.textContent = messages[body.state] || messages['awaiting-approval'];
      attempt.timer = setTimeout(poll, 1000);
    })();
    attempt.poll = run;
    const release = () => {
      if (attempt.poll === run) attempt.poll = null;
    };
    run.then(release, release);
    return run;
  }

  async function cancelRequest(attempt) {
    const id = attempt.id;
    let response;
    try {
      response = await request('/codex/requests/' + id + '/cancel', { method: 'POST', body: '{}' });
    } catch {
      if (owns(attempt, id)) settle(lost);
      return;
    }
    if (!owns(attempt, id)) return;
    if (response.status === 200) return settle(messages.cancelled);
    if (response.status === 409) {
      // Already finished on the server. A cancel asked for before the id existed must stay cancelled
      // and never reveal the answer; otherwise read the real outcome through the poll already running.
      if (attempt.abandoned) return settle(messages.cancelled);
      return poll();
    }
    settle(lost);
  }

  async function create() {
    if (active) return;
    const value = question.value;
    const attempt = { generation: ++generation, id: null, timer: null, poll: null, cancelled: false, abandoned: false };
    active = attempt;
    answer.textContent = '';
    status.textContent = messages['awaiting-approval'];
    cancelButton.disabled = false;
    syncSend();
    let response;
    try {
      response = await request('/codex/requests', { method: 'POST', body: JSON.stringify({ question: value }) });
    } catch {
      if (owns(attempt, null)) settle(lost);
      return;
    }
    let body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    if (active !== attempt || attempt.generation !== generation) return;
    if (response.status !== 201 || !body || typeof body.id !== 'string' || !body.id) {
      return settle(response.status === 409 ? '이미 진행 중인 요청이 있습니다' : lost);
    }
    attempt.id = body.id;
    if (attempt.abandoned) return cancelRequest(attempt);
    poll();
  }

  question.addEventListener('input', () => {
    if (previewed !== question.value) {
      previewed = null;
      previewText.textContent = '';
    }
    syncSend();
  });

  previewButton.addEventListener('click', () => {
    if (!question.value.trim()) {
      previewed = null;
      previewText.textContent = '';
      status.textContent = '질문을 입력하세요';
      return syncSend();
    }
    previewed = question.value;
    previewText.textContent = previewed;
    status.textContent = '미리보기 · 아직 전송하지 않았습니다';
    syncSend();
  });

  sendButton.addEventListener('click', () => {
    if (sendButton.disabled) return;
    create();
  });

  cancelButton.addEventListener('click', async () => {
    const attempt = active;
    if (!attempt || cancelButton.disabled) return;
    cancelButton.disabled = true;
    if (attempt.cancelled) return;
    attempt.cancelled = true;
    if (attempt.id === null) {
      // The create POST is still in flight. Record the intent and keep the slot locked; create() sends
      // the single cancel call once the id exists, so no poll or answer can appear for this attempt.
      attempt.abandoned = true;
      status.textContent = messages.cancelled;
      return;
    }
    await cancelRequest(attempt);
  });

  syncSend();
})();
