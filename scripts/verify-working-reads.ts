/** Read-time cues, preview, save and late association via the actual layered MCP. */
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {GraphMemory} from '../src/core/graph-memory.js';
import {ChatReads} from '../src/core/working-reads.js';
import {createOwnerMemoryServer} from '../src/role-memory-service.js';
import {toolJson} from './helpers/tool-json.js';

process.env.MINDPOND_EMBEDDING_MODE='text';
process.env.MINDPOND_SEMANTIC_BUILD='off';
const dir=await mkdtemp(join(tmpdir(),'pond-working-'));
const db=new GraphMemory('.',{dbPath:join(dir,'test.db')});
const client=new Client({name:'read-receipts',version:'1'});
const service=createOwnerMemoryServer(db);
try{
  await db.init();
  const [a,b]=InMemoryTransport.createLinkedPair();
  await Promise.all([service.server.connect(a),client.connect(b)]);
  const raw=(name:string,args:Record<string,unknown>,chat='A')=>client.callTool({name,arguments:args,_meta:{threadId:chat}});
  const call=async(name:string,args:Record<string,unknown>,chat?:string)=>toolJson(await raw(name,args,chat),'ok');
  const save=(content:string,key:string,extra={},chat?:string)=>call('memory_save',{content,idempotencyKey:key,...extra},chat);
  const preview=(content:string,extra={},chat?:string)=>call('memory_action',{tool:'memory_save_validate',arguments:{content,...extra}},chat);
  const get=(nodeId:string,chat?:string)=>call('memory_get',{nodeId},chat);
  const deny=async(name:string,args:Record<string,unknown>)=>{
    const r=await raw(name,args);
    assert(r.isError);
    assert.equal(toolJson(r).error.code,'stale_version');
  };
  const old=await save('Swifts gather above the abandoned chimney.','old');
  const other=await save('Rain at dawn.','other');
  const content='黄昏再去，避开正午的高温。';
  const actual=await get(old.id);
  assert.deepEqual(actual.linkHint.target,{memoryId:old.id,expectedUpdatedAt:actual.updatedAt});
  assert.equal((await preview(content,{},'B')).linkReview,undefined,'another human chat must not inherit a read');
  assert.equal((await save('第三方没有参加。','another',{},'B')).linkReview,undefined);
  const pre=await preview(content);
  assert.equal(pre.linkReview.candidates.length,1);
  assert.equal(pre.linkReview.candidates[0].preview,actual.content);
  const [{target,signal}]=pre.linkReview.candidates;
  assert.equal(signal,'opened');
  assert.deepEqual(target,{...actual.linkHint.target,membershipId:old.memberships[0].id});
  assert.equal((await db.listAssociations()).length,0);
  const basis={reason:'The location and visit time are needed to plan the outing.',context:'Bird walk by the chimney, hot days only.'};
  const explicit={related:[{...target,score:.8,...basis}]};
  const saved=await save(content,'evening',explicit);
  assert.equal(saved.edgesCreated,1);
  assert.deepEqual(saved,await save(content,'evening',explicit));
  const edge=(await db.listAssociations())[0];
  assert.equal(edge.evidence?.[0].context,basis.context);
  const forgotten=await save('Pack a thermos.','thermos');
  const [lead]=forgotten.linkReview.candidates;
  assert.equal(lead.memoryBId,old.id);
  assert.equal(lead.preview,actual.content);
  assert.equal(lead.signal,'opened');
  assert.deepEqual(lead.shared,[]);
  assert.equal((await db.listAssociations()).length,1);
  assert(!(await save('Friday at noon.','noon')).linkReview,'an ignored reminder is not repeated on every unrelated save');
  assert((await preview(content)).linkReview.candidates.some((c:any)=>c.target.memoryId===old.id));
  await get(old.id);
  assert.equal((await save('关闭公园入口。','gate')).linkReview.candidates[0].memoryBId,old.id);
  const apply={memberAId:lead.memberAId,memberBId:lead.memberBId,weight:.72,
    expectedAUpdatedAt:lead.expectedAUpdatedAt,expectedBUpdatedAt:lead.expectedBUpdatedAt,...basis};
  await call('memory_association_upsert',apply);
  assert.equal((await save('Pack a thermos.','thermos')).linkReview,undefined,'replay must check live topology');
  console.log('PASS recent opened originals surface across languages, explicit in-save and later links, no auto link or cross-chat carry');

  for(const tool of ['memory_brief','memory_search']){
    const query='swifts above chimney';
    const request={...(tool==='memory_brief'?{task:query}:{query}),view:'full',limit:8};
    const compact=await call(tool,request,'measure');
    const full=await call(tool,{...request,diagnostics:true},'measure');
    const project=({id,updatedAt,content}:any)=>({id,updatedAt,content});
    assert(full.results.some((r:any)=>r.depth>0&&r.path.length>1));
    assert.deepEqual(compact.results.map(project),full.results.map(project));
    for(const key of ['retrieval','contextBudget','owner'])assert(!(key in compact));
    for(const row of compact.results)for(const key of ['depth','path','score','membershipPath','associationPath','accessCount','routes','read'])assert(!(key in row));
    const bytes=(value:unknown)=>Buffer.byteLength(JSON.stringify(value));
    assert(bytes(compact)<bytes(full)/2);
    const pageArgs={...request,limit:1};
    const firstPage=await call(tool,pageArgs,'measure');
    assert(firstPage.nextCursor);
    const rest={...pageArgs,cursor:firstPage.nextCursor};
    const next=await call(tool,rest,'measure');
    assert.equal(next.results[0].id,compact.results[1].id);
    const switched=await raw(tool,{...rest,diagnostics:true},'measure');
    assert(switched.isError);assert.equal(toolJson(switched).error.code,'stale_version');
    console.log('PASS '+tool+': '+bytes(full)+' → '+bytes(compact)+' UTF-8 bytes for the same '+compact.results.length+' linked originals');
  }
  const brief=await call('memory_brief',{task:'swifts above chimney',view:'full',limit:1});
  assert.equal(brief.results[0].id,old.id);
  assert(brief.linkHint.includes('related[]'));
  assert.equal((await preview(content)).linkReview.candidates[0].signal,'presented');
  await call('memory_use_report',{reportId:'used',recallId:brief.recallId,task:'plan an outing',outcome:'partial',
    observations:[{memoryId:old.id,disposition:'used',reason:'Found the location.'}]});
  await call('memory_expand',{items:[{id:other.id,mode:'full'}]});
  const recent=(await preview(content)).linkReview.candidates;
  assert.deepEqual(recent.map((x:any)=>x.signal),['reported_used','opened']);
  const stage=await call('memory_action',{tool:'memory_finish',arguments:{stageId:'walk',operations:[
    {id:'one',kind:'save',input:{content:'Carry binoculars.'}}
  ]}});
  assert.equal(stage.receipts[0].receipt.linkReview.candidates[0].memoryBId,old.id);
  const before=await save('Bring sunscreen.','sun');
  const candidate=before.linkReview.candidates[0];
  await call('memory_update',{nodeId:old.id,expectedUpdatedAt:actual.updatedAt,content:'The flock has left.',reason:'Season changed.'});
  assert(!(await preview(content)).linkReview.candidates.some((c:any)=>c.target.memoryId===old.id));
  const failedPreview=await preview('Wrong season.',explicit);
  assert.equal(failedPreview.valid,false);
  assert.match(failedPreview.related.issues[0].fix,/memory_get/);
  assert.equal(failedPreview.related.issues[0].code,'stale_version');
  assert.equal(failedPreview.related.issues[0].field,'related[0].expectedUpdatedAt');
  const n=(await db.listNodes({operatorAll:true})).total;
  await deny('memory_save',{content:'Wrong season.',idempotencyKey:'wrong',...explicit});
  assert.equal((await db.listNodes({operatorAll:true})).total,n);
  await deny('memory_association_upsert',{...apply,memberAId:candidate.memberAId,memberBId:candidate.memberBId,
    expectedAUpdatedAt:candidate.expectedAUpdatedAt,expectedBUpdatedAt:candidate.expectedBUpdatedAt});
  assert.deepEqual(saved,await save(content,'evening',explicit),'an existing receipt stays valid');
  const reject=await call('memory_brief',{task:'rain dawn',view:'full',limit:1});
  assert.equal(reject.results[0].id,other.id);
  await call('memory_use_report',{reportId:'rejected',recallId:reject.recallId,task:'another trip',outcome:'unknown',
    observations:[{memoryId:other.id,disposition:'rejected',reason:'The day is different.'}]});
  assert.equal((await preview(content)).linkReview,undefined);
  console.log('PASS reported use, rejection, milestone, new brief reset, stale target rollback and idempotent retries');

  const type=old.memberships[0].memoryType;
  const source='East and west have different rules. '+'Longer observation. '.repeat(100);
  const scoped=await save(source,'long',{anchors:[{text:'Hydropower',basis:'different rules',summary:'Different rules.',spaceId:'memory',memoryType:type}]});
  const summary=await call('memory_brief',{task:'Hydropower',limit:1});
  assert.equal(summary.results[0].id,scoped.id);
  assert.equal(summary.results[0].representation,'summary');
  assert.equal((await preview(content)).linkReview,undefined);
  await call('memory_use_report',{reportId:'summary-use',recallId:summary.recallId,task:'plan a visit',outcome:'partial',
    observations:[{memoryId:scoped.id,disposition:'used',reason:'The summary helped decide what to read.'}]});
  assert.equal((await preview(content)).linkReview,undefined,'using only a summary cannot establish an original read');
  await call('memory_expand',{items:[{id:scoped.id,query:'rules'}]});
  assert.equal((await preview(content)).linkReview,undefined,'an excerpt is not a full original');
  await call('memory_expand',{nodeId:scoped.id});
  assert.equal((await preview(content)).linkReview.candidates[0].target.memoryId,scoped.id);
  const different=(await db.getDimensionConfiguration()).definitions.find(d=>d.enabled&&d.id!==type)!;
  assert.equal((await preview(content,{dimensions:[different.id]})).linkReview,undefined);
  // Execute the packaged skill examples against the advertised tool surface.
  const folder=new URL('../docs/skills/mindpond-memory/',import.meta.url);
  const skill=await readFile(new URL('SKILL.md',folder),'utf8');
  const published=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8')).files;
  const sections=['save','feedback','knowledge','feedback-review','field-review','organization'];
  const refs=new Map<string,string>();
  for(const name of sections){
    const path='references/'+name+'.md';
    assert(skill.includes(']('+path+')')&&published.includes('docs/skills/mindpond-memory/'+path),path);
    const text=await readFile(new URL(path,folder),'utf8');
    assert(text.trim()&&text.startsWith('## '));
    refs.set(name,text);
  }
  assert(skill.includes('不评价')&&skill.includes('不能自批')&&skill.includes('reuseRecallId'));
  assert(!skill.includes('"action":"next"')&&!skill.includes('"action":"field_next"'));
  assert(Buffer.byteLength(skill)<Buffer.byteLength([...refs.values()].join('')));
  const examples=[...(skill+'\n'+refs.get('save')).matchAll(/```json\n([\s\S]*?)\n```/gu)].map(m=>JSON.parse(m[1]));
  const briefExample=examples.find(a=>typeof a.task==='string'&&Array.isArray(a.situation));
  const check=examples.find(a=>a.tool==='memory_save_validate');
  const example=examples.find(a=>typeof a.content==='string'&&Array.isArray(a.related));
  assert(briefExample&&check&&example,'publish a contextual lookup, a save preview and a linked save');
  const original=await save('西库的手持机只显示本地批次表。','warehouse',{},'skill');
  const lookedUp=await call('memory_brief',briefExample,'skill');
  const searched=await call('memory_search',{query:briefExample.task,situation:briefExample.situation},'skill');
  for(const reply of [lookedUp,searched]){
    assert(reply.recallId&&Array.isArray(reply.results));
    assert(!('situation' in reply),'keep input context out of a compact response');
  }
  const opened=await get(original.id,'skill');
  const offered=await call('memory_action',check,'skill');
  assert(offered.valid);
  assert.equal(offered.linkReview.candidates[0].target.memoryId,original.id);
  Object.assign(example.related[0],opened.linkHint.target);
  const applied=await call('memory_save',example,'skill');
  assert.equal(applied.edgesCreated,1);
  assert.equal((await call('memory_connections',{nodeId:original.id},'skill')).total,1);
  console.log('PASS published contextual lookup, working memory preview and in-save link examples');

  let now=0;
  const tracker=new ChatReads(()=>now);
  assert.equal(tracker.window(undefined),undefined);
  const w=tracker.window('binding:3')!;
  w.opened(actual);
  assert.equal(tracker.window('binding:4')?.snapshot().reads.length,0);
  assert.equal(tracker.window('binding:3',true)?.snapshot().reads.length,0);
  w.opened(actual);
  assert.equal(tracker.window('binding:3')?.snapshot().reads.length,0,'discard late results from a previous task');
  tracker.window('binding:3')!.opened(actual);
  now+=31*60000;
  assert.equal(tracker.window('binding:3')?.snapshot().reads.length,0);
  const firstRun=tracker.window('binding:3',false,'run:1')!;
  firstRun.opened(actual);
  assert.equal(tracker.window('binding:3',false,'run:1'),firstRun);
  assert.equal(tracker.window('binding:3',false,null),undefined,'parallel work has no unique target');
  assert.notEqual(tracker.window('binding:3',false,'run:1'),firstRun);
  firstRun.opened(actual);
  assert.equal(tracker.window('binding:3',false,'run:1')!.snapshot().reads.length,0);
  console.log('PASS partial originals, exact placement, lease-free chat isolation, task replacement and expiry');
}finally{
  await client.close();await service.close();await db.close();
  await rm(dir,{force:true,recursive:true});
}
