/** Exercise actual Office + Memory transports and SQLite receipts. No LLM. */
import assert from 'node:assert/strict';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {createMemoryMcpServer} from '../src/mcp-service.js';
import {createOwnerMemoryServer} from '../src/role-memory-service.js';
import {testRole} from './helpers/role-fixture.js';
import {toolJson} from './helpers/tool-json.js';

const cleanups:Array<()=>Promise<void>>=[];
async function connect(service:ReturnType<typeof createOwnerMemoryServer>|ReturnType<typeof createMemoryMcpServer>){
  const client=new Client({name:'stateful-test',version:'1'});
  cleanups.push(async()=>{await client.close();await service.close();});
  const [a,b]=InMemoryTransport.createLinkedPair();
  await Promise.all([service.server.connect(a),client.connect(b)]);
  const raw=(name:string,args:Record<string,unknown>={},chat='demo',extra={})=>client.callTool({
    name,arguments:args,_meta:{'ai.opencode/sessionID':chat,...extra}});
  const call=async(...args:Parameters<typeof raw>)=>toolJson(await raw(...args),'ok');
  return {call,raw};
}

await using f=await testRole();
const {graph,db,admin,host}=f;
const memory=await connect(createOwnerMemoryServer(graph,{trusted:host}));
const office=await connect(createMemoryMcpServer(graph,{trusted:host,officeCatalog:'compact'}));
const {call,raw}=memory;
const purpose={key:'purpose',value:'test release'};
const stable={key:'environment',value:'build room'};
const other={...stable,value:'preflight room'};
const level={key:'env.packages',value:'offline'};
const query='copperwindow';
const search=(args={})=>call('memory_search',{query,...args});
const profile=[stable,level];
const store=async()=>{
  const r=await call('memory_brief',{task:'Prepare',situation:[purpose,...profile],env:'remember'});
  assert.equal(r.environment,'remembered');return r;
};
const record=async(key:string,content:string,cue:string,conditions=profile)=>{
  const {id}=await call('memory_save',{idempotencyKey:key,content});
  const {updatedAt}=await call('memory_get',{nodeId:id});
  const {id:membershipId}= (await graph.getMemberships(id,{activeOnly:true}))[0];
  const episode=await graph.manageEpisodes({action:'record',key,cues:[cue],reason:'A checked trigger',
    members:[{nodeId:id,updatedAt,membershipId}],conditions},admin);
  return {id,episode};
};
const count=async()=> (await db.get('SELECT count(*) n FROM role_search_environments')).n;
try{
  const a=await record('tools','Bring the internal mirror up to date.',query);
  const b=await record('tools-b','Use the staging registry.',query,[other]);
  const ids=(r:any)=>r.results.map((v:any)=>v.id);
  assert.deepEqual(ids(await search()),[]);
  assert.deepEqual(ids(await search({situation:profile})),[a.id]);
  assert.deepEqual(ids(await search()),[],'ordinary searches never start a profile');
  const seed=await store();
  assert.equal(await count(),1);
  const hit=await search();
  assert.deepEqual(ids(hit),[a.id]);
  assert.deepEqual(hit.assumed,{'env.packages':'offline',environment:'build room'});
  assert.equal(hit.results[0].assumed,undefined);
  assert.equal(hit.results[0].episodeUse,'check_conditions');
  const trace=await graph.manageEpisodes({action:'receipt',recallId:hit.recallId},admin);
  assert.deepEqual(trace.situation,[],'prior facts are not explicit conditions on this receipt');
  assert.equal(trace.paths[0].canVote,false);
  assert.equal(trace.inherited?.current,true);
  assert.deepEqual(trace.inherited.assumed,[level,stable]);
  const ledger=graph['episodes'];
  const delivery=await ledger.receipt(hit.recallId);
  assert.equal(delivery.envRef,seed.recallId);
  assert(!delivery.scope.includes(seed.recallId));
  assert(!delivery.routes.includes(level.key)&&!delivery.routes.includes(level.value));
  assert.deepEqual(ids(await search({episodes:false})),[]);
  assert.deepEqual(ids(await search({asOf:'2022-12-31'})),[]);
  const events='memory_event_search';
  const eventSpec=await call('memory_action',{tool:events,describe:true});
  assert(!('env' in eventSpec.inputSchema.properties));
  const archive=await call('memory_action',{tool:events,arguments:{query,situation:[other]}});
  assert.equal(archive.environment,undefined);
  assert.equal(archive.assumed,undefined);
  assert.deepEqual(ids(await search()),[a.id],'source-only queries cannot change the live role environment');
  assert.deepEqual(ids(await search({sourceContext:'another project'})),[]);
  assert.deepEqual(ids(await search({env:'once'})),[]);
  assert.deepEqual(ids(await search({env:'once',situation:[other]})),[b.id]);
  assert.deepEqual(ids(await search()),[a.id]);
  const known=await search({situation:profile});
  assert.deepEqual(ids(known),[a.id]);
  assert.equal(known.assumed,undefined);
  const partial=await search({situation:[level]});
  assert.deepEqual(partial.assumed,{environment:'build room'});
  const inspected=await graph.manageEpisodes({action:'receipt',recallId:partial.recallId},admin);
  assert.deepEqual(inspected.inherited?.assumed,[stable]);
  assert.deepEqual(ids(await call('memory_action',{tool:'memory_brief',arguments:{task:query}})),[a.id]);
  assert.deepEqual(ids(await call('memory_search',{query},'other-chat')),[]);
  assert((await raw('memory_search',{query,env:'remember',situation:profile},'other-chat')).isError);
  assert((await raw('memory_search',{query,env:'remember',situation:[purpose]})).isError);
  assert.equal((await search({query:'internal mirror'})).assumed,undefined);
  assert.deepEqual(ids(await search({query:'internal mirror'})),[a.id]);
  console.log('PASS role search — opt-in, exact subset, explicit priority, documents, bypass, owner and context');

  const direct=await search({situation:[other]});
  assert.deepEqual(ids(direct),[b.id]);
  assert.equal(direct.environment,'conflict');
  assert.equal((await search({query:'noevidencehere'})).verifyEnvironment,undefined);
  assert.equal((await search({query:'internal mirror'})).verifyEnvironment,undefined);
  assert.equal((await search({env:'once'})).verifyEnvironment,undefined);
  const question=await search();
  assert.deepEqual(ids(question),[]);
  assert.deepEqual(question.verifyEnvironment,['environment']);
  assert(!JSON.stringify(question).includes(other.value));
  assert(!JSON.stringify(question).includes(b.id));
  assert.equal((await search()).verifyEnvironment,undefined);
  assert.deepEqual(ids(await call('memory_expand',{recallId:question.recallId,supplement:'episode'})),[]);
  await search({situation:[other]});await search({situation:[other],query:'another reminder'});
  assert.deepEqual(ids(await search()),[],'no independent task evidence');
  await store();
  await office.call('role_sync',{includeGuidance:false});
  await office.call('role_sync',{afterTaskChange:0});
  assert.deepEqual(ids(await search()),[a.id]);
  await office.call('role_sync');
  assert.deepEqual(ids(await search()),[]);
  assert.equal(await count(),0);
  await store();
  const cleared=await search({env:'clear'});
  assert.equal(cleared.environment,'cleared');
  assert.deepEqual(ids(cleared),[]);
  assert.deepEqual(ids(await search()),[]);
  assert.equal(await count(),0);
  assert(seed.recallId);
  console.log('PASS role search — conflict, polling, full recovery, clear');

  const action=(tool:string,args:object)=>call('memory_action',{tool,arguments:args});
  const start=(key:string)=>action('memory_task_create',{key,goal:key,start:true});
  const end=(t:any,title:string)=>action('memory_continuity_task',{key:'end-'+title,reason:'verified',
    task:{id:t.taskId,title,expectedRevision:t.revision,status:'done',progress:'checked'}});
  await store();
  const t1=await start('check-1');
  const conflict=await search({situation:[other]});
  assert.equal(conflict.environment,'conflict');
  assert.deepEqual(ids(await search()),[]);
  await search({situation:[other],query:'different wording'});
  assert.deepEqual(ids(await search()),[]);
  await end(t1,'check-1');
  const t2=await start('check-2');
  const confirmed=await search({situation:[other]});
  assert.equal(confirmed.environment,'confirmed');
  assert.deepEqual(ids(await search()),[b.id]);
  await end(t2,'check-2');
  const another=await connect(createOwnerMemoryServer(graph,{trusted:host}));
  assert.deepEqual(ids(await another.call('memory_search',{query})),[b.id]);
  assert.notEqual(t1.uid,t2.uid);
  console.log('PASS role search — two independently registered tasks correct the profile across clients');

  // A change reported outside work may suspend but cannot count as one of
  // the two registered tasks. Extra env.* fields were never opted in.
  await store();
  const foreign={key:'env.temporary',value:'temporary tool'};
  const replacement=[other,foreign];
  const unrelated='particularscope';
  await record('one-off','Apply the provisional configuration.',unrelated,[foreign]);
  assert.equal((await search({situation:replacement})).environment,'conflict');
  for(const name of ['first-witness','second-witness']){
    const task=await start(name);
    const reply=await search({situation:[purpose,...replacement]});
    const second=name==='second-witness';
    assert.equal(reply.environment,second?'confirmed':'conflict');
    assert.deepEqual(ids(await search()),second?[b.id]:[]);
    await end(task,name);
  }
  assert.deepEqual(ids(await search({query:unrelated})),[]);
  assert.deepEqual((await search()).assumed,{environment:other.value});
  console.log('PASS role search — no promotion of unregistered work or unapproved environment keys');

  const directNote='immutablebrand';
  const anchor=await call('memory_save',{content:directNote+' deployment steps',idempotencyKey:'base-doc'});
  await record('fallback','Different route via service book.',directNote);
  await store();
  const original=await search({query:directNote});
  assert.deepEqual(ids(original),[anchor.id]);
  const expand=(r:any)=>call('memory_expand',{recallId:r.recallId,supplement:'episode'});
  const extra=await expand(original);
  assert.deepEqual(extra.assumed,{'env.packages':'offline',environment:'build room'});
  const old=await search({query:directNote});
  await search({situation:[other]});
  assert.deepEqual(ids(await expand(old)),[]);
  await store();
  assert.deepEqual(ids(await expand(old)),[],'re-confirmation must not revive an old continuation');
  const fresh=await search({query:directNote});
  assert.equal((await expand(fresh)).results.length,1);
  console.log('PASS role search — original priority, evidence supplements and stale receipt protection');

  const forget={action:'forgetEnvironment',recallId:hit.recallId,confirmed:true} as const;
  assert.deepEqual(await graph.manageEpisodes(forget,admin),{forgotten:false},'stale inspector did not clear replacement');
  assert.equal(await count(),1);
  const active={...forget,recallId:extra.recallId};
  assert.deepEqual(await graph.manageEpisodes(active,admin),{forgotten:false});
  const now={...forget,recallId:(await search()).recallId};
  await assert.rejects(graph.manageEpisodes(now,host));
  assert.deepEqual(await graph.manageEpisodes(now,admin),{forgotten:true});
  assert.deepEqual(await graph.manageEpisodes(now,admin),{forgotten:false});
  assert.deepEqual(ids(await search()),[]);
  const oldData=await graph.manageEpisodes({action:'receipt',recallId:now.recallId},admin);
  assert.deepEqual(oldData.inherited,{current:false,assumed:[level,stable]});
  console.log('PASS role search — manager can stop the observed version without changing history');

  const before=await store();
  const live=await search();
  assert((await raw('memory_search',{query,env:'remember',situation:[{key:'env.token',value:'do-not-keep'}]})).isError);
  assert((await raw('memory_search',{query,env:'clear',cursor:'invalid'})).isError);
  await call('memory_use_report',{reportId:'unused',recallId:live.recallId,task:'Look up a new problem',outcome:'completed',
    observations:[{memoryId:a.id,disposition:'rejected',reason:'Different symptom'}]});
  assert.deepEqual(ids(await search()),[a.id]);
  assert.equal((await db.get('SELECT basis FROM role_search_environments')).basis,before.recallId);
  await db.run('DELETE FROM memory_usage_context WHERE seq=(SELECT seq FROM memory_usage_items WHERE recall_id=?)',[before.recallId]);
  assert.equal(await count(),0);
  assert.deepEqual(ids(await search()),[]);
  assert.equal((await graph.manageEpisodes({action:'receipt',recallId:live.recallId},admin)).inherited,undefined);
  console.log('PASS role search — rejected recall is not drift, invalid inputs, privacy cascade');

  const report=(r:any,reportId:string)=>call('memory_use_report',{reportId,recallId:r.recallId,
    task:'Check the assumed work site',outcome:'unknown',envMismatch:true,
    observations:[{memoryId:a.id,disposition:'unassessed',reason:'Host confirmed another work site'}]});
  await store();
  const outdated=await search();
  await store();
  assert.equal((await report(outdated,'stale-scope')).environmentCleared,false);
  assert.equal((await report(await search({situation:profile}),'no-assumption')).environmentCleared,false);
  const mismatch=await search();
  const observedMismatch=await report(mismatch,'new-site');
  assert.equal(observedMismatch.environmentCleared,true);
  assert.deepEqual(observedMismatch.signals,[]);
  assert.deepEqual(ids(await search()),[]);
  const newSetup=await store();
  assert.deepEqual(await report(mismatch,'new-site'),observedMismatch);
  assert.equal((await db.get('SELECT basis FROM role_search_environments')).basis,newSetup.recallId);
  console.log('PASS role search — mismatch report is scoped to its assumed receipt, atomic and idempotent');

  await store();
  const observed=async()=>(await db.get('SELECT observed_at FROM role_search_environments')).observed_at;
  const when=await observed();
  await search();
  assert.equal(await observed(),when);
  await db.run('UPDATE role_search_environments SET observed_at=observed_at-86400000');
  assert.equal((await search()).environment,'expired');
  assert.equal(await count(),0);
  await store();
  await db.run('UPDATE role_search_environments SET observed_at=observed_at+60000');
  assert.deepEqual(ids(await search()),[]);
  assert.equal(await count(),0);
  await store();
  const usage=process.env.MINDPOND_USAGE_CONTEXT;
  process.env.MINDPOND_USAGE_CONTEXT='off';
  try{
    assert.deepEqual(ids(await search()),[]);
    assert((await raw('memory_search',{query,situation:profile,env:'remember'})).isError);
    assert.equal((await search({env:'clear'})).environment,'cleared');
    assert.equal(await count(),0);
  }finally{if(usage===undefined)delete process.env.MINDPOND_USAGE_CONTEXT;else process.env.MINDPOND_USAGE_CONTEXT=usage;}
  console.log('PASS role search — non-sliding expiry, clock rollback and recording opt-out');

  const paged='steppedpages';
  await record('step-one','Read source number one.',paged);
  await record('step-two','Read source number two.',paged);
  await store();
  const page={query:paged,limit:1};
  const first=await search(page);
  assert(first.nextCursor);
  assert.equal((await search({...page,cursor:first.nextCursor})).results.length,1);
  await store();
  assert((await raw('memory_search',{...page,cursor:first.nextCursor})).isError);
  console.log('PASS role search — replacing identical facts still invalidates assumption-dependent pagination');

  const present=graph.memoryOwners.present;
  try{
    graph.memoryOwners.present=async function(...args){
      await office.call('role_sync');
      return present.apply(this,args);
    };
    assert((await raw('memory_search',{query})).isError,'concurrent full sync fences an assumed hit');
    assert((await raw('memory_search',{query,situation:profile,env:'remember'})).isError,'and an in-flight setup');
    assert.equal(await count(),0);
  }finally{graph.memoryOwners.present=present;}
  await store();
  await db.exec(`CREATE TEMP TRIGGER reject_read BEFORE INSERT ON memory_recalls
    BEGIN SELECT RAISE(ABORT,'test delivery failure'); END;`);
  try{assert((await raw('memory_search',{query,env:'clear'})).isError);}
  finally{await db.exec('DROP TRIGGER reject_read');}
  assert.deepEqual(ids(await search()),[a.id]);
  console.log('PASS role search — concurrent sync and failed delivery cannot resurrect or clear a profile');

  for(let i=0;i<17;i++)await search({env:'remember',situation:profile,sourceContext:'work-'+i});
  assert.equal(await count(),16);
  assert.deepEqual(ids(await search({sourceContext:'work-0'})),[]);
  assert.deepEqual(ids(await search({sourceContext:'work-16'})),[a.id]);
  const cfg=(await graph.manageEpisodes({action:'status'},admin)).settings;
  await graph.manageEpisodes({action:'configure',enabled:false,capture:false,hops:cfg.hops,
    halfLifeDays:cfg.halfLifeDays,expected:cfg.revision},admin);
  assert.equal(await count(),0);
  assert((await raw('memory_search',{query,situation:profile,env:'remember'})).isError);
  console.log('PASS role search — bounded profiles, isolation and disable');

  assert.deepEqual(await db.all('PRAGMA foreign_key_check'),[]);
  assert.equal((await db.get('PRAGMA quick_check')).quick_check,'ok');
}finally{for(const close of cleanups.reverse())await close();}
