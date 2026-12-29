import {approveKnowledge} from './helpers/knowledge-review.js';
/** Actual HTTP Memory calls, complete capability accounting and runtime
 * semantics. A healthy library-only test is not a usable agent interface. */
import {toolJson} from './helpers/tool-json.js';
import {approveRole} from './helpers/role-fixture.js';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {GraphMemory} from '../src/core/graph-memory.js';
import {getEmbeddingService} from '../src/core/embedding.js';
import {roleRuntimeId} from '../src/core/roles.js';
import {createMemoryMcpServer} from '../src/mcp-service.js';
import { testGateway, type TestGateway } from './helpers/network-fixture.js';
import {tokenDigest} from '../src/integrations/network-config.js';
import {MEMORY_CAPABILITY_CONTRACT} from '../src/core/memory-capability-contract.js';
import {anchorSchema,dimensionIdSchema} from '../src/core/host-schemas.js';
import {memoryUseShape} from '../src/core/memory-use-schema.js';
import {toolchainSchema} from '../src/core/office-toolchain.js';

// Providers can reject the whole request before any tool is selected.
// Exercise the serialized discovery results, including nested operations.
function checkWireSchema(value:unknown,at:string){
 if(!value||typeof value!=='object')return;
 for(const [key,child] of Object.entries(value)){
  if(key==='items'||key==='prefixItems')assert(!Array.isArray(child),at+' must use one items schema');
  if(key==='pattern'&&typeof child==='string')
   assert.doesNotMatch(child,/\\(?:[pP]\{|u[0-9a-fA-F]{4})/,at+' has a non-portable regex escape');
  checkWireSchema(child,at+'.'+key);
 }
}

function checkLocalValidation(){
 const pair=memoryUseShape.coUses.unwrap().element.shape.memoryIds;
 assert.deepEqual(pair.parse(['α','乙']),['α','乙']);
 for(const ids of [[],['a'],['a','b','c'],['a',''],['a',2]])assert(!pair.safeParse(ids).success);
 for(const id of ['知识:笔记','café_42','２.v1'])assert(dimensionIdSchema.safeParse(id).success);
 for(const id of ['event','-name','a/b','a b','a\nb'])assert(!dimensionIdSchema.safeParse(id).success);
 const hint=anchorSchema.shape.hint;
 assert(hint.safeParse('再次核实').success);
 assert(!hint.safeParse('first\u0000second').success);
 const pathOK=(path:string)=>toolchainSchema.safeParse({tools:[{name:'run',path}]}).success;
 assert(pathOK('/工具/run')&&pathOK('C:\\tools\\run'));
 for(const p of ['relative','/a\u0000b','/a\u007fb'])assert(!pathOK(p));
}

const dir=await fs.mkdtemp(path.join(os.tmpdir(),'mindpond-capabilities-'));
const graph=new GraphMemory('.',{dbPath:path.join(dir,'fixture.db')});
const embedding=getEmbeddingService(),originalEmbedding=embedding.generateEmbedding;
embedding.generateEmbedding=async()=>[1,...Array(383).fill(0)];
const admin={v:1 as const,principal:'human',operator:true,issuedAt:0,expiresAt:Number.MAX_SAFE_INTEGER};
const clients:Client[]=[];let network: TestGateway | undefined,library:any;
try{
 await graph.init();await graph.offices.configureAgent({id:'host',principal:'human',name:'Fixture Codex',host:'codex',state:'active',expectedRevision:0},admin);
 const roles=[];
 for(const chat of ['worker','other']){
  const actor={...admin,operator:false,agentId:'host',transport:'http-mcp' as const,runtimeId:roleRuntimeId('human','host','codex',chat)};
  const app=await graph.roles.application({action:'submit',name:chat,introduction:'Fictional capability reviewer',reason:'Public API regression',key:'apply'},actor);
  roles.push(await approveRole(graph, app, admin));
 }
 const seats=roles.map((r,i)=>({id:'seat-'+i,roleId:r.roleId,label:'Member '+i,role:'member'}));
 await graph.roles.configureOffice({id:'room',title:'Fixture room',state:'active',expectedRevision:0,seats},admin);
 const token=('fixture-'+ 'c'.repeat(40)).slice(0,43);
 const configuration=async()=>({version:2 as const,grants:[{principal:'human',agentId:'host',credentialId:'fixture',tokenHash:tokenDigest(token),domains:[{kind:'personal' as const,id:'default'}],toolProfile:'work' as const}]});
 network = await testGateway(graph,{configuration});
 const {port} = network;
 const client=new Client({name:'capability-fixture',version:'1'});clients.push(client);
 await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:'+port+'/memory/mcp'),{requestInit:{headers:{Authorization:'Bearer '+token}}}));
 const raw=(name:string,args:any={},chat='worker')=>client.callTool({name,arguments:args,_meta:{threadId:chat}});
 const call=async(name:string,args:any={},chat='worker')=>toolJson(await raw(name,args,chat),'ok');
 const denied=async(name:string,args:any,code?:string,chat='worker')=>{const r:any=await raw(name,args,chat);assert(r.isError,'Expected denial for '+name);const d=toolJson(r);if(code)assert.equal(d.error.code,code,JSON.stringify(d));return d;};
 const action=(tool:string,args:any={},chat='worker')=>call('memory_action',{tool,arguments:args},chat);
 const failAction=(tool:string,args:any,code?:string,chat='worker')=>denied('memory_action',{tool,arguments:args},code,chat);
 const catalog=await call('memory_capabilities');
 const available=new Set([...catalog.directTools,...catalog.actions.map((a:any)=>a.name)]);
 const required=new Set(MEMORY_CAPABILITY_CONTRACT.flatMap(f=>[...f.public]));
 for(const name of required)assert(available.has(name),'Missing layered capability: '+name);
 for(const name of available)if(!required.has(name))assert.fail('Unaccounted public capability: '+name);
 // Compare against the real library catalog. New internal features cannot be
 // silently lost at the public boundary without updating this decision table.
 library=createMemoryMcpServer(graph,{toolProfile:'full'});const legacy=new Client({name:'library-catalog',version:'1'});clients.push(legacy);
 const [x,y]=InMemoryTransport.createLinkedPair();await Promise.all([library.server.connect(x),legacy.connect(y)]);
 const direct=(await client.listTools()).tools;
 const all=(await legacy.listTools()).tools;
 for(const tool of [...direct,...all])checkWireSchema(tool.inputSchema,tool.name);
 const report=direct.find(t=>t.name==='memory_use_report');
 assert(report);
 const coUses=report.inputSchema.properties?.coUses as {items:{properties:{memoryIds:unknown}}};
 assert.deepEqual(coUses.items.properties.memoryIds,{
  type:'array',items:{type:'string',minLength:1},minItems:2,maxItems:2
 });
 checkLocalValidation();
 const old=all.filter(t=>t.name.startsWith('memory_')).map(t=>t.name);
 const accounted=MEMORY_CAPABILITY_CONTRACT.flatMap(f=>[...f.library]);
 assert.equal(new Set(accounted).size,accounted.length,'A capability needs one explicit classification');
 assert.deepEqual([...old].sort(),accounted.sort(),'Every library tool must be restored/replaced or explicitly bounded');
 for(const name of available){
  if(name==='memory_action')continue;
  const described=await call('memory_action',{tool:name,describe:true});
  assert(described.inputSchema&&described.description,name);
  checkWireSchema(described.inputSchema,name);
  for(const forbidden of ['roleId','ownerId','domain','domains','sessionId','workspace'])assert(!(forbidden in described.inputSchema.properties),name+' exposes '+forbidden);
 }
 await failAction('not_a_tool',{},'invalid_input');await failAction('memory_action',{},'invalid_input');
 const searchSchema=await call('memory_action',{tool:'memory_search',describe:true});
 for(const field of ['queries','maxDepth','minScore','useAnchors','sourceContext','retrievalProfile','reranker','vectorAlgorithm','candidateLimit','dimension'])assert(field in searchSchema.inputSchema.properties,field);
 console.log('PASS real HTTP progressive discovery, schema coverage and complete library-to-layered capability accounting');

 const save=(content:string,key:string,extra:any={},chat='worker')=>call('memory_save',{content,idempotencyKey:key,...extra},chat);
 const get=(nodeId:string,chat='worker')=>call('memory_get',{nodeId},chat);
 const source={uri:'fixture:repo/config',context:'verified fixture checkout',revision:'v1',fingerprint:'hash-v1'};
 const a=await save('Capability source A: verified fixture environment procedure','a',{sourceRefs:[source]});
 const b=await save('Capability source B: complementary verified fixture command','b',{sourceRefs:[source]});
 const foreign=await save('Private other role source with identical URI','other',{sourceRefs:[source]},'other');
 const shared=await approveKnowledge(graph,admin,await save('Shared fixture office rule','shared',{officeId:'room',sourceRefs:[source]}));
 const before=await graph.listNodes({operatorAll:true});
 const preview=await action('memory_save_validate',{content:'Independent useful preview',related:[{memoryId:a.id,score:0.8,reason:'Verified workflow',context:'Fixture environment only'}]});
 assert(preview.valid);assert.equal((await graph.listNodes({operatorAll:true})).total,before.total);
 const newPlacement=await action('memory_membership_add',{nodeId:a.id,spaceId:'independent-perspective',memoryType:(await graph.getDimensionPolicy()).defaultDimension});
 assert.equal(newPlacement.membership.memoryId,a.id);assert.equal((await graph.listNodes({operatorAll:true})).total,before.total);
 const graphView=await action('memory_host_snapshot',{view:'graph',limit:100});assert(graphView.nodes.every((n:any)=>n.id!==foreign.id));
 const scopes=await action('memory_spaces');assert(scopes.some((s:any)=>s.spaceId==='independent-perspective'));
 await denied('memory_search',{query:'fixture',retrievalProfile:'missing-profile'},'invalid_input');
 const roleId=roles[0].roleId;
 await graph.taskRecording.configure({mode:'deep',expectedRevision:0},admin);
 const assignment=await graph.roleContinuity.assign({roleId},{key:'knowledge',goal:'Verify source',start:true});
 const publication=await action('memory_knowledge',{action:'save',title:'Verify',body:'# Inspect evidence',kind:'skill',expectedRevision:0});
 assert.equal((await action('memory_knowledge',{action:'get',id:publication.id})).body,'# Inspect evidence');
 await failAction('memory_knowledge',{action:'get',space:'role:'+roleId,id:publication.id},'scope_denied','other');
 await failAction('memory_knowledge',{action:'grant',space:'role:'+roleId},'invalid_input');
 const recalled=await call('memory_search',{query:'Capability source',diagnostics:true,queries:['verified fixture'],maxDepth:0,useAnchors:false,retrievalProfile:'legacy',candidateLimit:20,limit:20});
 const receiptContext=async()=>(await graph.manageUsage({action:'detail',itemId:recalled.recallId},admin) as any).context;
 const active=await receiptContext();
 assert.equal(active.focus.uid,assignment.uid);
 assert(active.focus.runId);
 assert.equal(active.sessionId,'worker');assert.equal(active.sessionSource,'codex');
 assert.deepEqual(active.input.queries,['verified fixture']);
 assert(recalled.results.every((r:any)=>r.depth===0));assert(!recalled.results.some((r:any)=>r.id===foreign.id));
 const used=await call('memory_use_report',{reportId:'actual-use',recallId:recalled.recallId,task:'Verify public feedback loop',outcome:'completed',observations:[
  {memoryId:a.id,disposition:'used',reason:'Applied the verified environment procedure',issue:'missing_anchor',context:'A distinct query phrase needs review',sourceRefs:[source]},
  {memoryId:b.id,disposition:'used',reason:'Applied the complementary command'}],
  coUses:[{memoryIds:[a.id,b.id],spaceId:'memory',memoryType:a.memberships[0].memoryType,reason:'Both were actually needed',context:'The tested fixture environment'}]});
 await get(a.id);
 const evidence=await graph.knowledge.run({action:'effects',space:'role:'+roleId,uid:assignment.uid,id:a.id},admin);
 assert.deepEqual(evidence.records.map((r:any)=>r.stage).sort(),['expanded','recalled','used']);
 assert(evidence.records.every((r:any)=>r.reproducible));
 const hintQuery='How to verify the fixture approval signal';
 const reminder=await save('A synthetic reminder approval signal','approval-signal',{dimensions:['fact'],anchors:[
   {text:hintQuery,basis:'synthetic reminder approval signal',hint:'Check the sign-off status',spaceId:'memory',memoryType:'fact'}]});
 const page=await graph.reminders.page('pending',0);
 const reminderId=page.rows.find(r=>r.memoryId===reminder.id)!.id;
 await graph.reminders.configure(page.revision,{...page.options,roles:true});
 await graph.reminders.review(reminderId,true);
 const {stamp}=await action('memory_prompt_hints');
 const selection=await action('memory_prompt_hints',{stamp,query:hintQuery});
 assert(selection.receipt&&selection.hints[0].id===reminderId);
 const acknowledge={stamp,receipt:selection.receipt,refreshIds:[reminderId]};
 assert.equal((await action('memory_prompt_hints',{...acknowledge,receipt:crypto.randomUUID()})).recorded,false);
 assert.equal((await action('memory_prompt_hints',acknowledge)).recorded,true);
 await action('memory_prompt_hints',acknowledge);
 const hints=()=>graph.knowledge.run({action:'effects',space:'role:'+roleId,uid:assignment.uid,id:reminderId},admin);
 assert.deepEqual((await hints()).records.map((r:any)=>r.stage).sort(),['delivered','selected']);
 await graph.reminders.review(reminderId,false);
 assert.deepEqual((await hints()).records,[]);
 // Deterministically take the next write slot immediately after a search
 // commits. The event and its receipt must still refer to the same task.
 const receipts=graph['history'],record=receipts.recordRecall;
 try{
  receipts.recordRecall=async(...args)=>{
   const receipt=await record.apply(receipts,args);
   await graph.roleContinuity.assign({roleId},{key:'next-focus',goal:'Start independent work',start:true});
   return receipt;
  };
  const shifted=await call('memory_search',{query:'Capability source',limit:20});
  assert(shifted.results.some((r:any)=>r.id===a.id));
  const delivery=await graph.manageUsage({action:'detail',itemId:shifted.recallId},admin) as any;
  assert.equal(delivery.context.focus.uid,assignment.uid);
  const events=await graph.knowledge.run({action:'effects',space:'role:'+roleId,id:a.id},admin);
  const pinned=events.records.filter((r:any)=>r.stage==='recalled'&&r.recallId===shifted.recallId);
  assert.deepEqual(pinned.map((r:any)=>r.uid),[assignment.uid]);
  assert(events.records.every((r:any)=>r.uid===assignment.uid));
 }finally{receipts.recordRecall=record;}
 console.log('PASS a task switch after delivery cannot move a recall event to the next task');
 await graph.taskRecording.configure({mode:'basic',expectedRevision:1},admin);
 assert.equal((await receiptContext()).focus,null,'end of the recording window removes the task pointer');
 assert.equal((await graph.knowledge.run({action:'effects',space:'role:'+roleId},admin)).records.length,0);
 assert.equal(used.signals.length,2);assert.equal((await call('memory_connections',{nodeId:a.id})).total,0,'Feedback cannot silently create graph edges');
 const signals=await action('memory_improvement_list');assert.equal(signals.signals.length,2);
 assert.equal((await action('memory_improvement_list',{},'other')).signals.length,0);
 await action('memory_improvement_resolve',{signalId:signals.signals[0].id,status:'reviewed',reason:'Checked actual evidence'});
 await failAction('memory_improvement_resolve',{signalId:signals.signals[1].id,status:'dismissed',reason:'Must not cross roles'},undefined,'other');
 assert.equal((await action('memory_improvement_list',{},'human')).signals.length,1,'Human sees all owners’ remaining suggestions');
 console.log('PASS retrieval controls, non-writing preview, independent memberships and completed feedback/correction/co-use loop');

 assert.equal((await action('memory_source_get',{nodeId:a.id,uri:source.uri,context:source.context})).version,0);
 await action('memory_source_observe',{nodeId:a.id,...source,revision:'v2',fingerprint:'hash-v2',status:'present',expectedVersion:0});
 assert.equal((await action('memory_source_get',{nodeId:a.id,uri:source.uri,context:source.context})).version,1);
 assert.equal((await action('memory_source_get',{nodeId:foreign.id,uri:source.uri,context:source.context},'other')).version,0);
 assert.equal((await graph.getMemoryFreshness(a.memberships[0].id)).status,'needs_review');
 const staleOriginal=await get(a.id);
 assert.equal(staleOriginal.freshness.status,'needs_review');
 const lean=await call('memory_search',{query:'Capability source A',maxDepth:0});
 assert.equal(lean.results.find((item:any)=>item.id===a.id).freshness,'needs_review');
 assert(!lean.retrieval);
 assert.equal(staleOriginal.linkHint,undefined,'do not invite links to an outdated version');
 assert.equal((await graph.getMemoryFreshness(foreign.memberships[0].id)).status,'unknown');
 await action('memory_source_observe',{nodeId:foreign.id,...source,status:'present',expectedVersion:0},'other');
 assert.equal((await graph.getMemoryFreshness(foreign.memberships[0].id)).status,'checked');
 await failAction('memory_source_get',{nodeId:a.id,uri:'fixture:unread-source',context:source.context},'invalid_input');
 await failAction('memory_source_get',{nodeId:foreign.id,uri:source.uri,context:source.context},'scope_denied');
 const editing=await save('Original history fixture','history');const oldNode=await get(editing.id);
 await call('memory_update',{nodeId:editing.id,expectedUpdatedAt:oldNode.updatedAt,content:'Updated history fixture',reason:'Verified actual source'});
 await denied('memory_update',{nodeId:editing.id,expectedUpdatedAt:oldNode.updatedAt,content:'Stale edit must not commit',reason:'Stale version fixture'},'stale_version');
 const history=await action('memory_edit_history',{nodeId:editing.id});assert.equal(history.length,1);
 assert((await action('memory_history',{nodeId:editing.id})).editHistory.length);
 await action('memory_edit_restore',{nodeId:editing.id,revisionId:history[0].id,expectedUpdatedAt:(await get(editing.id)).updatedAt,reason:'Restore unchanged latest edit'});
 assert.equal((await get(editing.id)).content,'Original history fixture');
 const exported=await action('memory_export',{limit:50});assert(exported.memories.some((n:any)=>n.id===a.id));assert(!exported.memories.some((n:any)=>n.id===foreign.id));
 assert((await action('memory_export',{limit:50},'human')).memories.some((n:any)=>n.id===foreign.id));
 console.log('PASS source observations/freshness isolated per owner, optimistic edit errors, history/undo and scoped Markdown export');

 assert((await get(shared.id)).linkHint?.target.memoryId===shared.id);
 const locked=await graph.memoryOwners.setPolicy(shared.id,true,0);
 assert.equal((await get(shared.id)).linkHint,undefined,'a locked memory can be read without inviting edits');
 const lockedExplicit=await action('memory_save_validate',{officeId:'room',content:'Another office rule',
   related:[{memoryId:shared.id,score:0.8,reason:'Linked knowledge',context:'In this office'}]});
 assert.equal(lockedExplicit.valid,false);
 assert.equal(lockedExplicit.related.issues[0].code,'scope_denied');
 const officePreview=await action('memory_save_validate',{officeId:'room',content:'Check opening times.'});
 assert(!officePreview.linkReview?.candidates.some((c:any)=>c.target.memoryId===shared.id),'policy changes invalidate previous leads');
 const stage={stageId:'milestone',operations:[
  {id:'save',kind:'save',input:{content:'Durable milestone knowledge'}},
  {id:'office',kind:'save',input:{officeId:'room',content:'Blocked publication linked to a protected rule',related:[{memoryId:shared.id,score:0.8,reason:'Must respect lock',context:'Locked fixture rule'}]}},
  {id:'edit',kind:'update',nodeId:editing.id,input:{content:'Milestone revision',expectedUpdatedAt:(await get(editing.id)).updatedAt,reason:'Milestone verification'}}
 ]};
 const finish=await action('memory_finish',stage);assert.equal(finish.status,'partial');assert.deepEqual(finish.receipts.map((r:any)=>r.status),['completed','failed','completed']);
 const retry=await action('memory_finish',stage);assert.equal(retry.receipts[0].receipt.id,finish.receipts[0].receipt.id);assert.equal((await get(editing.id)).content,'Milestone revision');
 await failAction('memory_finish',{...stage,operations:[{id:'changed',kind:'save',input:{content:'Changed stage payload'}}]},'idempotency_conflict');
 await failAction('memory_finish',{stageId:'spoof',operations:[{id:'save',kind:'save',input:{content:'Must not write',domain:{kind:'personal',id:'default'}}}]},'invalid_input');
 await graph.memoryOwners.setPolicy(shared.id,false,locked.revision);
 const officeStage={stageId:'office-milestone',operations:[{id:'save',kind:'save',input:{content:'Shared stage knowledge',officeId:'room'}}]};
 const officeReceipt=await action('memory_finish',officeStage);
 assert.equal(officeReceipt.status,'completed');
 assert(officeReceipt.receipts[0].receipt.pendingReview);
 const observations={stageId:'office-note',operations:[{kind:'observe',id:'how',input:{space:'office:room',
   observation:{topic:'tool',title:'Schedule',condition:'This test room',detail:'List slots before booking.'}}}]};
 const observed=await action('memory_finish',observations);
 assert.equal(observed.receipts[0].receipt.published,false);
 assert.deepEqual((await action('memory_finish',observations)).receipts,observed.receipts);
 assert.equal((await action('memory_knowledge',{action:'list',space:'office:room',query:'Schedule'})).assets.length,0);
 console.log('PASS milestone partial receipts, exact replay/CAS, changed-payload rejection and nested identity-selector rejection');

 const scopeIds=[a.memberships[0].id,b.memberships[0].id];
 const lite=await action('memory_organization_candidates',{membershipId:scopeIds[0],directory:true,limit:2});
 assert(lite.candidates.some((c:any)=>c.memoryId===a.id&&c.preview&&!c.memory));
 const paged=await action('memory_organization_claim',{membershipIds:scopeIds,pageSizeChars:1000});
 assert(paged.job&&paged.prompt.includes('memory_organization_page'));
 assert(paged.job.members.every((m:any)=>!m.memory.content));
 const delivery={jobId:paged.job.id};
 await failAction('memory_organization_page',delivery,'scope_denied','other');
 await failAction('memory_organization_validate',{...delivery,plan:{operations:[]}},'invalid_input');
 let orgSegment=await action('memory_organization_page',delivery);
 assert(!orgSegment.complete&&orgSegment.token);
 for(let i=0;i<100&&!orgSegment.complete;i++){
   assert(JSON.stringify(orgSegment.parts).length<=1000);
   orgSegment=await action('memory_organization_page',{...delivery,acknowledge:orgSegment.token});
 }
 assert(orgSegment.complete);
 assert((await action('memory_organization_validate',{...delivery,plan:{operations:[]}})).valid);
 await action('memory_organization_release',delivery);
 const claim=await action('memory_organization_claim',{membershipIds:scopeIds});assert(claim.job&&claim.prompt);
 await failAction('memory_organization_renew',{jobId:claim.job.id},'scope_denied','other');
 const plan={operations:[{kind:'associate',membershipIds:[a.memberships[0].id,b.memberships[0].id],weight:0.75,relation:'complements',reason:'Verified complementary skills',context:'Tested fixture runtime only'}]};
 assert((await action('memory_organization_validate',{jobId:claim.job.id,plan})).valid);
 const compactPlan=structuredClone(plan);
 compactPlan.operations[0].membershipIds=plan.operations[0].membershipIds.map(id=>claim.planRefs.find((r:any)=>r.membershipId===id).ref);
 assert.deepEqual((await action('memory_organization_validate',{jobId:claim.job.id,plan:compactPlan})).operations,plan.operations);
 await action('memory_organization_commit',{jobId:claim.job.id,plan:compactPlan});assert.equal((await call('memory_connections',{nodeId:a.id})).connections[0].weight,0.75);
 const related=await call('memory_expand',{items:[{id:a.id,mode:'related'}]});
 assert.equal(related.results[0].related[0].id,b.id);
 assert.equal(related.results[0].related[0].weight,0.75);
 assert.deepEqual(related.results[0].related[0].relations,[{relation:'complements',direction:'mutual',context:'Tested fixture runtime only'}]);
 const synthesis=await action('memory_organization_claim',{membershipIds:[a.memberships[0].id,b.memberships[0].id]});
 const made=await action('memory_organization_commit',{jobId:synthesis.job.id,plan:{operations:[{kind:'synthesize',membershipIds:[a.memberships[0].id,b.memberships[0].id],content:'Supported fixture environment profile',reason:'Integrate complementary evidence without deleting sources',profile:{title:'Environment profile',coverage:['Verified environment procedure and command'],unknowns:['Other runtimes unverified']},supports:[a,b].map(n=>({membershipId:n.memberships[0].id,claim:'Supplies a verified step',context:'Fixture runtime'}))}]}});
 const profileNode=await get(made.createdMemoryIds[0]);const profile=await action('memory_profile_get',{membershipId:profileNode.memberships[0].id});assert.equal(profile.supports.length,2);
 assert((await action('memory_profile_history',{membershipId:profileNode.memberships[0].id})).length);
 assert.equal((await get(a.id)).id,a.id,'Synthesis preserves useful child knowledge');
 await failAction('memory_profile_get',{membershipId:profileNode.memberships[0].id},'scope_denied','other');
 const request=await action('memory_organization_request_start',{membershipId:editing.memberships[0].id,batchSize:1,limit:2,idempotencyKey:'pass'});
 assert.equal(request.total,2);assert((await action('memory_organization_requests')).some((r:any)=>r.requestId===request.requestId));
 await failAction('memory_organization_request_status',{requestId:request.requestId},'scope_denied','other');
 const batch=await action('memory_organization_request_next',{requestId:request.requestId});assert(batch.batch&&batch.task.prompt);
 await action('memory_organization_commit',{jobId:batch.batch.id,plan:{operations:batch.batch.members.map((m:any)=>({kind:'keep',membershipIds:[m.membership.id],reason:'Reviewed; no supported change'}))}});
 await action('memory_organization_request_report',{requestId:request.requestId,jobId:batch.batch.id,result:'committed'});
 const partial=await action('memory_organization_request_finish',{requestId:request.requestId,reason:'budget_exhausted'});assert.equal(partial.status,'partial');assert(partial.receipt.uncovered.length);
 assert((await action('memory_organization_request_events',{requestId:request.requestId})).events.length);
 console.log('PASS organization snapshots, safe synthesis/profile reads, durable request resume/report and honest partial coverage');

 // Revocation affects progressive actions and receipt replay on the SAME MCP.
 await graph.roles.configureOffice({id:'room',title:'Fixture room',state:'active',expectedRevision:1,seats:[seats[1]]},admin);
 await failAction('memory_source_get',{nodeId:shared.id,uri:source.uri,context:source.context},'scope_denied');
 assert.equal((await action('memory_finish',observations)).receipts[0].status,'failed');
 const replay=await action('memory_finish',officeStage);assert.equal(replay.status,'partial');assert.equal(replay.receipts[0].status,'failed');
 assert.equal((await graph.getNodeById(finish.receipts[0].receipt.id))!.content,'Durable milestone knowledge');
 const datedSource={...source,observedAt:'2024-01-02',effectiveFrom:'2024-02-01',effectiveUntil:'2024-03-01',lastVerifiedAt:'2024-02-06'};
 await denied('memory_save',{content:'Invalid date range',sourceRefs:[{...datedSource,effectiveFrom:datedSource.effectiveUntil}],idempotencyKey:'invalid-range'},'invalid_input');
 const past=await save('Calendar fixture old policy for trips','start-date',{tags:['calendar'],sourceRefs:[datedSource]});
 assert.equal((await get(past.id)).sourceRefs[0].observedAt,datedSource.observedAt);
 const later=await save('Calendar fixture new policy for trips','end-date',{tags:['calendar'],related:[{memoryId:past.id,score:0.85,relation:'supersedes',reason:'Revised travel policy',context:'From March'}]});
 const notes=async(nodeId:string)=>(await call('memory_connections',{nodeId})).connections[0]?.relations;
 assert.deepEqual(await notes(past.id),[{relation:'supersedes',context:'From March',direction:'incoming'}]);
 assert.deepEqual(await notes(later.id),[{relation:'supersedes',context:'From March',direction:'outgoing'}]);
 const calendar=async(asOf:string)=>(await call('memory_brief',{task:'Calendar fixture',tags:['calendar'],maxDepth:0,asOf})).results.find((h:any)=>h.id===past.id);
 for(const [date,status] of [['2024-01-31','before_start'],['2024-02-01','within_window'],['2024-03-01','elapsed']]){
   const entry=await calendar(date);
   assert.deepEqual(entry.sourceWindows,{asOf:date,windows:[{index:0,status}]});
   assert.equal(entry.dates[0].effectiveUntil,datedSource.effectiveUntil);
   assert.equal(entry.relations,undefined);
 }
 const ordinary=(await call('memory_brief',{task:'Calendar fixture',tags:['calendar'],maxDepth:0})).results;
 assert(ordinary.length>=2&&ordinary.every((h:any)=>!h.relations&&!h.sourceWindows));
 const paging={task:'Calendar fixture',tags:['calendar'],limit:1,maxDepth:0,asOf:'2024-03-01'};
 const one=await call('memory_brief',paging);
 assert(one.nextCursor);
 await denied('memory_brief',{...paging,cursor:one.nextCursor,asOf:'2024-03-02'},'stale_version');
 const two=await call('memory_brief',{...paging,cursor:one.nextCursor});
 assert.notEqual(one.results[0].id,two.results[0].id);
 const [first,second]=past.memberships[0].id>later.memberships[0].id?[past,later]:[later,past];
 const {association:edge}=await call('memory_association_upsert',{memberAId:first.id,memberBId:second.id,relation:'exception',weight:0.9,reason:'Special case',context:'Only for travel'});
 const both=await call('memory_expand',{items:[first,second].map(n=>({id:n.id,mode:'related'}))});
 for(const [i,direction] of ['outgoing','incoming'].entries()){
   assert.equal(both.results[i].related[0].relations.find((n:any)=>n.relation==='exception').direction,direction);
 }
 await call('memory_association_review',{id:edge.id,evidenceId:edge.evidence.find((e:any)=>e.relation==='exception').id,expectedUpdatedAt:edge.updatedAt,decision:'retire',reason:'Exception no longer applies'});
 assert.equal((await notes(first.id)).length,1);
 assert.equal((await calendar('2024-03-01')).relations,undefined);
 await call('memory_update',{nodeId:later.id,expectedUpdatedAt:(await get(later.id)).updatedAt,content:'Calendar fixture new travel policy amended',reason:'Update invalidates original claim'});
 assert.equal(await notes(past.id),undefined);
 assert.equal((await calendar('2024-03-01')).relations,undefined);
 const current=(await call('memory_association_get',{id:edge.id}));
 const proof=edge.evidence.find((e:any)=>e.relation==='supersedes');
 await call('memory_association_review',{id:edge.id,evidenceId:proof.id,expectedUpdatedAt:current.updatedAt,decision:'confirm',reason:'Checked new and old versions for March'});
 assert.equal((await notes(past.id))[0].direction,'incoming');
 console.log('PASS dated evidence, exclusive end, typed links from both sides and retirement');
 const body='2026-02-05\n'+'Log update. '.repeat(500)+'\nMercury exports use the offline profile. Only on laptops.';
 const memo=await save(body,'mercury-exports',{tags:['mercury']});
 for(const tool of ['memory_search','memory_brief']){
   const args=tool==='memory_brief'?{task:'Mercury exports'}:{query:'Mercury exports'};
   const response=await call(tool,{...args,tags:['mercury'],view:'excerpts',contextBudgetBytes:2048});
   const entry=response.results.find((r:any)=>r.id===memo.id);
   assert.equal(entry.representation,'excerpts');
   assert.equal(entry.read,undefined,'The memory ID need not be repeated on each result');
   assert.match(response.expansionHint,/memory_get/);
   assert(entry.evidence.some((q:string)=>q.includes('Only on laptops.')));
   assert.equal(response.contextBudget.used,Buffer.byteLength(JSON.stringify({results:response.results})));
   assert.equal((await get(memo.id)).content,body);
 }
 const identity=await call('memory_identity');assert.equal(identity.owner.id,roles[0].roleId);
 assert.equal((await (graph as any).db.get('PRAGMA quick_check')).quick_check,'ok');
 console.log('PASS office revocation fences advanced reads and cached milestone receipts; private knowledge and SQLite integrity retained');
}finally{
 embedding.generateEmbedding=originalEmbedding;
 for(const c of clients)await c.close();await library?.close();await network?.close();await graph.close();await fs.rm(dir,{recursive:true,force:true});
}
