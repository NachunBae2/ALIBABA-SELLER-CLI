import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createBridge } from '../lib/codex-bridge.mjs';

async function setup(t, host) {
  let count = 0;
  const bridge = await createBridge({root:'workspace',host,ask:async()=>({}),approve:async()=>++count===1,
    agent:{launch:()=>spawn(process.execPath,['test/fixtures/seller-agent.mjs'])}});
  t.after(()=>bridge.close());
  const headers = {'content-type':'application/json','x-seller-bridge':bridge.token};
  const post = (path,body={})=>fetch(bridge.origin+'/codex/'+path,{method:'POST',headers,body:JSON.stringify(body)});
  async function pair() {
    const response = await post('pair',{label:'ABCDEF'});
    assert.equal(response.status,200);
    headers['x-seller-device'] = (await response.json()).device;
  }
  return {post,pair};
}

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
  for (const [question,accept,expected] of [['문의 분석\n해 줘',true,'start 문의 분석\n해 줘accept'],['patch',false,'resume patchdecline'],['답장 작성',false,'false']]) {
    const response = await post('turn',{question,threadId,sandbox:question==='patch'?'read-only':undefined});
    assert.equal(response.status,200);
    let buffer='',answer='',approved=false,done=false,tool=false,mcp=false;
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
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
        if(event.type==='done') done=true;
      }
    }
    assert.equal(threadId,'thread-A');
    assert.ok(approved && tool && done);
    if (question === 'patch') assert.ok(mcp);
    assert.ok(answer.endsWith(expected));
  }
});
