/** An inbox observation is neither a claim nor a grant. Exercise both MCP
 * projections, status changes between calls, and roles with no current seat. */
import assert from 'node:assert/strict';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {createMemoryMcpServer} from '../src/mcp-service.js';
import {createOwnerMemoryServer} from '../src/role-memory-service.js';
import {mailboxSnapshot} from '../src/core/office-message-state.js';
import {roleRuntimeId} from '../src/core/roles.js';
import {approveRole,testRole} from './helpers/role-fixture.js';
import {toolJson} from './helpers/tool-json.js';

await using f=await testRole();
const {graph,admin,host,roleId,db}=f;
const actor=(id:string)=>({...host,nativeChatId:id,runtimeId:roleRuntimeId(host.principal,host.agentId,'opencode',id)});
const sender=actor('peer');
const application=await graph.roles.application({action:'submit',name:'Peer',introduction:'Peer',reason:'Test',key:'apply'},sender);
const peer=await approveRole(graph,application,admin);
const closes:(()=>Promise<void>)[]=[];
await using _cleanup={async [Symbol.asyncDispose](){for(const end of closes)await end();}};
async function connect(owner=host,catalog:'memory'|'compact'|'lean'|'full'='compact'){
  const svc=catalog==='memory'?createOwnerMemoryServer(graph,{trusted:owner}):
    createMemoryMcpServer(graph,{trusted:owner,toolProfile:'office',enableTasks:false,officeCatalog:catalog});
  const c=new Client({name:'attention',version:'1'});
  const [a,b]=InMemoryTransport.createLinkedPair();
  closes.push(async()=>{await c.close();await svc.close();});
  await Promise.all([c.connect(a),svc.server.connect(b)]);
  const names=(await c.listTools()).tools.map(t=>t.name);
  if(catalog!=='memory')for(const tool of ['office_receive','office_message','office_wait','office_context'])assert(names.includes(tool));
  return async (name:string,args:Record<string,unknown>={},expect:'ok'|'error'='ok')=>{
    const response=await c.callTool({name,arguments:args,_meta:{'ai.opencode/sessionID':owner.nativeChatId}});
    const data=toolJson(response,expect);
    if(name==='memory_identity'&&expect==='ok'){
      assert.deepEqual((response.structuredContent as any).pendingControl,data.pendingControl);
      assert.deepEqual((response.structuredContent as any).controlDetails,data.controlDetails);
    }
    if(name==='role_sync'){
      const structured=response.structuredContent as any;
      assert(!data.paged&&!structured.paged);
      assert.deepEqual(structured.attention,data.attention);
      assert.deepEqual(structured.controlRequests,data.controlRequests);
    }
    return data;
  };
}
const sync=await connect();
const memory=await connect(host,'memory');
const readCall={tool:'office_receive',arguments:{action:'list'}};
const check=async(pendingMessages:number,processingMessages:number)=>{
  const detail={pendingMessages,processingMessages};
  const state=await sync('role_sync',{includeGuidance:false});
  const restored=await memory('memory_resume');
  const open=!!(pendingMessages||processingMessages);
  const expected=open&&!state.controlRequests.length?readCall:undefined;
  assert.deepEqual(state.attention,{...detail,...(expected?{readCall}: {})});
  assert.deepEqual(restored.attention.readCall,expected);
  assert.deepEqual(state.resume.arguments,{});
  assert.equal(restored.attention.pendingMessages,pendingMessages);
  assert.equal(restored.attention.processingMessages,processingMessages);
  assert.equal(state.processing.length,Math.min(processingMessages,20));
  assert.equal(state.processingHasMore,processingMessages>20);
  if(!restored.attention.controlRequests.length){
    for(const hint of [state.resume.next,restored.next]){
      assert.equal(hint.includes('attention.readCall'),open);
      if(open)assert.match(hint,/mail work or refresh/);
      if(!pendingMessages&&!processingMessages)assert.doesNotMatch(hint,/office_wait|office_context|role_sync/);
    }
  }
  assert(!JSON.stringify([state,restored]).includes('canary:'));
  return state;
};
const unbound=await connect(actor('personal'));
const inactive=await unbound('role_sync');
assert(!inactive.identity&&!inactive.attention&&!inactive.resume);
assert.doesNotMatch(inactive.instructions,/office_receive|memory_resume/);
assert.equal(inactive.memoryAccess,'human_when_identified');
const start=await check(0,0);
assert.equal(start.assignments.length,0);
const empty=await sync('office_receive',{action:'list'});
assert(!empty.messages.length&&!empty.hasMore);
assert.equal(empty.nextPage,null);
assert.equal(empty.nextCursor,0);
assert(empty.cursorScope);
assert.doesNotMatch(empty.nextAction,/action=take|office_wait/);
console.log('PASS inactive and active roles, quiet recovery, explicit refresh, tools still discoverable');

