// Local shadow ranking is confined to the operator. Use disposable stores.
import {strict as assert} from 'node:assert';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import type {Database} from 'sqlite';
import {GraphMemory} from '../src/core/graph-memory.js';
import type {EpisodeCommand} from '../src/core/episodes/model.js';
import {replayChoices,type Encounter} from '../src/core/episodes/choice-model.js';
import {withRecallOrigin} from '../src/core/usage-context.js';
import type {MemoryUseReportInput} from '../src/core/graph-types.js';

const day=86400000;
function example(i:number,later=true,at=i*day+1,task=String(i)):Encounter{
  return {group:'one',task,opened:i*day,root:String(i),cue:'source',situation:[],
    first:{link:'a',cue:'first',prior:.54,strength:.27,receipt:String(i)},
    later:{link:'b',cue:'second',prior:.5,strength:.25,receipt:String(i)},
    decision:{selected:later?'b':'a',at}};
}
const scenarios=[example(1),example(2),example(3),example(4,false)];
const base=replayChoices(scenarios,0);
assert.equal(base.gains,1);
assert.equal(base.losses,1);
assert.equal(base.predicted,base.baseline);
assert.equal(base.samples.find(s=>s.root==='3')!.estimate,1.25/2.25);
assert.equal(replayChoices(scenarios,1).switched,0);
assert.equal(replayChoices([example(1,true,3*day),example(2),example(3)],0).switched,0);
assert.equal(replayChoices([example(1,true,4*day),example(2),example(3)],0).switched,0);
assert.equal(replayChoices([example(1),example(2,true,2*day+1,'1'),example(3)],0).switched,0);
assert.equal(replayChoices([example(1),example(2),{...example(3),group:'other'}],0).switched,0);
const futureOpposite=replayChoices([example(1),example(2),example(3),example(4,false,4*day+1,'1'),example(5)],0);
assert.equal(futureOpposite.conflicts,1);
assert(futureOpposite.samples.find(s=>s.root==='3')!.changed);
assert.equal(futureOpposite.samples.find(s=>s.root==='5')!.earlier,2);
const long=replayChoices(Array.from({length:30},(_,i)=>example(i)),0);
assert.equal(long.gains,28);
assert(long.samples.every(s=>s.earlier===8&&s.estimate<.6));
console.log('PASS choice replay — strict time, repeats, scope, reversal, decay and saturation');

