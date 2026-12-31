/** A project is an authorized reference, never an inferred task or a search filter. */
import assert from 'node:assert/strict';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {roleRuntimeId} from '../src/core/roles.js';
import {createOwnerMemoryServer} from '../src/role-memory-service.js';
import {createMemoryMcpServer} from '../src/mcp-service.js';
import {testRole} from './helpers/role-fixture.js';
import {toolJson} from './helpers/tool-json.js';
import {seedHistoricalOffice} from './seed-historical-office.js';

process.env.MINDPOND_EMBEDDING_MODE='text';
process.env.MINDPOND_SEMANTIC_BUILD='off';
await using f=await testRole();
const {graph,db,roleId,admin,host}=f;
const other={...host,agentId:'other',runtimeMode:'codex_metadata' as const,
  runtimeId:roleRuntimeId(host.principal,'other','codex',host.nativeChatId)};
async function open(actor:typeof host|typeof other,office=false){
  const service=office?createMemoryMcpServer(graph,{trusted:actor,toolProfile:'office',enableTasks:false}):
    createOwnerMemoryServer(graph,{trusted:actor});
  const c=new Client({name:'project-recovery',version:'1'});
  const [a,b]=InMemoryTransport.createLinkedPair();
  await Promise.all([service.server.connect(a),c.connect(b)]);
  const tag=actor.runtimeMode==='codex_metadata'?'threadId':'ai.opencode/sessionID';
  const call=async(name:string,args:Record<string,unknown>={},denied=false)=>{
    const response=await c.callTool({name,arguments:args,_meta:{[tag]:actor.nativeChatId}});
    const body=toolJson(response,denied?'error':'ok');
    if(denied)assert(JSON.stringify(body).includes('scope_denied'));
    if(name==='memory_resume'){
      assert.equal(body.contextBudget.used,Buffer.byteLength(JSON.stringify(body)));
      assert(body.contextBudget.used<=body.contextBudget.limit);
    }
    return body;
  };
  return {call,book:(args:object,denied=false)=>call('memory_action',{tool:'memory_knowledge',arguments:args},denied),
    async [Symbol.asyncDispose](){await c.close();await service.close();}};
}
await graph.offices.configureAgent({id:other.agentId,principal:host.principal,name:'Other',host:'codex',state:'active',expectedRevision:0},admin);
const projects=['gallery','archive'],[space,next]=projects.map(id=>'project:'+id);
for(const id of projects)await graph.offices.configureProject({id,title:id,members:[host.agentId,other.agentId],enabled:true,expectedRevision:0},admin);
const attach=(index:number)=>graph.roles.configureOffice({id:'room',projectId:projects[index],title:'Workroom',
  state:'active',seats:[{id:'qa',label:'QA',role:'member',roleId}],expectedRevision:index},admin);
await attach(0);
await graph.officeRules.manage({action:'save',officeId:'room',expectedRevision:0,
  rules:[{id:'off',title:'Invisible',text:'Never show this.',frequency:'off'}]},admin);
const grant=(space:string,level:string,expectedRevision=0)=>graph.knowledge.run({action:'grant',space,roleId,level,expectedRevision},admin);
const publish=(space:string,title:string,body:string,id?:string)=>graph.knowledge.run({action:'save',space,kind:'knowledge',
  title,body,expectedRevision:id?1:0,...(id?{id}:{})},admin);
const guide=await publish(space,'Setup','First edition.');
const unrelated=await publish(space,'Another subject','Other source.');
await grant(next,'read');
await using o=await open(host,true);
await using m=await open(host);
const sync=async(knownGuidanceRevision?:string)=>(await o.call('role_sync',{knownGuidanceRevision})).guidance;
const hidden=await sync();
assert(!JSON.stringify(hidden).includes('project:'));
await m.book({action:'get',space,id:guide.id},true);
await grant(space,'read');
const first=await sync(hidden.guidanceRevision);
assert.equal(first.officeGuidance[0].project.space,space);
assert(first.projectRead.includes('projectHints:true'));
assert.deepEqual(first.officeGuidance[0].rules,[]);
assert(!JSON.stringify(first).includes('Never show this.'));
assert(!JSON.stringify(first).includes(next));
assert((await sync(first.guidanceRevision)).unchanged);
assert(!(await o.call('role_sync',{includeGuidance:false})).guidance);
const text='Handoff with a complete original. '+'明细'.repeat(580);
const begin=async()=>{
  const start=await graph.roleContinuity.hostCompaction(host,{phase:'begin',source:'opencode'});
  assert('ticket' in start&&start.ticket);return start.ticket;
};
const finish=async(ticket:string)=>assert.equal((await graph.roleContinuity.hostCompaction(host,
  {phase:'complete',source:'opencode',ticket,text})).status,'saved');
