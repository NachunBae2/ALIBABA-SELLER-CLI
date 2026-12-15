import { createInterface } from 'node:readline';
const send = value => console.log(JSON.stringify(value));
let context, mode, sandbox;
for await (const line of createInterface({ input: process.stdin })) {
  const {id, method, params, result} = JSON.parse(line);
  const reply = result => send({id,result});
  if (method === 'initialize') reply({});
  if (method === 'account/read') reply({account:{type:'chatgpt'}});
  if (method === 'thread/start' || method === 'thread/resume') {
    if (params.approvalPolicy !== 'on-request' || !params.developerInstructions.includes('seller_confirm')) process.exit(1);
    if (!params.threadId && !params.dynamicTools.some(t => t.name === 'seller_confirm')) process.exit(1);
    sandbox = params.sandbox;
    mode = params.threadId ? 'resume' : 'start';
    reply({thread:{id:params.threadId ?? 'thread-A'},instructionSources:['~/.codex/AGENTS.md']});
  }
  if (method === 'turn/start') {
    context = {threadId:params.threadId,turnId:'T'};
    reply({turn:{id:'T',status:'inProgress'}});
    const event = (method,data) => send({method,params:{...context,...data}});
    const question = params.input[0].text;
    if (sandbox !== (question === 'patch' ? 'read-only' : 'danger-full-access')) process.exit(1);
    const demo = question.startsWith('오늘') || question.startsWith('답장');
    const item = {id:'tool',type:'commandExecution',command:'alibaba-seller inquiries list --unread'};
    event('item/started',{item});
    event('item/completed',{item:{...item,status:'completed',aggregatedOutput:'미답변 문의 3건'}});
    if (!demo) event('item/completed',{item:{id:'mcp',type:'mcpToolCall',server:'playwright',tool:'browser_snapshot',
      arguments:{},result:{content:'fixture only'},status:'completed'}});
    event('item/agentMessage/delta',{itemId:'a',delta:demo ?
      mode === 'start' ? '미답변 문의는 3건입니다. 가장 오래된 문의는 샘플 배송 일정에 관한 질문이에요.' : '배송 일정을 안내하는 답장을 작성했어요. 발송 전에 검토해 주세요.'
      : mode + ' ' + question});
    if (demo && mode === 'start') event('turn/completed',{turn:{id:'T',status:'completed'}});
    else if (demo) send({id:8,method:'item/tool/call',params:{...context,tool:'seller_confirm',arguments:{preview:'샘플 문의 · 구매자 A\nYour sample will ship on Friday. We’ll share the tracking number once it ships.'}}});
    else {
      const patch = question === 'patch';
      if (patch) event('item/started',{item:{type:'fileChange',id:'p',changes:[{path:'notes.md',diff:'+hello'}]}});
      send({id:8,method:patch?'item/fileChange/requestApproval':'item/commandExecution/requestApproval',
        params:{...context,itemId:patch?'p':'tool',command:patch?undefined:'pwd'}});
    }
  }
  if (!method && id === 8) {
    send({method:'item/agentMessage/delta',params:{...context,itemId:'a',delta:result.decision ?? String(result.success)}});
    send({method:'turn/completed',params:{...context,turn:{id:'T',status:'completed'}}});
  }
}
