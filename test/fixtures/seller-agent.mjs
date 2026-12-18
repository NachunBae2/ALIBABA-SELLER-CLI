import { createInterface } from 'node:readline';
// Direct discovery by node --test has no RPC parent to close stdin.
if (process.env.NODE_TEST_CONTEXT && !process.send) process.stdin.push(null);
const send = value => console.log(JSON.stringify(value));
let instructions, context, mode, sandbox, policy;
for await (const line of createInterface({ input: process.stdin })) {
  const {id, method, params, result} = JSON.parse(line);
  if (process.env.TRACE && ['thread/start','thread/resume','turn/start'].includes(method)) process.send({method,params});
  if (method === 'turn/interrupt') process.send?.({method, params});
  const reply = result => send({id,result});
  if (method === 'initialize') reply({});
  if (method === 'account/read') reply({account:{type:'chatgpt'}});
  if (method === 'thread/start' || method === 'thread/resume') {
    policy = params.approvalPolicy;
    if (!['untrusted','never','on-request'].includes(policy) || !params.developerInstructions.includes('seller_confirm')) process.exit(1);
    if (!params.threadId && !params.dynamicTools.some(t => t.name === 'seller_confirm')) process.exit(1);
    instructions = params.developerInstructions;
    sandbox = params.sandbox;
    mode = params.threadId ? 'resume' : 'start';
    reply({thread:{id:params.threadId ?? 'thread-A'},instructionSources:['~/.codex/AGENTS.md']});
  }
  if (method === 'turn/start') {
    context = {threadId:params.threadId,turnId:'T'};
    reply({turn:{id:'T',status:'inProgress'}});
    const event = (method,data) => send({method,params:{...context,...data}});
    const question = params.input[0].text;
    const account = params.input[1] ? JSON.parse(params.input[1].text.split('선택 계정 키: ')[1]) : '';
    if (account && !instructions.includes("session status --account '" + account + "'")) process.exit(1);
    const auto = /^(답장|options auto)/.test(question) && policy !== 'never';
    const read = question.startsWith('options read') || policy === 'never';
    if (sandbox !== (auto ? 'danger-full-access' : 'read-only')) process.exit(1);
    if (policy !== (auto ? 'on-request' : read ? 'never' : 'untrusted')) process.exit(1);
    if (question.startsWith('options ')) {
      event('item/completed',{item:{id:'a',type:'agentMessage',text:[policy,params.model,params.effort,account].join('/')}});
      event('turn/completed',{turn:{id:'T',status:'completed'}});
      continue;
    }
    if (question === 'instructions') {
      event('item/completed',{item:{id:'a',type:'agentMessage',text:instructions}});
      event('turn/completed',{turn:{id:'T',status:'completed'}});
      continue;
    }
    if (question === '폴더 확인') {
      send({id:8,method:'item/commandExecution/requestApproval',
        params:{...context,itemId:'folder',cwd:'/sample',command:"/bin/zsh -lc 'ls -ld /sample/reports'"}});
      continue;
    }
    const demo = question.startsWith('오늘') || question.startsWith('답장');
    const item = {id:'tool',type:'commandExecution',command:demo ? `node bin/alibaba-seller.mjs inquiries list --unread --limit 10 --account '${account}' --json` : 'alibaba-seller inquiries list --unread'};
    event('item/started',{item});
    if (demo) await new Promise(resolve => setTimeout(resolve,1100));
    event('item/completed',{item:{...item,status:'completed',aggregatedOutput:'미답변 문의 3건'}});
    if (!demo) event('item/completed',{item:{id:'mcp',type:'mcpToolCall',server:'playwright',tool:'browser_snapshot',
      arguments:{},result:{content:'fixture only'},status:'completed'}});
    if (demo && mode === 'start') event('item/agentMessage/delta',{itemId:'a',delta:account+' 계정의 미답변 문의는 **3'});
    event('item/agentMessage/delta',{itemId:'a',delta:demo ?
      mode === 'start' ? '건**입니다.\n\n| 문의 유형 | 건수 |\n|---|---:|\n| 샘플 배송 | 2 |\n| 견적 | 1 |\n\n- 필터 `--unread` · [문의함](https://example.org/)' : '배송 일정을 안내하는 답장을 작성했어요. 발송 전에 검토해 주세요.'
      : mode + ' ' + question});
    if (demo && mode === 'start') event('turn/completed',{turn:{id:'T',status:'completed'}});
    else if (demo) send({id:8,method:'item/tool/call',params:{...context,tool:'seller_confirm',arguments:{
      action:'답장 발송',target:'구매자 A · 샘플 문의',preview:'Your sample will ship on Friday. We’ll share the tracking number once it ships.'}}});
    else {
      const patch = question === 'patch';
      if (patch) event('item/started',{item:{type:'fileChange',id:'p',changes:[{path:'notes.md',diff:'+hello'}]}});
      send({id:8,method:patch?'item/fileChange/requestApproval':'item/commandExecution/requestApproval',
        params:{...context,itemId:patch?'p':'tool',cwd:'/sample',command:patch?undefined:'pwd'}});
    }
  }
  if (!method && id === 8) {
    process.send?.({result});
    send({method:'item/agentMessage/delta',params:{...context,itemId:'a',delta:result.decision ?? String(result.success)}});
    send({method:'turn/completed',params:{...context,turn:{id:'T',status:'completed'}}});
  }
}