const send=async(key:string,officeId?:string)=>graph.building.message({action:'send',recipient:roleId,
  key,body:'canary:'+key,...(officeId?{officeId}:{})},sender);
const link=(messageId:string)=>({kind:'message',id:messageId});
const task=async(id:string,sources:ReturnType<typeof link>[],officeId?:string,progress='In progress')=>
  memory('memory_action',{tool:'memory_continuity_task',arguments:{
    key:'task-'+id,reason:'Record sources',officeId,
    task:{id,title:id,progress,status:'doing',expectedRevision:0,sources}
  }});
const resume=async(input={})=>{
  const data=await memory('memory_resume',input);
  assert.equal(data.contextBudget.used,Buffer.byteLength(JSON.stringify(data)));
  assert(data.contextBudget.used<=data.contextBudget.limit);
  assert(!JSON.stringify(data).includes('canary:'));
  return data;
};
const source=(messageId:string,state='pending')=>({state,tool:'office_message',arguments:{action:'get',messageId}});
const direct=await send('direct');
assert(!(await resume()).sourceMail,'an open inbox alone proves no task relationship');
await task('personal',[link(direct.messageId),link(direct.messageId)]);
assert.deepEqual((await resume()).sourceMail,{reads:[source(direct.messageId)]});
assert.equal((await memory('memory_resume')).attention.pendingMessages,1,'mail after sync is immediately visible');
for(const catalog of ['lean','compact','full'] as const){
  const run=await connect(host,catalog);
  const state=await run('role_sync');
  assert.deepEqual(state.attention,{pendingMessages:1,processingMessages:0,readCall});
  assert(!state.assignments.length);
  const page=await run('office_receive',{action:'list',afterSeq:empty.nextCursor,cursorScope:empty.cursorScope});
  assert.deepEqual(page.messages.map((m:any)=>m.id),[direct.messageId]);
  assert.equal(page.hasMore,false);
  if(catalog==='full'){
    assert.equal(page.nextPage.afterSeq,page.nextCursor);
    assert.equal(page.nextPage.cursorScope,page.cursorScope);
  }else assert.equal(page.nextPage,null);
}
assert.equal((await sync('office_receive',{action:'list'})).messages[0].state,'pending');
await check(1,0);
const claimed=await sync('office_receive',{key:'take-one'});
assert.equal(claimed.messages[0].id,direct.messageId);
assert.equal(claimed.nextPage.action,'list','preserve take receipts');
assert.equal((await check(0,1)).processing[0].messageId,direct.messageId);
const seats=[peer.roleId,roleId].map((roleId,i)=>({roleId,label:'Member',role:'member',id:'seat-'+i}));
const room=(expectedRevision:number,count:number)=>graph.roles.configureOffice({
  title:'QA',state:'active',id:'room',expectedRevision,seats:seats.slice(0,count)},admin);
