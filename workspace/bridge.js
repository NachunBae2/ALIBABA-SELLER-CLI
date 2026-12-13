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
  // Neutral text while a cancel is on its way: 취소됨 is reserved for the server's own 200.
  const cancelPending = '취소 요청 중';
  const unverified = '상태 확인 불가';
  // A create POST that never returned an id cannot be checked from this page at all.
  const offline = '연결 끊김 · 잠시 후 다시 시도';
  const cancelLabel = cancelButton.textContent || '취소';
  const recheckLabel = '다시 확인';
  // Bounded re-checks when a tracked attempt's fate is unknown (network error or unreadable reply):
  // 250ms, 500ms, 1s, 2s, 2s. Only after all of them does the UI offer a manual re-check.
  const recheckDelays = [250, 500, 1000, 2000, 2000];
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
    if (active) clearTimeout(active.timer);
    active = null;
    cancelButton.textContent = cancelLabel;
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

  function schedule(attempt, delay) {
    if (attempt.timer) clearTimeout(attempt.timer);
    attempt.timer = setTimeout(() => {
      attempt.timer = null;
      // Return the poll so a caller that awaits the scheduled step also awaits its GET.
      return poll();
    }, delay);
  }

  // The request may still be live on the server, so a failed check never unlocks Send: re-check the
  // same id with bounded backoff and settle only on a terminal answer (or 404/410). After the bound the
  // attempt stays locked, and the cancel button becomes a manual re-check that reuses the same id.
  function unreachable(attempt, id) {
    if (!owns(attempt, id)) return;
    if (attempt.checks < recheckDelays.length) {
      if (attempt.cancelled) status.textContent = cancelPending;
      schedule(attempt, recheckDelays[attempt.checks++]);
      return;
    }
    attempt.exhausted = true;
    status.textContent = attempt.cancelled ? unverified : lost;
    cancelButton.textContent = recheckLabel;
    cancelButton.disabled = false;
  }

  // One GET at a time per attempt: a second call reuses the request already in flight instead of
  // racing it, so a late 410 cannot overtake the answer.
  function poll() {
    const attempt = active;
    if (!attempt || attempt.id === null) return Promise.resolve();
    if (attempt.poll) return attempt.poll;
    const id = attempt.id;
    const run = (async () => {
      let response;
      try {
        response = await request('/codex/requests/' + id, { method: 'GET' });
      } catch {
        unreachable(attempt, id);
        return;
      }
      if (!owns(attempt, id)) return;
      if (response.status === 410) return settle('이미 전달된 요청입니다');
      if (response.status === 404) return settle('요청을 찾을 수 없습니다');
      if (response.status !== 200) return unreachable(attempt, id);
      let body;
      try {
        body = await response.json();
      } catch {
        unreachable(attempt, id);
        return;
      }
      if (!owns(attempt, id)) return;
      if (!body || typeof body.state !== 'string') return unreachable(attempt, id);
      attempt.checks = 0;
      if (body.state === 'answered') {
        answer.textContent = typeof body.answer === 'string' ? body.answer : '';
        return settle(messages.answered);
      }
      if (body.state === 'failed') return settle(typeof body.message === 'string' && body.message ? body.message : lost);
      if (body.state !== 'awaiting-approval' && body.state !== 'running') {
        return settle(messages[body.state] || lost);
      }
      // Still live: keep the attempt locked and poll again. An unconfirmed cancel keeps its neutral text
      // and keeps the cancel button shut until the attempt settles or a re-check runs out of retries.
      status.textContent = attempt.cancelled ? cancelPending : (messages[body.state] || messages['awaiting-approval']);
      if (!attempt.cancelled) {
        cancelButton.textContent = cancelLabel;
        cancelButton.disabled = false;
      }
      schedule(attempt, 1000);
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
    if (id === null) return;
    let response;
    try {
      response = await request('/codex/requests/' + id + '/cancel', { method: 'POST', body: '{}' });
    } catch {
      return unconfirmed(attempt, id);
    }
    if (!owns(attempt, id)) return;
    if (response.status === 200) return settle(messages.cancelled);
    // 409 means the server already finished. Read the outcome through the same single-flight poll: if
    // the request was answered, its undelivered answer must be collected exactly once (which also frees
    // the server slot); otherwise report failed/expired/cancelled truthfully. This holds for a cancel
    // asked for before the id existed as well — such an attempt no longer hides its outcome.
    if (response.status === 409) return poll();
    unconfirmed(attempt, id);
  }

  // The cancel call's result is unknown (offline, 5xx, unreadable): the request may still be running on
  // the server. Never settle(lost) here — that unlocks Send and the next create would meet 409. Re-check
  // the same id through the poll, under the bounded retries in unreachable().
  function unconfirmed(attempt, id) {
    if (!owns(attempt, id)) return;
    attempt.checks = 0;
    if (attempt.cancelled) status.textContent = cancelPending;
    poll();
  }

  async function create() {
    if (active) return;
    const value = question.value;
    const attempt = {
      generation: ++generation,
      id: null,
      timer: null,
      poll: null,
      cancelled: false,
      abandoned: false,
      checks: 0,
      exhausted: false,
    };
    active = attempt;
    answer.textContent = '';
    status.textContent = messages['awaiting-approval'];
    cancelButton.textContent = cancelLabel;
    cancelButton.disabled = false;
    syncSend();
    let response;
    try {
      response = await request('/codex/requests', { method: 'POST', body: JSON.stringify({ question: value }) });
    } catch {
      // No id ever arrived, so this page cannot tell whether the POST created a request on the server;
      // there is nothing to poll or cancel. Documented limit: unlock with a retry hint. If the request
      // did land, the next create is answered with 409 and reported as busy.
      if (owns(attempt, null)) settle(offline);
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
      return settle(response.status === 409 ? '이미 진행 중인 요청이 있습니다' : offline);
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
    if (attempt.exhausted) {
      // Manual re-check after the bounded retries: same id, no new create and no second cancel POST.
      attempt.exhausted = false;
      attempt.checks = 0;
      cancelButton.textContent = cancelLabel;
      cancelButton.disabled = true;
      if (attempt.cancelled) status.textContent = cancelPending;
      return poll();
    }
    cancelButton.disabled = true;
    if (attempt.cancelled) return; // the one cancel for this attempt is already on its way
    attempt.cancelled = true;
    status.textContent = cancelPending;
    if (attempt.id === null) {
      // The create POST is still in flight. Record the intent and keep the slot locked; create() sends
      // the single cancel call once the id exists. The text stays neutral until the server confirms
      // with a 200 — and a 409 is resolved through the poll so the answer is still collected.
      attempt.abandoned = true;
      return;
    }
    return cancelRequest(attempt);
  });

  syncSend();
})();
