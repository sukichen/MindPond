/** A synthetic role and a loopback HTTP gateway. No host configuration or model needed. */
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import express from 'express';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {signHostSession} from '../src/integrations/host-correlation.js';
import {tokenDigest} from '../src/integrations/network-config.js';
import {officeWorkbench} from '../src/integrations/office-workbench.js';
import {testRole} from './helpers/role-fixture.js';
import {testGateway} from './helpers/network-fixture.js';
import {toolJson} from './helpers/tool-json.js';

process.env.MINDPOND_SEMANTIC_BUILD='off';
await using f=await testRole();
const {graph,roleId,admin,db}=f;
const token=randomBytes(32).toString('base64url');
const grant={principal:'human',agentId:'host',credentialId:'test',tokenHash:tokenDigest(token),domains:[],toolProfile:'office' as const};
const restrictedToken=randomBytes(32).toString('base64url');
const readOnlyToken=randomBytes(32).toString('base64url');
const adminPath='/api/office-admin/';
const credentials={apiKey:'fixture',operatorKey:'operator'};
const app=express().use(adminPath,express.json(),officeWorkbench(graph,{...credentials,contextSecret:'isolated-test'}));
const gateway=await testGateway(graph,{maxPerAccount:16,configuration:async()=>({version:2,grants:[grant,
  {...grant,credentialId:'restricted',tokenHash:tokenDigest(restrictedToken),assignmentIds:['other-seat']},
  {...grant,credentialId:'memory',tokenHash:tokenDigest(readOnlyToken),toolProfile:'memory'}
]})},app);
const clients:Client[]=[];
try{
  const headers={Authorization:'Bearer '+token};
  const post=(route:string,body:object,cookie='',origin=gateway.base)=>fetch(gateway.base+adminPath+route,{
    method:'POST',headers:{'Content-Type':'application/json',Cookie:cookie,Origin:origin},body:JSON.stringify(body)});
  const auth=await post('login',credentials),cookie=auth.headers.get('set-cookie')!.split(';')[0];
  assert.equal((await post('settings',{mcpUrl:gateway.base+'/mcp'},cookie)).status,200);
  const template={agentId:'host',identityMode:'native',compactResume:true,leanCatalog:true,openCode2:true};
  const v2=await (await post('connection-template',template,cookie)).json();
  assert(v2.config.mcp.servers[v2.name].headers['X-MindPond-Catalog']==='lean');
  assert(!JSON.stringify(v2).includes(token));
  assert.equal((await post('connection-template',{...template,identityMode:'connection'},cookie)).status,400);
  const client=async(path:string,bearer=token)=>{
    const c=new Client({name:'test-compaction',version:'1'});clients.push(c);
    await c.connect(new StreamableHTTPClientTransport(new URL(gateway.base+path),{requestInit:{headers:{Authorization:'Bearer '+bearer}}}));
    return async(name:string,id:string,args:object={})=>toolJson(await c.callTool({name,arguments:{...args},...(id?{_meta:{'ai.opencode/sessionID':id}}:{})}),'ok');
  };
  const memory=await client('/memory/mcp'),office=await client('/mcp');
  const resume=(chat:string,args:object={})=>memory('memory_resume',chat,args);
  const emit=async(body:object,chat='demo',code=200,proof?:string)=>{
    const res=await fetch(gateway.base+'/role-compaction',{method:'POST',headers:{...headers,'Content-Type':'application/json',
      'X-MindPond-Host-Context':proof??signHostSession(chat,'role_compaction',body,token)},body:JSON.stringify(body)});
    const v=await res.json();
    assert.equal(res.status,code,JSON.stringify(v));return v;
  };
  const start={source:'opencode',phase:'begin'};
  const begin=async(chat='demo')=>{
    const {ticket}=await emit(start,chat);assert(ticket);return ticket;
  };
  const complete=(ticket:string,text?:string,chat?:string,code?:number)=>emit({source:'opencode',phase:'complete',ticket,text},chat,code);
  const action=(tool:string,args:object,chat='demo')=>memory('memory_action',chat,{tool,arguments:args});
  const manage=()=>graph.roleContinuity.resume({roleId,human:true},{contextBudgetBytes:65536}) as Promise<any>;
  const activate=async(id:string)=>{
    const request=(await office('role_sync',id)).activation;
    const role=(await graph.roles.registry(admin)).roles.find(r=>r.id===roleId);assert(role);
    await graph.roles.activate({requestId:request.id,roleId,expectedRevision:role.revision},admin);
  };
  await emit(start,'other',403);
  await emit({...start,roleId},'demo',400);
  await emit(start,'demo',403,signHostSession('demo','task_usage',start,token));
  await emit({...start,source:'codex'},'demo',403);
  assert.equal((await manage()).hostSummary,undefined);
  assert.equal((await office('role_sync','demo')).identity.roleId,roleId);
  const early=await begin(),later=await begin();
  await complete(early,'late stale output','demo',409);
  const text='Pending: compare two files. Check the approval before switching.';
  assert.equal((await complete(later,text)).status,'saved');
  await complete(later,'replay','demo',409);
  assert.equal((await resume('other')).mode,'human');
  const same=await resume('demo');
  assert(same.hostSummary.sameChat&&!same.hostSummary.text);
  assert.equal(same.recordedCheckpoints,0);
  assert.equal((await resume('demo',{includeCompact:true})).hostSummary.text,text);
  assert.equal((await resume('demo',{includeCompact:false})).hostSummary,undefined);
  const credential=await graph.memoryOwners.issue(roleId);
  const pinned=await client('/memory/mcp',credential.token);
  assert.equal((await pinned('memory_resume','',{includeCompact:true})).hostSummary,undefined);
  for(const secret of [readOnlyToken,credential.token]){
    const res=await fetch(gateway.base+'/role-compaction',{method:'POST',headers:{Authorization:'Bearer '+secret,
      'Content-Type':'application/json','X-MindPond-Host-Context':signHostSession('demo','role_compaction',start,secret)},body:JSON.stringify(start)});
    assert.equal(res.status,403);
  }
  const old=(await manage()).hostSummary.version;
  assert.equal((await complete(await begin())).status,'unavailable');
  assert.equal((await complete(await begin(),'API_KEY='+randomBytes(16).toString('hex'))).status,'filtered');
  assert.equal((await manage()).hostSummary.text,text);
  const data=await (await post('role/continuity/compact',{roleId},cookie)).json();
  assert.equal(data.hostSummary.text,text);
  assert.equal((await post('role/continuity/compact',{roleId})).status,401);
  const remove='role/continuity/compact-clear',current={roleId,version:data.hostSummary.version};
  assert.equal((await post(remove,current,cookie,'https://other.invalid')).status,403);
  assert.equal((await post(remove,{roleId,version:old},cookie)).status,409);
  assert.equal((await post(remove,current,cookie)).status,200);
  assert(!(await manage()).hostSummary);
  const expired=await begin();
  await db.run('UPDATE role_compaction SET updated_at=updated_at-1800001 WHERE role_id=?',[roleId]);
  assert.equal((await manage()).hostSummary.status,'expired');
  assert.equal((await complete(expired,'out of date')).status,'changed');
  await graph.roles.configureOffice({id:'room',title:'Scope check',state:'active',expectedRevision:0,
    seats:[{id:'seat',roleId,label:'Worker',role:'member'}]},admin);
  assert.equal((await complete(await begin(),'Room-specific details')).status,'saved');
  const restricted=await client('/memory/mcp',restrictedToken);
  assert.equal((await restricted('memory_resume','demo',{includeCompact:true})).hostSummary,undefined);
  assert.equal((await resume('demo',{includeCompact:true})).hostSummary.text,'Room-specific details');
  console.log('PASS signed native binding, stale/duplicate completion, no-text fallback, safe clearing and same-chat deduplication');

  const delayed=await begin();
  const task=await action('memory_task_create',{goal:'Inspect the report',key:'report',start:true});
  assert.equal((await complete(delayed,'unrelated')).status,'changed');
  const previousRun=await begin();
  const focus=(await resume('demo')).tasks[0];
  await action('memory_task_execution',{uid:task.uid,key:'retry',expectedRevision:focus.revision,
    change:{action:'retry',expectedRunRevision:focus.run.revision}});
  assert.equal((await complete(previousRun,'old attempt')).status,'changed');
  const long='材料😀'.repeat(1300)+' END';
  assert.equal((await complete(await begin(),long)).status,'saved');
  const moving=await begin();
  await activate('fresh');
  await complete(moving,'revoked chat','demo',403);
  await complete(moving,'wrong binding','fresh',200).then(r=>assert.equal(r.status,'changed'));
  const small=await resume('fresh',{contextBudgetBytes:2700});
  assert(small.hostSummary.more);assert(small.contextBudget.used<=2700);
  assert.equal(Buffer.byteLength(JSON.stringify(small)),small.contextBudget.used);
  const normal=await resume('fresh'),base=await resume('fresh',{includeCompact:false});
  assert(normal.hostSummary.more&&normal.hostSummary.text.endsWith(' END'));
  assert(normal.contextBudget.used-base.contextBudget.used<=4096);
  assert.equal((await resume('fresh',{includeCompact:true})).hostSummary.text,long);
  const full=await resume('fresh',{contextBudgetBytes:65536});
  assert.equal(full.hostSummary.text,long);assert.equal(full.hostSummary.unverified,true);
  assert.equal(full.tasks[0].uid,task.uid);assert.equal(full.recordedCheckpoints,0);
  assert.equal((await db.get('SELECT COUNT(*) n FROM nodes')).n,0);
  assert.equal((await db.get("SELECT COUNT(*) n FROM role_continuity_history WHERE kind='checkpoint'")).n,0);
  console.log('PASS rebind resumes only the last valid text, preserves the exact task, supports bounded rereads and creates no semantic nodes');

  const inflight=await begin('fresh');
  const summary={goal:'Reviewed goal',progress:'Verified manual handoff',nextSteps:['Inspect receipts']};
  await action('memory_continuity_checkpoint',{expectedRevision:0,summary,reason:'explicit',key:'human-choice'},'fresh');
  await complete(inflight,'stale after checkpoint','fresh',409);
  assert.equal((await emit(start,'fresh')).status,'explicit');
  const manual=await resume('fresh',{includeCompact:true});
  assert.equal(manual.checkpoints[0].progress,summary.progress);assert(!manual.hostSummary);
  await activate('next');
  const nextText='Independently continued work in a later chat';
  assert.equal((await complete(await begin('next'),nextText,'next')).status,'saved');
  await activate('after');
  const combined=await resume('after');
  assert.equal(combined.hostSummary.text,nextText);
  assert.equal(combined.recordedCheckpoints,1);
  assert.equal(combined.checkpoints[0].progress,summary.progress);
  const changedPolicy=await begin('after');
  await graph.taskRecording.configure({mode:'off',expectedRevision:0},admin);
  assert.equal((await complete(changedPolicy,'recording off','after')).status,'disabled');
  assert(!(await resume('after')).hostSummary);
  await graph.taskRecording.configure({mode:'basic',expectedRevision:1},admin);
  assert(!(await resume('after')).hostSummary);
  await action('memory_task_create',{goal:'Separate concurrent task',key:'other',start:true},'after');
  assert.equal((await emit(start,'after')).status,'ambiguous');
  await graph.officeCollaboration.requestControl({roleId,action:'pause',reason:'Stop',key:'pause'},admin);
  assert.equal((await emit(start,'after')).status,'paused');
  assert((await resume('after')).attention.controlRequests.length);
  console.log('PASS explicit handoffs, subsequent work, retries, policy boundaries, ambiguous tasks and operator controls');
}finally{
  for(const c of clients)await c.close();
  await gateway.close();
}
