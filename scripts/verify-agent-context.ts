/** Compare real MCP discovery and results, including the cost to finish
 * reading. No embeddings, remote service, live conversations or API keys. */
import assert from 'node:assert/strict';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import type {Tool} from '@modelcontextprotocol/sdk/types.js';
import {z} from 'zod';
import {createMemoryMcpServer} from '../src/mcp-service.js';
import {createOwnerMemoryServer} from '../src/role-memory-service.js';
import {officeCatalog} from '../src/core/office-catalog.js';
import {compactInput} from '../src/core/mcp-catalog.js';
import {nativeFields} from '../src/core/role-memory-catalog.js';
import {expandShape} from '../src/core/memory-expansion.js';
import {jsonBytes} from '../src/core/office-context.js';
import {testRole} from './helpers/role-fixture.js';
import {ReadWindow} from '../src/core/working-reads.js';
import {toolJson} from './helpers/tool-json.js';
import {expectedLean} from './helpers/lean-contract.js';

process.env.MINDPOND_SEMANTIC_BUILD='off';
assert.throws(()=>officeCatalog('bad'));
// Short-lived clients can make a call without discovering a tool catalog.
// Discovery may run later or repeatedly on either profile.
{
  const input=z.strictObject({cue:z.string().min(2).max(8).describe('Exact short lookup cue.')});
  let renders=0;
  const help={get cue(){renders++;return 'Exact cue.';}};
  const standard=compactInput(input,help),small=compactInput(input,help,true);
  for(const schema of [standard,small]){
    assert(schema.safeParse({cue:'door'}).success);
    for(const args of [{cue:'x'},{cue:'x'.repeat(9)},{cue:'door',roleId:'unknown'}])
      assert(!schema.safeParse(args).success);
  }
  assert.equal(renders,0);
  const describe=(schema:typeof standard)=>z.toJSONSchema(schema,{target:'draft-7',io:'input'});
  const short=describe(small);
  assert(renders>0);
  const once=renders;
  assert.deepEqual(describe(small),short);
  assert.equal(renders,once);
  const regular=describe(standard);
  assert(renders>once);
  assert.equal((short.properties?.cue as any).maxLength,undefined);
  assert.equal((regular.properties?.cue as any).maxLength,8);
  assert.equal((short.properties?.cue as any).description,'Exact cue.');
  assert.equal((describe(input).properties?.cue as any).description,'Exact short lookup cue.');
  console.log('PASS validation before discovery and isolated, repeatable compact and lean metadata');
}
const f=await testRole();
const close:Array<()=>Promise<void>>=[];
async function connect(service:ReturnType<typeof createMemoryMcpServer>|ReturnType<typeof createOwnerMemoryServer>){
  const client=new Client({name:'agent-context-test',version:'1'});
  close.push(async()=>{await client.close();await service.close();});
  const [x,y]=InMemoryTransport.createLinkedPair();
  await Promise.all([service.server.connect(x),client.connect(y)]);
  const raw=(name:string,args:Record<string,unknown>={},chat='demo')=>
    client.callTool({name,arguments:args,_meta:{'ai.opencode/sessionID':chat}});
  const call=async(name:string,args:Record<string,unknown>={})=>toolJson(await raw(name,args),'ok');
  const action=(tool:string,args:Record<string,unknown>)=>call('memory_action',{tool,arguments:args});
  const {tools}=await client.listTools();
  return {raw,call,action,tools};
}

function structured(input:unknown):Record<string,unknown>{
  assert(input&&typeof input==='object'&&!Array.isArray(input),'missing structured reply');
  // Drop undefined properties as the network transport does.
  return JSON.parse(JSON.stringify(input));
}

