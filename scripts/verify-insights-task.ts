/** A09. Manager from either entry points to one task, with no write surface. */
import {approveRole} from './helpers/role-fixture.js';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import express from 'express';
import {officeWorkbench} from '../src/integrations/office-workbench.js';
import {GraphMemory} from '../src/core/graph-memory.js';
import {roleRuntimeId} from '../src/core/roles.js';

process.env.MINDPOND_EMBEDDING_MODE='text';
const dir=await mkdtemp(join(tmpdir(),'mp-shared-view-'));
const graph=new GraphMemory('.',{dbPath:join(dir,'test.db')});
const human={v:1 as const,principal:'human',operator:true,issuedAt:0,expiresAt:Number.MAX_SAFE_INTEGER};
let server:ReturnType<ReturnType<typeof express>['listen']>|undefined;
try{
  await graph.init();
  const actor=(chat:string)=>({...human,operator:false,agentId:'host',transport:'http-mcp' as const,
    runtimeId:roleRuntimeId('human','host','opencode',chat),runtimeMode:'opencode_metadata' as const,nativeChatId:chat});
  await graph.offices.configureAgent({id:'host',principal:'human',name:'QA',host:'opencode',state:'active',expectedRevision:0},human);
  async function create(name:string){
    const a=await graph.roles.application({action:'submit',name,introduction:'QA',reason:'test',key:'new'},actor(name));
    return (await approveRole(graph, a, human)).roleId;
  }
  const worker=await create('worker'),solo=await create('solo'),officeId='lab';
  await graph.roles.configureOffice({id:officeId,title:'Lab',state:'active',expectedRevision:0,
    seats:[{id:'seat',roleId:worker,label:'tester',role:'member'}]},human);
  const view=(body:object):Promise<any>=>graph.taskInsights.run(body,human);
  const guided=await graph.guidedTasks.run({action:'create',officeId,ownerId:worker,title:'Inspect',
    goal:'PRIVATE-GOAL',acceptance:'PRIVATE-CRITERIA',key:'work'},human);
  const target={officeId,taskId:guided.task.id},source={...target,kind:'guided'};
  const invoke=(action:string,revision:number,details:object={})=>graph.guidedTasks.run({...target,
    action,key:action,expectedRevision:revision,...details},action==='review'?human:actor('worker'));
  await invoke('claim',1);
  await invoke('submit',2,{note:'PRIVATE-DELIVERY'});
  await invoke('review',3,{note:'PRIVATE-REASON',verdict:'accept'});
  await graph.guidedTasks.usage({...target,entry:{key:'PRIVATE-KEY',phase:'work',model:'fixture',
    meter:'billable',totalTokens:42,costMicrousd:64,costKind:'reported'}},human);
  const privateTask=await graph.roleContinuity.assign({roleId:solo,human:true},{goal:'Independent',key:'private'});
  await graph.roleContinuity.assign({roleId:worker,human:true},{goal:'Worker private',key:'other'});
  const owner={roleId:worker};
  await assert.rejects(graph.taskInsights.run(owner,actor('worker')),/scope_denied/);
  await assert.rejects(graph.taskInsights.run(source,{...human,expiresAt:0}),/scope_denied/);
  await assert.rejects(view({uid:guided.task.uid}));
  await assert.rejects(view({...source,roleId:solo}),/not_found/);
  await assert.rejects(view({...source,officeId:'other'}),/not_found/);
  await assert.rejects(view({...source,entry:{}}));
  await assert.rejects(view({...source,decision:{}}));
  await assert.rejects(view({...source,expectedUid:privateTask.uid}),/stale_version/);
  const list=await view(owner);
  assert.equal(list.items.length,2);
  assert(!JSON.stringify(list).includes(privateTask.uid));
  const adminView=await view(source);
  const link=list.items.find((i:any)=>i.uid===guided.task.uid);
  assert.deepEqual(await view(link.source),adminView);
  const lookup={kind:'titles',refs:[{uid:guided.task.uid,sourceRevision:4}]};
  await assert.rejects(graph.taskInsights.run(lookup,actor('worker')),/scope_denied/);
  const names=await view(lookup);
  assert.equal(names.items.length,1);
  assert.equal(names.items[0].title,'Inspect');
  assert.deepEqual(names.items[0].source,link.source);
  assert(!JSON.stringify(names).includes('PRIVATE-'));
  assert.deepEqual((await view({...lookup,refs:[{uid:guided.task.uid,sourceRevision:2}]})).items,[]);
  assert(!JSON.stringify(adminView).includes('PRIVATE-'));
  assert.equal(adminView.usage.inclusive.completeTokens,42);
  assert.equal(adminView.usage.inclusive.reportedMicrousd,64);
  assert.equal(adminView.acceptance.finalPassed,true);
  assert.equal(adminView.timeline.events[0].event,'submit');
  const mine=(await view({roleId:solo})).items[0].source;
  const independent=await view(mine);
  assert.equal(independent.office,null);
  assert.equal(independent.uid,privateTask.uid);
  assert(independent.reasons.includes('no_receipts'));
  await assert.rejects(view({...mine,officeId}),/not_found/);
  for(let n=0;n<41;n++)await graph.roleContinuity.assign({roleId:solo,human:true},{goal:'Other '+n,key:'group-'+n});
  const first=await view({roleId:solo}),last=await view({roleId:solo,after:first.next});
  assert.equal(first.items.length,40);
  assert.equal(new Set([...first.items,...last.items].map(i=>i.uid)).size,42);
  assert.equal(last.next,null);
  const app=express();app.use(express.json());app.use('/admin',officeWorkbench(graph,{apiKey:'',operatorKey:'fixture',contextSecret:''}));
  const listener=server=app.listen(0,'127.0.0.1');
  await new Promise<void>(ok=>listener.once('listening',ok));
  const url='http://127.0.0.1:'+(listener.address() as {port:number}).port+'/admin/';
  const post=(route:string,body:object,cookie='')=>fetch(url+route,{method:'POST',headers:{'Content-Type':'application/json',cookie},body:JSON.stringify(body)});
  const login=await post('login',{operatorKey:'fixture'});
  const cookie=login.headers.get('set-cookie')!.split(';')[0];
  assert.equal((await post('insights/task',source)).status,401);
  assert.deepEqual(await (await post('insights/task',source,cookie)).json(),JSON.parse(JSON.stringify(adminView)));
  await graph.taskRecording.configure({mode:'off',expectedRevision:0},human);
  const off=await view(source);
  assert.equal(off.usage,undefined);assert.equal(off.timeline,undefined);
  assert.equal(off.acceptance.finalPassed,true);
  assert.deepEqual(off.reasons,['disabled']);
  console.log('PASS unified task projection, management-only access, stable identities, read-only inputs, owner list, pagination and recording modes');
}finally{server?.close();await graph.close();await rm(dir,{recursive:true,force:true});}
