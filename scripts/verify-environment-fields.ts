/** Risk-first test of reviewed condition names through actual role MCP. */
import assert from 'node:assert/strict';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {createOwnerMemoryServer} from '../src/role-memory-service.js';
import {organizationPlanSchema} from '../src/core/host-contract.js';
import type {FieldDefinition,Situation} from '../src/core/episodes/model.js';
import type {MemoryDomainRef} from '../src/core/domain.js';
import {testRole} from './helpers/role-fixture.js';
import {toolJson} from './helpers/tool-json.js';

await using f=await testRole();
const {graph,db,admin,host}=f;
const service=createOwnerMemoryServer(graph,{trusted:host});
const cli=new Client({name:'condition-fixture',version:'1'});
const [a,b]=InMemoryTransport.createLinkedPair();
await Promise.all([service.server.connect(a),cli.connect(b)]);
const raw=(name:string,args:Record<string,unknown>={})=>cli.callTool({
  name,arguments:args,_meta:{'ai.opencode/sessionID':'demo'}});
const call=async(name:string,args={})=>toolJson(await raw(name,args),'ok');
const cue='copperwindow';
const search=(situation:Situation=[],extra={})=>call('memory_search',{query:cue,situation,...extra});
const clear=()=>search([],{env:'clear'});
const remember=(situation:Situation,extra={})=>search(situation,{env:'remember',...extra});
const results=(r:any)=>r.results.map((v:any)=>v.id).sort();
const ids=(r:any,...want:string[])=>assert.deepEqual(results(r),want.sort());
const pair=(key:string,value:string)=>({key,value});
const field:FieldDefinition={key:'env.package_source',subject:'构建进程',label:'依赖来源',
  aliases:['env.packageSource','env.镜像'],minutes:5};
const other:FieldDefinition={key:'env.remote.os',subject:'远程目标',label:'系统',aliases:['env.remoteOS'],minutes:45};
const initial=pair(field.key,'internal'),next=pair(field.key,'public'),alias=pair(field.aliases[0],next.value);
const remote=pair(other.key,'mobile');
const domain=await graph.memoryOwners.domain({kind:'agent',id:f.roleId});
const save=async(content:string,d:MemoryDomainRef=domain)=>{
  const {id}=await graph.saveMemory(content,{domain:d});
  const node=await graph.getNodeById(id,{trackAccess:false,context:{domains:[d]}});assert(node);
  const {id:membershipId}=(await graph.getMemberships(id,{activeOnly:true}))[0];
  return {nodeId:id,membershipId,updatedAt:node.updatedAt};
};
const record=async(key:string,content:string,conditions:Situation,cues=[cue],owner=domain,pin?:Awaited<ReturnType<typeof save>>)=>{
  const member=pin??await save(content,owner);
  const point=await graph.manageEpisodes({action:'record',key,cues,conditions,
    reason:'Confirmed by a human against the cited material.',members:[member]},admin);
  return {...point,member};
};
type Point={id:string;revision:number};
const detail=(p:Point)=>graph.manageEpisodes({action:'detail',id:p.id},admin);
const define=(p:Point,term=field,previous=0,actor:typeof admin|typeof host=admin)=>
  graph.manageEpisodes({action:'defineField',id:p.id,expected:p.revision,field:term,confirmed:true,previous},actor);
const revoke=(p:Point,previous:number,key=field.key)=>graph.manageEpisodes({
  action:'revokeField',id:p.id,expected:p.revision,key,previous,confirmed:true},admin);