process.env.MINDPOND_EMBEDDING_MODE='text';
process.env.MINDPOND_SEMANTIC_BUILD='off';
delete process.env.MINDPOND_USAGE_CONTEXT;
const admin={v:1 as const,principal:'reviewer',operator:true,issuedAt:0,expiresAt:Number.MAX_SAFE_INTEGER};
const dir=await mkdtemp(join(tmpdir(),'choice-replay-'));
const cue='门口的旧风铃';
const g=new GraphMemory(dir,{dbPath:join(dir,'sandbox.db')});
const manage=<T extends EpisodeCommand>(q:T)=>g.manageEpisodes(q,admin);
const replay=()=>manage({action:'choiceReplay'});
const scope=(value='北区')=>[{key:'purpose',value:'核对交接'},{key:'environment',value}];
const read=(runId?:string,area='北区',options={})=>g.recall({query:cue,situation:scope(area),hostId:'job',runId,...options});
try{
  await g.init();
  const db=(g as unknown as {db:Database}).db;
  const point=async(key:string,label:string,kind:'experience'|'rule'='experience')=>{
    const n=await g.saveMemory('Test material '+key+' only.',{memberships:[{spaceId:'memory',memoryType:'fact'}]});
    const node=await g.getNodeById(n.id,{trackAccess:false});assert(node);
    const members=[{nodeId:n.id,updatedAt:node.updatedAt,membershipId:n.memberships[0].id}];
    return {...await manage({action:'record',key,cues:[label],reason:'人已核实',members,kind,conditions:kind==='rule'?scope():undefined}),nodeId:n.id};
  };
  const a=await point('main',cue),b=await point('current','当日值班名单'),c=await point('note','夜间交接记录');
  const connect=(p:typeof b,prior:number)=>manage({action:'link',from:a.id,to:p.id,fromVersion:a.revision,
      toVersion:p.revision,prior,reason:'核对交接'});
  const edge=await connect(b,.54);
  await connect(c,.5);
  const report=(recallId:string,runId?:string,later=true,opts:Partial<MemoryUseReportInput>={})=>g.reportMemoryUse({
    reportId:'report-'+recallId,recallId,task:'Local test',hostId:'job',runId,outcome:'completed',
    observations:[{memoryId:c.nodeId,disposition:later?'used':'rejected',reason:'internal observation 1'},
      {memoryId:b.nodeId,disposition:later?'rejected':'used',reason:'internal observation 2'}],...opts});
  await assert.rejects(g.manageEpisodes({action:'choiceReplay'},{...admin,operator:false}),{code:'scope_denied'});
  await assert.rejects(manage({action:'choiceReplay',debug:true} as EpisodeCommand),{code:'invalid_input'});
  await report((await read()).recallId);
  assert.equal((await replay()).unidentified,1);
  const first=await read('first');
  assert.deepEqual(first.results.map(h=>h.node.id),[a.nodeId,b.nodeId,c.nodeId]);
  await report(first.recallId,'first');
  await report(first.recallId,'first');
  await report(first.recallId,'first',true,{reportId:'second-key'});
  await report((await read('first')).recallId,'first');
  await report((await read('partial')).recallId,'partial',true,{outcome:'partial'});
  await report((await read('only')).recallId,'only',true,{observations:[
    {memoryId:c.nodeId,disposition:'used',reason:'Read'}]});
  await report((await read('issue')).recallId,'issue',true,{observations:[
    {memoryId:c.nodeId,disposition:'used',reason:'Read',issue:'incomplete',context:'missing page'},
    {memoryId:b.nodeId,disposition:'rejected',reason:'Not needed'}]});
  const second=await read('second');
  await report(second.recallId,'second');
  const short=await replay();
  assert.equal(short.retries,1);
  assert.equal(short.switched,0);
  assert.equal(short.choices,2);
  await report((await read('south','南区')).recallId,'south');
  await report((await read('filtered','北区',{spaceId:'memory'})).recallId,'filtered');
  const third=await read('third');
  assert.deepEqual(third.results.map(h=>h.node.id),[a.nodeId,b.nodeId,c.nodeId]);
  const total=()=>db.get<{n:number}>('SELECT total_changes() n');
  const before=await total();
  const preview=await replay();
  assert.deepEqual(await total(),before);
  assert.equal(preview.switched,1);
  assert.equal(preview.gains+preview.losses,0);
  assert.equal(preview.samples[0].result,'unknown');
  assert.equal(preview.samples[0].root,third.recallId);
  assert.deepEqual(new Set(preview.samples[0].sources),new Set([first.recallId,second.recallId]));
  await report(third.recallId,'third');
  const trial=await replay();
  assert.equal(trial.gains,1);
  assert.equal(trial.losses,0);
  assert.equal(trial.choices,5);
  assert(!JSON.stringify(trial).includes('internal observation'));
  assert.equal((await manage({action:'status'})).counts.votes,0);
  const evidence=await manage({action:'receipt',recallId:third.recallId});
  assert.equal(evidence.paths.find(p=>p.nodeId===c.nodeId)?.weight,.5);
  console.log('PASS choice replay — private, read-only, opt-out, incomplete reports and independent tasks');

  await g.manageUsage({action:'rate',rootId:first.recallId,value:'incomplete',note:'The first batch missed a condition.'},admin);
  const unexpected=await manage({action:'rate',recallId:first.recallId,nodeId:b.nodeId,vote:'helped',confirmed:true});
  const vote=await manage({action:'rate',recallId:first.recallId,nodeId:c.nodeId,vote:'harmed',confirmed:true});
  const blocked=await replay();
  assert(blocked.manual>=3);
  assert.equal(blocked.check.problem,1);
  assert.equal(blocked.check.rejectedHelped,1);
  assert.equal(blocked.check.usedHarmed,1);
  assert.equal(blocked.check.examples.length,3);
  assert.equal(blocked.switched,0);
  await manage({action:'withdraw',voteId:vote.id});
  assert.equal((await replay()).check.usedHarmed,0);
  await manage({action:'withdraw',voteId:unexpected.id});
  assert.equal((await replay()).switched,1);
  assert.equal((await replay()).check.rejectedHelped,0);
  await report((await read('first')).recallId,'first',false);
  const uncertain=await replay();
  assert.equal(uncertain.conflicts,1);
  assert.equal(uncertain.gains,1);
  process.env.MINDPOND_USAGE_CONTEXT='off';
  const hidden=await replay();
  assert(!hidden.available&&!hidden.reads&&!hidden.samples.length&&!hidden.check.adopted);
  delete process.env.MINDPOND_USAGE_CONTEXT;
  for(let i=0;i<3;i++){
    await withRecallOrigin({chat:{source:'codex',id:'repeat'},subject:'other',fence:String(i)},async()=>{
      const run='reconnect-'+i;
      await report((await read(run)).recallId,run);
    });
  }
  const reconnected=await replay();
  assert.equal(reconnected.tasks,uncertain.tasks+1);
  assert.equal(reconnected.retries,uncertain.retries+2);
  await manage({action:'resetWeights',id:edge.id,expected:edge.revision,confirmed:true});
  assert.equal((await replay()).tasks,0);
  console.log('PASS choice replay — human priority, identity, late correction, revision reset');
  // The first ordinary page and a later supplement use distinct receipts.
  const split=await read('split','北区',{limit:2});
  assert.deepEqual(split.results.map(h=>h.node.id),[a.nodeId,b.nodeId]);
  const more=await g.expandRecall({recallId:split.recallId,supplement:'episode'});
  assert(more.recallId&&more.results[0]?.id===c.nodeId);
  await report(split.recallId,'split',true,{observations:[{memoryId:b.nodeId,disposition:'rejected',reason:'N/A'}]});
  await report(more.recallId,'split',true,{observations:[{memoryId:c.nodeId,disposition:'used',reason:'Used'}]});
  const joined=await replay();
  assert.equal(joined.choices,1);
  assert.equal(joined.samples[0].laterReceipt,more.recallId);
  await db.run('DELETE FROM memory_usage_context WHERE seq=(SELECT seq FROM memory_usage_items WHERE recall_id=?)',[split.recallId]);
  assert.equal((await replay()).choices,0);

  const sid='local-run';
  await g.setSessionState(sid,'active');
  const local=await read('scoped','北区',{sessionId:sid});
  await report(local.recallId,'scoped');
  assert.equal((await replay()).choices,1);
  await g.setSessionState(sid,'closed');
  const closed=await replay();
  assert.equal(closed.choices,0);
  assert(!JSON.stringify(closed).includes(local.recallId));
  await g.setSessionState(sid,'active');
  assert.equal((await replay()).choices,1);
  await db.run('DELETE FROM memory_recalls WHERE id=?',[local.recallId]);
  assert.equal((await replay()).choices,0);
  const safe=await point('safety','必须现场确认','rule');
  await connect(safe,.7);
  const protectedRead=await read('caution','北区',{limit:3});
  assert.equal(protectedRead.results[1].episodeUse,'check_conditions');
  assert.equal((await replay()).tasks,0);
  const priority=await read('sized');
  await report(priority.recallId,'sized');
  assert.equal((await replay()).choices,1);
  await manage({action:'review',id:c.id,expected:c.revision,decision:'retire'});
  assert.equal((await replay()).tasks,0);
  const {settings}=await manage({action:'status'});
  await manage({action:'configure',expected:settings.revision,enabled:false,capture:false,hops:1,halfLifeDays:0});
  assert.equal((await replay()).available,false);
  console.log('PASS choice replay — supplements, redaction, session closure, rule, retirement and disable');
  assert.deepEqual(await db.all('PRAGMA foreign_key_check'),[]);
}finally{await g.close();await rm(dir,{recursive:true,force:true});}
