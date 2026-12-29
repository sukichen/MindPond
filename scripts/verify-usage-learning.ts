/** Temporal accounting uses a disposable database and public operations.
 * Only timestamps and inventory migration setup use an artificial history. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {Database} from 'sqlite';
import {GraphMemory} from '../src/core/graph-memory.js';
import {usageReportSchema} from '../src/core/usage-report.js';
import type {usageLearning} from '../src/core/usage-learning.js';

process.env.MINDPOND_EMBEDDING_MODE='text';
process.env.MINDPOND_SEMANTIC_BUILD='off';
const root=await mkdtemp(path.join(os.tmpdir(),'mp-learning-'));
const dbPath=path.join(root,'test.db');
const create=()=>new GraphMemory('.',{dbPath});
let g=create();
const actor={v:1 as const,operator:true,principal:'human',issuedAt:0,expiresAt:Number.MAX_SAFE_INTEGER};
const manage=(input:unknown):Promise<any>=>g.manageUsage(input,actor);
const learning=(days=7):ReturnType<typeof usageLearning>=>manage({action:'learning',days});
const current=async()=> (await learning()).periods[3];
const stock=async(bodies:number,assets=0)=>assert.deepEqual((await current()).stock,{bodies,assets});
const secret='sensitive-'+randomUUID();
const scope={spaceId:'memory',memoryType:'fact'};
const save=(text:string)=>g.saveMemory('Warehouse '+text,{memberships:[scope]});
const recall=(opts={})=>g.recall({query:'Warehouse',...opts});
try{
  await g.init();
  await assert.rejects(g.manageUsage({action:'learning'},{...actor,operator:false}),{code:'scope_denied'});
  await assert.rejects(manage({action:'learning',days:1}),{code:'invalid_input'});
  await assert.rejects(manage({action:'learning',build:'all'}),{code:'invalid_input'});
  const empty=await learning();
  assert.equal(empty.periods.length,4);
  assert(empty.periods.slice(0,3).every(p=>p.stock===null));
  await stock(0);
  await g.saveMessage('isolated',secret,'user','one');
  await g.saveMemory(secret,{sessionId:'isolated'});
  const one=await save('inventory scan '+secret);
  const two=await save('maintenance scheduling');
  await g.addMembership(one.id,'second','fact');
  await stock(2);
  const obsolete=await save('obsolete version');
  await stock(3);
  assert(await g.supersedeNode(obsolete.id,one.id));
  await stock(2);
  const tmp=await save('temporary');
  await g.deleteNode(tmp.id);
  await stock(2);
  let db=(g as any).db as Database;
  await db.run('UPDATE memory_memberships SET active=0 WHERE memory_id=?',one.id);
  await stock(1);
  await db.run('UPDATE memory_memberships SET active=1 WHERE memory_id=?',one.id);
  await stock(2);
  await db.run("INSERT INTO knowledge_assets VALUES('article','project:example','skill','admin',1,1)");
  await db.run("UPDATE knowledge_assets SET revision=2 WHERE id='article'");
  await stock(2,1);
  await db.run("UPDATE knowledge_assets SET active=0 WHERE id='article'");
  await stock(2);
  await db.run("UPDATE knowledge_assets SET active=1 WHERE id='article'");
  await stock(2,1);
  await db.run("DELETE FROM knowledge_assets WHERE id='article'");
  await stock(2);
  await db.run('DELETE FROM memory_inventory_daily');
  await g.close();g=create();await g.init();db=(g as any).db;
  await stock(2);
  // The first day contains the initial stock. A day without writes carries
  // that number forward, never backwards before the first observed stock.
  await db.run('UPDATE memory_inventory_daily SET day=day-15');
  const three=await save('operator handbook');
  const timeline=(await learning()).periods;
  assert.deepEqual(timeline.map(p=>p.stock?.bodies),[undefined,2,2,3]);
  for(let i=1;i<4;i++)assert.equal(timeline[i-1].until,timeline[i].from);
  const past=async(recallId:string,at:number)=>db.run('UPDATE memory_recalls SET created_at=? WHERE id=?',[at,recallId]);
  const adopt=async(recallId:string,memoryId:string)=>g.reportRecallFeedback({
    recallId,decisions:[{memoryId,disposition:'used',reason:secret}]});
  const first=await recall();
  await past(first.recallId,timeline[3].from-1);
  await adopt(first.recallId,one.id);
  await manage({action:'rate',rootId:first.recallId,value:'helpful'});
  const a=await recall();
  await past(a.recallId,timeline[3].from);
  await adopt(a.recallId,one.id);
  const retry=await recall();
  await adopt(retry.recallId,one.id);
  const tag=async(recallId:string,purpose:string,value:string,expected=0)=>{
    const item=(await manage({action:'detail',itemId:recallId})).impacts.find((i:{id:string})=>i.id===one.id);
    await manage({action:'impact',recallId,memoryId:one.id,version:item.version,purpose,value,expected});
  };
  await tag(first.recallId,'knowledge','problem');
  await tag(a.recallId,'knowledge','helped');
  await tag(retry.recallId,'knowledge','helped');
  await tag(retry.recallId,'history','problem',1);
  const filter={action:'list',filter:'annotated',purpose:'history'};
  assert.deepEqual((await manage(filter)).rows.map((r:{recallId:string})=>r.recallId),[retry.recallId]);
  assert.equal((await manage({...filter,search:'Warehouse'})).rows.length,1);
  await assert.rejects(manage({...filter,filter:'recent'}),/invalid_input/);
  await manage({action:'rate',rootId:a.recallId,value:'neutral'});
  const page=await recall({limit:1});
  assert(page.nextCursor);
  const more=await recall({limit:1,cursor:page.nextCursor});
  const later=more.results[0].node.id;
  if(later!==one.id)await adopt(more.recallId,later);
  // Choose the final page when the first continuation is the repeated ID.
  if(later===one.id){
    assert(more.nextCursor);
    const last=await recall({limit:1,cursor:more.nextCursor});
    await adopt(last.recallId,last.results[0].node.id);
  }
  const session=await g.recallPresented({query:'Warehouse'},async h=>({id:h.node.id}),undefined,undefined,'workbench');
  await adopt(session.recallId,two.id);
  await adopt(session.recallId,three.id);
  const rootId=(await recall()).recallId;
  let expected=(await manage({action:'rate',rootId,value:'incomplete',note:secret})).eventId;
  const change=async()=>{expected=(await manage({action:'change',rootId,expected,value:'curation',applied:true})).eventId;};
  const check=async(value:'helped'|'recurred')=>{
    const recallId=(await recall()).recallId;
    expected=(await manage({action:'verify',value,rootId,expected,recallId,sameTask:true})).eventId;
    return recallId;
  };
  await change();
  const initial=await check('helped');
  await past(initial,timeline[3].from-2);
  await check('recurred');
  const problems=()=>manage({action:'list',filter:'recurred'});
  assert.equal((await problems()).rows[0].rootId,rootId);
  assert.equal((await current()).recurred,1);
  await change();await check('helped');await check('helped');
  const org=(await g.claimOrganizationJob({reviewMode:'incremental'}))!;
  await g.commitOrganizationPlan(org.id,{operations:[]});
  const report=await learning(),[,,previous,c]=report.periods;
  assert.equal((await problems()).rows.length,0);
  assert.deepEqual([previous.rated,previous.helpful,previous.adopted,previous.helped],[1,1,1,1]);
  assert.deepEqual([c.assessedReads,c.adopted,c.alsoPrevious,c.onlyLater],[3,2,1,1]);
  assert.deepEqual([c.rated,c.helpful,c.batches,c.feedbackBatches],[1,0,1,0]);
  assert.deepEqual([c.checked,c.helped,c.recurred,c.relapsed,c.recovered],[1,1,0,1,1]);
  assert.deepEqual(report.impacts.map((p:{purpose:string;counts:unknown})=>[p.purpose,p.counts]),[
    ['knowledge',[null,null,{helped:0,problem:1},{helped:1,problem:0}]],
    ['history',[null,null,null,{helped:0,problem:1}]]
  ],'deduplicate repeated receipts by original and purpose in each period');
  for(const needle of [secret,rootId,one.id,actor.principal,'Warehouse'])assert(!JSON.stringify(report).includes(needle));
  assert(usageReportSchema.safeParse((await manage({action:'overview'})).report).success);
  await manage({action:'forget',rootId,expected,confirmed:true});
  assert.equal((await current()).checked,0);
  assert.equal((await current()).rated,0);
  assert.equal((await learning(90)).periods[3].adopted,2);
  console.log('PASS learning history: inventory, migration, first-use dates, pages, retries, relapse/recovery, deletion, isolation');
}finally{await g.close();await rm(root,{recursive:true,force:true});}