const audit=(r:any)=>graph.manageEpisodes({action:'receipt',recallId:r.recallId},admin);
const envCount=async()=>(await db.get('SELECT count(*) n FROM role_search_environments')).n;
try{
  const internal=await record('local','Start the mirror before the dependency check.',[initial]);
  const external=await record('remote','Request the vendor signature.',[next]);
  const device=await record('device','Open the device compatibility table.',[remote],['titaniumdesk']);
  const left=internal.member.nodeId,right=external.member.nodeId;
  await remember([initial]);
  ids(await search(),left);
  const unknown=await search([alias]);
  ids(unknown);assert.equal(unknown.environment,'unverified');
  assert.deepEqual(unknown.verifyEnvironment,[field.key]);
  ids(await search());
  assert.equal(await envCount(),0);
  // Do not rewrite an opaque new spelling or create an equivalence based on shape alone.
  ids(await search([alias]));
  ids(await search([next]),right);
  await assert.rejects(define(internal,field,0,host));
  await assert.rejects(define(internal,other));
  await assert.rejects(define(internal,{...field,aliases:['purpose']}));
  await assert.rejects(define(internal,{...field,aliases:[field.key]}));
  await assert.rejects(define(internal,{...field,subject:'password=hidden'}));
  await assert.rejects(define(internal,{...field,aliases:['env.token']}));
  await assert.rejects(define(internal,{...field,aliases:['env.invalid\nlabel']}));
  await assert.rejects(define(internal,{...field,minutes:1441}));
  assert.deepEqual(await define(internal),{version:1});
  await assert.rejects(define(internal));
  await assert.rejects(define(device,{...other,aliases:[field.aliases[1]]}));
  await assert.rejects(define(external,field));
  await define(device,other);
  const reading=await search([alias]);
  ids(reading,right);assert.deepEqual(reading.interpreted,{[alias.key]:field.key});
  assert.equal(reading.assumed,undefined);
  assert.deepEqual((await audit(reading)).situation,[alias]);
  assert.equal((await audit(reading)).paths[0].valid,true);
  ids(await search([pair(field.aliases[1],initial.value)]),left);
  ids(await search([initial,alias]));
  const bad={query:cue,situation:[initial,alias],env:'remember'};
  assert((await raw('memory_search',bad)).isError);
  ids(await search([alias],{env:'once'}));
  ids(await search([alias],{episodes:false}));
  ids(await search([alias],{asOf:'2024-10-10'}));
  assert.equal(await envCount(),0);
  await remember([initial]);
  assert.deepEqual(await define(internal,field,1),{version:1},'unchanged edits preserve the existing edition');
  ids(await search([],{memoryType:'unrelated-type'}));
  ids(await search(),left);
  ids(await search([remote]),left);
  const conflict=await search([alias]);
  ids(conflict,right);assert.equal(conflict.environment,'conflict');
  const held=await search();ids(held);
  assert.deepEqual(held.verifyEnvironment,[field.key]);
  assert.equal((await search()).verifyEnvironment,undefined);
  await remember([alias]);const saved=await search();ids(saved,right);
  assert.deepEqual(saved.assumed,{[field.key]:next.value});
  assert.deepEqual((await audit(saved)).inherited,{assumed:[alias],current:true});
  console.log('PASS fields — unseen correction, literal compatibility, exact alias, conflicts, independent subjects and audit');

  await clear();
  const cold=await search();
  ids(cold);assert.deepEqual(cold.verifyEnvironment,[field.key]);
  assert(!JSON.stringify(cold).includes(initial.value));
  assert(!JSON.stringify(cold).includes(left));
  assert(!JSON.stringify(cold).includes(field.aliases[0]));
  assert.equal((await search()).verifyEnvironment,undefined,'one question per field per task');
  ids(await search([next]),right);
  assert.equal((await search([],{query:'unrelated'})).verifyEnvironment,undefined);
  assert.equal((await search([],{query:'titaniumdesk'})).verifyEnvironment,undefined,'one alternative');
  assert.equal((await search([],{query:'Start the mirror'})).verifyEnvironment,undefined);
  const same=await record('same1','Compare the original seal.',[remote],['jadepetal']);
  await record('same2','',[pair(other.key,'desk')],['jadepetal'],domain,same.member);
  assert.equal((await search([],{query:'jadepetal'})).verifyEnvironment,undefined,'same material');
  for(const value of ['x','y'])await record('both-'+value,'Read the '+value+' itinerary.',
    [pair(other.key,value),pair('purpose','review')],['stonebirch']);
  assert.equal((await search([],{query:'stonebirch'})).verifyEnvironment,undefined,'two unanswered questions');
  const decision=await search([pair('purpose','review')],{query:'stonebirch'});
  assert.deepEqual(decision.verifyEnvironment,[other.key]);
  console.log('PASS fields — one discriminating key, no values, duplicate bundle, other constraints and silence on ordinary hits');

  // An ordinary hit carries no claim about the completeness of the answer.
  // Only a deliberate follow-up can ask which field separates alternatives.
  {
    const query='silverridge';
    const guide=await record('route-a','Check the master manifest.',[initial],[query]);
    await record('route-b','Ask the vendor for a second manifest.',[next],[query]);
    const ordinary=[(await save(query+' inspection log.')).nodeId,(await save(query+' device inventory.')).nodeId];
    const expand=(r:any,supplement:string)=>call('memory_expand',{recallId:r.recallId,supplement});
    const mixed=await search([],{query});
    ids(mixed,...ordinary);assert(!mixed.verifyEnvironment);
    const missing=await expand(mixed,'episode');
    ids(missing);assert.deepEqual(missing.verifyEnvironment,[field.key]);
    assert(!missing.recallId&&!JSON.stringify(missing).includes(initial.value));
    for(const opt of [{env:'once'},{asOf:'2024-09-09'}]){
      const separate=await search([],{query,...opt});
      assert(!(await expand(separate,'episode')).verifyEnvironment);
    }
    await remember([initial]);
    const root=await search([],{query,limit:1});
    const tail=await expand(root,'auto');
    assert.deepEqual([...results(root),...results(tail)].sort(),ordinary.sort());
    assert(!tail.assumed);
    const extra=await expand(root,'auto');
    ids(extra,guide.member.nodeId);
    assert.deepEqual(extra.assumed,{[field.key]:initial.value});
    assert.equal((await call('memory_get',{nodeId:guide.member.nodeId})).content,extra.results[0].content);
    ids(await expand(root,'auto'));
    const direct=await search([],{query,limit:1});
    ids(await expand(direct,'episode'),guide.member.nodeId);
    const remaining=await expand(direct,'next');
    assert.deepEqual([...results(direct),...results(remaining)].sort(),ordinary);
    await clear();
    console.log('PASS fields — explicit check after ordinary results, exhausted tail, reopen and reverse order');
  }

  const attempt=async(name:string,value:string,changed=false)=>{
    const action=(tool:string,args:object)=>call('memory_action',{tool,arguments:args});
    const task=await action('memory_task_create',{key:name,goal:name,start:true});
    const ask=await search([pair('env.sourceLabel',value)]);
    assert.deepEqual(ask.verifyEnvironment,[field.key]);
    const follow=await search([pair(field.key,value),...changed?[pair('purpose','different')]:[]]);
    ids(follow,value===initial.value?left:right);
    await action('memory_continuity_task',{key:'end-'+name,reason:'verified',
      task:{id:task.taskId,title:name,expectedRevision:task.revision,status:'done',progress:'checked'}});
    return {ask:ask.recallId,follow:follow.recallId};
  };
  const proposals=async()=>(await detail(internal)).fields[0].repairs;
  await attempt('first',initial.value);
  const a1=await attempt('second',initial.value);
  assert.equal(await proposals(),undefined,'equal values under two names are insufficient');
  await attempt('changed',next.value,true);
  assert.equal(await proposals(),undefined,'an additional correction confounds the retry');
  const a2=await attempt('fourth',next.value);
  assert.deepEqual(await proposals(),[{name:'env.sourceLabel',tasks:3,examples:[a2,a1]}]);
  ids(await search([pair('env.sourceLabel',next.value)]));
  await db.run('DELETE FROM episode_reads WHERE id=?',[a2.ask]);
  assert.equal(await proposals(),undefined,'unavailable evidence invalidates a hint');
  console.log('PASS fields — independent multi-value repairs, no automatic synonym, no reissue after erasure');

  await remember([initial,remote]);
  const both=await search();ids(both,left);
  const stamp=async()=>(await db.get('SELECT observed_at FROM role_search_environments')).observed_at;
  const original=await stamp();
  ids(await search([],{query:'titaniumdesk'}),device.member.nodeId);
  assert.equal(await stamp(),original);
  await db.run('UPDATE role_search_environments SET observed_at=observed_at-300001');
  ids(await search());
  assert.equal((await audit(both)).inherited?.current,false);
  ids(await search([],{query:'titaniumdesk'}),device.member.nodeId);
  await clear();
  await define(internal,{...field,minutes:0},1);
  assert((await raw('memory_search',{query:cue,env:'remember',situation:[alias]})).isError);
  ids(await remember([alias,remote]),right);
  ids(await search());ids(await search([],{query:'titaniumdesk'}),device.member.nodeId);
  await clear();
  await define(internal,{...field,sourceContext:'project-id'},2);
  ids(await search([alias]));
  ids(await search([alias],{sourceContext:'project-id'}),right);
  ids(await search([alias],{sourceContext:'another'}));
  await remember([alias],{sourceContext:'project-id'});
  ids(await search([],{sourceContext:'another'}));
  ids(await search([],{sourceContext:'project-id'}),right);
  await clear();
  await define(internal,field,3);
  console.log('PASS fields — per-key non-sliding expiry, zero reuse and exact project scope');

  const longCue='planetaryindex';
  const direct=await save(longCue+' reference document');
  const extra=await record('extra','Secondary field procedure.',[next],[longCue]);
  const expand=(r:any)=>call('memory_expand',{recallId:r.recallId,supplement:'episode'});
  const base=await search([alias],{query:longCue});ids(base,direct.nodeId);
  const more=await expand(base);ids(more,extra.member.nodeId);
  assert.deepEqual(more.interpreted,{[alias.key]:field.key});
  const old=await search([alias],{query:longCue});
  await remember([alias]);
  const carried=await search();
  const present=graph.memoryOwners.present;
  try{
    graph.memoryOwners.present=async function(...args){
      await revoke(internal,4);return present.apply(this,args);
    };
    assert((await raw('memory_search',{query:cue,situation:[alias]})).isError,'revoked during delivery');
  }finally{graph.memoryOwners.present=present;}
  assert.equal((await audit(carried)).inherited?.current,false);
  await define(internal,field,5);
  ids(await expand(old));
  ids(await search());
  ids(await search([alias]),right);
  assert.equal((await audit(reading)).paths[0].valid,false);
  const before=await search([alias]);
  await graph.manageEpisodes({action:'review',decision:'retire',id:internal.id,expected:internal.revision},admin);
  ids(await search([alias]));ids(await search([next]),right);
  assert.equal((await audit(before)).paths[0].valid,false);
  assert.equal((await detail(internal)).fields[0].current,false);
  console.log('PASS fields — directed follow-up, in-flight revocation, edition fencing and source retirement');

  // A curator can point to a passage and propose names. A plan, an
  // occurrence approval and a vocabulary decision are three distinct acts.
  const proposal:FieldDefinition={key:'env.dispatch.lane',subject:'出库处',label:'复秤通道',aliases:['env.复秤'],minutes:20};
  const quoted='Use a second scale when the dispatch lane is violet.';
  const pin=await save(quoted);
  const evidence=await save('Keep the original slip after the second measurement.');
  const membershipIds=[pin.membershipId,evidence.membershipId];
  const job=await graph.claimOrganizationJob({domain,membershipIds});assert(job?.allowEpisodeSuggestions);
  const request={kind:'suggest_episode' as const,use:'skill' as const,cues:['amethystring'],reason:'Only one lane needs another measurement.',
    membershipIds:[pin.membershipId],conditions:[pair(proposal.key,'violet')],fields:[proposal],
    evidence:[{role:'condition' as const,quote:quoted}]};
  for(const patch of [{fields:[other]},{fields:[proposal,proposal]},{evidence:[{...request.evidence[0],quote:'invented'}]}]){
    await assert.rejects(graph.validateOrganizationPlan(job.id,{operations:[{...request,...patch}]}));
  }
  const plan=organizationPlanSchema.parse({operations:[request]});
  await graph.validateOrganizationPlan(job.id,plan);
  const report=await graph.commitOrganizationPlan(job.id,plan);
  assert.deepEqual(await graph.commitOrganizationPlan(job.id,plan),report);
  const ep=report.suggestedEpisodeIds![0];
  const pending=await graph.manageEpisodes({action:'detail',id:ep},admin);
  assert.deepEqual(pending.fields,[{key:proposal.key,version:0,proposal,current:false}]);
  assert.equal(pending.members[0].quote,quoted);
  await assert.rejects(define(pending.point,proposal));
  await graph.manageEpisodes({action:'review',id:ep,decision:'approve',expected:pending.point.revision},admin);
  const current=await detail(pending.point);
  const proposed=[pair(proposal.aliases[0],'violet')],run=()=>search(proposed,{query:'amethystring'});
  ids(await run());
  await define(current.point,proposal);
  ids(await run(),pin.nodeId);
  assert((await detail(current.point)).fields[0].current);
  const prior=await run();
  await graph.editMemory(pin.nodeId,{content:'Updated the dispatch procedure.',expectedUpdatedAt:pin.updatedAt,
    reason:'New procedure',context:{domains:[domain]}});
  ids(await run());
  assert.equal((await audit(prior)).paths[0].valid,false);
  assert.equal((await detail(current.point)).fields[0].current,false);
  console.log('PASS fields — exact evidence, separate operator approval and source invalidation after edits');

  await clear();
  const bound=async(id:string)=>{
    await graph.roles.configureOffice({id,title:'Office '+id,state:'active',expectedRevision:0,
      seats:[{id:'seat-'+id,agentId:'host',roleId:f.roleId,label:'reviewer'}]},admin);
    return graph.memoryOwners.domain({kind:'office',id});
  };
  const alpha=await bound('alpha');
  await graph.roles.configureOffice({id:'beta',title:'Beta',state:'active',expectedRevision:0,seats:[]},admin);
  const beta=await graph.memoryOwners.domain({kind:'office',id:'beta'});
  const shared='env.route',nameA='env.site.entrance',nameB='env.computer.upstream',value='east';
  const fieldA={...field,key:nameA,aliases:[shared],subject:'馆区',label:'入口'};
  const fieldB={...field,key:nameB,aliases:[shared],subject:'传输程序',label:'上游节点'};
  const places=['lindenchord'];
  const noteA=await record('a','Pick up the numbered visitor card.',[pair(nameA,value)],places,alpha);
  const noteB=await record('b','Verify receiver synchronization.',[pair(nameB,value)],places,domain);
  const trap=await record('trap','Restricted to the private procedure.',[pair(nameA,value)],places,domain);
  const hidden=await record('hidden','Restricted to an unrelated office.',[pair(nameB,value)],places,beta);
  await define(hidden,fieldB);
  const context=[pair(shared,value)],bothOffices={query:places[0]};
  const office=(officeId:string)=>({...bothOffices,officeId});
  await define(noteA,fieldA);
  ids(await search(context,bothOffices),noteA.member.nodeId);
  assert((await raw('memory_search',{...office('beta'),situation:context})).isError);
  ids(await search([pair(nameA,value)],bothOffices),noteA.member.nodeId,trap.member.nodeId);
  await remember(context,bothOffices);
  ids(await search([],bothOffices),noteA.member.nodeId);
  await define(noteB,fieldB);
  ids(await search(context,bothOffices));
  ids(await search([],bothOffices));
  ids(await search(context,office('alpha')),noteA.member.nodeId);
  ids(await search([pair(nameB,value)],bothOffices),noteB.member.nodeId);
  await remember(context,office('alpha'));
  ids(await search([],bothOffices));
  ids(await search([],office('alpha')),noteA.member.nodeId);
  const off=process.env.MINDPOND_USAGE_CONTEXT;
  process.env.MINDPOND_USAGE_CONTEXT='off';
  try{
    ids(await search(context,office('alpha')));
    ids(await search([],office('alpha')));
    ids(await search([pair(nameA,value)],office('alpha')),noteA.member.nodeId);
  }finally{if(off===undefined)delete process.env.MINDPOND_USAGE_CONTEXT;else process.env.MINDPOND_USAGE_CONTEXT=off;}
  await clear();
  await graph.manageEpisodes({action:'review',decision:'forget',id:noteA.id,expected:noteA.revision},admin);
  assert.equal(await db.get('SELECT 1 FROM episode_fields WHERE episode=?',[noteA.id]),undefined);
  assert.deepEqual(await db.all('PRAGMA foreign_key_check'),[]);
  assert.equal((await db.get('PRAGMA quick_check')).quick_check,'ok');
  console.log('PASS fields — offices, collisions, explicit selection, privacy opt-out and physical deletion');
}finally{await cli.close();await service.close();}
