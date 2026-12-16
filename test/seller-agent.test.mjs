import test from 'node:test';
import assert from 'node:assert/strict';
import { fork, spawn } from 'node:child_process';
import { once } from 'node:events';
import { agentTurn } from '../lib/codex-agent.mjs';
import { createBridge } from '../lib/codex-bridge.mjs';

async function setup(t, host, accountsFile) {
  const bridge = await createBridge({root:'workspace',host,
    agent:{accountsFile,launch:account=>spawn(process.execPath,['test/fixtures/seller-agent.mjs'],{env:{SELLER_ACCOUNT:account}})}});
  t.after(()=>bridge.close());
  const headers = {'content-type':'application/json',origin:bridge.origin,'x-seller-bridge':bridge.token};
  const post = (path,body={})=>fetch(bridge.origin+'/codex/'+path,{method:'POST',headers,body:JSON.stringify(body)});
  async function pair() {
    const response = await post('pair');
    assert.equal(response.status,200);
    headers.cookie = response.headers.get('set-cookie').split(';')[0];
    delete headers['x-seller-bridge'];
  }
  return {post,pair};
}

for (const threadId of [undefined,'thread-A']) test('explicit account without shell inheritance on '+(threadId?'resume':'start'),async()=>{
  const child = fork('test/fixtures/seller-agent.mjs', [], {silent:true,env:{TRACE:'1'}});
  const packets = [];
  child.on('message', p=>packets.push(p));
  const closed = once(child,'close');
  const question = threadId ? 'options read 지난주 신규문의·주문·광고비 표' : 'options read 로그인 상태와 로그인 아이디 확인';
  await agentTurn({question,threadId,permission:'read',account:'Sample Store'},{
    signal:new AbortController().signal, launch:()=>child, emit:()=>{},
  });
  await closed;
  const [thread,turn] = packets;
  assert.equal(thread.method,threadId?'thread/resume':'thread/start');
  const rules = thread.params.developerInstructions;
  assert.match(rules,/session status --account 'Sample Store'/);
  assert.match(rules,/weekly --account 'Sample Store'/);
  assert.ok(Buffer.byteLength(rules) < 3000);
  assert.match(rules,/Immediately before ANY external change/);
  assert.doesNotMatch(rules,/SELLER_ACCOUNT/);
  assert.equal(turn.method,'turn/start');
  assert.match(turn.params.input.at(-1).text,/Sample Store/);
});

test('reject unknown account before launch',async t=>{
  const {post,pair}=await setup(t,undefined,'test/fixtures/seller-accounts.json');
  await pair();
  assert.equal((await post('turn',{question:'instructions',account:'unknown'})).status,400);
  assert.equal((await post('turn',{question:'instructions',account:'Sample Store\nother'})).status,400);
  const response = await post('turn',{question:'instructions',account:'Sample Store'});
  assert.equal(response.status,200);
  assert.match(await response.text(),/session status --account 'Sample Store'/);
});

test('denial interrupts the exact turn and drops any further model output', async () => {
  for (const question of ['답장 작성','patch','pwd']) {
    const child = fork('test/fixtures/seller-agent.mjs', [], {silent:true,env:{}});
    const closed = once(child,'close');
    const received = [], events = [];
    child.on('message', packet => received.push(packet));
    const dynamic = question.startsWith('답장');
    await agentTurn({question, threadId:'thread-A', permission:dynamic?'auto':'ask'}, {
      signal:new AbortController().signal, launch:()=>child,
      emit:event=>events.push(event), decide:async()=>false,
    });
    await closed;
    assert.equal(dynamic ? received[0].result.success : received[0].result.decision, dynamic ? false : 'decline');
    assert.deepEqual(received[1], {method:'turn/interrupt',params:{threadId:'thread-A',turnId:'T'}});
    assert.equal(events.at(-1).type,'done');
    assert.ok(!events.some(e => e.type==='delta' && ['false','decline'].includes(e.text)));
  }
});