await room(0,2);
const posted=await send('room-note','room');
await task('shared',[link(posted.messageId)],'room');
const linked=(await resume()).sourceMail.reads;
assert.equal(linked.length,2);
assert.deepEqual(linked.find((r:any)=>r.state==='processing'),source(direct.messageId,'processing'));
const lookup=linked.find((r:any)=>r.state==='pending');
assert.deepEqual(lookup,source(posted.messageId));
assert.equal((await sync(lookup.tool,lookup.arguments)).message.body,'canary:room-note');
assert(!(await sync('role_sync')).sourceMail);
const current=await check(1,1);
const both=await sync(current.attention.readCall.tool,current.attention.readCall.arguments);
assert.deepEqual(both.messages.map((m:any)=>m.state),['processing','pending']);
await room(1,1);
const afterMove=await resume();
assert.deepEqual(afterMove.sourceMail,{reads:[source(direct.messageId,'processing')]});
assert(!JSON.stringify(afterMove).includes(posted.messageId),'a hidden office task must not leak linked IDs');
assert.equal((await check(1,1)).assignments.length,0);
assert.deepEqual((await sync('office_receive',{action:'list'})).messages.map((m:any)=>m.id),[direct.messageId,posted.messageId]);
const finish=async(messageId:string,key:string)=>sync('office_message',{action:'finish',messageId,result:'Done',key});
await finish(direct.messageId,'done');
await check(1,0);
await sync('office_receive',{key:'take-second'});
await finish(posted.messageId,'done-again');
await check(0,0);
assert(!(await resume()).sourceMail,'archived links stay in history');
const history=await sync('office_receive',{action:'list',state:'archived'});
assert.equal(history.messages.length,2);
assert.equal(history.nextPage,null);
assert.match(history.nextAction,/Archived/);
assert.equal((await (await connect(sender))('role_sync')).attention.pendingMessages,2,'sender has two independent receipts');
console.log('PASS role-owned mail across seat changes, mixed open states, receipt isolation and archived searches');

