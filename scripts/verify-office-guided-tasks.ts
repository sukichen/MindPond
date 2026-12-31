import {toolJson} from './helpers/tool-json.js';
import {seedHistoricalOffice} from './seed-historical-office.js';
/** Transport, identity, task state, and the temporary-to-durable discussion boundary. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {roleRuntimeId} from '../src/core/roles.js';
import {GraphMemory} from '../src/core/graph-memory.js';
import {MindPondError} from '../src/core/errors.js';
import { testGateway, type TestGateway } from './helpers/network-fixture.js';
import express from 'express';
import {officeWorkbench} from '../src/integrations/office-workbench.js';
import {tokenDigest} from '../src/integrations/network-config.js';

const dir=await fs.mkdtemp(path.join(os.tmpdir(),'mindpond-guided-tasks-'));
process.env.MINDPOND_EMBEDDING_MODE='text';
const graph=new GraphMemory('.',{dbPath:path.join(dir,'fixture.db')});
const human={v:1 as const,principal:'human',operator:true,issuedAt:0,expiresAt:Number.MAX_SAFE_INTEGER};
const token=randomBytes(32).toString('base64url');
let network: TestGateway | undefined,client:Client|undefined,memory:Client|undefined;
try{
  await graph.init();
  await graph.offices.configureAgent({id:'fixture',principal:'human',name:'Synthetic',host:'codex',state:'active',expectedRevision:0},human);
  const web=express();
  web.use(express.json());
  const admin=officeWorkbench(graph,{apiKey:'',operatorKey:'fixture-operator-key',contextSecret:''});
  web.use('/api/office-admin',admin);
  network = await testGateway(graph,{configuration:async()=>({version:2,grants:[
    {principal:'human',agentId:'fixture',credentialId:'fixture',tokenHash:tokenDigest(token),domains:[],toolProfile:'office' as const}
  ]})}, web);
  const base=new URL(network.base);
  client=new Client({name:'guided-task-fixture',version:'1'});
  await client.connect(new StreamableHTTPClientTransport(new URL('/mcp',base),{requestInit:{headers:{Authorization:'Bearer '+token}}}));
  async function call(chat:string,name:string,args:Record<string,unknown>,errorCode?:string) {
    const envelope=['office_guided_task','office_artifact'].includes(name)?{responseBudgetBytes:65536}:{};
    const result:any=await client!.callTool({name,arguments:{...args,...envelope},_meta:{threadId:chat}});
    const payload=toolJson(result);
    if(errorCode){
      assert(result.isError,JSON.stringify(result));
      assert.equal(payload.error.code,errorCode,JSON.stringify(payload));
      assert(payload.error.nextAction);
      return payload;
    }
    assert(!result.isError,JSON.stringify(result));
    return payload;
  }
  memory=new Client({name:'guided-task-memory-fixture',version:'1'});
  await memory.connect(new StreamableHTTPClientTransport(new URL('/memory/mcp',base),{requestInit:{headers:{Authorization:'Bearer '+token}}}));
  const role:Record<string,string>={};
  for(const chat of ['lead','worker','guest']){
    const application=await call(chat,'role_application',{action:'submit',name:chat,introduction:'Specialist '+chat,reason:'Regression',key:'apply'});
    assert.equal(application.revision,1);
    assert.deepEqual(application.statusCall,{tool:'role_application',arguments:{action:'status'}});
    assert.equal((await call(chat,application.statusCall.tool,application.statusCall.arguments)).application.id,application.applicationId);
    const approved=await graph.roles.review({applicationId:application.applicationId,expectedRevision:application.revision,action:'approve'},human);
    assert(approved.roleId);role[chat]=approved.roleId;
  }
  for(const officeId of ['studio','other'])await seedHistoricalOffice(graph,{
    id:officeId,title:officeId,state:'active',expectedRevision:0,
    seats:Object.entries(role).map(([name,roleId])=>({id:officeId+'-'+name,roleId,label:name,role:'member'}))
  },human);
  const officeId='studio';
  const task=(chat:string,args:Record<string,unknown>,code?:string)=>call(chat,'office_guided_task',{officeId,...args},code);
  const discussion=(chat:string,args:Record<string,unknown>,code?:string)=>call(chat,'office_discussion',args,code);
  const tools=await client.listTools();
  assert(tools.tools.some(t=>t.name==='office_guided_task'));
  assert.equal(tools.tools.find(t=>t.name==='office_guided_task_read')?.annotations?.readOnlyHint,true);
  assert.notEqual(tools.tools.find(t=>t.name==='office_guided_task')?.annotations?.readOnlyHint,true);
  assert(!tools.tools.some(t=>t.name==='memory_brief'),'task guidance must not add memory to Office MCP');

  const assignment={action:'create',ownerId:role.worker,title:'Inspect offline build',goal:'Find the first reproducible failure',acceptance:'Command and ABI evidence',instruction:'Use the staged archive',key:'assign'};
  await task('lead',assignment,'scope_denied');
  await graph.guidedTasks.settings({officeId,supervisorId:role.lead,expectedRevision:0},human);
  let waitingFinished=false;
  const waiting=call('worker','office_wait',{afterTaskChange:0,waitMs:4000}).then(result=>{
    waitingFinished=true;
    return result;
  });
  await new Promise(resolve=>setTimeout(resolve,100));
  assert(!waitingFinished,'an idle role should still be waiting before assignment');
  const created=(await task('lead',assignment)).task;
  assert.equal(created.origin,'supervisor');assert.match(created.uid,/^task_[a-f0-9]{32}$/);
  assert.equal((await task('lead',assignment)).task.uid,created.uid);
  const wake=await waiting;
  assert.equal(wake.status,'task_update');
  assert.equal(wake.wakeReason,'task_update');
  assert.equal(wake.nextCall.arguments.taskId,created.id);
  const workerActor={...human,operator:false,agentId:'fixture',runtimeId:roleRuntimeId('human','fixture','codex','worker'),transport:'http-mcp' as const};
  const store=graph.officeTaskStore(workerActor);
  const durable=await store.createTask({},1,{method:'tools/call',params:{
    name:'office_wait_task',arguments:{afterTaskChange:0,waitMs:4000}
  }});
  const payload=toolJson(await store.getTaskResult(durable.taskId));
  assert.equal(payload.status,'task_update');
  assert.deepEqual(payload.nextCall,wake.nextCall);
  assert.deepEqual(payload.resume,wake.resume);
  const taskId=created.id;
  assert.equal(created.status,'queued');
  assert(Number.isSafeInteger(created.receipts.queuedAt));
  assert.equal(created.receipts.claimedAt,null);
  const queuedDashboard=await task('lead',{action:'dashboard'});
  assert.equal(queuedDashboard.counts.queued,1);
  assert.equal(queuedDashboard.tasks[0].ownerName,'worker');
  assert.equal(queuedDashboard.tasks[0].ownerAvailable,true);
  await task('guest',{action:'dashboard'},'scope_denied');
  await task('lead',{action:'dashboard',officeId:'other'},'scope_denied');
  assert.equal((await task('lead',assignment)).task.id,taskId);
  await task('lead',{...assignment,title:'Different'},'idempotency_conflict');
  await task('guest',{action:'get',taskId},'not_found');
  assert.deepEqual((await task('guest',{action:'list'})).tasks,[]);
  const [officeIdentity,memoryIdentity]=await Promise.all([
    client.callTool({name:'role_sync',arguments:{responseBudgetBytes:2048},_meta:{threadId:'worker'}}),
    memory.callTool({name:'memory_identity',arguments:{},_meta:{threadId:'worker'}})
  ]);
  assert(!officeIdentity.isError && !memoryIdentity.isError);
  const receipt=(data:unknown)=>{
    assert(data && typeof data==='object' && 'identity' in data && 'pondId' in data);
    assert(data.identity && typeof data.identity==='object' && 'bindingId' in data.identity);
    return {identity:data.identity,pondId:data.pondId};
  };
  const officeBadge=receipt(officeIdentity.structuredContent);
  assert.deepEqual(officeBadge,receipt(memoryIdentity.structuredContent));
  assert.deepEqual(officeBadge.identity,{
    protocol:'mindpond.chat-identity.v1',mode:'role',roleId:role.worker,
    bindingId:officeBadge.identity.bindingId,bindingEpoch:1,hostId:'fixture',chat:{source:'codex',id:'worker'}
  });
  const sync=await call('worker','role_sync',{});
  assert.equal(sync.guidedTaskAttention.kind,'assignment');
  assert.deepEqual(sync.guidedTaskAttention.nextCall,wake.nextCall);
  assert.equal((await call('guest','role_sync',{})).guidedTaskAttention,undefined);
  assert.equal((await call('worker','office_wait',{waitMs:100})).status,'timeout','task wakes require explicit opt-in');
  const timeout=await call('worker','office_wait',{...wake.resume,waitMs:100});
  assert.equal(timeout.status,'timeout','already observed task changes must not wake again');
  assert.equal(timeout.resume.afterTaskChange,wake.taskUpdate.seq);
  await call('worker','office_wait',{afterTaskChange:0,replyTo:'any',waitMs:100},'invalid_input');
  const work=(await task('worker',{action:'get',taskId})).task;
  assert.deepEqual(work.guidance.memory.arguments,{task:'Inspect offline build',limit:3});
  assert.equal(work.guidance.memory.tool,'memory_brief');
  assert.deepEqual(work.claim,wake.nextCall);
  assert.deepEqual(work.toolReadiness.required,['office_guided_task_read','office_guided_task']);
  const claimedFirst=(await task('worker',wake.nextCall.arguments)).task;
  assert.equal(claimedFirst.status,'working');
  const recallProbe=await graph.saveMemory('Inspect offline build using locally verified checksums.',
    {domain:await graph.memoryOwners.domain({kind:'office',id:officeId})});
  // The first guided prefetch can start a different work window in the
  // same chat, without another explicit brief or a binding change.
  const previousBody='Prior unrelated task.'+' Check the backup.'.repeat(40);
  const prior=await graph.saveMemory(previousBody,
    {domain:await graph.memoryOwners.domain({kind:'agent',id:role.worker})});
  const workerMemory=async(name:string,args:Record<string,unknown>)=>toolJson(
    await memory!.callTool({name,arguments:args,_meta:{threadId:'worker'}}),'ok');
  const priorPage=await workerMemory('memory_brief',{task:'Prior unrelated task',view:'full'});
  const priorRead={nodeId:prior.id,reuseRecallId:priorPage.recallId};
  assert.equal((await workerMemory('memory_get',priorRead)).contentRef?.recallId,priorPage.recallId);
  const resumed=await memory.callTool({name:'memory_resume',arguments:{},_meta:{threadId:'worker'}});
  const evidence=JSON.parse((resumed.content as any)[0].text);
  assert.equal(evidence.taskEvidence?.taskId,taskId,JSON.stringify(evidence));
  assert(evidence.taskEvidence.results.some((h:any)=>h.id===recallProbe.id));
  assert(evidence.taskEvidence.results.every((h:any)=>!('depth' in h)&&!('path' in h)));
  const guidedUsage:any=await graph.manageUsage({action:'detail',itemId:evidence.taskEvidence.recallId},human);
  assert.equal(guidedUsage.context.focus.id,taskId);
  assert.equal(guidedUsage.context.focus.source,'guided');
  assert.equal(evidence.contextBudget.used,Buffer.byteLength(JSON.stringify(evidence)));
  assert.equal((await workerMemory('memory_get',priorRead)).content,previousBody);
  // A pause can arrive after the initial control check but before a
  // speculative memory read completes. A retry must not obscure it.
  const raceMail=await call('guest','office_message',{action:'send',recipient:role.worker,
    body:'Keep this record processing during the interruption.',key:'during-prefetch'});
  await call('worker','office_message',{action:'take',messageId:raceMail.messageId,key:'take-before-prefetch'});
  const originalRecall=graph.recallPresented;
  let pauseId:string|undefined;
  try{
    graph.recallPresented=async()=>{
      pauseId=(await graph.officeCollaboration.requestControl({roleId:role.worker,action:'pause',
        reason:'Simulated pause during prefetch',key:'pause-prefetch'},human)).id;
      throw new MindPondError('temporarily_unavailable','Simulated interruption');
    };
    const raced=toolJson(await memory.callTool({name:'memory_resume',arguments:{},_meta:{threadId:'worker'}}),'ok');
    assert(pauseId);
    assert.equal(raced.attention.controlRequests[0].id,pauseId);
    assert(!raced.taskEvidence);
    assert.equal(raced.attention.processingMessages,1);
    assert(!raced.attention.readCall,'remove stale mail suggestion on an incoming pause');
    assert.match(raced.attention.controlDetails,/office_host/);
    assert.match(raced.next,/controls first/i);
    assert.doesNotMatch(raced.next,/readCall/);
    assert.equal(raced.contextBudget.used,Buffer.byteLength(JSON.stringify(raced)));
  }finally{graph.recallPresented=originalRecall;}
  await call('worker','office_host',{action:'ack',requestId:pauseId,outcome:'acknowledged',evidence:'Paused fixture'});
  const continued=await graph.officeCollaboration.requestControl({roleId:role.worker,action:'resume',
    reason:'Continue isolated checks',key:'resume-prefetch'},human);
  await call('worker','office_host',{action:'ack',requestId:continued.id,outcome:'acknowledged',evidence:'Continuing fixture'});
  // Acknowledging the host control does not restart a paused task run.
  const interrupted=(await task('worker',{action:'get',taskId})).task;
  assert.equal(interrupted.run.state,'paused');
  const restarted=await task('worker',{action:'execution',taskId,expectedRevision:interrupted.revision,
    change:{action:'resume',expectedRunRevision:interrupted.run.revision},key:'resume-run-prefetch'});
  assert.equal(restarted.task.run.state,'active');
  const refreshed=await call('worker','role_sync',{includeGuidance:false});
  assert.equal(refreshed.attention.readCall.tool,'office_receive');
  assert.equal(refreshed.processing[0].messageId,raceMail.messageId);
  assert(!JSON.stringify(claimedFirst).includes('locally verified checksums'));
  assert(Number.isSafeInteger(claimedFirst.receipts.claimedAt));
  const probe=claimedFirst.submission.preflight;
  assert.equal(claimedFirst.submission.maxTextLengths.note,2000);
  assert.equal(claimedFirst.submission.maxTextLengths.delivery.checks.observed,240);
  assert.equal((await call('worker','office_guided_task_read',{action:'get',officeId,taskId})).task.revision,claimedFirst.revision);
  await call('guest','office_guided_task_read',{action:'get',officeId,taskId},'not_found');
  await call('lead',probe.tool,{...probe.arguments,submission:{note:'Another role cannot validate'}},'scope_denied');
  const rejected=await call('worker',probe.tool,{...probe.arguments,submission:{
    note:' '+ '证'.repeat(2001)+' ',delivery:{summary:'Example',observations:'长'.repeat(801),
      checks:[{criterion:'Check',status:'verified',observed:'X'.repeat(241),evidenceVersion:'z'.repeat(161)}]}
  }});
  assert.equal(rejected.valid,false);
  assert.deepEqual(rejected.issues.map(({field,actual,maximum}:any)=>[field,actual,maximum]),[
    ['note',2001,2000],['delivery.checks.0.observed',241,240],['delivery.checks.0.evidenceVersion',161,160],
    ['delivery.observations',801,800]
  ]);
  const valid=await call('worker',probe.tool,{...probe.arguments,submission:claimedFirst.submission.example});
  assert.equal(valid.valid,true);
  const afterPreflight=(await task('worker',{action:'get',taskId})).task;
  assert.equal(afterPreflight.revision,claimedFirst.revision);
  assert.equal(afterPreflight.receipts.submittedAt,null);
  const working=await call('worker','role_sync',{});
  assert.equal(working.guidedTaskAttention,undefined);
  assert.equal(working.guidedTaskInProgress.nextCall.arguments.taskId,taskId);
  assert.equal((await task('worker',work.claim.arguments)).replayed,true);
  await task('worker',{action:'guide',taskId,instruction:'Privilege bypass',expectedRevision:2,key:'bad-guide'},'scope_denied');
  const blockReport={attempted:'Reproduced with the offline archive',obstacle:'Installed ABI differs from the cache',decision:'May the ABI change?',recommendation:'Keep the ABI and rebuild the cache'};
  const blockRequest={action:'block',taskId,blocker:'decision',expectedRevision:2,key:'block'};
  await task('worker',{...blockRequest,blockReport:{attempted:blockReport.attempted,obstacle:blockReport.obstacle}},'invalid_input');
  const blocked=(await task('worker',{...blockRequest,blockReport})).task;
  const attentionDashboard=await task('lead',{action:'dashboard',filter:'attention'});
  assert.equal(attentionDashboard.counts.decisions,1);
  assert.equal(attentionDashboard.tasks[0].decision,blockReport.decision);
  assert.equal(attentionDashboard.tasks[0].obstacle,blockReport.obstacle);
  const leadSync=await call('lead','role_sync',{});
  assert.equal(leadSync.guidedTaskAttention.kind,'decision_needed');
  assert.deepEqual((await task('lead',leadSync.guidedTaskAttention.nextCall.arguments)).task.blockReport,blockReport);
  assert.equal((await task('lead',{action:'list',filter:'attention'})).tasks[0].id,taskId);
  const guide={action:'guide',taskId,resolveDecision:true,instruction:'Keep the ABI fixed; rebuild the cache',expectedRevision:blocked.revision,key:'decide'};
  const resolved=(await task('lead',guide)).task;
  assert.equal(resolved.status,'queued');
  assert.deepEqual((await task('lead',{action:'list',filter:'attention'})).tasks,[]);
  const decision=await call('worker','office_wait',{...wake.resume,waitMs:100});
  assert.equal(decision.taskUpdate.kind,'decision_answered');
  assert.equal(decision.nextCall.arguments.action,'claim');
  const updated=(await task('worker',{action:'get',taskId})).task;
  assert.equal(updated.guidance.instruction,'Keep the ABI fixed; rebuild the cache');
  assert.equal((await task('worker',updated.claim.arguments)).task.status,'working');

  const meetingArgs={action:'create',officeId,taskId,title:'ABI discussion',question:'What cache is missing?',doneWhen:'Reproduction verified',participants:[role.worker,role.guest],key:'meeting'};
  await discussion('guest',{...meetingArgs,participants:[role.worker]},'not_found');
  await assert.rejects(graph.discussions.run({...meetingArgs,officeId:'other'},human),(e:any)=>e.code==='not_found');
  const meeting=(await graph.discussions.run(meetingArgs,human)).room;
  assert.equal(meeting.guided_task_id,taskId);
  assert.equal((await graph.discussions.run(meetingArgs,human)).room.id,meeting.id);
  assert.equal((await task('lead',{action:'get',taskId})).task.rooms.length,0,'supervisor is not automatically invited');
  assert.equal((await task('worker',{action:'get',taskId})).task.rooms[0].id,meeting.id);
  const concurrent=(await discussion('lead',{action:'create',officeId,title:'Separate room',question:'Independent topic',doneWhen:'Answered',participants:[role.guest],key:'parallel'})).room;
  await discussion('worker',{action:'join',id:meeting.id});
  await discussion('worker',{action:'post',id:meeting.id,body:'Temporary raw transcript',key:'post'});
  const live=await discussion('worker',{action:'get',id:meeting.id});
  const close={action:'close',id:meeting.id,expectedRevision:live.room.revision,summary:'Reproduced',taskOutcome:{decision:'Use the verified local cache.',evidence:'Ran the cache verification command.',nextStep:'Attach the command and log to the task.'},key:'close'};
  await discussion('guest',close,'scope_denied');
  assert.equal((await call('worker','role_sync',{})).guidedTaskAttention,undefined,'do not interrupt a joined meeting with the ordinary task queue');
  await task('worker',{action:'submit',taskId,note:'Premature result',expectedRevision:resolved.revision+1,key:'busy'},'invalid_input');
  const locked=await graph.discussions.setLock({id:meeting.id,locked:true,expectedLockRevision:1},human);
  await discussion('worker',{...close,expectedRevision:locked.revision},'scope_denied');
  await graph.discussions.setLock({id:meeting.id,locked:false,expectedLockRevision:locked.lockRevision},human);
  close.expectedRevision=(await discussion('worker',{action:'get',id:meeting.id})).room.revision;
  assert((await discussion('worker',close)).closed);
  assert((await discussion('worker',close)).closed);
  await discussion('worker',{...close,taskOutcome:{...close.taskOutcome,nextStep:'Different instructions'}},'idempotency_conflict');
  await discussion('worker',{action:'get',id:meeting.id},'not_found');
  assert.equal((await graph.discussions.run({action:'list',officeId},human)).rooms[0].id,concurrent.id);
  const after=(await task('lead',{action:'get',taskId})).task;
  assert.deepEqual(after.rooms,[]);
  assert.deepEqual(after.outcomes.map((o:any)=>o.details),[close.taskOutcome]);
  assert.equal((await call('worker','role_sync',{})).guidedTaskAttention.kind,'meeting_outcome');
  assert(!JSON.stringify(after).includes('Temporary raw transcript'));
  await task('guest',{action:'get',taskId},'not_found');

  await graph.discussions.run({action:'close',id:concurrent.id,expectedRevision:concurrent.revision},human);
  const publish=(officeId:string)=>call('worker','office_material',{action:'publish',officeId,title:'Cache log',content:'command: verify-cache --offline',key:'log-'+officeId});
  const {materialId}=await publish(officeId);
  const otherMaterial=await publish('other');
  const upload=async (scope:'office'|'role',suffix='',chat='worker')=>{
    const bytes=Buffer.from('verified cache log');
    const {artifact,transfer}=await call(chat,'office_artifact',{action:'prepare',filename:'cache.log',mime:'text/plain',
      size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),scope,key:'file-'+scope+suffix,
      ...(scope==='office'?{officeId}:{})});
    const response=await fetch(new URL(transfer.path,base),{method:'PUT',body:bytes,
      headers:{Authorization:'Bearer '+token,'X-MindPond-Meta':JSON.stringify({threadId:chat})}});
    assert.equal(response.status,201,await response.text());
    return artifact.artifactId;
  };
  const artifactId=await upload('office');
  const privateArtifact=await upload('role');
  const fullEvidence='Detailed reproducibility transcript retained only on the task';
  const delivery={summary:'ABI and command verified',checks:[
    {criterion:'Reproduction command',status:'verified',materialId,artifactId,evidence:fullEvidence},
    {criterion:'Second architecture',status:'not_verified',observed:'Skipped: runner unavailable'},
    {criterion:'Offline dependency version',status:'verified',conclusion:'fail',evidence:'Cache contains 1.3; expected 1.4',evidenceVersion:'candidate-1'},
    {criterion:'Restore on secondary node',status:'not_verified'},
    {criterion:'Recovery on interrupted upload',status:'verified',conclusion:'unknown',evidence:'Stopped before checksum'}
  ],unknowns:'Only the primary architecture was available'};
  const submit={action:'submit',taskId,expectedRevision:after.revision,key:'submit'};
  await task('worker',{...submit,delivery:{...delivery,checks:[{criterion:'No evidence',status:'verified'}]}},'invalid_input');
  await task('worker',{...submit,delivery:{...delivery,checks:[{...delivery.checks[0],materialId:otherMaterial.materialId}]}},'not_found');
  await task('worker',{...submit,delivery:{...delivery,checks:[{...delivery.checks[0],artifactId:privateArtifact}]}},'not_found');
  const submitted=(await task('worker',{...submit,delivery})).task;
  const submittedCard=(await task('lead',{action:'dashboard'})).tasks.find((t:any)=>t.id===taskId);
  assert.equal(submittedCard.updatedAt,submitted.updatedAt);
  assert.deepEqual(submittedCard.reportedFailures,{count:1,previews:[
    {criterion:'Offline dependency version',observation:'Cache contains 1.3; expected 1.4',evidenceVersion:'candidate-1'}
  ]});
  const {expires_at:expiresAt}=await (graph as any).db.get('SELECT expires_at FROM office_artifacts WHERE id=?',[artifactId]);
  await (graph as any).db.run('UPDATE office_artifacts SET expires_at=? WHERE id=?',[Date.now()-1000,artifactId]);
  const expiredCard=(await task('lead',{action:'dashboard'})).tasks.find((t:any)=>t.id===taskId);
  assert.equal(expiredCard.unavailableReferences.count,1);
  assert.equal(expiredCard.unavailableReferences.previews[0].criterion,'Reproduction command');
  await (graph as any).db.run('UPDATE office_artifacts SET expires_at=? WHERE id=?',[expiresAt,artifactId]);
  assert.deepEqual(submittedCard.unverifiedChecks,{count:3,previews:[
    {criterion:'Second architecture',observation:'Skipped: runner unavailable'},
    {criterion:'Restore on secondary node'}
  ]});
  const readyForReview=(await call('lead','role_sync',{afterTaskChange:leadSync.guidedTaskAttention.seq})).guidedTaskAttention;
  assert.equal(readyForReview.kind,'review_needed');
  assert.equal(readyForReview.taskId,taskId);
  assert.equal(readyForReview.nextCall.arguments.action,'review_queue');
  const overview=await task('lead',readyForReview.nextCall.arguments);
  const preview=overview.tasks.find((t:any)=>t.id===taskId);
  assert(preview.needsAttention && preview.reviewSuggested);
  assert.equal(preview.checks[0].artifactId,artifactId);
  assert(!JSON.stringify(preview).includes(fullEvidence));
  assert.deepEqual((await task('lead',preview.nextCall.arguments)).task.delivery,delivery);
  await task('guest',{action:'review_queue'},'scope_denied');
  const review={action:'review',taskId,expectedRevision:submitted.revision,verdict:'revise',note:'Attach the exact command',key:'return'};
  const returned=(await task('lead',review)).task;
  const revision=await call('worker','role_sync',{afterTaskChange:decision.taskUpdate.seq});
  assert.equal(revision.guidedTaskAttention.kind,'revision_requested');
  assert.equal((await task('worker',revision.guidedTaskAttention.nextCall.arguments)).task.note,review.note);
  const resubmitted=(await task('worker',{...submit,expectedRevision:returned.revision,note:'verify-cache --offline',key:'resubmit'})).task;
  assert.equal(resubmitted.delivery,null,'plain-text resubmission must not retain stale structured checks');
  const resubmittedCard=(await task('lead',{action:'dashboard'})).tasks.find((t:any)=>t.id===taskId);
  assert.equal(resubmittedCard.deliveryPreview,'verify-cache --offline');
  assert.equal(resubmittedCard.reportedFailures,undefined);
  assert.equal(resubmittedCard.unverifiedChecks,undefined);
  await task('lead',{...review,expectedRevision:resubmitted.revision,key:'return-again'},'invalid_input');
  const done=(await task('lead',{...review,verdict:'accept',note:'Evidence confirmed',expectedRevision:resubmitted.revision,key:'accept'})).task;
  assert.equal(done.status,'done');
  assert.equal((await task('lead',{action:'list',filter:'closed'})).tasks[0].id,taskId);
  assert.equal((await call('worker','role_sync',{})).guidedTaskAttention,undefined,'finished tasks must not hide new work');
  const first=(await task('lead',{...assignment,title:'First pending task',key:'cursor-first'})).task;
  const second=(await task('lead',{...assignment,title:'Second pending task',key:'cursor-second'})).task;
  const firstChange=(await call('worker','role_sync',{})).guidedTaskAttention;
  assert.equal(firstChange.nextCall.arguments.taskId,first.id);
  const secondChange=(await call('worker','role_sync',{afterTaskChange:firstChange.seq})).guidedTaskAttention;
  assert.equal(secondChange.nextCall.arguments.taskId,second.id);
  assert.equal((await call('guest','office_wait',{afterTaskChange:0,waitMs:100})).status,'timeout');
  const settings=await graph.guidedTasks.settings({officeId,supervisorId:role.lead,reviewMode:'exceptions',expectedRevision:1},human);
  assert.equal(settings.reviewMode,'exceptions');
  const toolchain={tools:[{name:'compiler',path:'/opt/fixture/bin/compiler',version:'1.2.3'}],
    files:[{path:'/work/inputs.txt',access:'read',sha256:'a'.repeat(64)}]};
  const peerToolchain={tools:[{name:'local-checker'}]};
  const batch={goal:'Check one shared release',briefMaterialId:materialId,toolchain,assignments:[
    {ownerId:role.worker,title:'Check dependency cache',acceptance:'Give verified evidence',key:'batch-cache'},
    {ownerId:role.guest,title:'Check runtime ABI',acceptance:'Give verified evidence',key:'batch-abi',memoryQuery:null,toolchain:peerToolchain}
  ]};
  await task('lead',{action:'dispatch',batch:{...batch,briefMaterialId:otherMaterial.materialId}},'not_found');
  await task('lead',{action:'dispatch',batch:{...batch,assignments:[batch.assignments[0],{...batch.assignments[1],ownerId:'not-a-member'}]}},'invalid_input');
  const dispatched=await task('lead',{action:'dispatch',batch});
  assert(dispatched.tasks.every((t:any)=>t.uid&&t.origin==='supervisor'&&!t.replayed),'the failed batch must roll back all writes');
  assert.deepEqual((await task('lead',{action:'dispatch',batch})).tasks.map((t:any)=>t.replayed),[true,true]);
  const mixedDispatch=await task('lead',{action:'dispatch',batch:{...batch,assignments:[
    batch.assignments[0],{...batch.assignments[1],key:'different-batch-same-brief'}
  ]}},'idempotency_conflict');
  assert.equal(mixedDispatch.error.field,'batch.assignments');
  const batched=(await task('worker',{action:'get',taskId:dispatched.tasks[0].id})).task;
  assert.equal(batched.goal,batch.goal);
  assert.deepEqual(batched.toolchain,toolchain);
  await call('guest','office_guided_task_read',{action:'get',officeId,taskId:batched.id},'not_found');
  assert.equal(batched.brief.nextCall.arguments.materialId,materialId);
  const inputSha256=createHash('sha256').update('command: verify-cache --offline').digest('hex');
  assert.equal(batched.brief.sha256,inputSha256);
  const claimed=(await task('worker',batched.claim.arguments)).task;
  const peer=(await task('guest',{action:'get',taskId:dispatched.tasks[1].id})).task;
  assert.deepEqual(peer.toolchain,peerToolchain);
  await task('guest',{action:'guide',taskId:peer.id,expectedRevision:peer.revision,key:'not-manager',toolchain:null},'scope_denied');
  assert.deepEqual((await task('guest',peer.evidenceIndex.arguments)).evidence,[]);
  const published=await call('worker','office_material',{action:'publish',officeId,title:'Verified cache trace',
    version:'candidate-a',content:'Cache trace for this candidate.',key:'progress-trace'});
  assert.deepEqual((await task('guest',peer.evidenceIndex.arguments)).evidence,[],'publishing alone does not link evidence to a batch');
  const progress={...claimed.reportProgress.nextCall.arguments,note:'Private handoff draft',
    progressMaterialId:published.materialId};
  await task('worker',{...progress,progressMaterialId:otherMaterial.materialId},'not_found');
  const {task:reported}=await task('worker',progress);
  assert.equal(reported.status,'working');
  assert.equal(reported.lastReportedAt,reported.progress.reportedAt);
  assert.equal((await task('worker',progress)).replayed,true);
  const supervisorProgress=(await task('lead',{action:'list',filter:'active'})).tasks.find((t:any)=>t.id===claimed.id);
  assert.equal(supervisorProgress.progressPreview,progress.note);
  await task('guest',{action:'evidence_index',taskId:claimed.id},'not_found');
  const index=await task('guest',peer.evidenceIndex.arguments);
  assert.equal(index.evidence[0].materialId,published.materialId);
  assert.equal(index.evidence[0].sha256,published.sha256);
  assert.equal(index.evidence[0].version,'candidate-a');
  assert.equal(index.evidence[0].reportedBy,role.worker);
  assert(!JSON.stringify(index).includes(progress.note));
  assert.deepEqual((await task('worker',{action:'evidence_index',taskId:first.id})).evidence,[]);
  const separate=(await task('lead',{action:'dispatch',batch:{...batch,assignments:[{
    ...batch.assignments[1],key:'different-batch-same-brief'
  }]}})).tasks[0];
  assert.equal(separate.replayed,false,'the mixed dispatch must roll back new assignments');
  assert.deepEqual((await task('guest',{action:'evidence_index',taskId:separate.id})).evidence,[]);
  await task('lead',{action:'cancel',taskId:separate.id,expectedRevision:separate.revision,key:'cancel-separate',note:'Scope test complete'});
  const unlinked=(await task('worker',{...reported.reportProgress.nextCall.arguments,note:'Still checking',progressMaterialId:null})).task;
  assert.deepEqual((await task('guest',peer.evidenceIndex.arguments)).evidence,[]);
  const staleSubmission=await task('worker',reported.submission.nextCall.arguments,'stale_version');
  assert.equal(staleSubmission.error.details.currentRevision,unlinked.revision);
  assert.equal(staleSubmission.error.details.nextCall.arguments.taskId,claimed.id);
  const missingReport=await task('worker',unlinked.submission.nextCall.arguments,'invalid_input');
  assert.equal(missingReport.error.field,'note');
  const missingEvidence=await task('worker',{...unlinked.submission.nextCall.arguments,
    delivery:{summary:'Missing evidence',checks:[{criterion:'Cache',status:'verified'}]}},'invalid_input');
  assert.equal(missingEvidence.error.field,'delivery.checks[0]');
  const cleanDelivery={summary:'No missing evidence',observations:'One additional verified observation',inputSha256,
    checks:[{criterion:'Cache restored',status:'verified',materialId,conclusion:'pass',observed:'Pinned cache is complete',evidenceVersion:'candidate-a',activity:'inspection'}]};
  const verifyInput=(delivery:typeof cleanDelivery)=>call('worker',unlinked.submission.preflight.tool,
    {...unlinked.submission.preflight.arguments,submission:{delivery}});
  const wrongInput={...cleanDelivery,inputSha256:'0'.repeat(64)};
  const wrongInputCheck=await verifyInput(wrongInput);
  assert.equal(wrongInputCheck.valid,false);
  assert.equal(wrongInputCheck.issues[0].code,'input_digest_mismatch');
  assert.equal(wrongInputCheck.issues[0].expectedSha256,inputSha256);
  const wrongInputWrite=await task('worker',{...unlinked.submission.nextCall.arguments,delivery:wrongInput},'invalid_input');
  assert.equal(wrongInputWrite.error.field,'delivery.inputSha256');
  assert.equal((await verifyInput(cleanDelivery)).valid,true);
  const fabricated=await client.callTool({name:'office_guided_task',_meta:{threadId:'worker'},
    arguments:{...unlinked.submission.nextCall.arguments,delivery:{...cleanDelivery,hostInput:{materialId,sha256:inputSha256}}}});
  assert.equal(fabricated.isError,true,'callers cannot submit a host receipt as part of delivery');
  await task('worker',{...unlinked.submission.nextCall.arguments,delivery:cleanDelivery});
  const clean=(await task('lead',{action:'review_queue',taskId:claimed.id})).tasks[0];
  assert.equal(clean.status,'review','review priority must not change the task status');
  assert.equal(clean.reviewSuggested,false);
  assert.equal(clean.checks[0].conclusion,'pass');
  assert.equal(clean.checks[0].observed,'Pinned cache is complete');
  assert.equal(clean.checks[0].evidenceVersion,'candidate-a');
  assert.equal(clean.checks[0].activity,'inspection');
  assert.equal(clean.reviewCall.arguments.expectedRevision,clean.revision);
  const verifiedDelivery=(await task('lead',clean.nextCall.arguments)).task;
  assert.equal(verifiedDelivery.delivery.observations,cleanDelivery.observations);
  assert.equal(verifiedDelivery.deliveryInput.basis,'reported_digest_matched');
  assert.equal(verifiedDelivery.deliveryInput.sha256,inputSha256);
  const {task:clearedToolchain}=await task('lead',{action:'guide',taskId:peer.id,expectedRevision:peer.revision,key:'clear-toolchain',toolchain:null});
  assert.equal(clearedToolchain.toolchain,undefined);
  const secondBatch=(await task('guest',{action:'get',taskId:dispatched.tasks[1].id})).task;
  assert.equal(secondBatch.toolchain,undefined);
  const secondClaim=(await task('guest',secondBatch.claim.arguments)).task;
  await task('guest',{action:'submit',taskId:secondClaim.id,expectedRevision:secondClaim.revision,
    delivery:{summary:'ABI mismatch',checks:[{criterion:'ABI',status:'verified',conclusion:'fail',evidence:'Measured ABI; '.repeat(45)}]},key:'abi-submit'});
  const failedCheck=(await task('lead',{action:'review_queue',taskId:secondClaim.id})).tasks[0];
  const otherInput=(await task('lead',{action:'get',taskId:secondClaim.id})).task.deliveryInput;
  assert.equal(otherInput.basis,'digest_not_reported');
  assert.equal(otherInput.sha256,inputSha256);
  assert(failedCheck.needsAttention&&failedCheck.reviewSuggested);
  assert.equal(failedCheck.checks[0].evidencePreview.length,160);
  assert.equal(failedCheck.checks[0].observed,undefined);
  const fullList=await task('lead',{action:'list',filter:'attention'});
  const fullReports=await Promise.all(fullList.tasks.map((t:any)=>task('lead',{action:'get',taskId:t.id})));
  const compact=await task('lead',{action:'review_queue'});
  assert.equal(compact.tasks.length,fullReports.length);
  const compactBytes=Buffer.byteLength(JSON.stringify(compact));
  const fullBytes=[fullList,...fullReports].reduce((n,r)=>n+Buffer.byteLength(JSON.stringify(r)),0);
  assert(compactBytes<fullBytes);
  console.log(`Review fixture: 1 call / ${compactBytes} bytes vs ${1+fullReports.length} calls / ${fullBytes} bytes`);
  const usageTarget={officeId,taskId:done.id};
  const empty=await graph.guidedTasks.usage(usageTarget,human);
  assert.equal(empty.billable.reportedMicrousd,null);
  assert.equal(typeof empty.task.submissionToReviewMs,'number');
  const local={key:'local',phase:'work',model:'DeepSeek',meter:'local',responses:3,inputTokens:900,cachedInputTokens:100,outputTokens:25,elapsedMs:100};
  const billable={key:'estimate',phase:'review',model:'GPT',meter:'billable',costMicrousd:123,costKind:'estimate'};
  await graph.guidedTasks.usage({...usageTarget,entry:local},human);
  await graph.guidedTasks.usage({...usageTarget,entry:billable},human);
  const metered=await graph.guidedTasks.usage({...usageTarget,entry:billable},human);
  assert.equal(metered.entries.length,2);
  assert.deepEqual(metered.billable,{reportedMicrousd:null,estimatedMicrousd:123,missingCostEntries:0});
  await assert.rejects(graph.guidedTasks.usage({...usageTarget,entry:{...local,costMicrousd:1,costKind:'reported'}},human));
  await assert.rejects(graph.guidedTasks.usage({...usageTarget,entry:{...billable,costMicrousd:1}},human),/idempotency_conflict/);
  await assert.rejects(graph.guidedTasks.usage({...usageTarget,officeId:'other'},human),/not_found/);
  await graph.guidedTasks.settings({officeId,supervisorId:null,expectedRevision:2},human);
  await task('lead',{action:'dashboard'},'scope_denied');
  await task('lead',{...assignment,key:'assign-after-revoke'},'scope_denied');

  await task('lead',{action:'get',taskId},'not_found');
  assert.equal((await task('worker',{action:'get',taskId})).task.status,'done');

  // Independent review is opt-in and the audit snapshot belongs to the submitted report.
  await graph.guidedTasks.settings({officeId,supervisorId:role.lead,expectedRevision:3,reviewMode:'sample',
    riskReview:{samplePercent:20,useHistory:true,requireAudit:true,verifierId:role.guest}},human);
  const pendingReview=await task('lead',{...clean.reviewCall.arguments,verdict:'accept',
    note:'Accept report submitted before audit was required'},'invalid_input');
  assert.equal(pendingReview.error.field,'verdict');
  const pendingDetail=(await task('lead',clean.nextCall.arguments)).task;
  assert.equal(pendingDetail.status,'review');
  assert.equal(pendingDetail.auditSubmissionMissing,true);
  const pendingQueue=(await task('lead',{action:'review_queue',taskId:clean.id})).tasks[0];
  assert(pendingQueue.auditSubmissionMissing&&pendingQueue.needsAttention&&pendingQueue.reviewSuggested);
  const pendingCard=(await task('lead',{action:'dashboard',limit:30})).tasks.find((t:any)=>t.id===clean.id);
  assert.equal(pendingCard.audit.hasPacket,false);
  assert.equal(pendingCard.audit.requiredBeforeAcceptance,true);
  const newEvidence=await call('worker','office_material',{action:'publish',officeId,title:'Build evidence',version:'new',content:'actual output',key:'risk-new'});
  const oldEvidence=await call('worker','office_material',{action:'publish',officeId,title:'Old build evidence',version:'old',content:'previous output',key:'risk-old'});
  const risk={workType:'离线发布',targetVersion:'new',requiredChecks:['required-id']};
  const riskTask=(await task('lead',{...assignment,risk,key:'risk-assignment'})).task;
  await task('lead',{action:'review_packet',taskId:riskTask.id},'not_found');
  const riskClaim=(await task('worker',riskTask.claim?.arguments??{action:'claim',taskId:riskTask.id,key:'risk-claim',expectedRevision:riskTask.revision})).task;
  const regular=Array.from({length:15},(_,index)=>({checkId:'normal-'+index,criterion:'Standard '+index,status:'verified',
    expected:'ABI 127',observed:'ABI 127',evidenceVersion:'new',materialId:newEvidence.materialId,receipt:'report-'+index}));
  const result={summary:'Structured report',checks:[
    {checkId:'self',criterion:'Claim with no source',status:'verified',evidence:'Worker claims PASS',observed:'PASS',evidenceVersion:'new'},
    {checkId:'old',criterion:'Old version claimed as current',status:'verified',observed:'PASS',evidenceVersion:'new',materialId:oldEvidence.materialId},
    ...regular
  ]};
  const submission={action:'submit',taskId:riskTask.id,expectedRevision:riskClaim.revision,key:'risk-submit',delivery:result};
  const riskSubmitted=(await task('worker',submission)).task;
  const read={action:'review_packet',taskId:riskTask.id,limit:20};
  const packet=await task('lead',read);
  const riskCard=(await task('lead',{action:'dashboard',limit:30})).tasks.find((t:any)=>t.id===riskTask.id);
  assert.equal(riskCard.audit.pendingChecks,packet.pendingCount);
  assert.equal(riskCard.audit.missingChecks,1);
  assert.equal(riskCard.audit.nextCall.arguments.action,'review_packet');
  assert.equal(packet.checkCount,17);
  assert.equal(packet.profile.submissions,0,'unaudited work must not count as verified experience');
  assert.equal(packet.requiredCount,8,'20% is doubled with insufficient history, plus two exceptions');
  assert.equal(packet.checks.length,8);
  assert.equal(packet.checks[0].evidenceStatus,'self_reported');
  assert(packet.checks[0].reasons.includes('self_report_only'));
  assert(packet.checks[1].reasons.includes('version_mismatch'),'check the actual material version');
  assert.deepEqual(packet.missingCheckIds,['required-id']);
  assert.equal((await task('worker',submission)).replayed,true);
  assert.deepEqual((await task('lead',read)).checks.map((c:any)=>c.index),packet.checks.map((c:any)=>c.index));
  await task('worker',read,'scope_denied');
  await task('guest',{action:'get',taskId:riskTask.id},'not_found');
  assert.equal((await task('guest',read)).submissionId,packet.submissionId);
  await task('guest',{action:'review_queue'},'scope_denied');
  const finding={index:packet.checks[2].index,outcome:'discrepancy',observed:'ABI 118, contradicts reported ABI 127',
    method:'script',activity:'execution',source:'isolated native ABI probe',evidenceVersion:'new',materialId:newEvidence.materialId};
  const audit={action:'audit',taskId:riskTask.id,key:'audit-finding',audit:{submissionId:packet.submissionId,entries:[finding]}};
  await task('worker',audit,'scope_denied');
  await task('guest',{...audit,key:'wrong-office-audit',audit:{...audit.audit,entries:[{...finding,materialId:otherMaterial.materialId}]}},'not_found');
  await task('guest',{...audit,key:'stale-confirmation',audit:{...audit.audit,entries:[{...finding,outcome:'confirmed',materialId:oldEvidence.materialId}]}},'invalid_input');
  assert.equal((await task('guest',audit)).risk.broadened,true);
  assert.equal((await task('guest',audit)).replayed,true);
  const expanded=await task('lead',read);
  assert.equal(expanded.requiredCount,17);
  assert.equal(expanded.checks.find((c:any)=>c.index===finding.index).finding,'discrepancy');
  assert.equal(expanded.checks.find((c:any)=>c.index===finding.index).latestAudit.activity,'execution');
  const accept={action:'review',taskId:riskTask.id,expectedRevision:riskSubmitted.revision,verdict:'accept',note:'Reviewed',key:'risk-accept'};
  await task('guest',accept,'not_found');
  await task('lead',accept,'invalid_input');
  await task('lead',{...accept,auditOverride:true},'scope_denied');
  const revised=(await task('lead',{...accept,verdict:'revise',note:'Fix the missing and inaccurate checks',key:'risk-revise'})).task;
  const corrected={summary:'Corrected facts',checks:[{...regular[0],checkId:'required-id',observed:'ABI 118 is a blocker',conclusion:'fail'}]};
  const retry=(await task('worker',{...submission,delivery:corrected,expectedRevision:revised.revision,key:'corrected-submit'})).task;
  await task('guest',audit,'stale_version');
  const correctedPacket=await task('lead',read);
  assert.notEqual(correctedPacket.submissionId,packet.submissionId);
  assert(correctedPacket.checks[0].reasons.includes('reported_failure'));
  const confirm={...finding,index:0,outcome:'confirmed',observed:'Independent probe also showed ABI 118'};
  await task('guest',{...audit,key:'new-audit',audit:{submissionId:correctedPacket.submissionId,entries:[confirm]}});
  const confirmed=await task('lead',read);
  assert.equal(confirmed.pendingCount,0);
  assert.equal(confirmed.checks[0].evidenceStatus,'independently_verified');
  assert.equal(confirmed.checks[0].latestAudit.by,role.guest);
  assert.equal((await task('lead',{...accept,expectedRevision:retry.revision,key:'corrected-accept'})).task.status,'done');

  const later=(await task('lead',{...assignment,risk:{...risk,level:'high',requiredChecks:[]},key:'risk-later'})).task;
  const laterClaim=(await task('worker',{action:'claim',taskId:later.id,expectedRevision:later.revision,key:'risk-later-claim'})).task;
  const laterReport=(await task('worker',{...submission,taskId:later.id,expectedRevision:laterClaim.revision,delivery:corrected,key:'risk-later-submit'})).task;
  const laterPacket=await task('lead',{...read,taskId:later.id});
  assert.equal(laterPacket.profile.discrepancy,1);
  assert.equal(laterPacket.profile.confirmed,1);
  assert(laterPacket.checks[0].reasons.includes('high_risk'));
  const humanAccept={...accept,officeId,taskId:later.id,expectedRevision:laterReport.revision,auditOverride:true,note:'Human records an exception'};
  const overridden=await graph.guidedTasks.run(humanAccept,human);
  assert.match(overridden.task.note,/Audit override by human/);

  await graph.guidedTasks.settings({officeId,supervisorId:role.lead,expectedRevision:4,
    riskReview:{samplePercent:0,useHistory:false,requireAudit:true,verifierId:role.guest}},human);
  const required=(await task('lead',{...assignment,risk,key:'explicit-check'})).task;
  const requiredClaim=(await task('worker',{action:'claim',taskId:required.id,expectedRevision:required.revision,key:'explicit-claim'})).task;
  const requiredReport=(await task('worker',{...submission,taskId:required.id,expectedRevision:requiredClaim.revision,
    key:'explicit-submit',delivery:{summary:'Two routine observations',checks:[{...regular[0],checkId:'required-id'},regular[1]]}})).task;
  const requiredPacket=await task('lead',{...read,taskId:required.id});
  assert.equal(requiredPacket.requiredCount,1,'an explicit check must be independently audited even when routine sampling is zero');
  assert(requiredPacket.checks[0].reasons.includes('required_check'));
  await task('lead',{...accept,taskId:required.id,expectedRevision:requiredReport.revision,key:'explicit-accept'},'invalid_input');

  await graph.guidedTasks.settings({officeId,supervisorId:role.lead,expectedRevision:5,riskReview:null},human);
  await task('lead',read,'invalid_input');
  const legacy=(await task('lead',{...assignment,key:'risk-disabled'})).task;
  const legacyClaim=(await task('worker',{action:'claim',taskId:legacy.id,expectedRevision:legacy.revision,key:'legacy-claim'})).task;
  const legacyReport=(await task('worker',{action:'submit',taskId:legacy.id,expectedRevision:legacyClaim.revision,note:'Plain report',key:'legacy-submit'})).task;
  assert.equal((await task('lead',{...accept,taskId:legacy.id,expectedRevision:legacyReport.revision,key:'legacy-accept'})).task.status,'done');
  console.log('PASS opt-in risk review: post-submit sampling, false claims, stale evidence, discrepancy expansion, scoped audits, re-submission fencing, profile, override and disable');

  const sharedTask=(await task('lead',{...assignment,key:'shared-progress-task'})).task;
  const sharedInput={kind:'progress',officeId,taskId:sharedTask.id,title:'ABI observation',
    summary:'Candidate and target ABI differ.',materialIds:[materialId],key:'publish-progress'};
  await call('guest','office_record',sharedInput,'not_found');
  await call('worker','office_record',{...sharedInput,materialIds:[otherMaterial.materialId],key:'bad-material'},'scope_denied');
  const shared=await call('worker','office_record',sharedInput);
  const dashboard=await graph.guidedTasks.run({action:'dashboard',officeId,ownerId:role.worker,limit:30},human);
  assert(dashboard.tasks.every((row:any)=>row.ownerId===role.worker&&row.id!==done.id));
  const displayed=dashboard.tasks.find((row:any)=>row.id===sharedTask.id);
  assert.equal(displayed.sharedProgress.id,shared.id);
  assert.equal(displayed.lastReportedAt,displayed.sharedProgress.publishedAt);
  assert.equal((await call('lead',displayed.sharedProgress.nextCall.tool,displayed.sharedProgress.nextCall.arguments)).records[0].id,shared.id);
  const page=await task('lead',{action:'dashboard',limit:1});
  assert(page.nextAfterId);
  const nextPage=await task('lead',{action:'dashboard',limit:1,afterId:page.nextAfterId});
  assert.notEqual(nextPage.tasks[0].id,page.tasks[0].id);
  assert.deepEqual(page.counts,nextPage.counts);

  assert.deepEqual(await call('worker','office_record',sharedInput),shared);
  await call('worker','office_record',{...sharedInput,summary:'Different report'},'idempotency_conflict');
  const records=await call('guest','office_context',{action:'records',officeId,kind:'progress',taskId:sharedTask.id});
  assert.equal(records.records.length,1);
  assert.equal(records.records[0].payload.summary,sharedInput.summary);
  assert.equal((await call('guest','office_context',{...shared.readCall.arguments,officeId:'other'})).records.length,0);
  assert.equal((await call('lead','office_receive',{action:'list',state:'pending'})).messages.length,0);
  assert.equal((await call('guest','office_receive',{action:'list',state:'pending'})).messages.length,0);
  const request={...shared.requestCall.arguments,recipient:role.lead,body:'Confirm target ABI',requestRef:'target-abi',key:'target-check'};
  await call('worker','office_message',{...request,officeId:'other'},'not_found');
  const deliveries=await Promise.all([
    call('worker','office_message',request),
    call('worker','office_message',{...request,key:'concurrent-same-request'})
  ]);
  assert.equal(deliveries.filter(d=>!d.reusedRequest).length,1);
  assert.equal(deliveries[0].messageId,deliveries[1].messageId);
  const sent=deliveries[0];
  const newKey={...request,body:'Reminder: confirm target ABI',key:'remind-target-check'};
  const duplicate=await call('worker','office_message',{...newKey,waitForReply:true,waitSeconds:2});
  assert.equal(duplicate.messageId,sent.messageId);
  assert.equal(duplicate.reusedRequest,true);
  assert.equal(duplicate.replyWait.status,'existing_request');
  const byRef={action:'request_status',officeId,recipient:role.lead,requestRef:request.requestRef};
  assert.equal((await call('worker','office_message',byRef)).state,'pending');
  await call('lead','office_message',sent.statusCall.arguments,'not_found');
  await call('worker','office_message',{...byRef,officeId:'other'},'not_found');
  const taken=await call('lead','office_receive',{action:'take',key:'take-target-check'});
  assert.equal(taken.messages.length,1);
  assert.equal(taken.messages[0].metadata.progressId,shared.id);
  assert.equal(taken.finishCall.arguments.messageId,sent.messageId);
  const evidencePublication={kind:'progress',officeId,title:'Check result',summary:'ABI confirmed',key:'lead-progress'};
  await call('worker','office_record',{...evidencePublication,messageId:sent.messageId},'invalid_input');
  const linked=await call('lead','office_record',{...evidencePublication,messageId:sent.messageId});
  const recent=await call('lead','office_record',{...evidencePublication,key:'other-check'});
  await call('lead','office_record',{...evidencePublication,officeId:'other',key:'other-room'});
  const processing=await call('worker','office_message',byRef);
  assert.equal(processing.state,'processing');
  assert(Number.isFinite(processing.takenAt));
  assert.deepEqual(processing.progress.map((p:any)=>[p.id,p.relation]),[[linked.id,'linked'],[recent.id,'recent_by_recipient']]);
  assert.equal(processing.waitCall.arguments.replyTo,sent.messageId);
  const draft=await call('lead','office_message',{action:'send',recipient:role.worker,body:'Unlinked draft',key:'unlinked-draft'});
  await call('lead','office_message',{...taken.finishCall.arguments,feedbackReplyId:draft.messageId},'invalid_input');
  const reply=await call('lead','office_message',{action:'send',replyTo:sent.messageId,body:'Confirmed ABI 127',key:'confirm-target'});
  await call('lead','office_message',{...taken.finishCall.arguments,feedbackReplyId:reply.messageId,result:'Second copy'},'invalid_input');
  const finishWithReply={...taken.finishCall.arguments,feedbackReplyId:reply.messageId};
  const finished=await call('lead','office_message',finishWithReply);
  assert.equal(finished.state,'archived');
  assert.equal(finished.feedbackMessageId,reply.messageId);
  assert.equal(finished.feedbackDelivery,'already_sent');
  assert.deepEqual(await call('lead','office_message',finishWithReply),finished);
  const replies=await call('worker','office_receive',{action:'list',state:'pending',replyTo:sent.messageId});
  assert.deepEqual(replies.messages.map((message:any)=>message.id),[reply.messageId]);
  const complete=await call('worker','office_message',byRef);
  assert.equal(complete.state,'archived');
  assert.equal(complete.resultPreview,'Confirmed ABI 127');
  assert.equal(complete.waitCall,undefined);
  const late=await call('worker','office_message',{...newKey,key:'late-reminder'});
  assert.equal(late.state,'archived');
  assert.equal(late.messageId,sent.messageId);
  console.log('PASS shared task progress: office scope, no inbox delivery, stable request refs, status, evidence and one reply across retries');

  // A supervisor can assess reports without gaining any supervisor task writes.
  const observedOffice='other';
  const inOther=(chat:string,args:Record<string,unknown>,code?:string)=>task(chat,{...args,officeId:observedOffice},code);
  const observerSettings={officeId:observedOffice,supervisorId:role.lead,expectedRevision:0};
  await graph.guidedTasks.settings({...observerSettings,supervisorMode:'observe',
    riskReview:{requireAudit:true,samplePercent:0,useHistory:false,verifierId:role.guest}},human);
  const humanCreate=async (key:string,ownerId=role.worker)=>(await graph.guidedTasks.run({
    ...assignment,officeId:observedOffice,key,ownerId
  },human)).task;
  const [one,two]=[await humanCreate('observe-one'),await humanCreate('observe-two')].sort((a,b)=>a.id.localeCompare(b.id));
  const claimInOther=async (chat:string,t:any)=>(await inOther(chat,{action:'claim',taskId:t.id,expectedRevision:t.revision,key:'claim'})).task;
  const firstClaim=await claimInOther('worker',one);
  const textNote='Normal steps were observed. '.repeat(12)+'TAIL-LOCK-LOST';
  await inOther('worker',{action:'submit',taskId:one.id,expectedRevision:firstClaim.revision,note:textNote,key:'plain'});
  const secondObservedClaim=await claimInOther('worker',two);
  const observedReport=(await inOther('worker',{action:'submit',taskId:two.id,expectedRevision:secondObservedClaim.revision,key:'observed',
    delivery:{summary:'ABI failed',checks:[{criterion:'Load test',status:'verified',conclusion:'fail',evidence:'ABI 115'}]}})).task;
  const overviewPage=await inOther('lead',{action:'dashboard',limit:1,ownerId:role.worker});
  assert.equal(overviewPage.canManage,false);
  assert.deepEqual(overviewPage.coverage,{partial:true,filtered:true});
  assert.equal(overviewPage.tasks[0].id,one.id);
  assert.equal(overviewPage.tasks[0].deliveryFormat,'note');
  assert.equal(overviewPage.tasks[0].deliveryPreviewTruncated,true);
  assert(!overviewPage.tasks[0].deliveryPreview.includes('TAIL-LOCK-LOST'));
  assert.equal(overviewPage.priority.total,1);
  assert.equal(overviewPage.priority.items[0].id,two.id,'the failure after the page limit must appear in priority');
  assert.equal(overviewPage.nextCall.arguments.ownerId,role.worker);
  assert.equal((await inOther('lead',overviewPage.nextCall.arguments)).tasks[0].id,two.id);
  assert.equal((await inOther('lead',overviewPage.priority.items[0].nextCall.arguments)).task.status,'review');
  await inOther('guest',{action:'dashboard'},'scope_denied');
  await inOther('lead',{...assignment,key:'observe-cannot-assign'},'scope_denied');
  await inOther('lead',{action:'dispatch',batch:{goal:'Do work',assignments:[{
    ownerId:role.worker,title:'New work',acceptance:'Evidence',key:'observe-cannot-dispatch'
  }]}},'scope_denied');
  for(const action of ['guide','cancel','review']){
    await inOther('lead',{action,taskId:two.id,expectedRevision:observedReport.revision,key:action,note:'Attempt',
      ...(action==='guide'?{instruction:'Attempt'}:action==='review'?{verdict:'revise'}:{})},'scope_denied');
  }
  const observerPacket=await inOther('lead',{action:'review_packet',taskId:two.id});
  const independentAudit={action:'audit',taskId:two.id,key:'observer-audit',audit:{submissionId:observerPacket.submissionId,
    entries:[{index:0,outcome:'confirmed',observed:'Observed ABI 115',method:'manual',source:'Independent isolated check'}]}};
  await inOther('lead',independentAudit,'scope_denied');
  assert.equal((await inOther('guest',independentAudit)).risk.pendingCount,0);
  await call('lead','office_record',{officeId:observedOffice,kind:'progress',taskId:two.id,title:'Linked progress',
    summary:'Attempt to change another task’s reports',key:'observer-linked-progress'},'scope_denied');
  await call('lead','office_record',{officeId:observedOffice,kind:'marker',title:'Assessment',summary:'Hold for ABI',key:'assessment'});
  const own=await humanCreate('observer-own',role.lead);
  assert.equal((await claimInOther('lead',own)).status,'working');
  assert.equal((await graph.guidedTasks.run({officeId:observedOffice,action:'review',taskId:two.id,
    verdict:'accept',note:'Human reviewed the report',expectedRevision:observedReport.revision,key:'human-accept'},human)).task.status,'done');
  await graph.guidedTasks.settings({...observerSettings,expectedRevision:1,supervisorMode:'manage'},human);
  assert.equal((await inOther('lead',{...assignment,key:'re-enable-management'})).task.status,'queued');
  console.log('PASS dashboard coverage and observer permissions: off-page failures, truncated reports, delegated audits and human acceptance');

  const db=(graph as any).db;
  const release=async (room=officeId)=>(await task('lead',{officeId:room,action:'release_status'})).releaseAssessment;
  assert.deepEqual(await release(),{status:'not_configured'});
  await task('worker',{action:'release_status'},'scope_denied');
  const configureRule=(room:string,t:any,releaseRule:string|null,key:string)=>({
    officeId:room,action:'set_release_rule',taskId:t.id,releaseRule,key,expectedRevision:t.revision
  });
  const closedFailure=(await inOther('lead',{action:'get',taskId:two.id})).task;
  const failureRule=configureRule(observedOffice,closedFailure,'block_on_failure','mark-failure');
  await inOther('lead',failureRule,'scope_denied');
  await graph.guidedTasks.run(failureRule,human);
  assert.equal((await graph.guidedTasks.run(failureRule,human)).replayed,true);
  const hold=await release(observedOffice);
  assert.equal(hold.status,'hold','accepting an accurate failure report is not a passing release check');
  assert.equal(hold.reasons[0].code,'reported_failure');
  assert.equal(hold.reasons[0].observation,'ABI 115');
  assert.equal(hold.reasons[0].basis,'owner_report');
  assert.deepEqual(hold.taskAcceptance,{accepted:1,awaitingReview:0});
  const filtered=await inOther('lead',{action:'dashboard',filter:'attention',limit:1,ownerId:role.lead});
  assert.deepEqual(filtered.releaseAssessment,hold,'release scope must not depend on task filters or pagination');
  const holdCall={...hold.recordCall.arguments,note:'Optional reviewer context'};
  await inOther('guest',holdCall,'scope_denied');
  await task('lead',{...holdCall,officeId},'stale_version');
  const receipts=await Promise.all([inOther('lead',holdCall),inOther('lead',holdCall)]);
  assert.equal(receipts[0].id,receipts[1].id);
  assert.equal(receipts.filter(receipt=>receipt.replayed).length,1);
  await inOther('lead',{...holdCall,note:'A different note'},'idempotency_conflict');
  const recorded=(await call('lead','office_context',{action:'records',officeId:observedOffice,kind:'marker',id:receipts[0].id})).records[0].payload;
  assert.equal(recorded.note,holdCall.note);
  assert.equal(recorded.assessment.snapshotId,hold.snapshotId);
  assert.equal(recorded.assessment.status,'hold');
  assert.deepEqual(recorded.assessment.reasons,hold.reasons);
  assert.equal(recorded.assessment.taskAcceptance.accepted,1);
  assert.equal(recorded.assessment.recordCall,undefined);
  const currentFailure=(await inOther('lead',{action:'get',taskId:two.id})).task;
  const originalSource={kind:'guided',officeId:observedOffice,taskId:two.id};
  const original=await graph.taskRegistry.assess({source:originalSource},human);
  const correction=await graph.taskRegistry.assess({source:originalSource,decision:{uid:original.uid,version:original.current!.version,
    expectedSourceRevision:original.sourceRevision,expectedReviewRevision:1,key:'late',verdict:'reject',note:'Missing step'}},human);
  assert.equal(correction.firstPassed,true);
  assert.equal(correction.finalPassed,false);
  const changed=await release(observedOffice);
  assert.equal(changed.taskAcceptance.accepted,0);
  assert.equal(changed.reasons[0].code,'acceptance_corrected');
  assert.notEqual(changed.snapshotId,hold.snapshotId);
  await graph.guidedTasks.run(configureRule(observedOffice,currentFailure,null,'clear-failure'),human);
  assert.equal((await inOther('lead',holdCall)).id,receipts[0].id,'retry after newer facts must recover the committed record');
  await assert.rejects(graph.guidedTasks.run(holdCall,human),/stale_version/,
    'a new caller cannot record the old snapshot after the task leaves scope');
  const versioned=(await graph.guidedTasks.run({...assignment,officeId:observedOffice,key:'release-target-version',
    risk:{targetVersion:'R8',requiredChecks:['load']}},human)).task;
  const versionedGate=(await graph.guidedTasks.run(configureRule(observedOffice,versioned,'block_on_failure','mark-versioned'),human)).task;
  const versionedClaim=await claimInOther('worker',versionedGate);
  await inOther('worker',{action:'submit',taskId:versionedGate.id,expectedRevision:versionedClaim.revision,key:'versioned-report',
    delivery:{summary:'R8 now passes',checks:[
      {checkId:'old-load',criterion:'Historical load',status:'verified',conclusion:'fail',evidence:'Historical failure',evidenceVersion:'R7'},
      {checkId:'load',criterion:'Current load',status:'verified',conclusion:'pass',evidence:'Current report',evidenceVersion:'R8'}
    ]}});
  const needsAudit=await release(observedOffice);
  assert.equal(needsAudit.status,'pending','a historical failure cannot put a current release on hold');
  assert.equal(needsAudit.reasons[0].code,'independent_review_pending');
  const versionedPacket=await inOther('guest',{action:'review_packet',taskId:versionedGate.id});
  await inOther('guest',{action:'audit',taskId:versionedGate.id,key:'versioned-finding',audit:{submissionId:versionedPacket.submissionId,
    entries:[{index:1,outcome:'discrepancy',observed:'Independent R8 check disagrees',method:'manual',source:'Isolated R8 check'}]}});
  const changedAudit=await release(observedOffice);
  assert.equal(changedAudit.status,'pending');
  assert.notEqual(changedAudit.snapshotId,needsAudit.snapshotId,'new audit evidence must invalidate the prior snapshot even if status is unchanged');
  await inOther('lead',needsAudit.recordCall.arguments,'stale_version');

  const releaseTask=(await task('lead',{...assignment,key:'release-evidence-gate'})).task;
  const evidenceRule=configureRule(officeId,releaseTask,'require_evidence','require-evidence');
  await task('worker',evidenceRule,'scope_denied');
  const marked=(await graph.guidedTasks.run(evidenceRule,human)).task;
  await assert.rejects(graph.guidedTasks.run({...evidenceRule,key:'old-version',releaseRule:null},human),/stale_version/);
  assert.equal((await release()).reasons[0].code,'delivery_pending');
  const gateClaim=(await task('worker',{action:'claim',taskId:marked.id,expectedRevision:marked.revision,key:'release-claim'})).task;
  const gateReport=(await task('worker',{action:'submit',taskId:marked.id,expectedRevision:gateClaim.revision,key:'release-report',
    delivery:{summary:'Checked original bytes',checks:[{criterion:'Restore',status:'verified',conclusion:'pass',artifactId}]}})).task;
  const readyRelease=await release();
  assert.equal(readyRelease.status,'ready');
  assert.deepEqual(readyRelease.taskAcceptance,{accepted:0,awaitingReview:1});
  assert.equal((await task('lead',{action:'get',taskId:marked.id})).task.status,'review');
  await db.run('UPDATE office_artifacts SET expires_at=? WHERE id=?',[Date.now()-1000,artifactId]);
  const expiredRelease=await release();
  assert.equal(expiredRelease.status,'pending');
  assert.equal(expiredRelease.reasons[0].code,'evidence_unavailable');
  assert.equal(expiredRelease.reasons[0].basis,'evidence_availability');
  assert.equal(expiredRelease.reasons[0].artifactId,artifactId);
  assert.equal(expiredRelease.reasons[0].revision,gateReport.revision,'expiry updates assessment without a task mutation');
  const outdated=await task('lead',readyRelease.recordCall.arguments,'stale_version');
  assert.deepEqual(outdated.error.details.releaseAssessment,expiredRelease);
  const observedReceipt=await task('lead',expiredRelease.recordCall.arguments);
  assert.equal(observedReceipt.status,'pending');
  assert.equal((await graph.guidedTasks.run(expiredRelease.recordCall.arguments,human)).status,'pending');
  const gateRevised=(await task('lead',{action:'review',taskId:marked.id,expectedRevision:gateReport.revision,verdict:'revise',
    note:'Supply current evidence',key:'release-revise'})).task;
  assert.equal((await release()).reasons[0].code,'delivery_pending');
  await graph.guidedTasks.run(configureRule(officeId,gateRevised,null,'clear-release-rule'),human);
  assert.deepEqual(await release(),{status:'not_configured'});
  console.log('PASS advisory release status and recording: page-independent scope, stale snapshots, atomic retries, evidence expiry and no automatic acceptance');
  const consoleMail=await call('lead','office_message',{action:'send',recipient:role.guest,officeId,
    body:'Console reads without taking mail.',key:'console-mail'});
  const otherMail=await call('lead','office_message',{action:'send',recipient:role.guest,officeId:observedOffice,
    body:'Separate office.',key:'console-mail-other'});
  const consoleInput={officeId,activity:'message',roleId:role.guest};
  const consoleView=await graph.guidedTasks.console(consoleInput,human);
  assert(consoleView.activity.some(m=>m.id===consoleMail.messageId&&m.status==='pending'));
  assert(!consoleView.activity.some(m=>m.id===otherMail.messageId),'activity is scoped to one office');
  assert(consoleView.tasks.every(t=>t.ownerId===role.guest),'the selected role also scopes task rows');
  const beforeTake=consoleView.members.find(r=>r.id===role.guest)!;
  assert(beforeTake.pending>0);
  const consoleTaken=await call('guest','office_receive',{action:'take',messageId:consoleMail.messageId,key:'console-take'});
  assert(consoleTaken.messages.some((m:{id:string})=>m.id===consoleMail.messageId));
  const afterTake=await graph.guidedTasks.console(consoleInput,human);
  assert(afterTake.activity.some(m=>m.id===consoleMail.messageId&&m.status==='processing'));
  assert.equal(afterTake.members.find(r=>r.id===role.guest)?.pending,beforeTake.pending-1);
  assert.equal(afterTake.members.find(r=>r.id===role.guest)?.processing,beforeTake.processing+1);
  assert((await graph.guidedTasks.console({officeId,activity:'evidence'},human)).activity.some(r=>r.kind==='progress'));
  for(let index=0;index<13;index++)await graph.guidedTasks.run({...assignment,ownerId:role.guest,key:'console-'+index,officeId},human);
  const firstConsolePage=await graph.guidedTasks.console({...consoleInput,status:'queued'},human);
  assert.equal(firstConsolePage.tasks.length,12);
  assert(firstConsolePage.nextTask);
  const secondConsolePage=await graph.guidedTasks.console({...consoleInput,status:'queued',taskBefore:firstConsolePage.nextTask},human);
  assert(secondConsolePage.tasks.length>0);
  assert(secondConsolePage.tasks.every(t=>t.status==='queued'&&!firstConsolePage.tasks.some(first=>first.id===t.id)));
  console.log('PASS task console: role/status filtering, office scope, independent task paging and live read-only message states');
  {
    const transferOffice='task-transfer';
    await seedHistoricalOffice(graph,{id:transferOffice,title:'Task transfer',state:'active',expectedRevision:0,
      seats:Object.entries(role).map(([name,roleId])=>({id:'transfer-'+name,roleId,label:name,role:'member'}))},human);
    const runTransfer=(chat:string,args:Record<string,unknown>,code?:string)=>
      call(chat,'office_guided_task',{officeId:transferOffice,...args},code);
    const original=(await graph.guidedTasks.run({...assignment,officeId:transferOffice},human)).task;
    const initial=(await runTransfer('worker',{action:'claim',taskId:original.id,expectedRevision:original.revision,key:'claim'})).task;
    const report=(await runTransfer('worker',{action:'progress',taskId:original.id,expectedRevision:initial.revision,
      note:'Checked the prior build log',key:'progress'})).task;
    const submitted=(await runTransfer('worker',{action:'submit',taskId:original.id,expectedRevision:report.revision,
      note:'Preserve this delivery',key:'submit'})).task;
    const move={action:'reassign',officeId:transferOffice,taskId:original.id,ownerId:role.guest,
      expectedRevision:submitted.revision,note:'Owner moved off the office',key:'handoff'};
    await runTransfer('worker',move,'scope_denied');
    await assert.rejects(graph.guidedTasks.run({...move,expectedRevision:initial.revision},human),/stale_version/);
    const moved=(await graph.guidedTasks.run(move,human)).task;
    assert.equal(moved.id,original.id);assert.equal(moved.status,'queued');assert.equal(moved.result,null);
    assert.equal(moved.handoff.preview,'Preserve this delivery');
    assert.equal((await graph.guidedTasks.run(move,human)).replayed,true);
    await runTransfer('worker',{action:'get',taskId:original.id},'not_found');
    const next=(await runTransfer('guest',{action:'get',taskId:original.id})).task;
    assert.equal(next.ownerId,role.guest);assert.equal(next.handoff.previousOwnerName,'worker');
    const resumed=(await runTransfer('guest',{action:'claim',taskId:original.id,expectedRevision:next.revision,key:'claim'})).task;
    const fresh=(await runTransfer('guest',{action:'submit',taskId:original.id,expectedRevision:resumed.revision,
      note:'New owner delivery',key:'submit'})).task;
    await graph.guidedTasks.run({action:'review',officeId:transferOffice,taskId:original.id,expectedRevision:fresh.revision,
      verdict:'accept',note:'Verified the new delivery',key:'accept'},human);
    const timeline=(await graph.building.replay({action:'page',officeId:transferOffice},human)).events?.filter(e=>e.kind==='guided_task');assert(timeline);
    assert.deepEqual(timeline.map((e:any)=>e.body.action),['created','claim','progress','submit','reassign','claim','submit','accepted']);
    assert.equal(timeline[4].body.previousAttempt.result,'Preserve this delivery');
    for(const roleId of [role.guest,role.worker]){
      const replay=await graph.building.replay({action:'page',officeId:transferOffice,roleId,keyOnly:true},human);
      assert(replay.events?.some(e=>e.body.action==='reassign'));
    }
    const currentActivity=await graph.guidedTasks.console({officeId:transferOffice,activity:'task'},human);
    assert.equal(currentActivity.activity.length,timeline.length,'console and replay share durable task events');
    assert(currentActivity.activity.every(e=>e.kind==='task_event'&&e.taskId===original.id));
    console.log('PASS task reassignment: exact revisions, former-owner fencing, prior delivery, atomic history, idempotent retries and role-filtered replay');
  }
  {
    const execution=(chat:string,args:Record<string,unknown>,code?:string)=>call(chat,'office_task_execution',{officeId,...args},code);
    const snapshot=await call('lead','office_material',{action:'publish',officeId,title:'Frozen source',
      version:'input-v1',key:'host-snapshot',content:'export const source = 1;'});
    const pending=(await graph.guidedTasks.run({...assignment,officeId,key:'host-assignment',briefMaterialId:snapshot.materialId,
      input:{sha256:snapshot.sha256,version:'input-v1'}},human)).task;
    assert.equal((await execution('worker',{action:'next'})).execution,null);
    const options={officeId,taskId:pending.id,expectedRevision:pending.revision,materialId:snapshot.materialId};
    await assert.rejects(graph.officeExecutions.manage({action:'schedule',...options},workerActor),/scope_denied/);
    const authorized=await graph.officeExecutions.manage({action:'schedule',...options},human);
    assert.equal(authorized!.state,'queued');
    assert.equal(authorized!.source.sha256,createHash('sha256').update('export const source = 1;').digest('hex'));
    assert.equal((await execution('worker',{action:'next'})).execution.id,authorized!.id);
    assert.equal((await execution('worker',{action:'next',officeId:'other'})).execution,null);
    assert.equal((await execution('guest',{action:'next'})).execution,null);
    const ref={executionId:authorized!.id,runKey:randomUUID()};
    await execution('guest',{action:'claim',...ref},'not_found');
    const first=await execution('worker',{action:'claim',...ref});
    assert.equal(first.task.status,'working');assert.equal(first.task.id,pending.id);
    await task('worker',{action:'claim',taskId:pending.id,expectedRevision:first.task.revision,key:'parallel-manual'},'invalid_input');
    await task('worker',{...first.task.submission.nextCall.arguments,note:'Parallel manual submit'},'invalid_input');
    assert.equal((await execution('worker',{action:'claim',...ref})).replayed,true);
    await execution('worker',{action:'claim',...ref,runKey:randomUUID()},'stale_version');
    await execution('worker',{action:'submit',...ref,runKey:randomUUID(),report:'Unauthorized'},'scope_denied');
    assert.equal((await execution('worker',{action:'started',...ref})).execution.state,'started');
    assert.equal((await task('worker',{action:'get',taskId:pending.id})).task.execution.state,'started');
    await graph.officeExecutions.manage({action:'stop',...options,expectedRevision:first.task.revision},human);
    assert.equal((await execution('worker',{action:'status',...ref})).shouldStop,true);
    await execution('worker',{action:'submit',...ref,report:'Cannot land late'},'stale_version');
    assert.equal((await execution('worker',{action:'stopped',...ref,failure:'interrupted'})).execution.state,'stopped');
    const retry=await graph.officeExecutions.manage({action:'schedule',...options,expectedRevision:first.task.revision},human);
    assert.notEqual(retry!.id,authorized!.id);
    const attempt={executionId:retry!.id,runKey:randomUUID()};
    await execution('worker',{action:'claim',...attempt});
    const submit={action:'submit',...attempt,report:'Found one line in the frozen source. No tests run.'};
    const result=(await execution('worker',submit)).execution;
    assert.equal(result.state,'submitted');
    const artifact=await call('worker','office_material',{action:'get',officeId,materialId:result.resultMaterialId,number:0});
    assert.equal(artifact.chunk.content,submit.report);
    assert.equal(result.resultSha256,createHash('sha256').update(submit.report).digest('hex'));
    assert.equal(artifact.manifest.version,'input-v1');
    assert.equal((await execution('worker',submit)).replayed,true);
    await execution('worker',{...submit,report:'Replace immutable report'},'stale_version');
    const delivered=(await task('worker',{action:'get',taskId:pending.id})).task;
    assert.equal(delivered.status,'review');assert.equal(delivered.delivery.checks[0].status,'not_verified');
    assert.equal(delivered.execution.resultMaterialId,result.resultMaterialId);
    assert.equal(delivered.deliveryInput.basis,'host_snapshot');
    assert.equal(delivered.deliveryInput.materialId,snapshot.materialId);
    assert.equal(delivered.deliveryInput.sha256,snapshot.sha256);
    assert.equal(delivered.delivery.hostInput,undefined);
    assert.equal(delivered.delivery.checks[0].evidenceVersion,'input-v1');
    assert.equal(delivered.delivery.checks[0].activity,'inspection');
    assert.equal(delivered.delivery.inputSha256,snapshot.sha256);
    console.log('PASS authorized host execution: pinned material, double-claim fencing, explicit stop, immutable report and exact submit replay');

    const diagnostic=await graph.officeModelChecks.start({roleId:role.worker,officeId},human);
    const diagnosis={diagnosticId:diagnostic.diagnosticId};
    const latest=async()=> (await graph.officeModelChecks.list(['fixture'],human)).find(check=>check.diagnosticId===diagnostic.diagnosticId)!;
    await call('guest','role_sync',diagnosis);
    await call('worker','office_guided_task_read',{action:'list',officeId:'other',...diagnosis});
    assert.deepEqual((await latest()).checks,{});
    await call('worker','office_model_check',{...diagnosis,stage:'tasks',outcome:'approval_blocked'});
    assert.equal((await latest()).checks.tasks?.outcome,'approval_blocked');
    await call('worker','role_sync',{includeGuidance:false,...diagnosis});
    await call('worker','office_guided_task_read',{action:'get',officeId,taskId:pending.id,...diagnosis});
    await call('worker','office_model_check',{...diagnosis,stage:'task_updates',outcome:'tool_missing'});
    assert.equal((await graph.guidedTasks.dispatchReadiness({officeId,roleId:role.worker},human)).taskTools?.updates,'tool_missing');
    await call('guest','office_guided_task',{action:'list',officeId,...diagnosis});
    await call('worker','office_guided_task',{action:'list',officeId:'other',...diagnosis});
    assert.equal((await latest()).checks.task_updates?.outcome,'tool_missing');
    await task('worker',{action:'claim',taskId:pending.id,...diagnosis},'invalid_input');
    assert.equal((await task('worker',{action:'list',limit:1,...diagnosis})).diagnosticRecorded,true);
    await db.run("INSERT OR REPLACE INTO memory_meta(key,value) VALUES ('active_embedding_space','fixture-missing-space'),('active_embedding_profile','fixture-missing-profile')");
    const routedCheck=await memory.callTool({name:'memory_action',arguments:{tool:'memory_identity',arguments:diagnosis},_meta:{threadId:'worker'}});
    assert.equal(toolJson(routedCheck,'ok').diagnosticRecorded,true);
    assert.equal((await latest()).checks.memory?.outcome,'observed');
    const observedMemory=await memory.callTool({name:'memory_identity',arguments:diagnosis,_meta:{threadId:'worker'}});
    assert.equal(observedMemory.isError??false,false);
    assert.deepEqual(routedCheck.structuredContent,observedMemory.structuredContent);
    assert.equal((observedMemory.structuredContent as any).retrieval.fallbackReason,'active_profile_not_configured');
    await call('worker','office_model_check',{...diagnosis,stage:'tasks',outcome:'call_failed'});
    const verified=(await latest()).checks;
    assert.equal(verified.office?.outcome,'observed');
    assert.equal(verified.memory?.outcome,'observed');
    assert.equal(verified.memory?.retrieval?.requestedProfile,'fixture-missing-profile');
    const readiness=await graph.guidedTasks.dispatchReadiness({officeId,roleId:role.worker},human);
    assert.equal(readiness.memory.chat?.retrieval?.fallbackReason,'active_profile_not_configured');
    assert.equal(readiness.memory.chat?.retrieval?.textAvailable,true);
    assert.equal(readiness.memory.chat?.fresh,true);
    assert.deepEqual(readiness.taskTools,{preflight:'observed',updates:'observed'});
    assert.equal((await graph.guidedTasks.dispatchReadiness({officeId:'other',roleId:role.worker},human)).taskTools,null);
    assert.equal(readiness.memory.officeServer.profile,'legacy');
    await assert.rejects(graph.guidedTasks.dispatchReadiness({officeId,roleId:role.worker},workerActor),/scope_denied/);
    assert.equal((await graph.roles.profile(role.worker,human)).connection?.chat?.id,'worker');
    assert.equal(verified.tasks?.outcome,'observed');
    assert.equal(verified.tasks?.taskStatus,'review');
    const fencedTask=(await graph.guidedTasks.run({...assignment,officeId,key:'binding-fence'},human)).task;
    const fenced=await graph.officeExecutions.manage({action:'schedule',officeId,taskId:fencedTask.id,
      expectedRevision:fencedTask.revision,materialId:snapshot.materialId},human);
    const report={action:'report_handoff',taskId:fencedTask.id,expectedRevision:fencedTask.revision,outcome:'writer_busy'};
    await execution('guest',report,'not_found');
    await execution('worker',{...report,expectedRevision:fencedTask.revision+1},'stale_version');
    assert.equal((await execution('worker',report)).handoff.outcome,'writer_busy');
    assert.equal((await execution('worker',report)).replayed,true);
    const queued=(await task('worker',{action:'get',taskId:fencedTask.id})).task;
    assert.equal(queued.status,'queued');
    assert.equal(queued.revision,fencedTask.revision);
    assert.equal(queued.hostStatus.handoff.outcome,'writer_busy');
    const endpoint='/api/office-admin';
    const post=(route:string,body:object,headers:Record<string,string>={})=>fetch(new URL(endpoint+route,base),{
      method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)
    });
    const grantArgs={officeId,taskId:fencedTask.id,expectedRevision:fencedTask.revision};
    await assert.rejects(graph.guidedTasks.issueLauncherHandoff(grantArgs,workerActor),/scope_denied/);
    const grantRoute='/guided-tasks/launcher-grant',receiptRoute='/guided-tasks/launcher-receipt';
    assert.equal((await post(grantRoute,grantArgs,{Authorization:'Bearer '+token})).status,401);
    const login=await post('/login',{operatorKey:'fixture-operator-key'});
    assert.equal(login.status,200);
    const cookie=login.headers.get('set-cookie')!.split(';')[0];
    const issue=async(args=grantArgs)=>{
      const response=await post(grantRoute,args,{cookie});
      assert.equal(response.status,200);
      return response.json();
    };
    const replacement=await issue(),grant=await issue();
    const send=(credential:string,body={})=>post(receiptRoute,body,{Authorization:'Bearer '+credential});
    assert.equal((await send(replacement.token)).status,403);
    assert.equal((await send(token)).status,403);
    assert.equal((await post(receiptRoute,{},{cookie})).status,403);
    assert.equal((await send(grant.token,{action:'claim',taskId:pending.id})).status,400);
    assert.equal((await post('/guided-tasks',{officeId,action:'list'},{Authorization:'Bearer '+grant.token})).status,401);
    const receipts=await Promise.all([send(grant.token),send(grant.token)]).then(items=>Promise.all(items.map(async response=>{
      assert.equal(response.status,200);
      return response.json();
    })));
    assert.equal(receipts.filter(receipt=>receipt.replayed).length,1);
    assert.deepEqual(receipts[0].handoff,receipts[1].handoff);
    assert.equal(receipts[0].handoff.source,'launcher');
    const recorded=(await task('worker',{action:'get',taskId:fencedTask.id})).task;
    assert.equal(recorded.status,'queued');assert.equal(recorded.revision,fencedTask.revision);
    assert.equal(recorded.hostStatus.handoff.source,'launcher');
    const aged=await issue();
    await db.run('UPDATE office_launcher_handoff_grants SET expires_at=0 WHERE task_id=?',[fencedTask.id]);
    assert.equal((await send(aged.token)).status,403);
    const another=(await graph.guidedTasks.run({...assignment,officeId,key:'launcher-task-claim'},human)).task;
    const obsolete=await issue({officeId,taskId:another.id,expectedRevision:another.revision});
    await task('worker',{action:'claim',taskId:another.id,expectedRevision:another.revision,key:'launcher-claim'});
    assert.equal((await send(obsolete.token)).status,409);
    const afterDisconnect=await issue();
    const consoleReport=(await graph.guidedTasks.console({officeId},human)).tasks.find(task=>task.id===fencedTask.id);
    assert.equal(consoleReport?.handoffOutcome,'writer_busy');
    const state=await graph.roles.state(human);assert('roles' in state);
    const profile=state.roles.find(item=>item.id===role.worker);assert(profile);
    await graph.roles.disconnect({roleId:role.worker,expectedRevision:profile.revision,bindingId:fenced!.bindingId},human);
    assert.equal((await graph.officeExecutions.receipt(officeId,fencedTask.id))?.state,'superseded');
    assert(!(await graph.officeModelChecks.list(['fixture'],human)).some(check=>check.diagnosticId===diagnostic.diagnosticId));
    const disconnected=(await graph.guidedTasks.run({action:'get',officeId,taskId:fencedTask.id},human)).task;
    assert.equal((await send(afterDisconnect.token)).status,403);
    assert.equal(disconnected.status,'queued');
    assert.equal(disconnected.hostStatus.handoff,null);
    assert.equal(disconnected.hostStatus.connected,false);
    console.log('PASS target chat diagnostic: cross-role and cross-office isolation, separate Memory identity, observed reads supersede self reports');
  }
  {
    const source=(await call('lead','office_material',{action:'publish',officeId,title:'Pinned brief',version:'candidate42',
      key:'pinned-input-brief',content:'Frozen manifest contents'}));
    const input={version:'candidate42',workspace:'release/candidate42',sha256:source.sha256};
    const create={...assignment,ownerId:role.guest,key:'pinned-material',briefMaterialId:source.materialId};
    await task('lead',{...create,input:{...input,sha256:'0'.repeat(64)}},'invalid_input');
    const pinned=(await task('lead',{...create,input})).task;
    assert.equal(pinned.input.kind,'material');
    const claimed=(await task('guest',{action:'claim',taskId:pinned.id,key:'claim-pinned',expectedRevision:pinned.revision})).task;
    assert.equal(claimed.input.sha256,source.sha256);
    assert.equal(claimed.input.workspace,input.workspace);
    assert.equal(claimed.input.nextCall.arguments.materialId,source.materialId);
    const delivery={summary:'Reviewed the manifest',checks:[{criterion:'Read digest',status:'verified',evidence:'Read published manifest'}]};
    const probe=claimed.submission.preflight;
    const absent=await call('guest',probe.tool,{...probe.arguments,submission:{delivery}});
    assert.equal(absent.issues[0].code,'input_digest_required');
    await task('guest',{...claimed.submission.nextCall.arguments,note:'Skipped the digest'},'invalid_input');
    const submitted=(await task('guest',{...claimed.submission.nextCall.arguments,delivery:{...delivery,inputSha256:source.sha256}})).task;
    assert.equal(submitted.deliveryInput.basis,'reported_digest_matched');

    const sourceArtifactId=await upload('office','-pinned-input','guest');
    const details=await call('guest','office_artifact',{action:'get',artifactId:sourceArtifactId});
    const pinnedArtifact={...input,artifactId:sourceArtifactId,sha256:details.artifact.sha256};
    const artifactTask=(await task('lead',{...create,briefMaterialId:undefined,key:'pinned-artifact',input:pinnedArtifact})).task;
    assert.equal(artifactTask.input.kind,'artifact');
    assert.equal(artifactTask.input.nextCall.arguments.artifactId,sourceArtifactId);
    await assert.rejects(graph.guidedTasks.run({...create,officeId:'other',briefMaterialId:undefined,key:'cross-office-artifact',input:pinnedArtifact},human),/invalid_input/);
    await assert.rejects(graph.officeExecutions.manage({action:'schedule',officeId,taskId:artifactTask.id,expectedRevision:artifactTask.revision,materialId:source.materialId},human),/invalid_input/);
    await db.run("UPDATE office_artifacts SET expires_at=0 WHERE id=?",[sourceArtifactId]);
    await task('guest',{action:'claim',taskId:artifactTask.id,key:'claim-expired',expectedRevision:artifactTask.revision},'invalid_input');
    const external=(await task('lead',{...create,briefMaterialId:undefined,key:'pinned-external',input})).task;
    assert.equal(external.input.kind,'external');
    assert.equal(external.input.available,null);
    console.log('PASS pinned input versions: digest required, exact office material and shared artifact, expired source, external declaration');
  }
  assert.equal((await db.get('PRAGMA quick_check')).quick_check,'ok');
  assert.deepEqual(await db.all('PRAGMA foreign_key_check'),[]);
  console.log('PASS guided tasks: task wait and cursor, direct claim, progress recovery, structured blocking, review evidence access, meeting outcome and exact retry, authority revocation');
}finally{
  await memory?.close();await client?.close();
  await network?.close();
  await graph.close();
  await fs.rm(dir,{recursive:true,force:true});
}
