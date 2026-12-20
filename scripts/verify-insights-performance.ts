import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {GraphMemory} from '../src/core/graph-memory.js';
import {roleRuntimeId} from '../src/core/roles.js';

import {withRunEvidence} from '../src/core/run-environment.js';
process.env.MINDPOND_EMBEDDING_MODE='text';
const dir=await fs.mkdtemp(path.join(os.tmpdir(),'mp-performance-'));
const graph=new GraphMemory('.',{dbPath:path.join(dir,'test.db')});
const admin={v:1 as const,operator:true,principal:'human',issuedAt:0,expiresAt:Number.MAX_SAFE_INTEGER};
try{
  await graph.init();
  const db=(graph as any).db;
  const host={...admin,operator:false,agentId:'host',transport:'http-mcp' as const,
    runtimeId:roleRuntimeId('human','host','opencode','demo'),runtimeMode:'opencode_metadata' as const,nativeChatId:'demo'};
  await graph.offices.configureAgent({id:'host',principal:'human',name:'Test',host:'opencode',state:'active',expectedRevision:0},admin);
  const app=await graph.roles.application({action:'submit',name:'QA',introduction:'Meter',reason:'Test',key:'apply'},host);
  const {roleId}=await graph.roles.review({applicationId:app.applicationId,expectedRevision:1,action:'approve'},admin);
  const work=await graph.roleContinuity.assign({roleId},{goal:'验证并发提交',key:'start'});
  const service=graph.performanceInsights;
  const call=(body:object):Promise<any>=>service.run(body,admin);
  const report=(args:object={})=>call({action:'summary',...args});
  assert.equal((await report()).totals.tasks,0);
  await assert.rejects(service.run({action:'summary'},host),/scope_denied/);
  await assert.rejects(service.run({action:'summary'},{...admin,expiresAt:1}),/scope_denied/);
  let count=0;
  const create=async(model:string,opts:{self?:boolean;difficulty?:string;pending?:boolean;reject?:boolean;
    parent?:string;unknown?:boolean;failedGate?:boolean}={})=>{
    const key='case-'+(++count);
    const {uid,taskId}=await graph.roleContinuity.assign({roleId,human:!opts.self},{goal:'private input '+key,key});
    const source={kind:'role',roleId,taskId,officeId:null};
    await graph.taskRegistry.configure({source,uid,expectedRevision:0,expectedSourceRevision:1,parentUid:opts.parent??null,
      classification:{specialty:'QA',workType:'load',difficulty:opts.difficulty??'medium',risk:'normal'},
      acceptance:{mode:'human',template:'review',version:'1',gates:['restart']}},admin);
    await withRunEvidence({name:'opencode',version:'1'},{provider:'fixture',id:model},'signed_host',
      ()=>graph.roleContinuity.claim({roleId},{uid,expectedRevision:1}));
    await graph.roleContinuity.updateTask({roleId},{reason:'submit',key:'submit'+key,task:{id:taskId,expectedRevision:2,
      title:'private input',status:'done',progress:'private delivery'}});
    const assess=(expectedReviewRevision:number,verdict:string)=>graph.taskRegistry.assess({source,decision:{uid,version:1,
      expectedSourceRevision:3,expectedReviewRevision,verdict,key:key+'-'+expectedReviewRevision,note:'private review',
      details:{gates:[{name:'restart',result:opts.failedGate?'fail':'pass'}],evidence:'private external ref'}}},admin);
    if(!opts.pending)await assess(0,opts.reject?'reject':'accept');
    if(!opts.unknown)await graph.taskRecording.roleSummary({roleId,taskId,officeId:null,
      entry:{key,phase:'work',model,meter:'billable',attempt:1,totalTokens:100,costKind:'reported',costMicrousd:200}},admin);
    return {uid,assess,taskId};
  };
  const first=await create('a');
  await create('a',{parent:first.uid,self:true});
  await create('b');
  await create('b',{unknown:true});
  await create('a',{self:true});
  await create('a',{pending:true,difficulty:'easy'});
  await create('a',{failedGate:true,reject:true,difficulty:'hard'});
  const one=await report();
  assert.equal(one.totals.tasks,6);
  assert.equal(one.totals.eligible,5);
  assert.equal(one.totals.final.passed,3);
  assert.equal(one.totals.final.count,4);
  assert.equal(one.totals.unreviewed,1);
  assert.equal(one.totals.gateFailed,1);
  assert.equal(one.totals.knownTokens,600,'child counted exactly once');
  assert.equal(one.totals.reported,1200);
  assert(!JSON.stringify(one).includes('private'));
  assert(one.groups.every((g:any)=>g.score===null));
  assert.equal((await report({officeId:'other',onlyMembers:true})).totals.tasks,0);
  const configure={action:'configure',rules:{...one.policy,minSamples:2},expectedRevision:0,recordingRevision:0};
  await call(configure);
  await assert.rejects(call(configure),/stale_version/);
  await create('a');
  const two=await report();
  assert.equal(two.groups.filter((g:any)=>g.score!=null).length,2);
  assert(two.groups.filter((g:any)=>g.score!=null).every((g:any)=>g.metrics.final.interval[0]>.34&&g.metrics.final.interval[0]<.35));
  const pin=await call({action:'pin',policyRevision:1,hash:two.hash});
  await call({...configure,rules:{...configure.rules,strategy:'cost'},expectedRevision:1});
  assert((await report()).groups.every((g:any)=>g.score===null),'unknown costs cannot win');
  assert.equal((await report({policyRevision:1})).groups.filter((g:any)=>g.score!=null).length,2);
  const note={action:'annotate',uid:first.uid,version:1,expectedRevision:3,key:'note',recordingRevision:0,
    kind:'clarification',category:'restart',reference:'source'};
  await call(note);
  assert.equal((await call(note)).replayed,true);
  await assert.rejects(call({...note,kind:'error'}),/idempotency_conflict/);
  assert.equal((await report()).problems[0].occurrences,0);
  await call({...note,key:'issue',kind:'error'});
  await call({...note,key:'fix',kind:'corrected'});
  await first.assess(1,'reject');
  const three=await report();
  assert.equal(three.problems[0].occurrences,1);
  assert.equal(three.totals.lateReturns,1);
  assert.equal(three.totals.first.passed,4);
  assert.equal(three.totals.final.passed,3);
  assert.equal((await call({action:'history',id:pin.id})).totals.final.passed,4);
  await assert.rejects(call({action:'pin',policyRevision:1,hash:two.hash}),/stale_version/);
  await db.run('DELETE FROM role_continuity_tasks WHERE role_id=? AND id=?',[roleId,first.taskId]);
  await assert.rejects(call({action:'history',id:pin.id}),/not_found/);
  const officeId='review-room';
  await graph.roles.configureOffice({id:officeId,title:'Review',state:'active',expectedRevision:0,
    seats:[{id:'review-worker',roleId,label:'Worker',role:'member'}]},admin);
  const createWork=await graph.guidedTasks.run({action:'create',officeId,ownerId:roleId,title:'Inspect build',
    goal:'Reproduce the first failure',acceptance:'test log',instruction:'Use stage',key:'assign'},admin);
  const officeTask={officeId,taskId:createWork.task.id};
  const claimed=(await graph.guidedTasks.run({...officeTask,action:'claim',key:'claim',expectedRevision:createWork.task.revision},host)).task;
  const submitted=(await graph.guidedTasks.run({...officeTask,action:'submit',key:'send',expectedRevision:claimed.revision,note:'done'},host)).task;
  await graph.guidedTasks.run({...officeTask,action:'review',key:'accept',expectedRevision:submitted.revision,verdict:'accept',note:'OK'},admin);
  const candidate=await report({officeId,onlyMembers:true});
  assert.equal(candidate.totals.tasks,1);
  assert.equal(candidate.totals.final.passed,1);
  assert.equal(candidate.tasks.length,0,'assignment view does not request raw task links');
  assert.equal(candidate.annotations.length,0);
  assert.equal((await report({officeId})).tasks[0].uid,createWork.task.uid);
  assert.equal(candidate.history.length,0);
  await graph.taskRecording.configure({mode:'off',expectedRevision:0},admin);
  assert.deepEqual(Object.keys(await report()),['recording']);
  await assert.rejects(call(note),/scope_denied/);
  await graph.taskRecording.configure({mode:'basic',expectedRevision:1},admin);
  assert.equal((await report()).totals.tasks,0);
  assert.equal(await db.get('PRAGMA foreign_key_check'),undefined);
  console.log('PASS performance cohorts, manager scope, Wilson bounds, receipts, history invalidation, corrections and recording fences');
}finally{await graph.close();await fs.rm(dir,{recursive:true,force:true});}