const same=()=>m.call('memory_resume',{projectHints:true});
await m.book({action:'get',space,id:unrelated.id});
await finish(await begin());
assert(!(await same()).hostSummary.projectChanged);
await publish(space,'An updated title','Updated.',unrelated.id);
const changed=(await same()).hostSummary;
assert(changed.sameChat&&changed.projectChanged&&!changed.text&&!changed.projectUpdates);
const second=await sync(first.guidanceRevision);
assert.notEqual(second.officeGuidance[0].project.catalog,first.officeGuidance[0].project.catalog);
assert.equal((await db.get("SELECT count(*) n FROM knowledge_events WHERE source='library'")).n,0);
console.log('PASS project — seat and grant, muted guidance, library revisions, no history in basic mode');

await graph.taskRecording.configure({mode:'deep',expectedRevision:0},admin);
await m.call('memory_action',{tool:'memory_task_create',arguments:{goal:'Confirm setup',key:'trial',start:true}});
// A short preview is not the list of documents an agent is allowed to read.
// Re-opening all updates before the next compact retires the old suggestions.
const opened:string[]=[];
for(let i=0;i<6;i++){
  const ref=await publish(space,'Reference '+i,'Section '+i);
  opened.push(ref.id);
  await m.book({action:'get',space,id:ref.id});
}
await finish(await begin());
for(const [i,id] of opened.entries())await publish(space,'Revised '+i,'New body '+i,id);
const preview=(await same()).hostSummary.projectUpdates;
assert.equal(preview.entries.length,4);
assert(preview.more);
const offered=new Set(preview.entries.map((e:{get:{id:string}})=>e.get.id));
assert.equal(offered.size,4);
assert.equal(opened.filter(id=>!offered.has(id)).length,2);
for(const [i,id] of opened.entries()){
  const raw=await m.book({action:'get',space,id});
  assert.equal(raw.body,'New body '+i);
  assert.equal(raw.version,2);
}
await finish(await begin());
await publish(space,'Independent work','Not consulted.');
assert(!(await same()).hostSummary.projectUpdates);
console.log('PASS project — truncated previews preserve full access, reread versions disappear on the next handoff');
const fact={key:'env.render.mode',value:'opaque'};
const {id}=await m.call('memory_save',{idempotencyKey:'method',content:'A checked method for this environment.'});
const node=await m.call('memory_get',{nodeId:id});
const query='amberpalette';
await graph.manageEpisodes({action:'record',key:'step',cues:[query],reason:'Checked against the original.',
  members:[{nodeId:id,updatedAt:node.updatedAt,membershipId:node.memberships[0].id}],conditions:[fact]},admin);
const search=(extra={})=>m.call('memory_search',{query,...extra});
assert.equal((await search({env:'remember',situation:[fact]})).environment,'remembered');
assert(!(await search()).projectChanged);
const get={action:'get',space,id:guide.id};
assert.equal((await m.book(get)).version,1);
const ticket=await begin();
// Changes during compaction are just as important as those after it.
await publish(space,'Setup revised','New restricted original.',guide.id);
await finish(ticket);
const h=(await same()).hostSummary;
assert(h.sameChat&&h.projectChanged&&!h.text);
const quiet=(await m.call('memory_resume',{projectHints:false})).hostSummary;
assert(quiet.sameChat&&!quiet.text&&!quiet.projectChanged&&!quiet.projectUpdates&&!quiet.projectCheck);
assert.deepEqual((await m.call('memory_resume')).hostSummary,quiet);
assert.equal((await m.call('memory_resume',{projectHints:false,includeCompact:true})).hostSummary.text,text);
assert.deepEqual((await same()).hostSummary,h);
const target={...get,version:2};
assert.deepEqual(h.projectUpdates,{entries:[{openedVersion:1,title:'Setup revised',get:target}]});
assert(!JSON.stringify(h).includes('New restricted original.'));
assert(!(await m.call('memory_resume',{includeCompact:false})).hostSummary);
const implicit=await search();
assert.deepEqual(implicit.assumed,{[fact.key]:fact.value});
assert(implicit.projectChanged&&implicit.results[0].id===id);
const explicit=await search({situation:[fact],env:'once'});
assert(!explicit.assumed&&!explicit.projectChanged&&explicit.results[0].id===id);
const oldOpt=process.env.MINDPOND_USAGE_CONTEXT;
try{
  process.env.MINDPOND_USAGE_CONTEXT='off';
  assert(!(await same()).hostSummary.projectUpdates);
}finally{
  if(oldOpt===undefined)delete process.env.MINDPOND_USAGE_CONTEXT;
  else process.env.MINDPOND_USAGE_CONTEXT=oldOpt;
}
const policyReads=await db.get("SELECT COUNT(*) n FROM knowledge_events WHERE kind='policy'");
assert.equal(policyReads.n,0);
console.log('PASS project — changing assumptions are marked, explicit facts, access and original results survive');

