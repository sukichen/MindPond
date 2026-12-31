/** Disposable, real MCP deliveries. Only the local operator list and detail can receive a comparison. */
import assert from 'node:assert/strict';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {GraphMemory} from '../src/core/graph-memory.js';
import {createOwnerMemoryServer} from '../src/role-memory-service.js';
import {readUsageContext} from '../src/core/usage-evidence.js';
import {testRole} from './helpers/role-fixture.js';
import {toolJson} from './helpers/tool-json.js';

const configured=process.env.MINDPOND_USAGE_CONTEXT;
delete process.env.MINDPOND_USAGE_CONTEXT;
process.env.MINDPOND_SEMANTIC_BUILD='off';
await using fixture=await testRole();
const {db,graph,host,admin}=fixture;
const service=createOwnerMemoryServer(graph,{trusted:host});
const client=new Client({name:'usage-progress',version:'1'});
const call=async(name:string,args:Record<string,unknown>)=>{
  const response=toolJson(await client.callTool({name,arguments:args,_meta:{'ai.opencode/sessionID':host.nativeChatId}}),'ok');
  for(const label of ['progress','evidence_fields','sameFull'])assert(!JSON.stringify(response).includes(label));
  return response;
};
const detail=(itemId:string):Promise<any>=>graph.manageUsage({action:'detail',itemId},admin);
const compare=async(r:{recallId:string})=>(await detail(r.recallId)).progress;
const where=' WHERE seq=(SELECT seq FROM memory_usage_items WHERE recall_id=?)';
const fields=async(id:string)=>(await db.get('SELECT evidence_fields value FROM memory_usage_context'+where,[id]))?.value;
try{
  const [a,b]=InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(a),service.server.connect(b)]);
  const query='Heliotrope inspection';
  const memory=await call('memory_save',{content:query+'. '+('Inspect the fitting before opening the hatch. '.repeat(50)),
    idempotencyKey:'open',sourceRefs:[{uri:'doc:calibration/private-note',context:'bench memo',revision:'station-z'}]});
  const nodeId=memory.id;
  const brief=await call('memory_brief',{task:query,view:'full'});
  assert.equal(brief.results[0].id,nodeId);
  assert(!await compare(brief));
  const ref=await call('memory_get',{nodeId,reuseRecallId:brief.recallId});
  assert(!ref.recallId&&ref.contentRef,'a metadata reference creates no delivery');
  const original=await call('memory_get',{nodeId});
  assert.equal(original.sourceRefs[0].revision,'station-z');
  assert.deepEqual(await compare(original),{basis:'session',count:1,items:[{position:1,text:'sameFull',added:['sourceRefs']}]});
  assert.deepEqual(JSON.parse(await fields(original.recallId)),[['sourceRefs']]);
  assert(!JSON.stringify(await readUsageContext(db,original.recallId)).includes('sourceRefs'));
  assert(!JSON.stringify(await detail(original.recallId)).includes('station-z'));
  const again=await call('memory_get',{nodeId});
  assert.deepEqual((await compare(again)).items,[{position:1,text:'sameFull'}]);
  assert.equal((await compare(original)).count,1,'later reads cannot enter the earlier comparison');
  await assert.rejects(graph.manageUsage({action:'detail',itemId:again.recallId},{...admin,operator:false}),{code:'scope_denied'});

  const page=(options:Record<string,unknown>={}):Promise<any>=>graph.manageUsage({action:'list',limit:2,...options},admin);
  const plain=await page(),compared=await page({compareReads:true});
  assert(plain.before&&compared.before===plain.before);
  const strip=(row:any)=>{const {reread,...rest}=row;return rest};
  assert.deepEqual(compared.rows.map(strip),plain.rows,'list order and all visible fields are unchanged');
  assert.deepEqual(compared.rows[1].reread,{basis:'session',count:1,forms:{sameFull:1},withAdded:1});
  assert.deepEqual(compared.rows[0].reread,{basis:'session',count:2,forms:{sameFull:1},withAdded:0});
  assert(!JSON.stringify(compared).includes('station-z'));
  const older=await page({compareReads:true,before:compared.before});
  assert.equal(older.rows[0].recallId,brief.recallId);
  assert(!older.rows[0].reread,'a new result is not a reread');
  await assert.rejects(graph.manageUsage({action:'list',compareReads:true},{...admin,operator:false}),{code:'scope_denied'});

  // Never infer an absent field from incomplete, corrupt or unfamiliar metadata.
  for(const encoded of ['{','[[] ,[]]','[false]','[["future_field"]]']){
    await db.run('UPDATE memory_usage_context SET evidence_fields=?'+where,[encoded,brief.recallId]);
    assert.deepEqual((await compare(original)).items,[{position:1,text:'sameFull'}]);
  }
  const before=await db.get('SELECT result_ids ids FROM memory_recalls WHERE id=?',[brief.recallId]);
  for(const ids of ['[null]','[{}]','{"old":true}']){
    await db.run('UPDATE memory_recalls SET result_ids=? WHERE id=?',[ids,brief.recallId]);
    assert(!await compare(original),'cannot turn unknown older evidence into a first appearance');
  }
  await db.run('UPDATE memory_recalls SET result_ids=? WHERE id=?',[before!.ids,brief.recallId]);

  // Simulate archival material and independent executions in a single chat.
  await db.run('UPDATE memory_usage_context SET evidence_fields=NULL'+where,[brief.recallId]);
  assert.deepEqual((await compare(original)).items,[{position:1,text:'sameFull'}]);
  const focus=(r:{recallId:string},value:unknown)=>db.run('UPDATE memory_usage_context SET focus=?'+where,
    [value?JSON.stringify(value):null,r.recallId]);
  const task={uid:'registered',runId:'first'};
  await focus(original,task);
  assert(!await compare(original));
  for(const alt of [{...task,runId:'later'},{...task,uid:'other'},{ambiguous:true}]){
    await focus(brief,alt);
    assert(!await compare(original));
  }
  await focus(brief,{uid:task.uid});await focus(original,{uid:task.uid});
  assert.equal((await compare(original)).basis,'task');
  await focus(brief,task);await focus(original,task);await focus(again,task);
  assert.equal((await compare(original)).basis,'run');
  await focus(original,{ambiguous:true});
  assert(!await compare(again),'a boundary cannot be skipped to resurrect old matches');
  assert(!await compare(original));
  for(const r of [brief,original,again])await focus(r,null);
  const same=await call('memory_search',{query,view:'full'});
  await db.run("UPDATE memory_usage_items SET scope_hash='different' WHERE recall_id=?",[again.recallId]);
  assert(!await compare(same),'even in the same chat, grants and scopes must still match');
  for(let n=0;n<4;n++)await call('memory_search',{query,view:'full'});
  const open=await call('memory_expand',{nodeId});
  assert.deepEqual(await compare(open),{basis:'session',count:4,items:[{position:1,text:'sameFull',added:['sourceRefs']}]});
  const copy=await call('memory_expand',{items:[{id:nodeId,mode:'full'}],contextBudgetBytes:10000});
  assert.deepEqual(JSON.parse(await fields(copy.recallId)),[[]],'a body-only expansion must not imply sources');
  assert.equal((await compare(copy)).items[0].text,'sameFull');
  // A delivery receipt can still be useful for items. Only the independent
  // supplement branch needs the root search, never a direct-open receipt.
  const batch=await call('memory_expand',{items:[{id:nodeId,mode:'full'}],recallId:open.recallId,contextBudgetBytes:10000});
  assert.equal(batch.results[0].id,nodeId);
  assert((await client.callTool({name:'memory_expand',arguments:{supplement:'source',recallId:open.recallId},
    _meta:{'ai.opencode/sessionID':host.nativeChatId}})).isError);
  const another=await call('memory_save',{content:'Unrelated tyre repair notes.',idempotencyKey:'tyre'});
  const first=await call('memory_get',{nodeId:another.id});
  assert.deepEqual((await compare(first)).items,[{position:1,text:'first'}]);

  // An observation can be valid in this session but belong to another read.
  // Keep the whole invalid submission atomic and offer a repair on failure only.
  const conditions={task:'Select the service procedure',outcome:'completed'};
  const used={memoryId:nodeId,disposition:'used',reason:'Confirmed the protection step.'};
  const aside={memoryId:another.id,disposition:'rejected',reason:'A different operation.'};
  const report={...conditions,recallId:original.recallId,reportId:'service-note',observations:[used,aside]};
  const failed=toolJson(await client.callTool({name:'memory_use_report',arguments:report,
    _meta:{'ai.opencode/sessionID':host.nativeChatId}}),'error').error;
  assert.equal(failed.code,'invalid_input');
  assert.equal(failed.field,'observations');
  assert.match(failed.nextAction,/recallId.*memoryId.*separate reports.*reportIds.*coUses/);
  for(const privateValue of [nodeId,original.recallId,another.id,first.recallId,query])
    assert(!JSON.stringify(failed).includes(privateValue));
  for(const id of [original.recallId,first.recallId]){
    assert(!(await db.get('SELECT 1 FROM memory_use_reports WHERE recall_id=?',[id])));
    assert(!(await db.get('SELECT 1 FROM memory_recall_feedback WHERE recall_id=?',[id])));
  }
  const corrected={...report,observations:[used]};
  const accepted=await call('memory_use_report',corrected);
  assert.equal(accepted.feedback.recorded,1);
  assert.deepEqual(await call('memory_use_report',corrected),accepted);
  const separate=await call('memory_use_report',{...conditions,reportId:'other-work',recallId:first.recallId,observations:[aside]});
  assert.equal(separate.feedback.recorded,1);

  // Compare the *delivered* form. No raw text or old versions in progress.
  const id='local-session',placement={spaceId:'memory',memoryType:'fact'};
  const term='piston guide',content=term+' '+('Long instructions. '.repeat(85));
  const record=await graph.saveMemory(content,{dimensions:['fact'],memberships:[placement],
    anchors:[{...placement,text:term,basis:term,summary:'Read the guide.'}]});
  const q={query:term,sessionId:id,hostId:'host',...placement};
  const partial=await graph.taskBrief(term,q);
  assert.equal(partial.results[0].representation,'summary');
  const full=await graph.taskBrief(term,{...q,view:'full'});
  assert.equal((await compare(full)).items[0].text,'toFull');
  const recap=await graph.taskBrief(term,q);
  assert.equal((await compare(recap)).items[0].text,'afterFull');
  const saved=await db.get('SELECT result_ids ids FROM memory_recalls WHERE id=?',[full.recallId]);
  const stamps=JSON.parse(saved!.ids);
  assert.equal(stamps[0].id,record.id);
  await db.run('UPDATE memory_recalls SET result_ids=? WHERE id=?',[
    JSON.stringify([{...stamps[0],updatedAt:stamps[0].updatedAt-1}]),full.recallId]);
  assert.equal((await compare(recap)).items[0].text,'version');
  assert(!await compare(full),'an obsolete delivery cannot expose its previous contents');
  await db.run('UPDATE memory_recalls SET result_ids=? WHERE id=?',[JSON.stringify([record.id]),full.recallId]);
  assert(!await compare(recap),'a naked ID proves no prior text');
  await db.run('UPDATE memory_recalls SET result_ids=? WHERE id=?',[saved!.ids,full.recallId]);
  await graph.saveMessage(id,'A local test message.','user','message');
  await graph.setSessionState(id,'closed');
  assert(!await compare(recap),'closed session');
  process.env.MINDPOND_USAGE_CONTEXT='off';
  assert(!await compare(open));
  assert((await page({compareReads:true,limit:50})).rows.every((v:any)=>!v.reread));
  const off=await call('memory_search',{query});
  assert.equal(await fields(off.recallId),undefined);
  delete process.env.MINDPOND_USAGE_CONTEXT;
  // Old SQLite installations upgrade without manufacturing historic proof.
  const path=(await db.get('PRAGMA database_list'))!.file;
  await db.exec('ALTER TABLE memory_usage_context DROP COLUMN evidence_fields');
  const upgrade=new GraphMemory('.',{dbPath:path});
  try{await upgrade.init();}finally{await upgrade.close();}
  assert.equal(await fields(original.recallId),null);
  assert.deepEqual((await compare(original)).items,[{position:1,text:'sameFull'}]);
  console.log('PASS bounded visible read comparisons, opening sources, partial/full, tasks, policy and legacy migration');
}finally{
  await client.close();await service.close();
  if(configured===undefined)delete process.env.MINDPOND_USAGE_CONTEXT;
  else process.env.MINDPOND_USAGE_CONTEXT=configured;
}
