import {seedHistoricalOffice} from './seed-historical-office.js';
import assert from 'node:assert/strict';
import { testRole } from './helpers/role-fixture.js';

{
  await using fixture = await testRole();
  const {graph, db, admin, host, roleId} = fixture;
  const room=(id:string)=>({id,title:id,state:'active',expectedRevision:0,seats:[{roleId,id:'seat-'+id,label:'QA',role:'member'}]});
  const assign=(id:string)=>graph.roles.configureOffice(room(id),admin);
  const run=(body:object)=>graph.membershipInsights.run(body,admin) as Promise<any>;
  await assert.rejects(graph.membershipInsights.run({action:'list'},host),/scope_denied/);
  await assign('first');
  await graph.roles.configureOffice({id:'first',title:'first',state:'paused',expectedRevision:1},admin);
  await assert.rejects(assign('second'),/暂停仍保留/);
  await graph.roles.configureOffice({id:'first',title:'first',state:'completed',expectedRevision:2},admin);
  await assign('second');
  await assert.rejects(graph.roles.configureOffice({...room('first'),expectedRevision:3},admin),/Terminal|已在/);
  assert.deepEqual((await graph.memoryOwners.offices(roleId)).map(o=>o.id),['second']);
  await seedHistoricalOffice(graph,room('third'),admin);
  const list=()=>run({action:'list'}).then(r=>r.roles.find((r:any)=>r.id===roleId).seats);
  assert.equal((await list()).length,2);
  const target={roleId,keep:'second'};
  const preview=()=>run({...target,action:'preview'});
  const old=await preview();
  const work=await graph.guidedTasks.run({officeId:'third',action:'create',title:'check',ownerId:roleId,
    goal:'QA',acceptance:'Verified',key:'pending'},admin);
  const leave=(fingerprint:string)=>run({...target,action:'leave',fingerprint,reason:'交接',disconnect:false});
  await assert.rejects(leave(old.fingerprint),/stale_version/);
  await assert.rejects(leave((await preview()).fingerprint),/交接/);
  assert.equal((await list()).length,2);
  await graph.guidedTasks.run({officeId:'third',action:'cancel',taskId:work.task.id,
    key:'stop',expectedRevision:work.task.revision,note:'Stop'},admin);
  const ready=await preview();
  assert.equal((await leave(ready.fingerprint)).removed,1);
  assert.deepEqual((await list()).map((s:any)=>s.officeId),['second']);
  await assert.rejects(leave(ready.fingerprint));
  assert.equal((await db.get("SELECT count(*) n FROM role_events WHERE kind='office_transfer'")).n,1);
  const dispatch={action:'dispatch',roleId,name:'Clone',mission:'Test',key:'one'};
  const child=await graph.roleClones.manage(dispatch,admin);
  await graph.roleClones.manage({...dispatch,name:'Another',key:'two'},admin);
  await assert.rejects(graph.roleClones.manage({...dispatch,roleId:child.roleId,key:'three'},admin),/只能从本体/);
  const close=await run({roleId,action:'preview',keep:null});
  await run({roleId,action:'leave',keep:null,fingerprint:close.fingerprint,disconnect:true,reason:'保密交接'});
  assert.equal((await list()).length,0);
  await assert.rejects(graph.roles.binding(host),/scope_denied/);
  assert.equal(await db.get('PRAGMA foreign_key_check'),undefined);
  console.log('PASS independent role, paused ownership, archive, historical overlap, stale handoff, disconnect and single-level dispatch');
}