await using targetOffice=await open(other,true);
const activation=(await targetOffice.call('role_sync')).activation;
await graph.roles.activate({roleId,requestId:activation.id,expectedRevision:(await graph.roles.workingGuidance(roleId,admin)).profileRevision},admin);
await using to=await open(other);
const resume=(contextBudgetBytes?:number)=>to.call('memory_resume',{contextBudgetBytes,projectHints:true});
const restored=(await resume()).hostSummary;
assert(restored.crossHost&&restored.unverified&&restored.text===text);
const {projectChanged,projectCheck,projectUpdates,...handoff}=restored;
assert.deepEqual((await to.call('memory_resume',{projectHints:false})).hostSummary,handoff);
assert.deepEqual((await to.call('memory_resume')).hostSummary,handoff);
assert.deepEqual((await to.call('memory_resume',{projectHints:true})).hostSummary,restored);
assert.deepEqual(restored.projectUpdates,h.projectUpdates);
assert.equal((await to.book(restored.projectUpdates.entries[0].get)).body,'New restricted original.');
assert.equal((await to.book({...get,version:1})).body,'First edition.');
// Compare to the same compact without a project stamp, including old databases.
const saved=await db.get('SELECT saved FROM role_compaction WHERE role_id=?',[roleId]);
for(const bytes of [2048,4096,4800,65536]){
  const withNote=await resume(bytes);
  await db.run("UPDATE role_compaction SET saved=json_remove(saved,'$.projects') WHERE role_id=?",[roleId]);
  const original=await resume(bytes);
  await db.run('UPDATE role_compaction SET saved=? WHERE role_id=?',[saved.saved,roleId]);
  assert(!original.hostSummary?.projectChanged);
  const withoutHints=await to.call('memory_resume',{projectHints:false,contextBudgetBytes:bytes});
  assert.deepEqual(withoutHints.hostSummary,original.hostSummary);
  assert.deepEqual(withoutHints.tasks,original.tasks);
  assert.deepEqual(withNote.tasks,original.tasks);
  assert.equal(withNote.hostSummary?.text,original.hostSummary?.text);
  assert.equal(withNote.hostSummary?.more,original.hostSummary?.more);
}
await grant(space,'none',1);
const revoked=await resume();
assert.equal(revoked.hostSummary.text,text);
assert(!revoked.hostSummary.projectUpdates&&!JSON.stringify(revoked).includes(guide.id));
await to.book(target,true);
const unlinked=(await targetOffice.call('role_sync')).guidance;
assert(!JSON.stringify(unlinked).includes(space));
await grant(space,'read',2);
const linked=(await targetOffice.call('role_sync')).guidance;
await attach(1);
const replacement=(await targetOffice.call('role_sync',{knownGuidanceRevision:linked.guidanceRevision})).guidance;
assert.equal(replacement.officeGuidance[0].project.space,next);
assert(!JSON.stringify(replacement).includes(space));
assert(!(await resume()).hostSummary.projectUpdates);
await to.book(target,true);
console.log('PASS project — cross-host direct get, old summaries, byte limits, revocation and same-seat reassignment');

// Older databases can still have enough rooms for more than one recovery
// page. A busy publication feed must not starve access to later rules.
for(let i=0;i<5;i++){
  const officeId='long-'+i;
  await seedHistoricalOffice(graph,{id:officeId,title:officeId,state:'active',expectedRevision:0,
    seats:[{roleId,id:'r'+i,label:'Reviewer'}]},admin);
  await graph.officeRules.manage({action:'save',officeId,expectedRevision:0,
    rules:[{id:'procedure',title:'Procedure',text:'文'.repeat(650),frequency:'balanced'}]},admin);
}
let page=(await targetOffice.call('role_sync')).guidance;
const revision=page.guidanceRevision,firstPage=page.guidanceNextCall.arguments;
const seen=new Set<string>();
for(let i=0;i<6;i++){
  assert.equal(page.guidanceRevision,revision);
  for(const entry of page.officeGuidance){
    assert(!seen.has(entry.officeId));
    seen.add(entry.officeId);
  }
  if(!page.guidanceNextCall)break;
  await publish(next,'New item '+i,'Unrelated to the rules.');
  page=(await targetOffice.call('role_sync',page.guidanceNextCall.arguments)).guidance;
}
assert.equal(seen.size,6);
assert(!(await targetOffice.call('role_sync',{knownGuidanceRevision:revision})).guidance.unchanged);
await grant(next,'none',1);
await assert.rejects(targetOffice.call('role_sync',firstPage),/stale_version/);
console.log('PASS project — publication churn preserves access to later rules, actual access changes invalidate pages');
