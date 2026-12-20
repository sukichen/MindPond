/** D01–04. Run paid-free, directly against a transient in-memory SQLite database. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import sqlite3 from 'sqlite3';
import {open} from 'sqlite';
import {ExperimentInsights} from '../src/core/insights-experiments.js';
import {ConnectionCoordinator} from '../src/core/connection-coordinator.js';
import type {GraphMemory} from '../src/core/graph-memory.js';

const db=await open({filename:':memory:',driver:sqlite3.Database});
let now=10000;
const tx=new ConnectionCoordinator();
const experiments=new ExperimentInsights(db,{} as GraphMemory,fn=>tx.transaction(db,fn),()=>now);
const admin={v:1 as const,principal:'human',operator:true,issuedAt:0,expiresAt:Number.MAX_SAFE_INTEGER};
const call=(input:object):Promise<any>=>experiments.run(input,admin);
const plan={title:'Synthetic paired study',comparison:'B0/B3',
  env:{model:'fixture-v1',harness:'offline-v1',settings:'fixed',tools:'math',permissions:'offline-only'},
  limits:{tokens:100,costMicrousd:5,concurrency:1,minutes:15},
  safety:'No external actions',assets:{prompt:'p',memory:'m',skills:'s',space:'role',version:'v1'},
  cases:Array.from({length:20},(_,idx)=>({question:'task '+idx,type:idx<10?'alpha':'beta',expected:'sealed-value'}))};
const approve=({id,approval}:any)=>call({action:'approve',id,approval,synthetic:true,isolated:true});
async function launch(changes={}){
  const v=await call({action:'preview',plan:{...plan,...changes}});
  await approve(v);return v.id;
}
const report=(id:string)=>call({action:'report',id});
const claim=(id:string,key=randomUUID())=>call({action:'claim',id,key});
const receipt=(id:string,packet:any,changes={})=>({action:'submit',id,runId:packet.runId,
  observation:{env:packet.env,session:randomUUID(),workspace:randomUUID(),packetHash:packet.packetHash,
    totalTokens:10,costMicrousd:4,elapsedMs:100,includesOverhead:true,clean:true,
    answerLeak:false,productionRisk:false,outcome:'answer',answer:'sealed-value',...changes}});
try{
  await db.exec('CREATE TABLE task_recording_policy(id INTEGER,mode TEXT,revision INTEGER);INSERT INTO task_recording_policy VALUES(1,"basic",0)');
  await experiments.init();await experiments.init();
  await assert.rejects(experiments.run({action:'list'},{...admin,operator:false}),/scope_denied/);
  await assert.rejects(experiments.run({action:'list'},{...admin,expiresAt:now}),/scope_denied/);
  await assert.rejects(call({action:'preview',plan:{...plan,limits:{tokens:1}}}));
  const preview=await call({action:'preview',plan}),id=preview.id;
  assert.equal(preview.plan.maxTokens,4000);assert.equal(preview.plan.maxCostMicrousd,200);
  assert(!JSON.stringify(preview).includes('sealed-value'));
  assert(!(await db.get('SELECT spec FROM insight_experiments WHERE id=?',[id])).spec.includes('sealed-value'));
  await assert.rejects(claim(id),/scope_denied/);
  await assert.rejects(approve({id,approval:'0'.repeat(64)}),/scope_denied/);
  await assert.rejects(experiments.run({action:'report',id},{...admin,principal:'other'}),/not_found/);
  await approve(preview);assert((await approve(preview)).replayed);
  const responses=new Set<string>();
  for(let n=0;n<40;n++){
    const key=randomUUID(),{packet}=await claim(id,key);
    assert.deepEqual((await claim(id,key)).packet,packet);
    if(n===0)await assert.rejects(claim(id),/temporarily_unavailable/);
    assert(!JSON.stringify(packet).includes('sealed-value'));
    assert(!('arm' in packet));assert.equal(packet.safety,plan.safety);assert.deepEqual(packet.env,plan.env);
    const idx=Number(packet.question.slice(5));
    const full=!!packet.skills;
    if(!full)assert(!('prompt' in packet)&&!('memory'in packet));
    responses.add(idx+':'+full);
    const pass=idx<11||(!full?idx===11:idx>=12&&idx<16);
    const submission=receipt(id,packet,{answer:pass?'sealed-value':'wrong'});
    await call(submission);
    assert((await call(submission)).replayed);
    await assert.rejects(call(receipt(id,packet)),/idempotency_conflict/);
  }
  assert.equal(responses.size,40);
  const data=await report(id),s=data.summary;
  assert.deepEqual([s.leftPass,s.rightPass,s.wins,s.ties,s.losses,s.delta],[12,15,4,15,1,0.15]);
  assert(s.interval[0]<0&&s.interval[1]>0);
  assert.deepEqual(s.regressions,[12]);
  assert.equal(s.arms[1].totalTokens,200);assert.equal(s.arms[0].costMicrousd,80);
  assert.equal(data.byType.length,2);
  assert(!JSON.stringify(data).includes('sealed-value'));
  const changed=await call({action:'adjust',id,kind:'rewrite',target:'memory',value:'m2',reason:'retest'});
  assert.equal(changed.plan.assets.memory,'m2');assert.equal((await report(id)).plan.assets.memory,'m');
  await assert.rejects(claim(changed.id),/scope_denied/);
  const tiny=await launch({cases:plan.cases.slice(0,1)});
  for(let n=0;n<2;n++)await call(receipt(tiny,(await claim(tiny)).packet));
  const retest=await call({action:'adjust',id:tiny,kind:'rewrite',target:'memory',value:'m2',reason:'retest'});
  await approve(retest);
  for(let n=0;n<2;n++)await call(receipt(retest.id,(await claim(retest.id)).packet));
  const rollback=await call({action:'adjust',id:retest.id,kind:'rollback',reason:'rollback'});
  assert.equal(rollback.plan.assets.memory,'m');
  for(const [expected,changes] of [
    ['over_budget',{totalTokens:101}],['different_environment',{env:{...plan.env,model:'other'}}],
    ['wrong_packet',{packetHash:'f'.repeat(64)}],['unknown_usage',{costMicrousd:null}],
    ['production_risk',{productionRisk:true}],['answer_leak',{answerLeak:true}],['reused_context',{clean:false}]
  ] as const){
    const id=await launch(),packet=(await claim(id)).packet;
    await call(receipt(id,packet,changes));
    const r=await report(id);
    assert.equal(r.stopped,expected);assert.equal(r.summary.invalid,1);assert.equal(r.summary.pairs,0);
    await assert.rejects(claim(id),/stale_version/);
  }
  const test=await launch({comparison:'hint',assets:{...plan.assets,focus:'single'}});
  const reused=randomUUID();
  let seen=0;
  for(let n=0;n<2;n++){
    const {packet}=await claim(test);
    assert.equal(packet.searchable,'single');seen+=Number(!!packet.hint);
    await call(receipt(test,packet,{workspace:reused}));
  }
  assert.equal(seen,1);assert.equal((await report(test)).summary.invalid,1);
  const stop=await launch(),packet=(await claim(stop)).packet;
  await call({action:'stop',id:stop});
  await assert.rejects(claim(stop),/stale_version/);
  assert.equal((await call(receipt(stop,packet))).invalid,'user');
  const exp=await launch();
  now+=901000;
  await assert.rejects(claim(exp),/stale_version/);
  const revoke=await launch();
  await db.exec("UPDATE task_recording_policy SET mode='off',revision=1");
  await assert.rejects(report(revoke),/scope_denied/);
  await assert.rejects(claim(revoke),/stale_version/);
  assert.deepEqual((await call({action:'list'})).studies,[]);
  console.log('PASS D01–04 approvals, offline packets, 20 blind pairs (+15pp), contamination, spending, stop, isolated retest, rollback');
}finally{await db.close();}
