// Local bridge client. Only usable when this page was opened from the one-time link printed by
// `alibaba-seller codex-local serve` on 127.0.0.1. The token lives in this closure only: no storage,
// no markup, no logs, and every request goes to the same origin with credentials omitted.
(() => {
  // This panel may send exactly one synthetic trial question. The page holds its own copy of the text,
  // identical to FIXED_QUESTION in lib/codex-ask.mjs, and always sends this constant — never the
  // textarea value, which is read-only and only there to show what will be sent.
  const FIXED_QUESTION = 'Add 1729 and 3614. Reply only in the format SELLER_CODEX_<sum> using digits. Do not use tools.';
  const question = document.getElementById('codexQuestion');
  const previewButton = document.getElementById('codexPreview');
  const sendButton = document.getElementById('codexSend');
  const cancelButton = document.getElementById('codexCancel');
  const previewText = document.getElementById('codexPreviewText');
  const status = document.getElementById('codexStatus');
  const answer = document.getElementById('codexAnswer');
  const codexRow = document.getElementById('codexRow');
  if (!question || !previewButton || !sendButton || !cancelButton) return;
  question.value = FIXED_QUESTION;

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
  // A create POST that never returned an id is resolved by its client key before the page may unlock.
  const offline = '연결 끊김 · 잠시 후 다시 시도';
  const checking = '접수 확인 중';
  const unknownCreate = '접수 여부 확인 불가';
  // A GET of this attempt may itself have been the delivery, so 410 does not prove the answer was seen.
  const unread = '답 수령 미확인 · 답이 전달됐지만 이 화면에서 받지 못했을 수 있습니다';
  const cancelLabel = cancelButton.textContent || '취소';
  const recheckLabel = '다시 확인';
  // Bounded re-checks when a tracked attempt's fate is unknown (network error or unreadable reply):
  // 250ms, 500ms, 1s, 2s, 2s. Only after all of them does the UI offer a manual re-check.
  const recheckDelays = [250, 500, 1000, 2000, 2000];
  // A mint that never answers would hold the lock forever: Cancel and Send both need a bound.
  const KEY_TIMEOUT_MS = 5000;
  let previewed = null;
  // The attempt lives from the first Send click: it is the lock, the cancel target and the poll owner
  // even before the create POST has returned an id. `generation` marks which attempt a response belongs
  // to, so a slow reply from an older attempt can never touch the current one.
  let active = null;
  let generation = 0;

  // One server-minted key per attempt: the server records it with the request, so a create whose reply
  // was lost resolves to the id it may already have produced instead of posting the question a second
  // time. The page never invents a key: only the bridge can mint one, and only a minted key can be
  // traced back to the epoch that decides whether it may still create.
  // The mint is bounded and abortable. Only the first outcome counts: a reply that arrives after the
  // timeout or a cancel is ignored by `finished`, so it can neither mint late nor reach a newer attempt.
  function fetchKey(attempt) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      let finished = false;
      let timer = null;
      const finish = (settle, value) => {
        if (finished) return;
        finished = true;
        if (timer !== null) clearTimeout(timer);
        if (attempt.mint === xhr) attempt.mint = null;
        settle(value);
      };
      timer = setTimeout(() => {
        // Never answered: abort so the request cannot complete behind our back, then unlock offline.
        finish(reject, new Error('key'));
        try { xhr.abort(); } catch { /* already finished */ }
      }, KEY_TIMEOUT_MS);
      attempt.mint = xhr;
      xhr.open('GET', '/codex/keys', true);
      xhr.responseType = 'json';
      xhr.setRequestHeader('x-seller-bridge', token);
      xhr.onload = () => {
        const body = xhr.response;
        if (xhr.status === 200 && body && typeof body.key === 'string' && body.key) finish(resolve, body.key);
        else finish(reject, new Error('key'));
      };
      xhr.onerror = () => finish(reject, new Error('key'));
      xhr.onabort = () => finish(reject, new Error('key'));
      xhr.send();
    });
  }

  function syncSend() {
    sendButton.disabled = !!active || previewed !== FIXED_QUESTION;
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

  // A terminal outcome is always spelled out for the same request: 성공 only for the answer the runner
  // returned for this id, 실패 with the reason for everything else. The page never invents an answer.
  function failed(message) {
    settle('실패 · ' + message);
  }

  function succeeded(id) {
    stop();
    status.textContent = '성공 · ' + messages.answered + ' (요청 ' + id.slice(0, 8) + ')';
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

  // Same generation check for the phase before an id exists.
  function ownsKey(attempt) {
    return active === attempt && attempt.generation === generation && attempt.id === null;
  }

  function schedule(attempt, delay, step = poll) {
    if (attempt.timer) clearTimeout(attempt.timer);
    attempt.timer = setTimeout(() => {
      attempt.timer = null;
      // Return the step so a caller that awaits the scheduled step also awaits its request.
      return step(attempt);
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
    status.textContent = '실패 · ' + (attempt.cancelled ? unverified : lost);
    cancelButton.textContent = recheckLabel;
    cancelButton.disabled = false;
  }

  // A create whose reply was lost: the request may already exist on the server. Only the idempotent
  // key lookup may be repeated — never another create — and the slot stays locked until it answers.
  function checkKey(attempt) {
    if (!ownsKey(attempt)) return Promise.resolve();
    if (attempt.keyPoll) return attempt.keyPoll;
    const run = (async () => {
      let response;
      try {
        response = await request('/codex/requests?key=' + encodeURIComponent(attempt.key), { method: 'GET' });
      } catch {
        return keyUnreachable(attempt);
      }
      if (!ownsKey(attempt)) return;
      // No record for this key: the POST was never recorded, so the same question may be sent again.
      if (response.status === 404) return failed(offline);
      if (response.status === 410) return failed('이미 전달된 요청입니다');
      if (response.status !== 200) return keyUnreachable(attempt);
      let body;
      try {
        body = await response.json();
      } catch {
        return keyUnreachable(attempt);
      }
      if (!ownsKey(attempt)) return;
      if (!body || typeof body.id !== 'string' || !body.id) return keyUnreachable(attempt);
      attempt.id = body.id;
      attempt.checks = 0;
      // Re-attached: the existing single-flight poll owns the answer, and an early cancel still lands.
      if (attempt.abandoned) return cancelRequest(attempt);
      poll();
    })();
    attempt.keyPoll = run;
    const release = () => {
      if (attempt.keyPoll === run) attempt.keyPoll = null;
    };
    run.then(release, release);
    return run;
  }

  // The key lookup itself failed: keep the slot locked over the bounded retries, then say plainly that
  // acceptance could not be confirmed and offer a manual re-check with the same key.
  function keyUnreachable(attempt) {
    if (!ownsKey(attempt)) return;
    if (attempt.checks < recheckDelays.length) {
      status.textContent = attempt.cancelled ? cancelPending : checking;
      schedule(attempt, recheckDelays[attempt.checks++], checkKey);
      return;
    }
    attempt.exhausted = true;
    status.textContent = '실패 · ' + unknownCreate;
    cancelButton.textContent = recheckLabel;
    cancelButton.disabled = false;
  }

  function unconfirmedCreate(attempt) {
    if (!ownsKey(attempt)) return;
    status.textContent = attempt.cancelled ? cancelPending : checking;
    checkKey(attempt);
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
        attempt.lostRead = true; // this GET may itself have carried the answer
        unreachable(attempt, id);
        return;
      }
      if (!owns(attempt, id)) return;
      // 410 after this attempt lost a read means the server already handed the answer to a response this
      // page never saw: report that honestly instead of claiming the request was received.
      if (response.status === 410) return failed(attempt.lostRead ? unread : '이미 전달된 요청입니다');
      if (response.status === 404) return failed('요청을 찾을 수 없습니다');
      if (response.status !== 200) return unreachable(attempt, id);
      let body;
      try {
        body = await response.json();
      } catch {
        attempt.lostRead = true;
        unreachable(attempt, id);
        return;
      }
      if (!owns(attempt, id)) return;
      if (!body || typeof body.state !== 'string') return unreachable(attempt, id);
      attempt.checks = 0;
      if (body.state === 'answered') {
        answer.textContent = typeof body.answer === 'string' ? body.answer : '';
        return succeeded(id);
      }
      if (body.state === 'failed') return failed(typeof body.message === 'string' && body.message ? body.message : lost);
      if (body.state !== 'awaiting-approval' && body.state !== 'running') {
        return failed(messages[body.state] || lost);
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
    if (response.status === 200) return failed(messages.cancelled);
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
    // The body is the fixed constant, never the textarea: a changed value cannot become a question.
    const value = FIXED_QUESTION;
    question.value = FIXED_QUESTION;
    const attempt = {
      generation: ++generation,
      id: null,
      key: null,
      mint: null,
      timer: null,
      poll: null,
      keyPoll: null,
      cancelled: false,
      abandoned: false,
      checks: 0,
      exhausted: false,
      lostRead: false,
    };
    active = attempt;
    answer.textContent = '';
    // Nothing is claimed before it exists: the status only says a terminal approval is pending once the
    // server has actually recorded this attempt.
    status.textContent = checking;
    cancelButton.textContent = cancelLabel;
    cancelButton.disabled = false;
    syncSend();
    // No key, no create: a request this page cannot later resolve by key must never be recorded, so a
    // failed, timed-out or cancelled mint sends nothing and unlocks. A cancel of the mint itself keeps
    // its own text; a timeout reports the plain offline one.
    let key;
    try {
      key = await fetchKey(attempt);
    } catch {
      if (ownsKey(attempt)) failed(attempt.cancelled ? messages.cancelled : offline);
      return;
    }
    if (!ownsKey(attempt)) return;
    attempt.key = key;
    let response;
    try {
      response = await request('/codex/requests',
        { method: 'POST', body: JSON.stringify({ question: value, clientKey: key }) });
    } catch {
      // The POST may have been recorded before its reply was lost. Never create again: verify the key and
      // re-attach to the id it already produced, or unlock only when the server knows no such record.
      return unconfirmedCreate(attempt);
    }
    let body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    if (!owns(attempt, null)) return;
    const ok = response.status >= 200 && response.status < 300;
    if (ok && body && typeof body.id === 'string' && body.id) {
      // 200 is the idempotent replay of this same key: the very same record, nothing was re-run.
      attempt.id = body.id;
      if (attempt.abandoned) return cancelRequest(attempt);
      return poll();
    }
    if (response.status === 409) {
      // The key was refused because its lookup already answered 404 or its epoch passed: the server
      // recorded nothing, so this is a plain lost attempt. The next Send mints a fresh key on its own.
      if (body && body.error === 'key-retired') return failed(offline);
      return failed('이미 진행 중인 요청이 있습니다');
    }
    // A success without a usable id — torn body, invalid JSON, no string id — says nothing about
    // whether the POST was recorded, exactly like a 5xx. Only the key may unlock the slot.
    if (ok || response.status >= 500) return unconfirmedCreate(attempt);
    return failed(offline);
  }

  question.addEventListener('input', () => {
    // Read-only in the markup, so this only fires for a script. The value is reset to the fixed
    // question and the preview is thrown away: nothing shown as previewed survives a change, and the
    // next Send still carries only the fixed question.
    question.value = FIXED_QUESTION;
    previewed = null;
    previewText.textContent = '';
    syncSend();
  });

  previewButton.addEventListener('click', () => {
    previewed = FIXED_QUESTION;
    question.value = FIXED_QUESTION;
    previewText.textContent = FIXED_QUESTION;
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
      // Manual re-check after the bounded retries: the same key before an id exists, the same id after.
      // No new create, no second cancel POST.
      attempt.exhausted = false;
      attempt.checks = 0;
      cancelButton.textContent = cancelLabel;
      cancelButton.disabled = true;
      if (attempt.cancelled) status.textContent = cancelPending;
      else if (attempt.id === null) status.textContent = checking;
      return attempt.id === null ? checkKey(attempt) : poll();
    }
    cancelButton.disabled = true;
    if (attempt.cancelled) return; // the one cancel for this attempt is already on its way
    attempt.cancelled = true;
    status.textContent = cancelPending;
    if (attempt.id === null) {
      // The mint has not produced a key yet: nothing exists on the server, so abort the mint and settle
      // now. No key means no create POST, and a reply that still arrives later is ignored.
      if (attempt.key === null && attempt.mint) {
        attempt.cancelled = true;
        const mint = attempt.mint;
        attempt.mint = null;
        try { mint.abort(); } catch { /* already finished */ }
        if (ownsKey(attempt)) failed(messages.cancelled);
        return;
      }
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
