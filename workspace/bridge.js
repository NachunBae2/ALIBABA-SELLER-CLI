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
  let active = null;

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

  async function poll() {
    if (!active) return;
    const id = active.id;
    let response;
    try {
      response = await request('/codex/requests/' + id, { method: 'GET' });
    } catch {
      settle(lost);
      return;
    }
    if (response.status === 410) return settle('이미 전달된 요청입니다');
    if (response.status !== 200) return settle(lost);
    let body;
    try {
      body = await response.json();
    } catch {
      settle(lost);
      return;
    }
    if (!active || active.id !== id) return;
    if (body.state === 'answered') {
      answer.textContent = typeof body.answer === 'string' ? body.answer : '';
      return settle(messages.answered);
    }
    if (body.state === 'failed') return settle(typeof body.message === 'string' && body.message ? body.message : lost);
    if (messages[body.state] && body.state !== 'awaiting-approval' && body.state !== 'running') {
      return settle(messages[body.state]);
    }
    status.textContent = messages[body.state] || messages['awaiting-approval'];
    active.timer = setTimeout(poll, 1000);
  }

  async function create() {
    const value = question.value;
    answer.textContent = '';
    status.textContent = messages['awaiting-approval'];
    sendButton.disabled = true;
    cancelButton.disabled = false;
    let response;
    try {
      response = await request('/codex/requests', { method: 'POST', body: JSON.stringify({ question: value }) });
    } catch {
      return settle(lost);
    }
    let body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    if (response.status !== 201 || !body || typeof body.id !== 'string' || !body.id) {
      return settle(response.status === 409 ? '이미 진행 중인 요청이 있습니다' : lost);
    }
    active = { id: body.id, timer: null };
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
    if (!active) return;
    const id = active.id;
    cancelButton.disabled = true;
    let response;
    try {
      response = await request('/codex/requests/' + id + '/cancel', { method: 'POST', body: '{}' });
    } catch {
      return settle(lost);
    }
    if (response.status === 200) return settle(messages.cancelled);
    if (response.status === 409) return poll();
    settle(lost);
  });

  syncSend();
})();