// Two replies to a sent request, one unrelated message from the same peer.
// Recovery must not mark anything read or send a task record to Office.
const sent=await graph.building.message({action:'send',key:'sent',recipient:peer.roleId,body:'canary:sent'},host);
await memory('memory_action',{tool:'memory_continuity_checkpoint',arguments:{
  key:'checkpoint',reason:'Handoff',expectedRevision:0,summary:{goal:'Review',progress:'Awaiting confirmation',sources:[link(sent.messageId)]}
}});
const unrelated=await send('same-peer');
assert(!(await resume()).sourceMail);
const reply=(key:string,officeId?:string)=>graph.building.message({action:'send',key,body:'canary:'+key,replyTo:sent.messageId,officeId},sender);
const a=await reply('reply-a'),b=await reply('reply-b');
await graph.building.message({action:'take',messageId:a.messageId,key:'read-a'},host);
const thread={openReplies:2,tool:'office_receive',arguments:{action:'list',replyTo:sent.messageId}};
assert.deepEqual((await resume()).sourceMail,{reads:[thread]});
// Legacy rows with one parent still work. The list query accepts
// either field, so conflicting values must suppress both thread hints.
const legacyCount=async()=>(await mailboxSnapshot(db,roleId,{sources:new Set([sent.messageId])})).signals.get(sent.messageId)?.openReplies;
await db.exec('SAVEPOINT legacy');
try{
  await db.run('UPDATE role_messages SET request_id=reply_to,reply_to=NULL WHERE id=?',b.messageId);
  assert.equal(await legacyCount(),2);
  await db.run('UPDATE role_messages SET reply_to=? WHERE id=?',unrelated.messageId,b.messageId);
  assert.equal(await legacyCount(),undefined);
  await db.run('UPDATE role_messages SET request_id=reply_to,reply_to=? WHERE id=?',sent.messageId,b.messageId);
  assert.equal(await legacyCount(),undefined);
}finally{await db.exec('ROLLBACK TO legacy; RELEASE legacy')}
const page=await sync(thread.tool,thread.arguments);
assert.deepEqual(page.messages.map((m:any)=>m.id),[a.messageId,b.messageId]);
assert.deepEqual(page.messages.map((m:any)=>m.state),['processing','pending']);
for(const catalog of ['lean','compact','full'] as const){
  const run=await connect(host,catalog);
  const invalid=await run('office_receive',{action:'take',key:'open-must-not-claim',state:'open'},'error');
  assert.equal(invalid.error.code,'invalid_input');
  const first=await run('office_receive',{action:'list',state:'open',limit:2});
  assert(first.hasMore);
  assert.equal(first.nextPage.state,'open');
  assert.equal((await run('office_receive',{...first.nextPage,state:'all'},'error')).error.code,'invalid_input');
  const rest=await run('office_receive',first.nextPage);
  const received=[...first.messages,...rest.messages];
  assert.deepEqual(received.map((m:any)=>m.id),[unrelated.messageId,a.messageId,b.messageId]);
  assert.deepEqual(received.map((m:any)=>m.state),['pending','processing','pending']);
  const filter=await run('office_receive',{...thread.arguments,state:'open',includeArchived:true});
  assert.deepEqual(filter.messages,page.messages);
  assert.equal((await run('office_receive',{action:'list',state:'open',direction:'sent'})).messages
    .some((m:any)=>m.id===sent.messageId),true);
}
await room(2,2);
const movedReply=await reply('new-scope','room');
assert(!(await resume()).sourceMail,'a broad thread across offices is ambiguous');
const close=async(messageId:string,key:string)=>{
  await graph.building.message({action:'take',messageId,key:key+'-take'},host);
  await finish(messageId,key+'-finish');
};
await close(movedReply.messageId,'mixed-scope');
await finish(a.messageId,'done-a');
assert.deepEqual((await resume()).sourceMail,{reads:[{...thread,openReplies:1}]});
await close(b.messageId,'b');
assert(!(await resume()).sourceMail);
await close(unrelated.messageId,'other');
await room(3,1);
console.log('PASS scoped links, task deduplication, checkpoint replies and unrelated mail');
const ids:string[]=[];
for(let i=0;i<22;i++)ids.push((await send('batch-'+i)).messageId);
await sync('office_receive',{key:'bulk-a',limit:20,contextBudgetBytes:65536,responseBudgetBytes:65536});
await sync('office_receive',{key:'bulk-b',limit:2});
const busy=await check(0,22);
const all=await sync('office_receive',{action:'list',state:'all',limit:4});
assert.equal(all.messages.filter((m:any)=>m.state==='archived').length,4);
assert.match(all.nextAction,/Archived/);
assert.deepEqual(busy.processing.map((m:any)=>m.messageId),ids.slice(0,20));
const paged=[];
let args:any={action:'list',limit:4};
for(let n=0;n<10;n++){
  const page=await sync('office_receive',args);
  paged.push(...page.messages.map((m:any)=>m.id));
  if(!page.hasMore){
    assert.equal(page.nextPage,null);
    break;
  }
  assert.equal(page.nextPage.afterSeq,page.nextCursor);
  assert.equal(page.nextPage.limit,4);
  assert.equal(page.nextPage.cursorScope,page.cursorScope);
  args=page.nextPage;
}
assert.deepEqual(paged,ids);
await task('bulk',ids.slice(0,6).map(link));
const bulk=await resume();
assert.deepEqual(bulk.sourceMail,{more:true,reads:ids.slice(0,4).map(id=>source(id,'processing'))});
const {sourceMail:_,...withoutLinks}=bulk;
const tight=await resume({contextBudgetBytes:Buffer.byteLength(JSON.stringify(withoutLinks))});
assert(!tight.sourceMail);
assert.deepEqual(tight.identity,bulk.identity);
assert.equal(tight.identity.roleId,roleId);
const {identity,pondId,...tasksOnly}=withoutLinks;
const smaller=await resume({contextBudgetBytes:Buffer.byteLength(JSON.stringify(tasksOnly))});
assert(!smaller.identity&&!smaller.sourceMail);
assert.deepEqual(smaller.tasks,bulk.tasks);
assert.deepEqual(tight.tasks,bulk.tasks,'task sources must win over optional shortcuts');
assert.deepEqual(tight.checkpoints,bulk.checkpoints);
await task('long',[link(ids[10])],undefined,'x'.repeat(700));
let cursor:string|undefined,seen=0;
do{
  const data=await resume({cursor,contextBudgetBytes:2240});
  const visible=data.tasks.flatMap((item:any)=>item.sources.map((s:any)=>s.id));
  for(const item of data.sourceMail?.reads??[])assert(visible.includes(item.arguments.messageId));
  cursor=data.nextCursor;
  seen++;
}while(cursor);
assert(seen>1);
const sampleQuery='pager frequency';
await memory('memory_save',{content:'The pager frequency label is sample-32.',idempotencyKey:'frequency'});
const earlier=await memory('memory_search',{query:sampleQuery,view:'full'});
assert(earlier.results.length>0);
assert(!earlier.pendingControl&&!earlier.controlDetails);
const issued=await graph.officeCollaboration.requestControl({roleId,action:'pause',reason:'Review first',key:'pause'},admin);
const paused=await check(0,22);
assert.equal(paused.controlRequests[0].action,'pause');
assert.match(paused.resume.next,/control/i);
assert.doesNotMatch(paused.resume.next,/office_receive/);
const hold=await memory('memory_resume');
assert.match(hold.attention.controlDetails,/office_host/);
assert(!hold.sourceMail);
assert.doesNotMatch(hold.next,/office_receive/);
assert.deepEqual(await db.all('PRAGMA foreign_key_check'),[]);
console.log('PASS bounded preview, all pages still readable, pending human controls take priority');

