/** Synthetic SQLite + actual MCP handlers. No real hosts, models or production data. */
import {toolJson} from './helpers/tool-json.js';
import {approveRole} from './helpers/role-fixture.js';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';import {performance} from 'node:perf_hooks';
import express from 'express';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {GraphMemory} from '../src/core/graph-memory.js';import {roleRuntimeId} from '../src/core/roles.js';
import {createMemoryMcpServer} from '../src/mcp-service.js';import {officeWorkbench} from '../src/integrations/office-workbench.js';import {MindPondError} from '../src/core/errors.js';
const dir=await fs.mkdtemp(path.join(os.tmpdir(),'mindpond-send-wait-')),file=path.join(dir,'fixture.db');
const graph=new GraphMemory('.',{dbPath:file}),peer=new GraphMemory('.',{dbPath:file}),admin={v:1 as const,principal:'human',operator:true,issuedAt:0,expiresAt:Number.MAX_SAFE_INTEGER};
const actor=(chat:string)=>({v:1 as const,principal:'human',agentId:'host',runtimeId:roleRuntimeId('human','host','codex',chat),runtimeMode:'codex_metadata' as const,nativeChatId:chat,transport:'http-mcp' as const,issuedAt:0,expiresAt:Number.MAX_SAFE_INTEGER});
let service:ReturnType<typeof createMemoryMcpServer>|undefined,client:Client|undefined,http:any,authorized=true,passed=0;let drainInbox=async()=>{};
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));
const until=async(fn:()=>Promise<any>,ms=2000)=>{const start=performance.now();while(performance.now()-start<ms){const r=await fn();if(r)return r;await sleep(15);}throw Error('Fixture condition timed out');};
const test=async(name:string,run:()=>Promise<void>)=>{try{await drainInbox();await run();passed++;console.log('PASS '+name);}catch(e){console.error('FAIL '+name,e);throw e;}};
const rejects=(run:()=>Promise<unknown>,code:string)=>assert.rejects(run,(e:any)=>{assert.equal(e.code,code,e.message);assert(e.nextAction);return true;});
try{
 await graph.init();await graph.offices.configureAgent({id:'host',principal:'human',name:'Synthetic host',host:'generic',state:'active',expectedRevision:0},admin);
 const roles: string[]=[];for(const name of ['a','b','c']){const p=await graph.roles.application({action:'submit',name:'Synthetic '+name,introduction:'Fictional test role',reason:'Send-wait regression',key:'apply'},actor(name));roles.push((await approveRole(graph, p, admin)).roleId);}
 await graph.roles.configureOffice({id:'room',title:'Fixture room',state:'active',expectedRevision:0,seats:roles.map((roleId,n)=>({id:'seat-'+n,roleId,label:'Fixture',role:'member'}))},admin);
 await peer.init();const db=(graph as any).db;
 service=createMemoryMcpServer(graph,{trusted:actor('a'),authorizeWait:async()=>{if(!authorized)throw new MindPondError('scope_denied','Synthetic credential revoked');}});client=new Client({name:'send-wait-fixture',version:'1'});const [s,c]=InMemoryTransport.createLinkedPair();await Promise.all([service.server.connect(s),client.connect(c)]);
 const raw=(args:any)=>client!.callTool({name:'office_message',arguments:args,_meta:{threadId:'a'}},undefined,{timeout:10000});
 const call=async(args:any)=>{let r:any=await raw(args);assert(!r.isError,JSON.stringify(r));let value=toolJson(r);if(value.paged){let text='',offset=0;do{const page:any=await client!.callTool({name:'office_context',arguments:{action:'page',id:value.id,offset},_meta:{threadId:'a'}});assert(!page.isError);const part=toolJson(page);text+=part.text;if(part.nextOffset===null)break;offset=part.nextOffset;}while(true);r=JSON.parse(text);value=toolJson(r);}return value;};
 drainInbox=async()=>{for(const state of ['pending','processing']){const page=await graph.building.receive({action:'list',state,limit:20},actor('a'));for(const m of page.messages){if(m.state==='pending')await graph.building.message({action:'take',messageId:m.id,key:'cleanup-take-'+m.id},actor('a'));await graph.building.message({action:'finish',messageId:m.id,result:'Fixture cleanup',key:'cleanup-finish-'+m.id},actor('a'));}}};
 const setMin=async(minimumSeconds:number)=>{const current=await graph.building.replyWaitPolicy.get();return graph.building.replyWaitPolicy.manage({action:'set',minimumSeconds,expectedRevision:current.revision},admin);};
 const send=(key:string,extra:any={})=>({action:'send',recipient:roles[1],body:'Synthetic '+key,key,...extra});
 const recoveries=async()=>{const {waitRecovery}=await graph.roles.sync(actor('a'));assert(waitRecovery);return waitRecovery;};
 const originalFor=(key:string)=>db.get('SELECT * FROM role_messages WHERE sender=? AND body=?',[roles[0],'Synthetic '+key]);
 await test('schema/semantic errors send nothing; ordinary sends still return immediately',async()=>{
  const tools=(await client!.listTools()).tools.find(t=>t.name==='office_message')!;assert(tools.inputSchema.properties?.waitForReply);assert(tools.inputSchema.properties?.waitSeconds);
  const count=(await db.get('SELECT count(*) n FROM role_messages')).n;
  for(const i of [send('bad-duration',{waitForReply:true,waitSeconds:0}),send('needs-opt-in',{waitSeconds:1}),send('too-long',{waitForReply:true,waitSeconds:1801}),{action:'get',messageId:'absent',waitForReply:true}]){const r:any=await raw(i);assert(r.isError);assert.equal((await db.get('SELECT count(*) n FROM role_messages')).n,count);}
  const start=performance.now(),sent=await call(send('ordinary',{waitForReply:false}));assert(performance.now()-start<1000);assert(sent.messageId);assert.equal(sent.replyWait,undefined);
  await rejects(()=>graph.building.messageWithReplyWait({...send('bad-recipient'),recipient:'missing',waitForReply:true,waitSeconds:1},actor('a')),'invalid_input');assert.equal((await db.get('SELECT count(*) n FROM role_message_waits')).n,0);
 });
 await test('real lower-bound window ignores other recipients; same connection stays available for other roles',async()=>{
  await setMin(3);let settled=false;const start=performance.now(),waiting=call(send('floor',{waitForReply:true,waitSeconds:1})).finally(()=>{settled=true;});const original=await until(()=>originalFor('floor'));
  await graph.building.message({action:'send',recipient:roles[1],body:'Mail to another recipient',key:'unrelated'},actor('c'));await sleep(300);assert(!settled,'mail addressed to another role must not end waiting');
  const observed=await graph.building.receive({action:'list'},actor('b'));assert(observed.messages.some((m:any)=>m.id===original.id),'receiver can use same graph while sender waits');
  const result=await waiting;assert(performance.now()-start>=2900);assert.equal(result.replyWait.status,'timeout');assert.equal(result.replyWait.requestedSeconds,1);assert.equal(result.replyWait.effectiveSeconds,3);assert.equal(result.replyWait.minimumApplied,true);assert.equal(result.sent,true);assert.equal((await db.get('SELECT count(*) n FROM role_messages WHERE sender=? AND body=?',[roles[0],'Synthetic floor'])).n,1);
 });
 await test('an early internal timeout cannot violate the human minimum window',async()=>{
  await setMin(1);const original=graph.building.wait.bind(graph.building);let attempts=0;(graph.building as any).wait=async(...args:any[])=>{attempts++;return attempts===1?{status:'timeout',nextCursor:0}:(original as any)(...args);};
  const start=performance.now();try{const result=await call(send('early-timeout',{waitForReply:true,waitSeconds:1}));assert.equal(result.replyWait.status,'timeout');assert(performance.now()-start>=990);assert(attempts>=2);}finally{(graph.building as any).wait=original;await setMin(3);}
 });
 await test('linked reply returns before minimum with complete body and processing state; invitations alone do not wake',async()=>{
  const invitation=await graph.discussions.run({action:'create',officeId:'room',title:'Separate topic',question:'Invite only',doneWhen:'A decision',participants:[roles[0]],key:'invitation'},actor('c'));
  const start=performance.now();let settled=false;const waiting=call(send('linked',{waitForReply:true,waitSeconds:1})).finally(()=>{settled=true;});const original=await until(()=>originalFor('linked'));await sleep(100);assert(!settled,'invitation is not feedback');
  const reply=await peer.building.message({action:'send',replyTo:original.id,body:'Linked feedback',key:'linked-answer'},actor('b'));const result=await waiting;assert(performance.now()-start<2600);assert.equal(result.replyWait.status,'matched');assert.equal(result.replyWait.message.id,reply.messageId);assert.equal(result.receivedMessageId,reply.messageId);assert.equal(result.replyWait.message.body,'Linked feedback');assert.equal(result.replyWait.message.complete,true);assert.equal(result.replyWait.isReplyToSentMessage,true);assert.equal((await graph.building.message({action:'get',messageId:reply.messageId},actor('a'))).message.state,'processing');
  const room=await graph.discussions.run({action:'get',id:invitation.room.id},admin);await graph.discussions.run({action:'close',id:invitation.room.id,expectedRevision:room.room.revision},admin);
 });
 await test('taking is not feedback; finishing generates a linked result and reports current original state',async()=>{
  let settled=false;const waiting=call(send('completion',{waitForReply:true,waitSeconds:1})).finally(()=>{settled=true;});const original=await until(()=>originalFor('completion'));
  await graph.building.message({action:'take',messageId:original.id,key:'take'},actor('b'));await sleep(100);assert(!settled);await peer.building.message({action:'finish',messageId:original.id,result:'Verified fixture result',key:'finish'},actor('b'));
  const result=await waiting;assert.equal(result.state,'archived');assert.equal(result.replyWait.message.kind,'completion');assert.equal(result.replyWait.message.body,'Verified fixture result');
 });
 await test('only a linked reply returns complete content; unrelated inbox mail remains pending',async()=>{
  const text='🦆'.repeat(9990)+' important end';let settled=false;
  const pending=raw(send('full-inbox',{waitForReply:true,waitSeconds:1})).finally(()=>{settled=true;});
  const original=await until(()=>originalFor('full-inbox'));
  const unrelated=await graph.building.message({action:'send',recipient:roles[0],body:'Unrelated from the same recipient',key:'unrelated-from-recipient'},actor('b'));
  await sleep(300);assert(!settled);
  const incoming=await graph.building.message({action:'send',replyTo:original.id,body:text,metadata:{context:'Fictional complete message'},key:'full-inbox-message'},actor('b'));
  const result:any=await pending;assert(!result.isError);const value=toolJson(result);assert(!value.paged);assert.equal(value.receivedMessageId,incoming.messageId);assert.equal(value.replyWait.message.body,text);assert.equal(value.replyWait.message.metadata.context,'Fictional complete message');assert.deepEqual(value.replyWait.message.sourceRef,(await graph.building.message({action:'get',messageId:incoming.messageId},actor('a'))).sourceRef);assert.equal(value.replyWait.message.state,'processing');assert.equal(value.replyWait.message.complete,true);assert.equal(value.replyWait.isReplyToSentMessage,true);assert.equal(value.replyWait.wakeReason,'reply_available');assert.equal(value.state,'pending');
  assert.equal((await graph.building.message({action:'get',messageId:unrelated.messageId},actor('a'))).message.state,'pending');
 });
 await test('lost-response retry recovers processing delivery; archived work is not redelivered and send never duplicates',async()=>{
  const original=await originalFor('floor'),reply=await graph.building.message({action:'send',replyTo:original.id,body:'Late feedback',key:'late'},actor('b'));
  const first=await call(send('floor',{waitForReply:true,waitSeconds:2}));assert.equal(first.receivedMessageId,reply.messageId);assert.equal(first.replyWait.message.state,'processing');
  const retried=await call(send('floor',{waitForReply:true,waitSeconds:1}));assert.equal(retried.receivedMessageId,reply.messageId);assert.equal(retried.replyWait.message.body,'Late feedback');
  const recoveryForSend=async()=>(await recoveries()).filter(w=>w.sentMessageId===original.id);
  const [processing]=await recoveryForSend();
  assert.equal((await recoveryForSend()).length,1,'one recovery hint per committed send');
  assert.equal(processing.state,'processing');
  assert.equal(processing.message.id,reply.messageId);
  assert.equal(processing.message.preview,'Late feedback');
  assert.equal(processing.sendKey,undefined);
  assert.deepEqual(processing.nextCall,{tool:'office_message',arguments:{action:'get',messageId:reply.messageId}});
  await graph.building.message({action:'finish',messageId:reply.messageId,result:'Reviewed',key:'finish-late'},actor('a'));
  assert.deepEqual(await recoveryForSend(),[],'already archived replies never advise waiting again');
  const next=await graph.building.message({action:'send',replyTo:original.id,body:'Updated feedback',key:'next-linked'},actor('b'));const again=await call(send('floor',{waitForReply:true,waitSeconds:1}));assert.equal(again.receivedMessageId,next.messageId);assert.equal(again.replyWait.isReplyToSentMessage,true);assert.equal((await call(send('floor'))).messageId,original.id);
  assert.equal((await db.get('SELECT count(*) n FROM role_messages WHERE sender=? AND body=?',[roles[0],'Synthetic floor'])).n,1);
 });
 await test('concurrent distinct sends atomically claim distinct new work; duplicate send retries recover one delivery',async()=>{
  const one=call(send('parallel-one',{waitForReply:true,waitSeconds:1})),two=call(send('parallel-two',{waitForReply:true,waitSeconds:1}));await until(async()=>await originalFor('parallel-one')&&await originalFor('parallel-two'));
  const [first,second]=await Promise.all([originalFor('parallel-one'),originalFor('parallel-two')]);
  const sources=await Promise.all([graph.building.message({action:'send',replyTo:first.id,body:'First parallel reply',key:'parallel-in-1'},actor('b')),peer.building.message({action:'send',replyTo:second.id,body:'Second parallel reply',key:'parallel-in-2'},actor('b'))]);
  const results=await Promise.all([one,two]);assert.equal(new Set(results.map(r=>r.receivedMessageId)).size,2);assert.deepEqual(results.map(r=>r.receivedMessageId),sources.map(source=>source.messageId));assert(results.every(r=>r.replyWait.message.state==='processing'));
  for(const result of results)await graph.building.message({action:'finish',messageId:result.receivedMessageId,result:'Parallel fixture done',key:'parallel-done-'+result.receivedMessageId},actor('a'));
  const same1=call(send('parallel-same',{waitForReply:true,waitSeconds:1})),same2=call(send('parallel-same',{waitForReply:true,waitSeconds:1}));const sameRequest=await until(()=>originalFor('parallel-same'));
  const single=await graph.building.message({action:'send',replyTo:sameRequest.id,body:'One recoverable delivery',key:'parallel-single'},actor('b'));const same=await Promise.all([same1,same2]);assert(same.every(r=>r.receivedMessageId===single.messageId));assert.equal((await db.get('SELECT count(*) n FROM role_messages WHERE sender=? AND body=?',[roles[0],'Synthetic parallel-same'])).n,1);
 });
 await test('cancellation after inbox discovery leaves new work pending and unclaimed',async()=>{
  const abort=new AbortController(),original=graph.building.wait.bind(graph.building);
  (graph.building as any).wait=async(...args:any[])=>{const result=await (original as any)(...args);if(result.status==='matched')abort.abort();return result;};
  try{const pending=graph.building.messageWithReplyWait(send('cancel-before-take',{waitForReply:true,waitSeconds:1}),actor('a'),{signal:abort.signal});const request=await until(()=>originalFor('cancel-before-take'));const incoming=await graph.building.message({action:'send',replyTo:request.id,body:'Do not claim after cancellation',key:'cancel-inbox'},actor('b'));const result=await pending;assert.equal(result.replyWait.status,'cancelled');assert.equal(result.receivedMessageId,undefined);assert.equal((await graph.building.message({action:'get',messageId:incoming.messageId},actor('a'))).message.state,'pending');}finally{(graph.building as any).wait=original;}
 });
 await test('five-minute policy is used even for 10 seconds; cancellation preserves the committed send',async()=>{
  await setMin(300);const abort=new AbortController(),waiting=graph.building.messageWithReplyWait(send('five-minute',{waitForReply:true,waitSeconds:10}),actor('a'),{signal:abort.signal});
  const original=await until(()=>originalFor('five-minute')),record=await until(()=>db.get("SELECT * FROM role_message_waits WHERE role_id=? AND state='waiting' ORDER BY started_at DESC LIMIT 1",[roles[0]]));assert(record.expires_at-record.started_at>=299000);assert.equal(JSON.parse(record.conditions).purpose,'sent_message_reply');const recovery=(await recoveries()).find(w=>w.id===record.id);assert(recovery);assert.equal(recovery.sentMessageId,original.id);assert.equal(recovery.sendKey,'five-minute');assert.equal(recovery.resume,undefined,'recovery uses the original send key');
  abort.abort();const result=await waiting;assert.equal(result.messageId,original.id);assert.equal(result.sent,true);assert.equal(result.replyWait.status,'cancelled');assert.equal(result.replyWait.effectiveSeconds,300);
 });
 await test('30-minute policy is persisted and an MCP send returns its linked reply early',async()=>{
  const saved=await setMin(1800);
  assert.equal(saved.maximumSeconds,1800);
  assert.equal((await peer.building.replyWaitPolicy.get()).minimumSeconds,1800);
  try{
   const waiting=call(send('thirty-minute',{officeId:'room',waitForReply:true,waitSeconds:1800}));
   const original=await until(()=>originalFor('thirty-minute'));
   const record=await until(()=>db.get("SELECT * FROM role_message_waits WHERE role_id=? AND state='waiting' ORDER BY started_at DESC LIMIT 1",[roles[0]]));
   assert(record.expires_at-record.started_at>=1799000);
   const queue=await db.get("SELECT * FROM office_wait_queue WHERE binding_id=? AND state='running'",[record.binding_id]);
   assert(queue.expires_at-queue.created_at>=1809000);
   const reply=await peer.building.message({action:'send',replyTo:original.id,body:'Linked result at the new limit',key:'thirty-minute-reply'},actor('b'));
   const result=await waiting;
   assert.equal(result.replyWait.effectiveSeconds,1800);
   assert.equal(result.replyWait.requestedWaitMs,1800000);
   assert.equal(result.replyWait.status,'matched');
   assert.equal(result.receivedMessageId,reply.messageId);
   assert.equal(result.replyWait.message.state,'processing');
  }finally{await setMin(0);}
 });
 await test('omitted send timeout remains five minutes and independent wait retains its own limit',async()=>{
  const abort=new AbortController();
  const waiting=graph.building.messageWithReplyWait(send('default-wait',{waitForReply:true}),actor('a'),{signal:abort.signal});
  try{
   const record=await until(()=>db.get("SELECT * FROM role_message_waits WHERE role_id=? AND state='waiting' ORDER BY started_at DESC LIMIT 1",[roles[0]]));
   assert(record.expires_at-record.started_at>=299000&&record.expires_at-record.started_at<=300000);
  }finally{abort.abort();await waiting;}
  assert.equal((await waiting).replyWait.requestedSeconds,300);
  await rejects(()=>graph.building.wait({waitMs:300001},actor('a')),'invalid_input');
 });
 await test('user stop and active discussion interrupt without treating work as a reply; joined roles cannot send',async()=>{
  const waiting=call(send('stop',{waitForReply:true,waitSeconds:1}));await until(()=>originalFor('stop'));const control=await peer.officeCollaboration.requestControl({roleId:roles[0],action:'stop',reason:'Synthetic stop'},admin);const result=await waiting;assert.equal(result.replyWait.status,'control');assert.equal(result.replyWait.controlRequests[0].id,control.id);await graph.officeCollaboration.host({action:'ack',requestId:control.id,outcome:'acknowledged',evidence:'Fixture stopped'},actor('a'));
  const room=await graph.discussions.run({action:'create',officeId:'room',title:'Focus',question:'Synthetic focus',doneWhen:'Conclude',participants:[roles[1]],key:'focus'},actor('a'));
  const count=(await db.get('SELECT count(*) n FROM role_messages')).n;await rejects(()=>graph.building.messageWithReplyWait(send('blocked-in-room',{waitForReply:true,waitSeconds:1}),actor('a')),'scope_denied');assert.equal((await db.get('SELECT count(*) n FROM role_messages')).n,count);
  const current=await graph.discussions.run({action:'get',id:room.room.id},admin);await graph.discussions.run({action:'close',id:room.room.id,expectedRevision:current.room.revision},admin);
 });
 await test('wait-time credential revocation returns an accurate sent receipt and no reply body',async()=>{
  const pending=raw(send('revoked',{waitForReply:true,waitSeconds:1}));const original=await until(()=>originalFor('revoked'));authorized=false;const result:any=await pending;authorized=true;assert(result.isError);const error=toolJson(result).error;assert.equal(error.code,'scope_denied');assert.equal(error.details.sent,true);assert.equal(error.details.messageId,original.id);assert(error.nextAction.includes('key'));
 });
 await test('a failure after handler completion also reports sent=true instead of an ambiguous send failure',async()=>{
  const message=await call(send('post-check')),reply=await graph.building.message({action:'send',replyTo:message.messageId,body:'Private post-check reply',key:'post-reply'},actor('b'));
  const original=graph.building.messageWithReplyWait.bind(graph.building);(graph.building as any).messageWithReplyWait=async(...args:any[])=>{const result=await (original as any)(...args);authorized=false;return result;};
  try{const result:any=await raw(send('post-check',{waitForReply:true,waitSeconds:1}));assert(result.isError);const error=toolJson(result).error;assert.equal(error.details.sent,true);assert.equal(error.details.messageId,message.messageId);assert(!JSON.stringify(error).includes('Private post-check reply'));}finally{authorized=true;(graph.building as any).messageWithReplyWait=original;}
  assert((await graph.building.message({action:'get',messageId:reply.messageId},actor('a'))).message);
 });
 await test('policy is human-only, CAS-protected, idempotent and visible across SQLite processes',async()=>{
  await rejects(()=>graph.building.replyWaitPolicy.manage({action:'set',minimumSeconds:1,expectedRevision:0},actor('a')),'scope_denied');
  const legacy=await graph.building.replyWaitPolicy.get();
  await db.run("UPDATE office_meta SET value=? WHERE key='sendReplyWaitPolicy'",[JSON.stringify({minimumSeconds:legacy.minimumSeconds,revision:legacy.revision})]);
  assert.equal((await peer.building.replyWaitPolicy.get()).enabled,true);
  const old=await peer.building.replyWaitPolicy.get(),input={action:'set',minimumSeconds:4,expectedRevision:old.revision};const changed=await peer.building.replyWaitPolicy.manage(input,admin);assert.equal((await graph.building.replyWaitPolicy.get()).minimumSeconds,4);const retry=await peer.building.replyWaitPolicy.manage(input,admin);assert('replayed' in retry && retry.replayed===true);await rejects(()=>graph.building.replyWaitPolicy.manage({...input,minimumSeconds:5},admin),'stale_version');assert.equal(changed.maximumSeconds,1800);assert.equal(changed.toolTimeoutSeconds,1860);
 });
 await test('human can disable automatic waiting without preventing send, explicit waits or pending mail',async()=>{
  const old=await peer.building.replyWaitPolicy.get();
  await peer.building.replyWaitPolicy.manage({action:'set',enabled:false,minimumSeconds:old.minimumSeconds,expectedRevision:old.revision},admin);
  const incoming=await peer.building.message({action:'send',recipient:roles[0],body:'Keep this pending',key:'disabled-inbox'},actor('b'));
  const args=send('disabled',{waitForReply:true,waitSeconds:300});
  const waitsBefore=(await db.get('SELECT count(*) n FROM role_message_waits')).n;
  const first=await call(args),retry=await call(args);
  assert.equal(first.sent,true);
  assert.equal(first.replyWait.status,'disabled');
  assert.equal(first.receivedMessageId,undefined);
  assert.equal(first.messageId,retry.messageId);
  assert.equal((await db.get('SELECT count(*) n FROM role_message_waits')).n,waitsBefore);
  const observed=await graph.building.wait({waitMs:100},actor('a'));
  assert.equal(observed.status,'matched');
  assert.equal(observed.message.id,incoming.messageId);
  assert.equal((await graph.building.message({action:'get',messageId:incoming.messageId},actor('a'))).message.state,'pending');
 });
 await test('disabling from a peer process interrupts an active wait and re-enabling preserves the minimum',async()=>{
  const setEnabled=async(enabled:boolean)=>{
   const {minimumSeconds,revision}=await peer.building.replyWaitPolicy.get();
   return peer.building.replyWaitPolicy.manage({action:'set',enabled,minimumSeconds,expectedRevision:revision},admin);
  };
  const enabled=await setEnabled(true);
  assert.equal(enabled.minimumSeconds,4);
  const waiting=call(send('disable-active',{waitForReply:true,waitSeconds:300}));
  await until(()=>db.get("SELECT id FROM role_message_waits WHERE state='waiting'"));
  const disabled=await setEnabled(false);
  const replay=await peer.building.replyWaitPolicy.manage({action:'set',enabled:false,minimumSeconds:4,expectedRevision:enabled.revision},admin);
  assert('replayed' in replay && replay.replayed===true);
  const result=await waiting;
  const recovery=(await recoveries()).find(w=>w.sentMessageId===result.messageId);assert(recovery);
  assert.equal(recovery.resume,undefined);
  assert.equal(recovery.sendKey,undefined);
  assert.equal(result.sent,true);
  assert.equal(result.replyWait.status,'disabled');
  assert.equal(result.receivedMessageId,undefined);
  assert.equal((await db.get("SELECT count(*) n FROM role_message_waits WHERE state='waiting'")).n,0);
  assert.equal((await db.get('SELECT count(*) n FROM office_wait_queue')).n,0);
  assert.equal(disabled.minimumSeconds,4);
  await setEnabled(true);
 });
 await test('a shutdown between inbox discovery and claim survives immediate re-enable',async()=>{
  const original=graph.building.wait.bind(graph.building);
  (graph.building as any).wait=async(...args:any[])=>{
   const result=await (original as any)(...args);
   if(result.status==='matched'){
    for(const enabled of [false,true]){
     const {minimumSeconds,revision}=await peer.building.replyWaitPolicy.get();
     await peer.building.replyWaitPolicy.manage({action:'set',enabled,minimumSeconds,expectedRevision:revision},admin);
    }
   }
   return result;
  };
  try{
   const waiting=call(send('switch-race',{waitForReply:true,waitSeconds:300}));
   const request=await until(()=>originalFor('switch-race'));
   const incoming=await peer.building.message({action:'send',replyTo:request.id,body:'Pending across the shutdown',key:'switch-race-inbox'},actor('b'));
   const result=await waiting;
   assert.equal(result.replyWait.status,'disabled');
   assert.equal(result.receivedMessageId,undefined);
   assert.equal((await graph.building.message({action:'get',messageId:incoming.messageId},actor('a'))).message.state,'pending');
  }finally{(graph.building as any).wait=original;}
 });
 await test('office sender policy requires a choice, leaves other scopes alone, and stops an active wait',async()=>{
  const setRole=async(mode:string)=>{
   const {revision}=await peer.building.replyWaitPolicy.get();
   return peer.building.replyWaitPolicy.manage({action:'set_role',officeId:'room',roleId:roles[0],mode,expectedRevision:revision},admin);
  };
  await setRole('require_choice');
  const args=send('office-choice',{officeId:'room'});
  const missing:any=await raw(args);
  assert(missing.isError);assert.equal(toolJson(missing).error.field,'waitForReply');
  assert(!await originalFor('office-choice'));
  const immediate=await call({...args,waitForReply:false});
  assert(immediate.messageId);assert(!immediate.replyWait);
  assert((await call(send('direct-unchanged'))).messageId);
  const other=await graph.building.messageWithReplyWait({action:'send',officeId:'room',recipient:roles[0],body:'Other role still chooses',key:'role-b-choice'},actor('b'));
  const replyWithoutOffice:any=await raw({action:'send',replyTo:other.messageId,body:'Implicit office',key:'implicit-office'});
  assert(replyWithoutOffice.isError);
  const waiting=call(send('role-disable',{officeId:'room',waitForReply:true,waitSeconds:300}));
  await until(()=>originalFor('role-disable'));
  await setRole('off');await setRole('inherit');
  assert.equal((await waiting).replyWait.status,'disabled');
  assert.equal((await graph.building.replyWaitPolicy.get()).enabled,true);
 });
 await test('HTTP management requires login and returns policy in the normal state snapshot',async()=>{
  const app=express();app.use('/api/office-admin',express.json(),officeWorkbench(graph,{apiKey:'',operatorKey:'fixture-user',contextSecret:''}));http=app.listen(0,'127.0.0.1');await new Promise<void>(r=>http.once('listening',r));const base='http://127.0.0.1:'+http.address().port+'/api/office-admin/';let cookie='';const post=(route:string,body:any)=>fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json',Cookie:cookie},body:JSON.stringify(body)});
  assert.equal((await post('reply-wait-policy',{action:'get'})).status,401);const login=await post('login',{operatorKey:'fixture-user'});cookie=login.headers.get('set-cookie')!.split(';')[0];const state=await post('state',{});assert.equal(state.status,200);assert.equal((await state.json() as any).replyWaitPolicy.minimumSeconds,4);
  const current=(await (await post('reply-wait-policy',{action:'get'})).json()) as any;
  const saved=await post('reply-wait-policy',{action:'set',enabled:false,minimumSeconds:current.minimumSeconds,expectedRevision:current.revision});
  assert.equal(saved.status,200);
  assert.equal((await saved.json() as any).enabled,false);
  const previousVersionRow=await db.get("SELECT value FROM office_meta WHERE key='sendReplyWaitPolicy'");
  assert.deepEqual(Object.keys(JSON.parse(previousVersionRow.value)).sort(),['minimumSeconds','revision']);
  assert.equal((await (await post('state',{})).json() as any).replyWaitPolicy.enabled,false);
  assert.equal((await post('reply-wait-policy',{action:'set',minimumSeconds:1801,expectedRevision:0})).status,400);assert.equal((await post('reply-wait-policy',{action:'get',minimumSeconds:0})).status,400);
 });
 assert.equal((await db.all('PRAGMA foreign_key_check')).length,0);assert.equal((await db.get('SELECT count(*) n FROM office_wait_queue')).n,0);
 console.log('PASS '+passed+' send-and-wait scenarios; three-second floor measured in real time, five- and thirty-minute windows recorded; cancellation and early linked reply verified');
}finally{authorized=true;await client?.close();await service?.close();if(http)await new Promise<void>(r=>http.close(()=>r()));await peer.close();await graph.close();await fs.rm(dir,{recursive:true,force:true});}