test('agent refuses non-loopback binding',async t=>{
  await assert.rejects(setup(t,'0.0.0.0'),/loopback/);
});
test('agent requires device pairing even with valid link',async t=>{
  const {post}=await setup(t);
  assert.equal((await post('turn',{question:'hello'})).status,403);
});
test('free text streams with global instructions, resumes and relays command and patch decisions',async t=>{
  const {post,pair}=await setup(t);
  await pair();
  let threadId;
  for (const [question,accept,expected] of [['문의 분석\n해 줘',true,'start 문의 분석\n해 줘accept'],['patch',false,'resume patch'],['답장 작성',false,'발송 전에 검토해 주세요.']]) {
    const response = await post('turn',{question,threadId,permission:question.startsWith('답장')?'auto':'ask'});
    assert.equal(response.status,200);
    let buffer='',answer='',approved=false,done=false,tool=false,mcp=false,decision;
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    try {
      while (true) {
        const { done: streamDone, value: chunk } = await reader.read();
        if (streamDone) break;
        buffer+=chunk;
        const lines=buffer.split('\n');
        buffer=lines.pop();
        for (const line of lines) {
          const event=JSON.parse(line);
          if(event.type==='thread') threadId=event.threadId;
          if(event.type==='delta') answer+=event.text;
          if(event.type==='tool') tool ||= event.output?.includes('3건');
          if(event.type==='tool' && event.title.includes('playwright')) mcp=event.output.includes('fixture only');
          if(event.type==='approval') {
            assert.match(event.preview,question==='patch'?/notes.md/:accept?/pwd/:/구매자 A/);
            const decide=()=>post('decision',{id:event.id,accept});
            assert.equal((await decide()).status,200);
            assert.equal((await decide()).status,409);
            approved=true;
          }
          if(event.type==='decision') decision=event.accept;
          if(event.type==='done') {
            assert.equal(decision,accept);
            assert.equal(Boolean(event.denied),!accept);
            done=true;
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
    assert.equal(threadId,'thread-A');
    assert.ok(approved && tool && done);
    if (question === 'patch') assert.ok(mcp);
    assert.ok(answer.endsWith(expected));
  }
});

test('paired agent receives CLI read usage separately from approval-only actions', async t => {
  const {post,pair} = await setup(t);
  await pair();
  const response = await post('turn',{question:'instructions'});
  const events = (await response.text()).trim().split('\n').map(line => JSON.parse(line));
  const instructions = events.find(e => e.type === 'message').text;
  const [reads, writes] = instructions.split('Immediately before ANY external change');
  const {execFileSync} = await import('node:child_process');
  const help = execFileSync(process.execPath,['bin/alibaba-seller.mjs','--help'],{encoding:'utf8'});
  const reports = help.split('읽기·분석 명령')[1].split('\n\n')[0].split('\n').slice(1);
  assert.ok(reports.length > 70);
  for (const row of reports) assert.ok(reads.includes(row.trim()), row);
  for (const cmd of ['session status','auth status','auth check-consent','logistics coverage','logistics ems',
    'minisite pages','buyer','conversations','messages','inspect','draft','inquiries','template list',
    'tags list','log','flow list','dump','pages','bundle list','combine compare']) {
    assert.ok(reads.split('\n').some(line => line.startsWith(cmd+' ')), cmd);
  }
  assert.match(reads,/No account selected. Ask for the account key/);
  assert.match(reads,/kr.*login ID/);
  for (const cmd of ['reply','mark-read','template send','auth refresh','flow run']) {
    assert.ok(!reads.split('\n').some(line => line.startsWith(cmd+' ')), cmd);
    assert.ok(writes.includes(cmd), cmd);
  }
});

test('one-time links reject missing origins, stale links and simultaneous redemption', async t => {
  let now = 0;
  const bridge = await createBridge({root:'workspace', agent:{}, approve:async()=>true, now:()=>now, ttlMs:100});
  t.after(()=>bridge.close());
  const claim = (token, origin) => fetch(bridge.origin+'/codex/pair', {
    method:'POST', headers:{'content-type':'application/json','x-seller-bridge':token,...origin && {origin}},
    body:'{}',
  }).then(r=>r.status);
  assert.equal(await claim(bridge.token),403);
  now = 101;
  assert.equal(await claim(bridge.token,bridge.origin),403);
  const token = new URLSearchParams(new URL(bridge.newLink()).hash.slice(1)).get('bridge');
  assert.deepEqual((await Promise.all([claim(token,bridge.origin),claim(token,bridge.origin)])).sort(),[200,403]);
});

test('permissions reach app-server and invalid settings are rejected', async t => {
  const {post,pair}=await setup(t);
  await pair();
  for (const [permission,policy] of [['read','never'],['ask','untrusted'],['auto','on-request']]) {
    const response = await post('turn',{question:'options '+permission,permission,model:'gpt-5.4',effort:'high'});
    const events = (await response.text()).trim().split('\n').map(line=>JSON.parse(line));
    assert.ok(events.find(e=>e.type==='message')?.text.startsWith(policy+'/gpt-5.4/high/'));
  }
  for (const invalid of [{permission:'other'},{model:1},{effort:'other'},{account:42}]) {
    assert.equal((await post('turn',{question:'test',...invalid})).status,400);
  }
});

// Safari 호환: getReader() 기반 ndjson 스트림 파싱 회귀 시험
test('getReader-based stream parsing handles ndjson without async iteration', async () => {
  const chunks = [
    '{"type":"delta","text":"hello "}\n{"type":"delta","text":"world"}\n',
    '{"type":"done","denied":false}\n'
  ];
  let chunkIndex = 0;
  // ReadableStream 모의: getReader()만 지원, Symbol.asyncIterator 없음
  const mockStream = {
    pipeThrough(transform) {
      return {
        getReader() {
          return {
            async read() {
              if (chunkIndex >= chunks.length) return { done: true, value: undefined };
              return { done: false, value: chunks[chunkIndex++] };
            },
            releaseLock() {}
          };
        }
      };
    }
  };
  // agent.js와 동일한 파싱 로직
  let buffer = '';
  const events = [];
  const reader = mockStream.pipeThrough({}).getReader();
  try {
    while (true) {
      const { done: streamDone, value: chunk } = await reader.read();
      if (streamDone) break;
      const lines = (buffer + chunk).split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        if (line.trim()) events.push(JSON.parse(line));
      }
    }
  } finally {
    reader.releaseLock();
  }
  assert.equal(events.length, 3);
  assert.equal(events[0].type, 'delta');
  assert.equal(events[0].text, 'hello ');
  assert.equal(events[1].type, 'delta');
  assert.equal(events[1].text, 'world');
  assert.equal(events[2].type, 'done');
  assert.equal(events[2].denied, false);
});

test('getReader stream handles partial lines across chunks', async () => {
  const chunks = [
    '{"type":"delta","tex',
    't":"partial"}\n{"type":"done","denied":false}\n'
  ];
  let chunkIndex = 0;
  const mockStream = {
    pipeThrough() {
      return {
        getReader() {
          return {
            async read() {
              if (chunkIndex >= chunks.length) return { done: true, value: undefined };
              return { done: false, value: chunks[chunkIndex++] };
            },
            releaseLock() {}
          };
        }
      };
    }
  };
  let buffer = '';
  const events = [];
  const reader = mockStream.pipeThrough().getReader();
  try {
    while (true) {
      const { done: streamDone, value: chunk } = await reader.read();
      if (streamDone) break;
      const lines = (buffer + chunk).split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        if (line.trim()) events.push(JSON.parse(line));
      }
    }
  } finally {
    reader.releaseLock();
  }
  assert.equal(events.length, 2);
  assert.equal(events[0].text, 'partial');
  assert.equal(events[1].type, 'done');
});