const inspect=(data:any)=>{
  assert.deepEqual(data.pendingControl,{id:issued.id,action:'pause'});
  assert.match(data.controlDetails,/role_sync/);
  assert(!JSON.stringify(data).includes('Review first'));
  return data;
};
const boundIdentity=inspect(await memory('memory_identity'));
const binding=boundIdentity.identity;
assert.equal(await graph.officeCollaboration.readControl({...binding,bindingEpoch:binding.bindingEpoch+1}),undefined);
assert.equal(await graph.officeCollaboration.readControl({...binding,roleId:peer.roleId}),undefined);
for(const who of [sender,actor('personal')]){
  const extra=await connect(who,'memory');
  assert(!(await extra('memory_identity')).pendingControl);
}
const checked=inspect(await memory('memory_search',{query:sampleQuery,view:'full'}));
assert.deepEqual(checked.results,earlier.results);
inspect(await memory('memory_brief',{task:sampleQuery}));
inspect(await memory('memory_action',{tool:'memory_get',arguments:{nodeId:earlier.results[0].id}}));
inspect(await memory('memory_expand',{recallId:checked.recallId,supplement:'auto'}));
assert(!(await memory('memory_action',{tool:'memory_get',describe:true})).pendingControl);
const messagePage=inspect(await sync('office_receive',{action:'list',limit:1}));
assert.equal(messagePage.messages.length,1);
inspect(await sync('office_message',{action:'get',messageId:messagePage.messages[0].id}));
const pointer=await sync('office_receive',{action:'list',responseBudgetBytes:2048,limit:20});
assert(pointer.paged);
assert.deepEqual(pointer.pendingControl,{id:issued.id,action:'pause'});
assert.match(pointer.notice,/role_sync/);
const scopeKey=await db.get('SELECT actor FROM office_response_pages WHERE id=?',[pointer.id]);
assert(scopeKey?.actor);
const {n:used}=await db.get('SELECT COUNT(*) n FROM office_response_pages WHERE actor=?',[scopeKey.actor]);
for(let i=used;i<32;i++)await db.run('INSERT INTO office_response_pages VALUES(?,?,?,?)',
  ['pressure-'+i,scopeKey.actor,'{}',Date.now()+3600000]);
const blockedList=(await sync('office_receive',{action:'list',responseBudgetBytes:2048,limit:20},'error')).error;
assert.deepEqual(blockedList.details.pendingControl,pointer.pendingControl);
assert.match(blockedList.nextAction,/role_sync/);
assert.equal((await graph.officeCollaboration.controls(roleId,admin))[0].state,'requested');
await graph.officeCollaboration.host({action:'ack',requestId:issued.id,outcome:'acknowledged',evidence:'Reviewed'},host);
assert(!(await memory('memory_identity')).pendingControl);
assert(!(await sync('office_receive',{action:'list',limit:1})).pendingControl);
console.log('PASS pending control before direct reads, both identity channels, mail pages, active binding and acknowledgement');