// Keep all machine constraints, exact enum spelling/order and annotations.
const uuid=z.toJSONSchema(z.uuid()).pattern;
function contract(tools:Tool[]){
  return JSON.parse(JSON.stringify(tools,function(key,v){
    if(key==='$schema'||key==='description'&&typeof v==='string')return;
    if(key==='pattern'&&this.format==='uuid'&&v===uuid)return;
    return v;
  }));
}
try{
  const memory=await connect(createOwnerMemoryServer(f.graph,{trusted:f.host,catalog:'compact'}));
  // Only the expansion operation should receive the branch-specific hints.
  const expansion=memory.tools.find(t=>t.name==='memory_expand')!;
  assert.match(expansion.description!,/items with optional recallId/);
  assert.match(expansion.description!,/supplement \+ initial brief\/search recallId/);
  const general=nativeFields(expandShape,'memory_get'),specific=nativeFields(expandShape,'memory_expand');
  assert(general.nodeId.description&&!specific.nodeId.description);
  assert(general.recallId.description&&!general.recallId.description.includes('items'));
  assert.match(specific.recallId.description!,/items/);
  assert.deepEqual(contract([expansion]),contract([{...expansion,
    inputSchema:z.toJSONSchema(z.object(expandShape).strict(),{io:'input'}) as Tool['inputSchema']}]));
  const directIdentity=await memory.raw('memory_identity');
  const routedIdentity=await memory.raw('memory_action',{tool:'memory_identity'});
  assert.deepEqual(routedIdentity.structuredContent,directIdentity.structuredContent);
  assert.deepEqual(toolJson(routedIdentity,'ok').identity,toolJson(directIdentity,'ok').identity);
  const identityText=toolJson(directIdentity,'ok');
  const {identity:memoryBadge,memoryProtocol,source,unidentifiedCallsDenied,...memoryFields}=structured(directIdentity.structuredContent);
  assert.equal(memoryProtocol,identityText.identity.protocol);
  assert.equal(source,identityText.identity.source);
  assert.equal(unidentifiedCallsDenied,true);
  const {identity:memoryIdentity,...textFields}=identityText;
  assert.deepEqual(memoryFields,textFields,'structured-only hosts get owner, offices, hints, delegation and notice');
  for(const restored of [await memory.raw('memory_resume'),await memory.raw('memory_action',{tool:'memory_resume'})]){
    const page=toolJson(restored,'ok');
    assert.deepEqual(page.identity,memoryBadge);
    assert.equal(page.pondId,identityText.pondId);
    assert.equal(page.contextBudget.used,jsonBytes(page));
  }
  const pondIdentity=f.graph.pondIdentity;
  try{
    f.graph.pondIdentity=async()=>{throw Object.assign(new Error('Busy'),{code:'SQLITE_BUSY'})};
    const plain=toolJson(await memory.raw('memory_resume'),'ok');
    assert(!plain.identity&&!plain.pondId);
    assert.equal(plain.protocol,'mindpond.role-continuity.v1');
    assert.equal(plain.contextBudget.used,jsonBytes(plain));
    f.graph.pondIdentity=async()=>{throw Object.assign(new Error('Changed'),{code:'scope_denied'})};
    assert((await memory.raw('memory_resume')).isError);
  }finally{f.graph.pondIdentity=pondIdentity}
  const description=await memory.raw('memory_action',{tool:'memory_identity',describe:true});
  assert(!description.structuredContent&&toolJson(description,'ok').inputSchema);
  assert((await memory.raw('memory_action',{tool:'memory_identity',arguments:{diagnosticId:'bad'}})).isError);
  const office=await connect(createMemoryMcpServer(f.graph,{trusted:f.host,officeCatalog:'compact'}));
  const legacy=await connect(createMemoryMcpServer(f.graph,{trusted:f.host,officeCatalog:'full'}));
  const lean=await connect(createMemoryMcpServer(f.graph,{trusted:f.host,officeCatalog:'lean'}));
  assert.deepEqual(contract(lean.tools),contract(office.tools.map(expectedLean)));
  assert(jsonBytes(lean.tools)<jsonBytes(office.tools));
  const describe=(id:string)=>({action:'describe',id,responseBudgetBytes:65536});
  for(const tool of legacy.tools){
    const exact=await lean.call('office_context',describe(tool.name));
    assert.equal(exact.name,tool.name);
    assert(exact.description);
    const schema=structuredClone(tool.inputSchema);
    if(tool.name==='office_context')(schema.properties!.action as {enum:string[]}).enum.push('describe');
    assert.deepEqual(contract([{name:tool.name,inputSchema:exact.inputSchema}]),contract([{name:tool.name,inputSchema:schema}]),tool.name);
  }
  for(const id of ['constructor','__proto__','memory_save','missing']){
    assert((await lean.raw('office_context',describe(id))).isError);
  }
  assert((await office.raw('office_context',describe('role_sync'))).isError);
  assert((await lean.raw('role_sync',{diagnosticId:'not-a-uuid'})).isError);
  assert((await lean.raw('office_message',{action:'send',body:'',key:''})).isError);
  assert((await lean.raw('office_guided_task_read',{action:'list',officeId:'room',unexpected:true})).isError);
  console.log('PASS lean Office discovery, live schema lookup and invalid input rejection',jsonBytes(lean.tools));
  assert.deepEqual(contract(office.tools),contract(legacy.tools));
  assert(jsonBytes(office.tools)<jsonBytes(legacy.tools));
  for(const {name,inputSchema:schema} of office.tools){
    assert(!('roleContext' in (schema.properties??{})),name);
    assert(!JSON.stringify(schema).includes('"items":['),name);
  }
  assert((await office.raw('role_sync',{diagnosticId:'not-a-uuid'})).isError);
  assert((await office.raw('office_guided_task_read',{action:'list',officeId:'room',unexpected:true})).isError);
  assert((await office.raw('office_message',{action:'get',seq:'1'})).isError);
  assert((await office.raw('memory_get',{nodeId:'anything'})).isError);
  const sync=await office.raw('role_sync'),prior=await legacy.raw('role_sync');
  const current=toolJson(sync,'ok'),old=toolJson(prior,'ok');
  // The receipt must stay identical across catalogs. Guidance and
  // descriptions are the actual presentation for the selected catalog.
  function verifySync(reply:typeof sync){
    const {identity:roleProfile,...state}=toolJson(reply,'ok');
    const {identity,profileChanged,...visible}=structured(reply.structuredContent);
    assert(Array.isArray(reply.content));
    const badge=reply.content[1];
    assert(badge.type==='text');
    assert.equal(profileChanged,JSON.parse(badge.text).profileChanged);
    assert.deepEqual(identity,memoryBadge);
    assert.deepEqual(visible,{...state,roleProfile});
    return {identity,pondId:visible.pondId,state:visible.state};
  }
  assert.deepEqual(verifySync(sync),verifySync(prior));
  for(const key of ['identity','controlRequests','guidance','waitRecovery','contacts','assignments','processing'])
    assert.deepEqual(current[key],old[key],key);
  assert(jsonBytes(sync)<jsonBytes(prior));
  const again=await office.call('role_sync');
  assert.deepEqual(again,current,'recovery is stateless');
  const poll=await office.call('role_sync',{includeGuidance:false});
  assert(!poll.guidance&&jsonBytes(poll)<jsonBytes(current));
  assert.match(poll.instructions,/pause\/stop/);
  assert.deepEqual(poll.identity,current.identity);
  verifySync(await office.raw('role_sync',{includeGuidance:false}));
  verifySync(await lean.raw('role_sync'));
  console.log('PASS Office declarations and empty recovery',jsonBytes(legacy.tools),jsonBytes(office.tools),jsonBytes(prior),jsonBytes(sync));

  const dimensionPolicy=await f.graph.getDimensionPolicy();
  const policy=await memory.call('memory_save_policy');
  const detail=await memory.call('memory_save_policy',{detail:true});
  assert.deepEqual(detail.dimensionPolicy,dimensionPolicy);
  assert.deepEqual({...policy.dimensionPolicy,instructions:dimensionPolicy.instructions},dimensionPolicy);
  assert.match(policy.dimensionPolicy.instructions,/cannot override/);
  assert.equal(policy.graph,detail.graph);
  assert.equal(policy.rules,detail.rules);
  assert(jsonBytes(policy)<jsonBytes(detail));
  const cached={sinceDimensionRevision:dimensionPolicy.revision,cachedPondId:(await memory.call('memory_identity')).pondId};
  assert.deepEqual(await memory.call('memory_save_policy',{...cached,cachedPondId:'another-pond'}),policy);
  assert.deepEqual(await memory.call('memory_save_policy',{sinceDimensionRevision:dimensionPolicy.revision}),policy);
  assert((await memory.call('memory_save_policy',cached)).dimensionPolicy.upToDate);
  assert.deepEqual(await memory.call('memory_save_policy',{...cached,detail:true}),detail);
  assert.deepEqual(await memory.call('memory_save_policy'),policy);
  const custom=await f.graph.configureDimensions({
    expectedRevision:dimensionPolicy.revision,defaultDimension:dimensionPolicy.defaultDimension,
    definitions:dimensionPolicy.definitions,prompt:'保留原始条件。Do not infer dates or authority.'
  });
  const refresh=(await memory.call('memory_save_policy',cached)).dimensionPolicy;
  assert.equal(refresh.prompt,custom.prompt);
  assert.deepEqual(refresh.definitions,custom.definitions);
  assert(!refresh.upToDate);

  const body='Check the packing slip at the station. No office delivery on Sundays.';
  const original=await memory.call('memory_save',{content:body,idempotencyKey:'slip',tags:['site'],
    sourceRefs:[{uri:'file:///example/policy',context:'station',revision:'v2',effectiveUntil:'2026-11-01'}]});
  const brief=await memory.call('memory_brief',{task:'packing slip'});
  const read=await memory.call('memory_get',{nodeId:original.id});
  assert.equal(read.content,body);
  assert.equal(read.id,brief.results[0].id);
  assert.equal(read.updatedAt,brief.results[0].updatedAt);
  assert.equal(read.sourceRefs[0].effectiveUntil,'2026-11-01');
  const payload={content:'Check the packing slip with the carrier.'};
  const compact=await memory.action('memory_save_validate',payload);
  const verbose=await memory.action('memory_save_validate',{...payload,diagnostics:true});
  const {possibleExisting:short,...rest}=compact,{possibleExisting:full,...base}=verbose;
  assert.deepEqual(rest,base);
  assert.deepEqual({...short,results:full.results},full);
  assert.equal(short.results.length,1);
  for(const key of ['id','updatedAt','content','sourceRefs','freshness','memoryType','spaceId','tags','profiles','matchedAnchors','dimensionBridges'])
    assert.deepEqual(short.results[0][key],full.results[0][key],key);
  assert(full.results[0].path&&!short.results[0].path&&jsonBytes(short)<jsonBytes(full));
  assert(compact.linkReview?.candidates.some((x:any)=>x.target.memoryId===original.id));
  console.log('PASS cached and changed dimensions, full provenance, same duplicate evidence and actual-read targets');

  // A complete record can be smaller than a pessimistic fixed reservation.
  const task={id:'reconcile',expectedRevision:0,title:'Review receipt',status:'doing',priority:2,
    progress:'x'.repeat(550),nextSteps:['Check the shipment'],sources:[]};
  await memory.action('memory_continuity_task',{task,key:'receipt',reason:'Record open work'});
  const small=await memory.call('memory_resume',{contextBudgetBytes:2048});
  assert.equal(small.tasks[0].progress,task.progress);
  assert.equal(jsonBytes(small),small.contextBudget.used);
  assert(jsonBytes(small)<=2048&&!small.nextCursor);
  const large={...task,expectedRevision:1,progress:'核'.repeat(2998)+'🙂'};
  await memory.action('memory_continuity_task',{task:large,key:'revised',reason:'Record new evidence'});
  const error=toolJson(await memory.raw('memory_resume',{contextBudgetBytes:2048}),'error').error;
  assert.equal(error.code,'material_over_budget');
  assert(error.details.requiredBytes>=10000);
  const retry=await memory.call('memory_resume',{contextBudgetBytes:error.details.requiredBytes});
  assert.equal(retry.tasks[0].progress,large.progress);
  assert.equal(jsonBytes(retry),retry.contextBudget.used);
  assert.equal(jsonBytes(retry),error.details.requiredBytes);
  console.log('PASS exact whole-record resume and enough bytes on the first retry');

  const narrow={...task,id:'compact-list',progress:'t'.repeat(1310)};
  await memory.action('memory_continuity_task',{task:narrow,key:'narrow',reason:'List current work'});
  for(const tool of ['memory_continuity_tasks','memory_continuity_history']){
    const single=await memory.action(tool,{taskId:narrow.id,contextBudgetBytes:2048});
    assert.equal(single.records.length,1);
    assert(jsonBytes(single.records[0])>1536&&jsonBytes(single)<=2048,
      JSON.stringify({tool,record:jsonBytes(single.records[0]),page:jsonBytes(single)}));
    assert.equal(jsonBytes(single),single.contextBudget.used);
    const query={taskId:task.id,contextBudgetBytes:2048};
    const failure=toolJson(await memory.raw('memory_action',{tool,arguments:query}),'error').error;
    assert.equal(failure.code,'material_over_budget');
    const one=await memory.action(tool,{...query,contextBudgetBytes:failure.details.requiredBytes});
    assert.equal(one.records.length,1);
    assert.equal(jsonBytes(one),one.contextBudget.used);
    assert.equal(jsonBytes(one),failure.details.requiredBytes);
    if(tool==='memory_continuity_history'){
      assert(one.nextBeforeSeq);
      const two=await memory.action(tool,{...query,beforeSeq:one.nextBeforeSeq});
      assert.equal(two.records[0].payload.progress,task.progress);
      assert.equal(two.nextBeforeSeq,null);
    }
  }
  console.log('PASS task and history pages include the true cursor and preserve record boundaries');

  // Only complete, still-visible receipts can stand in for another body.
  const content='Lantern inspection log. '+Array.from({length:140},(_,n)=>`Gate ${n} · 清点备用电池后登记。`).join('\n');
  const log=await memory.call('memory_save',{content,idempotencyKey:'lanterns',
    sourceRefs:[{uri:'file:///example/log',context:'gate',revision:'5'}]});
  const nodeId=log.id,taskText='Lantern inspection log';
  const lookup={query:taskText,view:'full',contextBudgetBytes:16000};
  const page=await memory.call('memory_brief',{task:taskText,view:'full',contextBudgetBytes:16000});
  assert.equal(page.results.find((r:any)=>r.id===nodeId)?.content,content);
  assert(!page.sameText);
  const repeated=await memory.call('memory_search',lookup);
  assert.match(repeated.sameText,/shown/);
  assert.deepEqual(repeated.results,page.results);
  assert(!toolJson(await memory.raw('memory_search',lookup,'another-chat'),'ok').sameText);
  assert(!(await memory.call('memory_search',{...lookup,view:'excerpts'})).sameText);
  assert(!(await memory.call('memory_search',{...lookup,diagnostics:true})).sameText);
  const reuse={nodeId,reuseRecallId:page.recallId};
  const details=await memory.call('memory_get',reuse);
  assert.equal(details.contentRef?.tool,'memory_brief');
  assert.equal(details.contentRef.recallId,page.recallId);
  assert(!('content' in details||'recallId' in details));
  assert.equal(details.sourceRefs[0].revision,'5');
  const review=await memory.action('memory_save_validate',{content:'Replace batteries at the gate.'});
  assert.equal(review.linkReview?.candidates.find((x:any)=>x.target.memoryId===nodeId)?.signal,'presented');
  const fullRead=await memory.call('memory_get',{nodeId});
  assert.equal(fullRead.content,content);
  assert(fullRead.recallId&&!fullRead.contentRef);
  const {contentRef,...meta}=details,{content:originalText,recallId:readId,...allMeta}=fullRead;
  assert.deepEqual(meta,allMeta);
  assert(jsonBytes(details)<jsonBytes(fullRead));
  // A different authorized chat still needs its own copy.
  const separate=toolJson(await memory.raw('memory_get',reuse,'another-chat'),'ok');
  assert.equal(separate.content,content);
  assert(!separate.contentRef);
  const invalid=await memory.call('memory_get',{nodeId,reuseRecallId:'unknown'});
  assert.equal(invalid.content,content);
  const excerpt=await memory.call('memory_search',{...lookup,view:'excerpts',contextBudgetBytes:2048});
  assert(excerpt.results.some((x:any)=>x.id===nodeId&&x.content!==content));
  assert.equal((await memory.call('memory_get',{nodeId,reuseRecallId:excerpt.recallId})).content,content);
  await memory.call('memory_brief',{task:'another task'});
  assert.equal((await memory.call('memory_get',reuse)).content,content);
  const found=await memory.call('memory_search',lookup);
  const searchReuse={nodeId,reuseRecallId:found.recallId};
  assert.equal((await memory.call('memory_get',searchReuse)).contentRef.tool,'memory_search');
  // Another Office client can change active work without a new brief.
  await f.graph.roleContinuity.assign({roleId:f.roleId},{key:'new-focus',goal:'Check a separate shipment',start:true});
  const afterSwitch=await memory.action('memory_save_validate',{content:'Replace batteries at the gate.'});
  assert(!afterSwitch.linkReview?.candidates.some((x:any)=>x.target.memoryId===nodeId));
  const reopened=await memory.call('memory_get',searchReuse);
  assert.equal(reopened.content,content);
  assert(reopened.recallId&&!reopened.contentRef);
  const latest=await memory.call('memory_search',lookup);
  const currentReuse={nodeId,reuseRecallId:latest.recallId};
  assert.equal((await memory.call('memory_get',currentReuse)).contentRef.tool,'memory_search');
  const revised=content+'\nVerified Saturday.';
  await memory.call('memory_update',{nodeId,expectedUpdatedAt:fullRead.updatedAt,content:revised,reason:'Signed inspection'});
  assert.equal((await memory.call('memory_get',currentReuse)).content,revised);
  console.log('PASS routed identity and active work boundaries without losing same-task body reuse');

  let now=0;
  const probe=new ReadWindow(()=>now);
  const line={id:'one',updatedAt:1,content:'A visible line.'};
  assert(!probe.recalled('zero',[],'memory_search'));
  assert(!probe.recalled('first',[line],'memory_search'));
  assert(probe.recalled('second',[line],'memory_search'));
  assert(!probe.reference('first',line),'short bodies still travel in full');
  assert(!probe.recalled('mixed',[line,{...line,id:'two'}],'memory_search'));
  assert(!probe.recalled('partial',[{...line,representation:'summary'}],'memory_search'));
  assert(!probe.recalled('truncated',[{...line,truncated:true}],'memory_search'));
  assert(!probe.recalled('changed',[{...line,content:'A different line.'}],'memory_search'));
  assert(!probe.recalled('updated',[{...line,updatedAt:2}],'memory_search'));
  assert(!probe.recalled('older version',[line],'memory_search'));
  now+=30*60_000;
  assert(!probe.recalled('expired',[{...line,updatedAt:2}],'memory_search'));
  const window=new ReadWindow(()=>now);
  const row={id:'page',updatedAt:1,content:content+'\ud800'};
  window.recalled('ok',[row],'memory_search');
  assert(window.reference('ok',row));
  for(const mismatch of [{content:content+'\ufffd'},{updatedAt:2},{id:'other'}])
    assert(!window.reference('ok',{...row,...mismatch}));
  for(const partial of [{representation:'summary'},{representation:'excerpt'},{truncated:true},{contentTruncated:true},{content:'short'}]){
    window.recalled('partial',[{...row,...partial}],'memory_search');
    assert(!window.reference('partial',{...row,...partial}));
  }
  window.reported('ok',[{memoryId:row.id,disposition:'rejected'}]);
  assert(!window.reference('ok',row));
  const newer={...row,updatedAt:2};
  window.recalled('ok',[newer],'memory_brief');
  for(let i=0;i<8;i++)window.recalled(String(i),[newer],'memory_brief');
  assert(!window.reference('ok',newer));
  assert(window.reference('7',newer));
  now+=30*60_000;
  assert(!window.reference('7',newer));
  console.log('PASS optional known-body metadata, exact fallback, authorization, expiry and real-open attribution');

  let revision=1;
  for(const introduction of ['a'.repeat(3000),'多语言🙂'.repeat(650),'"\\\n⭐'.repeat(600)]){
    await f.graph.roles.configure({roleId:f.roleId,name:'QA',introduction,expectedRevision:revision++,state:'active'},f.admin);
    const budget=2048;
    const head=await office.raw('role_sync',{responseBudgetBytes:budget});
    assert(jsonBytes(head)<=budget);
    const pointer=toolJson(head,'ok');
    assert(pointer.paged&&pointer.nextCall.tool==='office_context');
    const structuredHead=structured(head.structuredContent);
    assert.equal(structuredHead.paged,true);
    assert.deepEqual(structuredHead.identity,memoryBadge);
    assert.deepEqual(structuredHead.nextCall,pointer.nextCall);
    let next=pointer.nextCall.arguments,text='',count=0;
    assert((await office.raw('office_context',next,'another-chat')).isError,'pages are binding-scoped');
    while(next){
      assert.equal(next.responseBudgetBytes,budget);
      const response=await office.raw('office_context',next);
      assert(jsonBytes(response)<=budget);
      const page=toolJson(response,'ok');
      assert(!page.paged&&page.text.length>0&&page.text.length<=next.characters);
      assert.equal(page.offset,text.length);
      assert(!/[\uD800-\uDBFF]$/.test(page.text));
      text+=page.text;
      next=page.nextPage;
      assert.equal(page.nextOffset,next?text.length:null);
      assert(++count<80,'a page must not keep the old 70-character cap');
    }
    assert.equal(Buffer.byteLength(text),pointer.totalBytes);
    const large={...pointer.nextCall.arguments,responseBudgetBytes:8192};
    const wide=await office.raw('office_context',large);
    const prefix=toolJson(wide,'ok').text;
    assert(jsonBytes(wide)<=8192&&prefix.length>1024);
    assert(text.startsWith(prefix));
    assert((await office.raw('office_context',{...large,characters:8193})).isError);
    const snapshot=JSON.parse(text);
    const identity=toolJson(snapshot,'ok').identity;
    assert.equal(identity.introduction,introduction);
    const badge=JSON.parse(snapshot.content[1].text);
    assert(badge.profileChanged);
    assert.equal(badge.mindpondIdentity.profileRevision,identity.profileRevision);
    assert.equal(badge.mindpondIdentity.introduction,undefined);
  }
  console.log('PASS complete Office snapshots, tight UTF-8 budgets, escaped JSON, surrogate boundaries and chat isolation');
  const pending=await f.graph.officeCollaboration.requestControl({roleId:f.roleId,action:'pause',reason:'Hold for review'},f.admin);
  const paused=await office.raw('role_sync',{responseBudgetBytes:65536});
  verifySync(paused);
  assert.equal(toolJson(paused,'ok').controlRequests[0].id,pending.id);
  // A response can fit in one channel but not both. Rechecking the
  // same work must not consume an entire set of response slots.
  const medium=jsonBytes({content:paused.content})+1100;
  assert(medium<jsonBytes(paused));
  const repeat=()=>office.raw('role_sync',{responseBudgetBytes:medium});
  const mid=await repeat(),midInfo=structured(mid.structuredContent);
  assert(jsonBytes(mid)<=medium);
  assert.deepEqual(mid.content,paused.content);
  assert.equal(midInfo.paged,true);
  assert.deepEqual(midInfo.pendingControl,{id:pending.id,action:'pause'});
  const pageCount=async()=>(await f.db.get('SELECT COUNT(*) n FROM office_response_pages'))!.n;
  const beforeRepeat=await pageCount();
  for(let n=0;n<34;n++){
    const retry=await repeat();
    assert(!retry.isError&&jsonBytes(retry)<=medium);
    assert.deepEqual(structured(retry.structuredContent).nextCall,midInfo.nextCall);
  }
  assert.equal(await pageCount(),beforeRepeat);
  const limited=await office.raw('role_sync',{responseBudgetBytes:2048});
  const pausedPage=toolJson(limited,'ok');
  assert(jsonBytes(limited)<=2048);
  assert.deepEqual(pausedPage.pendingControl,{id:pending.id,action:'pause'});
  const structuredPage=structured(limited.structuredContent);
  assert.deepEqual(structuredPage.pendingControl,pausedPage.pendingControl);
  assert.deepEqual(structuredPage.nextCall,pausedPage.nextCall);
  assert.deepEqual(structuredPage.identity,memoryBadge);
  const continuationId=(info:Record<string,unknown>)=>{
    const id=structured(structured(info.nextCall).arguments).id;
    assert(typeof id==='string'&&id.length>0);
    return id;
  };
  const pageId=continuationId(midInfo);
  assert.equal(pageId,pausedPage.id);
  const shorterPage=toolJson(await office.raw('office_context',{...pausedPage.nextCall.arguments,characters:64}),'ok');
  assert.equal(shorterPage.text.length,64);
  assert.equal(shorterPage.nextPage.characters,64);
  // A nearly expired handle must not shorten a new recovery attempt, and
  // polling must not prolong the original handle's retention.
  const expires=Date.now()+30000;
  const expiry=async()=>(await f.db.get('SELECT expires_at FROM office_response_pages WHERE id=?',[pageId]))?.expires_at;
  await f.db.run('UPDATE office_response_pages SET expires_at=? WHERE id=?',[expires,pageId]);
  const fresh=structured((await repeat()).structuredContent);
  assert.notEqual(continuationId(fresh),pageId);
  assert.equal(await expiry(),expires);
  await f.db.run('UPDATE office_response_pages SET expires_at=0 WHERE id=?',[pageId]);
  assert((await office.raw('office_context',pausedPage.nextCall.arguments)).isError);
  await f.graph.officeCollaboration.host({action:'ack',requestId:pending.id,outcome:'acknowledged',evidence:'Stopped for review'},f.host);
  const after=await office.raw('role_sync',{responseBudgetBytes:2048});
  const live=toolJson(after,'ok');
  assert(live.paged&&live.id!==continuationId(fresh));
  assert.equal(live.pendingControl,undefined);
  assert.equal(structured(after.structuredContent).pendingControl,undefined);
  assert.deepEqual(toolJson(await office.raw('role_sync',{responseBudgetBytes:65536}),'ok').controlRequests,[]);
  const stop=await f.graph.officeCollaboration.requestControl({roleId:f.roleId,action:'stop',reason:'New request during high load'},f.admin);
  const expectedControl={id:stop.id,action:'stop'};
  const {actor}=(await f.db.get('SELECT actor FROM office_response_pages WHERE id=?',[live.id]))!;
  const used=async()=>(await f.db.get('SELECT COUNT(*) n FROM office_response_pages WHERE actor=?',[actor]))!.n;
  for(let n=await used();n<32;n++)
    await f.db.run('INSERT INTO office_response_pages VALUES(?,?,?,?)',['busy-'+n,actor,'{}',Date.now()+3600000]);
  const busy=await repeat(),busyInfo=structured(busy.structuredContent);
  assert(jsonBytes(busy)<=medium);
  assert.equal(toolJson(busy,'ok').controlRequests[0].id,stop.id);
  assert.equal(busyInfo.incomplete,true);
  assert.deepEqual(busyInfo.pendingControl,expectedControl);
  assert.equal(busyInfo.nextCall,undefined);
  const blocked=toolJson(await office.raw('role_sync',{responseBudgetBytes:2048}),'error').error;
  assert.equal(blocked.code,'temporarily_unavailable');
  assert.deepEqual(blocked.details.pendingControl,expectedControl);
  assert.match(blocked.nextAction,/Pause work/);
  assert.equal(toolJson(await office.raw('role_sync',{responseBudgetBytes:65536}),'ok').controlRequests[0].id,stop.id);
  assert.equal(await used(),32);
  console.log('PASS either result channel preserves controls, role profile, page continuation and binding receipt');
}finally{
  for(const end of close.reverse())await end();
  await f[Symbol.asyncDispose]();
}
