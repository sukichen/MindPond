/** Two service connections, actual role/task authorization and HTTP administrator routes. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import {withRunEvidence} from '../src/core/run-environment.js';
import {GraphMemory} from '../src/core/graph-memory.js';
import {roleRuntimeId} from '../src/core/roles.js';
import {officeWorkbench} from '../src/integrations/office-workbench.js';

process.env.MINDPOND_EMBEDDING_MODE='text';
const dir=await fs.mkdtemp(path.join(os.tmpdir(),'mp-recording-'));
const dbPath=path.join(dir,'test.db');
const web=new GraphMemory('.',{dbPath}), mcp=new GraphMemory('.',{dbPath});
const admin={v:1 as const,operator:true,principal:'human',issuedAt:0,expiresAt:Number.MAX_SAFE_INTEGER};
let server:ReturnType<ReturnType<typeof express>['listen']>|undefined;
try{
  await web.init();await mcp.init();
  const db=(web as any).db;
  const actor=(chat:string)=>({...admin,operator:false,agentId:'host',transport:'http-mcp' as const,
    runtimeId:roleRuntimeId('human','host','codex',chat),runtimeMode:'codex_metadata' as const,nativeChatId:chat});
  await web.offices.configureAgent({id:'host',principal:'human',name:'Test',host:'codex',state:'active',expectedRevision:0},admin);
  const makeRole=async(chat:string)=>{
    const application=await mcp.roles.application({action:'submit',name:chat,introduction:'Test work',reason:'Test',key:'apply'},actor(chat));
    return (await web.roles.review({applicationId:application.applicationId,expectedRevision:1,action:'approve'},admin)).roleId;
  };
  const worker=await makeRole('worker'),solo=await makeRole('solo');
  // Sequences from a real OpenCode role. Validate against both database
  // connections, never against the model's claim that a step succeeded.
  const sequences=[
    {"ops":["claim A","fail B","claim B","replay A","cancel A"],"current":"B","runs":[1,1],"segments":[1,1]},
    {"ops":["claim A","pause A","fail B","resume A","submit A"],"current":null,"runs":[1,0],"segments":[2,0]},
    {"ops":["claim A","disconnect A","resume A","retry A"],"current":"A","runs":[2,0],"segments":[3,0]},
    {"ops":["claim A","claim B","pause B","resume B","retry B","cancel A"],"current":"B","runs":[1,2],"segments":[1,3]},
    {"ops":["claim A","fail B","claim B","disconnect B","resume B","cancel B"],"current":null,"runs":[1,1],"segments":[1,2]}
  ];
  for(const [index,sequence] of sequences.entries()){
    const roleId=await makeRole('executor'+index);
    const role={roleId},store=mcp.roleContinuity;
    const create=(goal:string)=>web.roleContinuity.assign({...role,human:true},{key:goal,goal});
    const A=await create('A'),B=await create('B');
    const read=(uid:string)=>db.get('SELECT * FROM task_runs WHERE uid=? ORDER BY attempt DESC LIMIT 1',[uid]);
    for(const [step,op] of sequence.ops.entries()){
      const [action,name]=op.split(' '),{uid,taskId}=name==='A'?A:B;
      const key=String(step),claim=()=>store.claim(role,{uid,expectedRevision:1});
      if(action==='claim')assert.equal((await claim()).replayed,false);
      else if(action==='replay')assert.equal((await claim()).replayed,true);
      else if(action==='fail'){
        // Reject the INSERT *after* the previous focus has been suspended.
        await (mcp as any).db.exec("CREATE TEMP TRIGGER fail_switch BEFORE INSERT ON task_runs BEGIN SELECT RAISE(ABORT,'synthetic switch failure'); END;");
        const before=await read(A.uid);
        await assert.rejects(claim(),/synthetic switch failure/);
        await (mcp as any).db.exec('DROP TRIGGER fail_switch');
        assert.deepEqual(await read(A.uid),before);
        assert.equal(await read(B.uid),undefined);
      }else if(action==='submit'||action==='cancel'){
        await store.updateTask(role,{key,reason:'finish',task:{id:taskId,title:name,expectedRevision:2,
          status:action==='submit'?'done':'cancelled',progress:'reported'}});
      }else{
        const input={uid,expectedRevision:2,key,change:{action,expectedRunRevision:(await read(uid)).revision}};
        await store.execution(role,input);
        assert.equal((await web.roleContinuity.execution(role,input)).replayed,true);
      }
    }
    for(const [slot,target] of [A,B].entries()){
      const {uid}=target;
      const totals=await db.get('SELECT count(*) runs,coalesce(sum(segment),0) segments FROM task_runs WHERE uid=?',[uid]);
      assert.deepEqual(totals,{runs:sequence.runs[slot],segments:sequence.segments[slot]});
      assert.equal((await read(uid))?.state==='active',sequence.current===['A','B'][slot]);
      const {timeline}=await web.taskRecording.roleSummary({roleId,taskId:target.taskId,officeId:null},admin);
      assert.equal(timeline!.events.filter(e=>e.state==='active').length,totals.segments);
    }
    await db.run('DELETE FROM role_continuity_tasks WHERE role_id=?',[roleId]);
    assert.equal(await db.get('SELECT 1 FROM task_runs WHERE role_id=?',[roleId]),undefined);
  }
  console.log('PASS five execution traces including rollback after switch, replay, interruption, resume, retry and non-current cancellation');
  const officeId='office';
  await web.roles.configureOffice({id:officeId,title:'Test office',state:'active',expectedRevision:0,
    seats:[{id:'one',roleId:worker,label:'Test',role:'member'}]},admin);
  const app=express();
  app.use(express.json());
  app.use('/api/office-admin',officeWorkbench(web,{apiKey:'',operatorKey:'fixture',contextSecret:''}));
  const listener=server=app.listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>listener.once('listening',resolve));
  const url='http://127.0.0.1:'+(listener.address() as {port:number}).port+'/api/office-admin/';
  const post=(route:string,body:object,cookie='',origin?:string)=>fetch(url+route,{
    method:'POST',headers:{'Content-Type':'application/json',cookie,...(origin?{origin}:{})},body:JSON.stringify(body)});
  const login=await post('login',{operatorKey:'fixture'});
  const cookie=login.headers.get('set-cookie')!.split(';')[0];
  const settings={mode:'deep',expectedRevision:0};
  assert.equal((await post('task-recording',settings)).status,401);
  assert.equal((await post('task-recording',settings,cookie,'https://other.invalid')).status,403);
  assert.equal((await post('task-recording',{...settings,operator:true},cookie)).status,400);
  assert.deepEqual((await (await post('state',{},cookie)).json()).taskRecording,{mode:'basic',revision:0});
  const target={roleId:solo,taskId:'private',officeId:null};
  const read=async()=>web.taskRecording.roleSummary(target,admin);
  for(const ctx of [actor('worker'),actor('solo'),{...admin,expiresAt:0}]){
    await assert.rejects(web.taskRecording.configure(settings,ctx),/scope_denied/);
    await assert.rejects(web.taskRecording.roleSummary(target,ctx),/scope_denied/);
  }
  const write=(revision:number)=>mcp.roleContinuity.updateTask({roleId:solo,human:true},{
    task:{title:'Private task',progress:'PRIVATE-TEXT',status:'doing',id:target.taskId,expectedRevision:revision,
      sources:[{kind:'external',uri:'PRIVATE-URI',revision:'v1'}]},key:'step-'+revision,reason:'test'});
  await write(0);await write(0);
  const basic=await read();
  assert.deepEqual(Object.keys(basic.summary!).sort(),['lastAt','status','updates']);
  assert.equal(basic.summary?.updates,1);
  assert.equal((await post('task-recording/role',target)).status,401);
  for(const wrong of [{roleId:worker},{officeId},{taskId:'other'}]){
    assert.equal((await post('task-recording/role',{...target,...wrong},cookie)).status,404);
  }
  const set=async(mode:string,expectedRevision:number)=>{
    const response=await post('task-recording',{mode,expectedRevision},cookie);
    assert.equal(response.status,200);
    assert.deepEqual(await response.json(),{mode,revision:expectedRevision+1});
  };
  await set('deep',0);
  assert.equal((await post('task-recording',settings,cookie)).status,409);
  assert.equal((await read()).summary,null);
  await write(1);await write(1);
  const deep=await (await post('task-recording/role',target,cookie)).json();
  assert.equal(deep.summary.updates,1);assert.equal(deep.summary.sourceRevision,2);
  assert.match(deep.summary.evidenceSha256,/^[a-f0-9]{64}$/);
  assert(!JSON.stringify(await db.all('SELECT * FROM task_observations')).includes('PRIVATE-'));
  const assignment={action:'create',officeId,ownerId:worker,title:'Sample',goal:'Check',acceptance:'Evidence',key:'create'};
  const created=(await web.guidedTasks.run(assignment,admin) as any).task;
  const guided={officeId,taskId:created.id};
  const usage=(args:object={})=>web.guidedTasks.usage({...guided,...args},admin);
  const entry={key:'fixture',phase:'work',model:'Test',meter:'local',inputTokens:90};
  await assert.rejects(usage({entry}),/stale_version/);
  await assert.rejects(mcp.guidedTasks.usage(guided,actor('worker')),/scope_denied/);
  await assert.rejects(mcp.guidedTasks.run({...guided,action:'get'},actor('solo')),/scope_denied/);
  await usage({entry,recordingRevision:1});
  await set('off',1);
  await write(2);
  const claimed=(await mcp.guidedTasks.run({...guided,action:'claim',key:'claim',expectedRevision:created.revision},actor('worker')) as any).task;
  assert.equal(claimed.status,'working');
  assert.equal((await read()).summary,null);
  assert.deepEqual((await usage()).entries,[]);
  await assert.rejects(usage({entry,recordingRevision:2}),/scope_denied/);
  assert.equal((await db.get('SELECT SUM(updates) n FROM task_observations')).n,2);
  await set('basic',2);
  assert.equal((await read()).summary,null);
  await assert.rejects(usage({entry:{...entry,key:'off-gap'},recordingRevision:3}),/invalid_input/);
  assert.equal((await usage()).entries.length,1);
  await write(3);
  assert.equal((await read()).summary?.updates,1);
  const record=await db.get('SELECT * FROM task_observations WHERE role_id=?',[solo]);
  assert.equal(record.evidence_sha256,null);assert.equal(record.source_revision,null);
  await set('deep',3);
  const submit={...guided,action:'submit',key:'submitted',expectedRevision:claimed.revision,
    delivery:{summary:'Synthetic',checks:[{criterion:'Test',status:'not_verified',observed:'PRIVATE-CHECK'}]}};
  await mcp.guidedTasks.run(submit,actor('worker'));
  await mcp.guidedTasks.run(submit,actor('worker'));
  const report=await usage();
  assert.equal(report.summary?.updates,1);assert.equal(report.task.assignmentToClaimMs,null);
  assert.match((report.summary as any).evidenceSha256,/^[0-9a-f]{64}$/);
  assert(!JSON.stringify(report).includes('PRIVATE-CHECK'));
  assert(!JSON.stringify(await mcp.guidedTasks.run({...guided,action:'get'},actor('worker'))).includes('evidenceSha256'));
  await web.guidedTasks.run({...guided,action:'review',key:'accept',expectedRevision:claimed.revision+1,
    verdict:'accept',note:'Test acceptance'},admin);
  const accepted=await usage();
  assert.equal((accepted.summary as any).evidenceRevision,claimed.revision+1);
  assert.equal((accepted.summary as any).evidenceSha256,(report.summary as any).evidenceSha256);
  assert.equal(accepted.summary?.updates,2);
  await assert.rejects(web.officeCollaboration.exportPage({officeId,section:'task_observations'},admin),/invalid_input/);
  await assert.rejects(web.officeCollaboration.exportPage({officeId,section:'events'},actor('solo')),/scope_denied/);
  const races=await Promise.allSettled([web,mcp].map(g=>g.taskRecording.configure({mode:'off',expectedRevision:4},admin)));
  assert.equal(races.filter(x=>x.status==='fulfilled').length,1);
  assert.equal((await read()).policy.revision,5);
  // One ID reused by two unrelated role owners and a formal assignment.
  const roleRef=(roleId:string,taskId:string,scope:string|null=null)=>({kind:'role',roleId,taskId,officeId:scope});
  const register=async(roleId:string,id:string,scope?:string)=>{
    const args={officeId:scope,key:'register-'+id,reason:'fixture',task:{id,expectedRevision:0,title:'Fixture '+id,status:'todo',progress:'test'}};
    for(let i=0;i<2;i++)await mcp.roleContinuity.updateTask({roleId,human:true},args);
    return web.taskRegistry.get({source:roleRef(roleId,id,scope)},admin);
  };
  const guidedRef={kind:'guided',...guided};
  const formal=await web.taskRegistry.get({source:guidedRef},admin);
  const root=await register(solo,created.id),other=await register(worker,created.id);
  const scoped=await register(worker,'scoped',officeId);
  assert.equal(new Set([root.uid,other.uid,formal.uid]).size,3);
  assert.deepEqual(root.createdBy,{kind:'human'});
  assert.equal(formal.current.status,'done');
  assert.equal(formal.current.sourceRevision,claimed.revision+2);
  assert.equal((await db.get('SELECT COUNT(*) n FROM task_observations')).n,2);
  const registry='task-registry/';
  assert.equal((await post(registry+'get',{source:root.source})).status,401);
  assert.equal((await post(registry+'get',{source:{...root.source,officeId}},cookie)).status,404);
  assert.equal((await post(registry+'get',{source:{...guidedRef,officeId:'other'}},cookie)).status,404);
  assert.equal((await post(registry+'get',{source:root.source,operator:true},cookie)).status,400);
  const definition=(t:typeof root,parentUid:string|null)=>({source:t.source,uid:t.uid,expectedRevision:t.current.revision,
    expectedSourceRevision:t.current.sourceRevision,parentUid,classification:{specialty:'Code',risk:'low'},
    acceptance:{mode:'independent',template:'review',version:'v1'}});
  const configure=(t:typeof root,parentUid:string|null)=>web.taskRegistry.configure(definition(t,parentUid),admin);
  for(const session of [actor('worker'),{...admin,expiresAt:0}]){
    await assert.rejects(web.taskRegistry.get({source:root.source},session),/scope_denied/);
    await assert.rejects(web.taskRegistry.parents({source:other.source},session),/scope_denied/);
    await assert.rejects(web.taskRegistry.configure(definition(other,null),session),/scope_denied/);
  }
  await assert.rejects(configure(other,scoped.uid),/not_found/);
  await assert.rejects(configure(other,root.uid),/not_found/);
  await assert.rejects(configure(scoped,formal.uid),/not_found/);
  await assert.rejects(configure(root,root.uid),/invalid_input/);
  await assert.rejects(web.taskRegistry.configure({...definition(root,null),expectedSourceRevision:0},admin),/stale_version/);
  const sub=await register(solo,'sub'),leaf=await register(solo,'leaf');
  const child=await configure(sub,root.uid);
  await configure(leaf,child.uid);
  await assert.rejects(configure(root,leaf.uid),/invalid_input/);
  assert.equal((await post(registry+'configure',definition(sub,null),cookie)).status,409);
  const candidates=await (await post(registry+'parents',{source:root.source,query:'Fixture sub'},cookie)).json();
  assert.deepEqual(candidates.options.map((o:any)=>o.uid),[sub.uid]);
  const updates=await Promise.allSettled([web,mcp].map((g,j)=>g.taskRegistry.configure({
    ...definition(child,root.uid),acceptance:{mode:'human',template:'review',version:'v'+(j+2)}},admin)));
  assert.equal(updates.filter(x=>x.status==='fulfilled').length,1);
  assert.equal((await web.taskRegistry.get({source:sub.source,version:1},admin)).definition.acceptance.version,'v1');
  const current=await mcp.taskRegistry.get({source:sub.source},admin);
  assert.equal(current.current.revision,2);
  assert.equal(current.current.sourceRevision,1);
  assert.equal((await db.get('SELECT COUNT(*) n FROM task_observations')).n,2);
  await db.run('DELETE FROM role_continuity_tasks WHERE role_id=? AND id=?',[solo,created.id]);
  const detached=await web.taskRegistry.get({source:sub.source},admin);
  assert.equal(detached.definition.parentUid,null);
  assert.equal(detached.definition.revision,3);
  assert.equal((await web.taskRegistry.get({source:sub.source,version:1},admin)).definition.parentUid,root.uid);
  await db.run('INSERT INTO role_continuity_tasks SELECT ?,id,scope,revision,status,priority,payload,archived_at,updated_at FROM role_continuity_tasks WHERE role_id=? AND id=?',[solo,worker,created.id]);
  const replacement=await mcp.taskRegistry.get({source:root.source},admin);
  assert.notEqual(replacement.uid,root.uid);
  await assert.rejects(configure(root,null),/stale_version/);
  await set('basic',5);
  // A long-lived stdio process still writes the source record and history without observeTask.
  const older=(mcp as any).db;
  for(const n of [1,2]){
    await older.run(`INSERT INTO role_continuity_tasks VALUES(?,?,'',?,'doing',1,'{}',NULL,?)
      ON CONFLICT(role_id,id) DO UPDATE SET revision=excluded.revision,updated_at=excluded.updated_at`,[solo,'legacy',n,n]);
    await older.run(`INSERT INTO role_continuity_history(role_id,scope,kind,entity_id,revision,payload,reason,ts,binding_id)
      VALUES(?,'','task','legacy',?,'{}','fixture',?,'synthetic')`,[solo,n,n]);
  }
  const legacy=roleRef(solo,'legacy');
  assert.deepEqual((await web.taskRegistry.get({source:legacy},admin)).createdBy,{kind:'role',roleId:solo});
  assert.equal((await db.get("SELECT updates FROM task_observations WHERE task_id='legacy'")).updates,2);
  assert.equal((await db.get('PRAGMA foreign_key_check')),undefined);
  console.log('PASS identity, cross-scope isolation, cycle, immutable versions, concurrent edits, ID reuse and deployed stdio compatibility');
  await db.run('DELETE FROM role_continuity_tasks WHERE role_id=?',[solo]);
  await db.run('DELETE FROM office_guided_tasks WHERE id=?',[created.id]);
  assert.equal((await db.get('SELECT COUNT(*) n FROM task_observations')).n,0);
  const assign={roleId:solo,key:'web-assign',goal:'Inspect the signed manifest. '.repeat(45)+'END'};
  const path='role/continuity/assign';
  assert.equal((await post(path,assign)).status,401);
  assert.equal((await post(path,assign,cookie,'https://other.invalid')).status,403);
  assert.equal((await post(path,{...assign,origin:'manager'},cookie)).status,400);
  const webTasks=await Promise.all([1,2].map(async()=> (await post(path,assign,cookie)).json()));
  assert.equal(webTasks[0].uid,webTasks[1].uid);
  assert.deepEqual(webTasks.map(r=>r.replayed).sort(),[false,true]);
  const visible=await web.roleContinuity.resume({roleId:solo,human:true});
  assert.equal(visible.tasks[0].intake.goal,assign.goal);
  assert.equal(visible.tasks[0].intake.origin,'manager');
  assert.equal((await post(path,{...assign,goal:'new'},cookie)).status,409);
  const work=await mcp.roleContinuity.assign({roleId:worker},{key:'side',goal:'Private'});
  await mcp.roleContinuity.claim({roleId:worker},{uid:work.uid,expectedRevision:1});
  const job=(await web.guidedTasks.run({...assignment,key:'switch'},admin)).task;
  const focus={officeId,taskId:job.id};
  const claim={...focus,action:'claim',key:'claim-once',expectedRevision:job.revision};
  const pair=await Promise.all([web,mcp].map(g=>g.guidedTasks.run(claim,actor('worker'))));
  assert.equal(pair.filter(r=>r.replayed).length,1);
  const task=pair[0].task;
  assert.equal(task.run.attempt,1);
  const runReport=()=>web.guidedTasks.usage(focus,admin);
  const state=async()=> (await web.roleContinuity.resume({roleId:worker})).tasks.find((t:any)=>t.uid===work.uid)!.run;
  assert.equal((await state()).state,'paused');
  const step={...focus,action:'execution',expectedRevision:task.revision,key:'pause',change:{action:'pause',expectedRunRevision:1}};
  await assert.rejects(mcp.guidedTasks.run(step,actor('solo')),/scope_denied/);
  await assert.rejects(web.guidedTasks.run(step,admin),/scope_denied/);
  assert.equal((await mcp.guidedTasks.run(step,actor('worker'))).task.run.state,'paused');
  assert.equal((await web.guidedTasks.run(step,actor('worker'))).replayed,true);
  await assert.rejects(web.guidedTasks.run({...step,key:'stale'},actor('worker')),/stale_version/);
  const restore={uid:work.uid,expectedRevision:2,key:'parallel',change:{action:'resume',parallel:true,expectedRunRevision:2}};
  await mcp.roleContinuity.execution({roleId:worker},restore);
  const resume={...step,key:'restore',change:{action:'resume',expectedRunRevision:2}};
  await mcp.guidedTasks.run(resume,actor('worker'));
  assert.equal((await state()).parallel,true);
  const submitWork={...focus,action:'submit',note:'evidence',key:'first',expectedRevision:task.revision};
  await mcp.guidedTasks.run(submitWork,actor('worker'));
  await mcp.guidedTasks.run(submitWork,actor('worker'));
  const rework=await web.guidedTasks.run({...focus,action:'review',key:'revise',verdict:'revise',note:'fix',expectedRevision:task.revision+1},admin);
  assert.equal((await runReport()).timeline!.events.length,4,'revision request is not executor activity');
  const again=await mcp.guidedTasks.run({...claim,expectedRevision:rework.task.revision,key:'new-attempt'},actor('worker'));
  assert.equal(again.task.run.attempt,2);
  const countAttempt=(attempt:number,totalTokens:number)=>web.guidedTasks.usage({...focus,recordingRevision:6,
    entry:{key:'delivery-'+attempt,attempt,phase:'work',meter:'local',model:'sample',totalTokens}},admin);
  await countAttempt(1,80);
  assert.equal((await countAttempt(2,70)).usage.work.completeTokens,150);
  const next=await mcp.guidedTasks.run({...submitWork,key:'second',expectedRevision:again.task.revision},actor('worker'));
  const accept={...focus,action:'review',key:'accept',verdict:'accept',note:'OK',expectedRevision:next.task.revision};
  await assert.rejects(web.guidedTasks.run({...accept,expectedRevision:task.revision+1},admin),/stale_version/);
  await web.guidedTasks.run(accept,admin);
  const evaluation=await web.taskRegistry.assess({source:{...focus,kind:'guided'}},admin);
  assert.equal(evaluation.firstPassed,false);
  assert.equal(evaluation.finalPassed,true);
  assert.equal(evaluation.current?.version,2);
  assert.equal((await runReport()).usage.work.completeTokens,150);
  assert.deepEqual((await runReport()).timeline!.events.map(e=>e.event),['submit','claim','submit','resume','pause','claim']);
  await db.run("UPDATE role_bindings SET epoch=epoch+1 WHERE role_id=?",[worker]);
  assert.equal((await db.get('SELECT event FROM task_runs WHERE uid=?',[work.uid])).event,'unbind');
  await set('off',6);
  assert.equal((await runReport()).timeline,undefined);
  await set('basic',7);
  assert.deepEqual((await runReport()).timeline!.events,[]);
  await db.run('DELETE FROM office_guided_tasks WHERE id=?',[job.id]);
  assert.equal(await db.get('PRAGMA foreign_key_check'),undefined);
  console.log('PASS guided/private switch, single claim, explicit parallel, rework, binding and recording window fences');
  const job2=(await web.guidedTasks.run({...assignment,key:'env'},admin)).task;
  const target2={officeId,taskId:job2.id};
  const go=(id:string,cmd:object,manager=false)=>withRunEvidence({name:'fixture',version:'1'},{provider:'fixture',id},'signed_host',
    ()=>mcp.guidedTasks.run({...target2,...cmd},manager?admin:actor('worker')));
  const started=(await go('alpha',{action:'claim',key:'take',expectedRevision:job2.revision})).task;
  assert(!('environments' in started.run));
  const expectedRevision=started.revision;
  await go('alpha',{action:'execution',key:'pause',expectedRevision,change:{action:'pause',expectedRunRevision:1}});
  await go('alpha',{action:'execution',key:'resume',expectedRevision,change:{action:'resume',expectedRunRevision:2}});
  const reported=await go('beta',{action:'progress',key:'report',expectedRevision,note:'Inspection done'});
  const deliver={action:'submit',key:'deliver',expectedRevision:reported.task.revision,note:'Verified 3 samples'};
  const submitted=await go('beta',deliver);
  assert.equal((await go('gamma',deliver)).replayed,true);
  await go('gamma',{action:'review',key:'accept',verdict:'accept',expectedRevision:submitted.task.revision,note:'OK'},true);
  const report2=async()=> (await web.guidedTasks.usage(target2,admin)).timeline!;
  const trace=await report2();
  assert.deepEqual(trace.events.map(e=>e.event),['submit','model_start','model_change','resume','pause','claim']);
  assert.deepEqual(Object.values(trace.environments).map((v:any)=>v.model.id),['alpha','beta']);
  await db.run('UPDATE role_bindings SET epoch=epoch+1 WHERE role_id=?',[worker]);
  assert.deepEqual((await report2()).environments,trace.environments);
  await db.run('DELETE FROM office_guided_tasks WHERE id=?',[job2.id]);
  assert.equal(await db.get('PRAGMA foreign_key_check'),undefined);
  console.log('PASS model boundaries, replay, supervisor isolation and binding snapshot');
  const partial=await mcp.roleContinuity.assign({roleId:worker},{key:'partial',goal:'Track model reports',start:true});
  const updateModel=(version:string|undefined,rev:number)=>withRunEvidence(null,{provider:'fixture',id:'alpha',version},'signed_host',
    ()=>mcp.roleContinuity.updateTask({roleId:worker},{key:'details-'+rev,reason:'progress',
      task:{id:partial.taskId,title:'Track model reports',expectedRevision:rev,status:'doing',progress:'Report '+rev}}));
  await updateModel('v1',2);
  await updateModel(undefined,3);
  await updateModel('v2',4);
  const observed=(await web.taskRecording.roleSummary({roleId:worker,taskId:partial.taskId,officeId:null},admin)).timeline!;
  assert.deepEqual(observed.events.map(e=>e.event),['model_start','model_change','model_identified','model_unknown_end','claim']);
  assert.deepEqual(Object.values(observed.environments).map((v:any)=>v.model?.version),[undefined,'v1','v2']);
  await post('logout',{},cookie);
  assert.equal((await post('task-recording/role',target,cookie)).status,401);
  console.log('PASS recording modes, isolated role tasks, manager-only usage, replay, cross-connection revocation, race and cleanup');
}finally{
  server?.close();
  await mcp.close();await web.close();
  await fs.rm(dir,{recursive:true,force:true});
}
