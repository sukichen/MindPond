import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {GraphMemory} from '../src/core/graph-memory.js';
import {roleRuntimeId} from '../src/core/roles.js';

process.env.MINDPOND_EMBEDDING_MODE='text';
const dir=await fs.mkdtemp(path.join(os.tmpdir(),'mp-acceptance-'));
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
  const source={kind:'role',roleId,taskId:work.taskId,officeId:null};
  const {uid}=work;
  const define=(expectedRevision:number,expectedSourceRevision:number,mode:string)=>
    graph.taskRegistry.configure({source,uid,expectedRevision,expectedSourceRevision,parentUid:null,classification:{},
      acceptance:{mode,template:'专业修复',version:'1',gates:['不重复'],dimensions:['robustness']}},admin);
  const submit=(expectedRevision:number)=>graph.roleContinuity.updateTask({roleId},{
    reason:'交付',key:'submit-'+expectedRevision,task:{id:work.taskId,expectedRevision,status:'done',title:'并发提交',progress:'测试成功'}});
  const read=()=>graph.taskRegistry.assess({source},admin);
  const assess=(decision:object)=>graph.taskRegistry.assess({source,decision},admin);
  await define(0,1,'combined');
  await submit(1);
  await submit(1);
  await define(1,2,'automatic');
  const pending=await read();
  assert.equal(pending.firstPassed,null);
  assert.equal(pending.finalPassed,null);
  assert.equal(pending.current?.plan?.mode,'combined');
  await assert.rejects(graph.taskRegistry.assess({source},host),/scope_denied/);
  await assert.rejects(graph.taskRegistry.assess({source:{...source,officeId:'other'}},admin),/not_found/);
  const initial={uid,version:1,expectedSourceRevision:2,expectedReviewRevision:0,key:'r1',verdict:'accept'};
  const details={gates:[{name:'不重复',result:'pass'}],ratings:[{name:'robustness',score:null}]};
  await assert.rejects(assess({...initial,actor:'human'}));
  await assert.rejects(assess(initial),/required gate/);
  await assert.rejects(assess({...initial,details}),/independent/);
  await assert.rejects(assess({...initial,details:{...details,ratings:[{name:'quality',score:4}]}}),/dimensions/);
  const revise={...initial,verdict:'revise',note:'补齐多实例重试'};
  const revised=await assess(revise);
  assert.equal(revised.firstPassed,false);
  assert.equal(revised.finalPassed,null);
  assert.equal(revised.status,'todo');
  assert.ok('replayed' in await assess(revise));
  await assert.rejects(assess(initial),/idempotency_conflict/);
  const [active]=(await graph.roleContinuity.resume({roleId})).tasks;
  assert.equal(active.intake?.claimedAt,null);
  assert.match(active.progress,/多实例/);
  await graph.roleContinuity.claim({roleId},{uid,expectedRevision:3});
  await submit(4);
  assert.equal((await read()).current?.version,2);
  await assert.rejects(assess({...initial,key:'old'}),/stale_version/);
  await assert.rejects(assess({...initial,key:'old',expectedSourceRevision:5}),/stale_version/);
  const pass={...initial,version:2,expectedSourceRevision:5,key:'r2',details:{...details,evidence:'suite/2',checks:{passed:5,total:5}}};
  await assert.rejects(assess({...pass,details}),/test result/);
  await assert.rejects(assess({...pass,details:{...pass.details,checks:{passed:4,total:5}}}),/Not all/);
  const accepted=await assess(pass);
  assert.equal(accepted.firstPassed,false);
  assert.equal(accepted.finalPassed,true);
  assert.equal(accepted.history[0].details.externalReference,'reported');
  await assert.rejects(assess({...pass,key:'race'}),/stale_version/);
  const correct={...pass,expectedReviewRevision:1,key:'correct',verdict:'reject'};
  await assert.rejects(assess(correct),/Explain/);
  const result=await assess({...correct,note:'故障恢复测试漏跑'});
  assert.equal(result.finalPassed,false);
  assert.equal(result.history.length,3);
  assert.equal((await assess(pass)).finalPassed,false);
  await assert.rejects(db.run("UPDATE task_assessments SET verdict='accept'"),/Append/);
  assert.equal(await db.get('PRAGMA foreign_key_check'),undefined);
  console.log('PASS frozen templates, pending vs failure, gated evidence, atomic rework, replay, stale reviews and append-only corrections');
}finally{await graph.close();await fs.rm(dir,{recursive:true,force:true});}
