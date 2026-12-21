import assert from 'node:assert/strict';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {createOwnerMemoryServer} from '../src/role-memory-service.js';
import {toolJson} from './helpers/tool-json.js';
import {memoryAccess} from '../src/core/memory-access.js';
import {testRole} from './helpers/role-fixture.js';
import {approveKnowledge} from './helpers/knowledge-review.js';
import type {FieldDraft,FieldSource} from '../src/core/knowledge-policy.js';
import {repeatThreshold} from '../src/core/knowledge-policy.js';

{
  await using fixture=await testRole();
  const {graph,admin,host,roleId,db}=fixture,review=graph.knowledgeReview;
  const service=createOwnerMemoryServer(graph),client=new Client({name:'review-fixture',version:'1'});
  const [serverTransport,remote]=InMemoryTransport.createLinkedPair();
  await Promise.all([service.server.connect(serverTransport),client.connect(remote)]);
  await using _cleanup={async [Symbol.asyncDispose](){await client.close();await service.server.close();}};
  const mcp=async(name:string,args:Record<string,unknown>={},session='demo',expect:'ok'|'error'='ok')=>
    toolJson(await client.callTool({name,arguments:args,_meta:{'ai.opencode/sessionID':session}}),expect);
  const curatorTool=(args:Record<string,unknown>,session='demo',expect:'ok'|'error'='ok')=>
    mcp('memory_action',{tool:'memory_curator',arguments:args},session,expect);
  const role='role:'+roleId,office='office:lab',project='project:quality';
  const actor={kind:'agent' as const,id:roleId},chat={access:memoryAccess(graph,actor,undefined),guard:async()=>{}};
  const manage=(action:string,data:object={}):Promise<any>=>review.manage({action,...data},admin);
  const use=(action:string,data:object={})=>graph.knowledge.run({action,...data},undefined,chat);
  const direct=(action:string,data:object={})=>graph.knowledge.run({action,...data},admin);
  const sources=async(space:string):Promise<FieldSource[]> => (await manage('sources',{space})).sources;
  const inspect=(reviewId:string)=>manage('detail',{id:reviewId});
  const decide=async(reviewId:string,decision='approve',note='')=>{
    const row=await inspect(reviewId);
    return manage('decide',{id:row.id,signature:row.signature,decision,note});
  };
  await graph.offices.configureProject({id:'quality',title:'Quality',members:['host'],enabled:true,expectedRevision:0},admin);
  await graph.roles.configureOffice({id:'lab',title:'Lab',projectId:'quality',state:'active',expectedRevision:0,
    seats:[{roleId,id:'qa',label:'QA',role:'member'}]},admin);
  await direct('grant',{space:project,roleId,level:'maintain',expectedRevision:0});
  await assert.rejects(review.manage({action:'list'},host),/scope_denied/);
  await assert.rejects(use('decide',{}));
  await assert.rejects(use('save',{space:office,approved:true}));
  await assert.rejects(use('observe',{space:office,key:'bad',observation:{
    topic:'feature',title:'Clarify',detail:'Wrong scope',condition:'Example'}}),/Topic/);
  assert.deepEqual((await use('policy',{space:project})).kinds,['skill','knowledge']);
  assert.deepEqual((await use('policy',{space:role})).kinds,['skill','knowledge','rule']);

  const proposal={space:project,kind:'knowledge',title:'Package monitor',body:'Reads workspace state',expectedRevision:0,key:'new'};
  const pending=await use('save',proposal);
  assert.deepEqual(await use('save',proposal),pending);
  await assert.rejects(use('save',{...proposal,body:'changed'}),/idempotency_conflict/);
  assert(!(await use('list',{space:project})).assets.length);
  assert.equal((await use('review_status',{space:project,id:pending.reviewId})).state,'pending');
  await assert.rejects(use('review_status',{space:role,id:pending.reviewId}),/scope_denied/);
  await assert.rejects(manage('decide',{id:pending.reviewId,decision:'approve',signature:'x'.repeat(64)}),/stale_version/);
  await direct('grant',{space:project,roleId,level:'none',expectedRevision:1});
  await assert.rejects(decide(pending.reviewId),/scope_denied/);
  await direct('grant',{space:project,roleId,level:'maintain',expectedRevision:2});
  await assert.rejects(decide(pending.reviewId),/stale_version/);
  await decide(pending.reviewId,'reject','Recheck the changed scope');
  assert.equal((await use('review_status',{space:project,id:pending.reviewId})).state,'rejected');
  const pub=await approveKnowledge(graph,admin,await use('save',{...proposal,key:'new-grant'}));
  const edit=await use('save',{...proposal,id:pub.id,expectedRevision:1,key:'edit',body:'New release'});
  assert.equal((await use('get',{space:project,id:pub.id})).body,proposal.body);
  await direct('save',{...proposal,id:pub.id,expectedRevision:1,body:'Human correction'});
  await assert.rejects(decide(edit.reviewId),/stale_version/);
  await assert.rejects(use('withdraw',{space:project,id:pub.id,expectedRevision:2}),/scope_denied/);
  const observation={topic:'module',title:'Index',detail:'Index resolves mounted packages.',condition:'Version 4 only'};
  const note=await use('observe',{space:project,key:'module',observation});
  assert.deepEqual(await use('observe',{space:project,key:'module',observation}),note);
  assert.equal(note.published,false);
  assert(!(await use('list',{space:project,query:'mounted'})).assets.length);
  assert((await sources(project)).some(s=>s.type==='observation'&&s.text.includes('mounted')));
  assert(!(await sources(office)).some(s=>s.text.includes('mounted')));
  console.log('PASS scope topics, scoped observations, pending isolation, rejection, exact version, revoked and replaced grants');

  const scriptBody='print("Verify the script source stays private")';
  const script=await graph.scripts.run({action:'save',officeId:'lab',filename:'verify.py',language:'Python',
    usage:'verify.py --dry-run',description:'Show changes before applying them.',content:scriptBody,expectedRevision:0,key:'script'},admin);
  const scriptSource=(await sources(office)).find(s=>s.type==='script')!;
  assert(scriptSource&&!JSON.stringify(scriptSource).includes('Verify the script source'));
  assert(!(await sources(project)).some(s=>s.id===scriptSource.id),'a project does not inherit an office script');
  assert(!(await sources(role)).some(s=>s.id===scriptSource.id));
  await graph.roles.observeChat(host);
  const grant=async()=>{
    const status=await graph.curation.status(),choice=status.choices.find(c=>c.roleId===roleId);
    assert(choice);
    return graph.curation.configure(status.revision,{binding:choice.binding,epoch:choice.epoch});
  };
  const assign=async(space:string,...items:FieldSource[])=>manage('assign',{space,revision:(await graph.curation.status()).revision,
    pins:items.map(({id,fingerprint})=>({id,fingerprint}))});
  await assert.rejects(assign(office,scriptSource),/scope_denied/);
  const targeted=await graph.curation.status(),chatChoice=targeted.choices.find(c=>c.roleId===roleId)!;
  const chosenJob=await manage('assign',{space:office,pins:[{id:scriptSource.id,fingerprint:scriptSource.fingerprint}],
    revision:targeted.revision,target:{binding:chatChoice.binding,epoch:chatChoice.epoch}});
  const chatFence=chatChoice.binding+':'+chatChoice.epoch;
  const limited=await review.curator(roleId,chatFence,{action:'field_next'},chat.guard);
  assert.equal(limited.jobId,chosenJob.jobId);
  assert.match((await mcp('memory_identity')).fieldAssignment,/field_next/);
  assert.match((await mcp('memory_brief',{task:'List tasks'})).fieldAssignment,/field_next/);
  assert.equal((await curatorTool({action:'field_next'})).jobId,chosenJob.jobId);
  await curatorTool({action:'list'},'demo','error');
  await curatorTool({action:'field_next'},'another-chat','error');
  await mcp('memory_action',{tool:'memory_knowledge',arguments:{action:'approve',id:chosenJob.jobId}},'demo','error');
  await mcp('memory_action',{tool:'memory_curator',arguments:{action:'field_propose',jobId:chosenJob.jobId,approved:true}},'demo','error');
  assert(await review.hint(roleId,chatFence,chat.guard));
  assert.equal(await review.hint(roleId,'unknown:2',chat.guard),undefined);
  assert.equal((await graph.curation.status()).selected,null);
  await assert.rejects(graph.curation.role(roleId,chatFence,{action:'list'},chat.guard),/scope_denied/);
  await manage('cancel',{jobId:chosenJob.jobId});
  assert.equal((await mcp('memory_identity')).fieldAssignment,undefined);
  await assert.rejects(review.curator(roleId,chatFence,{action:'field_next'},chat.guard),/scope_denied/);
  const grant1=await grant();
  const fence=grant1.selected!.binding+':'+grant1.selected!.epoch;
  const curate=(action:string,data:object={}):Promise<any>=>review.curator(roleId,fence,{action,...data},chat.guard);
  await assert.rejects(assign(project,scriptSource),/stale_version/);
  await assign(office,scriptSource);
  await assert.rejects(review.curator(roleId,'other:1',{action:'field_next'},chat.guard),/scope_denied/);
  const job=await curate('field_next');
  assert.deepEqual(job.sources,[scriptSource]);
  assert(!JSON.stringify(job).includes('Verify the script source'));
  await graph.curation.configure((await graph.curation.status()).revision,null);
  await assert.rejects(curate('field_next'),/scope_denied/);
  await grant();
  assert.equal((await curate('field_next')).done,true,'revoked batches stay revoked');
  const bundle=await assign(office,scriptSource);
  const skill:FieldDraft={kind:'skill',topic:'script',title:'Preview changes',condition:'Lab only',
    content:'Use verify.py --dry-run',check:'Read the proposed changes',limits:'Tool must be installed',
    citations:[{id:scriptSource.id,quote:'verify.py --dry-run'}]};
  const knowledge:FieldDraft={...skill,title:'Preview mechanism',kind:'knowledge',content:'Shows changes before applying them.'};
  const propose=(jobId:string,...drafts:FieldDraft[])=>curate('field_propose',{jobId,drafts});
  await assert.rejects(propose(bundle.jobId,{...skill,citations:[{id:scriptSource.id,quote:'Fabricated'}]}),/exact passage/);
  await assert.rejects(propose(bundle.jobId,{...skill,check:undefined}),/check/);
  await assert.rejects(propose(bundle.jobId,{...skill,kind:'rule'}),/role reminder/);
  const submitted=await curatorTool({action:'field_propose',jobId:bundle.jobId,drafts:[skill,knowledge]});
  assert.equal((await use('list',{space:office})).assets.length,0);
  assert.equal(await graph.knowledge.brief(chat,'Preview','lab'),undefined);
  const approved=await approveKnowledge(graph,admin,submitted);
  assert.equal(approved.assets.length,2);
  const linked=await use('get',{space:office,id:approved.assets[0].id});
  assert.equal(linked.links[0].id,approved.assets[1].id);
  const guide=await graph.knowledge.brief(chat,'Preview','lab');
  assert.equal(guide?.total,2);
  assert.equal((await mcp('memory_brief',{officeId:'lab',task:'Check preview'})).approvedLibrary.total,2);
  assert(!JSON.stringify(guide).includes('verify.py'),'directory should not auto-inject an instruction body');
  assert.equal(await graph.knowledge.brief(chat,'Preview'),undefined);
  assert.equal((await use('list',{space:office,general:true})).assets.length,2);
  assert(!linked.body.includes('Verify the script source'));
  await assert.rejects(decide(submitted.reviewId),/stale_version/);
  const another=await assign(office,scriptSource);
  const staleProposal=await propose(another.jobId,skill);
  await graph.scripts.run({action:'save',officeId:'lab',id:script.id,filename:'verify.py',language:'Python',
    usage:'verify.py --dry-run',description:'Show changes before applying them.',content:'Version two',expectedRevision:1,key:'new-script'},admin);
  assert((await inspect(staleProposal.reviewId)).blocked);
  await assert.rejects(decide(staleProposal.reviewId),/stale_version/);
  assert.equal((await use('list',{space:office})).assets.length,2);
  console.log('PASS scoped curator chat, revocation, exact citations, script metadata, approved sibling links and stale source rejection');

  const domain=await graph.memoryOwners.domain(actor);
  const practice=await graph.saveMemory('Compare the actual output using an independent check.',{domain});
  const source=async()=> (await sources(role)).find(s=>s.id==='memory:'+practice.id)!;
  const report=async(task:string,disposition:'used'|'rejected'='used',outcome:'completed'|'failed'='completed')=>{
    const hostId='agent:'+roleId;
    const r=await graph.recall({query:'independent check',domains:[domain],hostId});
    assert(r.results.some(n=>n.node.id===practice.id));
    const input={recallId:r.recallId,hostId,reportId:r.recallId,task,outcome,observations:[
      {memoryId:practice.id,disposition,reason:'Compared results'}]};
    await graph.reportMemoryUse(input,{domains:[domain]});
    await graph.reportMemoryUse(input,{domains:[domain]});
    return r.recallId;
  };
  const repeated=await report('same task');
  await report('same task');
  assert.equal((await source()).signal?.positive,1);
  // Different labels on the first receipt and the same label on another
  // receipt must not jointly create an extra independent success.
  await graph.reportMemoryUse({recallId:repeated,hostId:'agent:'+roleId,reportId:'retry-labelled-differently',
    task:'same result, alternate label',outcome:'completed',observations:[
      {memoryId:practice.id,disposition:'used',reason:'Compared results'}]},{domains:[domain]});
  const retried=await source();
  assert.equal(retried.signal?.positive,1);
  assert.equal(retried.signal?.used,1);
  const excerpts=await manage('reports',{space:role,pin:{id:retried.id,fingerprint:retried.fingerprint}});
  assert.equal(excerpts.text.match(/Compared results/g)?.length,1);
  const rule:FieldDraft={kind:'rule',topic:'constraint',title:'Cross-check',
    condition:'An independent check is available',content:'Cross-check the observed output.',
    limits:'If both checks share the same source of error, seek another source.',benefit:'Caught inconsistencies in multiple tasks.',
    citations:[{id:(await source()).id,quote:'independent check'}]};
  const tooSoon=await assign(role,await source());
  await assert.rejects(propose(tooSoon.jobId,rule),/repeated positive/);
  await curate('field_skip',{jobId:tooSoon.jobId,reason:'Insufficient independent evidence'});
  const reported:string[]=[];
  for(let i=1;i<repeatThreshold;i++)reported.push(await report('distinct task '+i));
  const rootId=reported[0];
  const rating=await graph.manageUsage({action:'rate',rootId,value:'misapplied',note:'private management note'},admin) as {eventId:number};
  const rated=await source();
  assert.equal(rated.signal?.positive,repeatThreshold-1);
  assert.equal(rated.signal?.contrary,0,'misapplication of a recall should not label the document itself wrong');
  assert(!rated.signal?.eligible);
  const sample=await manage('reports',{space:role,pin:{id:rated.id,fingerprint:rated.fingerprint}});
  assert(!JSON.stringify(sample).includes('private management note'));
  await graph.manageUsage({action:'forget',rootId,expected:rating.eventId,confirmed:true},admin);
  const supported=await source();
  assert(supported.signal?.eligible);
  assert(supported.reviewDue);
  assert.deepEqual((await manage('list')).practices,[{space:role,count:1}]);
  assert.deepEqual((await manage('list',{space:office})).practices,[]);
  assert.equal(supported.signal?.positive,repeatThreshold);
  assert(!JSON.stringify(supported).includes('distinct task'));
  const pin={id:supported.id,fingerprint:supported.fingerprint};
  const reports=await manage('reports',{space:role,pin});
  assert.match(reports.text,/Compared results/);
  assert(!reports.text.includes('distinct task'));
  await assert.rejects(manage('reports',{space:office,pin}),/stale_version/);
  const profile=await assign(role,supported);
  assert(!(await curate('field_next')).sources[0].text.includes('Compared results'));
  await manage('cancel',{jobId:profile.jobId});
  const version=(await graph.curation.status()).revision;
  await assert.rejects(manage('assign',{space:role,revision:version,pins:[{...pin,includeReports:'0'.repeat(64)}]}),/stale_version/);
  const task=await manage('assign',{space:role,revision:version,pins:[{...pin,includeReports:reports.fingerprint}]});
  assert.match((await curate('field_next')).sources[0].text,/Compared results/);
  const result=await propose(task.jobId,rule);
  assert(!(await use('list',{space:role,kind:'rule'})).assets.length);
  const published=await approveKnowledge(graph,admin,result);
  assert.equal((await mcp('memory_brief',{task:'Check output'})).approvedLibrary.entries[0].kind,'rule');
  const ruleId=published.assets[0].id;
  assert.deepEqual((await manage('list')).practices,[]);
  assert(!(await source()).reviewDue);
  assert.equal((await use('get',{space:role,id:ruleId})).kind,'rule');
  await assert.rejects(use('withdraw',{space:role,id:ruleId,expectedRevision:1}),/scope_denied/);
  await assert.rejects(use('save',{space:role,kind:'rule',expectedRevision:0,title:'Shortcut',body:'Always do this'}),/curator/);
  const local={kind:'skill',space:role,title:'Personal practice',body:'Compare logs',expectedRevision:0};
  assert((await use('save',local)).id,'explicit ordinary private skills remain available');
  assert.equal((await use('list',{space:role,general:true})).assets.length,1);
  assert.equal((await graph.knowledge.brief(chat,'Cross-check'))?.entries[0].id,ruleId);
  const general=await use('save',{...local,general:true});
  assert(general.pendingReview);
  const signed=await approveKnowledge(graph,admin,general);
  assert((await use('save',{...local,id:signed.id,expectedRevision:1})).pendingReview,'dropping general cannot bypass review');
  const next=await assign(role,supported);
  const candidate=await propose(next.jobId,rule);
  await report('failed attempt','used','failed');
  assert(!(await source()).signal?.eligible);
  await assert.rejects(decide(candidate.reviewId),/stale_version/);
  assert.deepEqual((await manage('list')).practices,[{space:role,count:1}]);
  const counter=await assign(role,await source());
  await assert.rejects(propose(counter.jobId,rule),/counterevidence/);
  await manage('cancel',{jobId:counter.jobId});
  const {id,fingerprint}=await source();
  await manage('retain',{space:role,pin:{id,fingerprint}});
  assert.deepEqual((await manage('list')).practices,[]);
  const current=(await graph.getNodeById(practice.id))!;
  await graph.editMemory(practice.id,{expectedUpdatedAt:current.updatedAt,content:'New independent check practice',reason:'Different procedure'});
  assert(!(await source()).signal?.positive,'the new version must earn its own supporting evidence');
  console.log('PASS repeated positive use, retry deduplication, human rule approval, counterevidence and version reset');

  // A role's report cannot turn a pending or rejected human acceptance into
  // supporting evidence, even when the submitter marked their own work done.
  await graph.taskRecording.configure({mode:'deep',expectedRevision:0},admin);
  const {uid,taskId}=await graph.roleContinuity.assign({roleId,human:true},{goal:'Inspect delivery',key:'acceptance'});
  const ref={kind:'role',roleId,taskId,officeId:null};
  await graph.taskRegistry.configure({source:ref,uid,expectedRevision:0,expectedSourceRevision:1,
    classification:{},parentUid:null,acceptance:{mode:'human',template:'review',version:'1'}},admin);
  await graph.roleContinuity.claim({roleId},{uid,expectedRevision:1});
  const formal=async(id:string)=>(await sources(role)).find(s=>s.id==='asset:'+id)!;
  for(const id of [signed.id,ruleId]){
    await use('get',{space:role,id,version:1});
    for(const key of ['reported','reported-again'])await use('feedback',{space:role,id,version:1,feedback:'used',key});
  }
  await graph.roleContinuity.updateTask({roleId},{reason:'submit',key:'delivery',task:{id:taskId,
    expectedRevision:2,title:'Inspect delivery',status:'done',progress:'Ready for review'}});
  assert.equal((await formal(signed.id)).signal?.used,1);
  assert.equal((await formal(signed.id)).signal?.positive,0,'a required assessment is still pending');
  const assess=(expectedReviewRevision:number,verdict:string)=>graph.taskRegistry.assess({source:ref,decision:{uid,version:1,
    expectedSourceRevision:3,expectedReviewRevision,verdict,key:'assess-'+expectedReviewRevision,note:'Verification result changed'}},admin);
  await assess(0,'accept');
  assert.equal((await formal(ruleId)).signal?.positive,1);
  assert.equal((await formal(signed.id)).signal?.positive,1);
  const currentRule=await formal(ruleId);
  assert.equal(currentRule.assetKind,'rule');
  const reviewJob=await assign(role,currentRule);
  await assess(1,'reject');
  await assert.rejects(curate('field_next',{jobId:reviewJob.jobId}),/stale_version/);
  await manage('cancel',{jobId:reviewJob.jobId});
  for(const id of [signed.id,ruleId]){
    const src=await formal(id);
    assert.equal(src.signal?.positive,0);
    assert.equal(src.signal?.contrary,1);
    assert(src.reviewDue,'a negative result for published guidance deserves attention even before three uses');
  }
  assert.deepEqual((await manage('list')).practices,[{space:role,count:2}]);
  assert.equal((await use('get',{space:role,id:ruleId})).version,1,'a task rejection alone cannot withdraw guidance');
  await assess(2,'accept');
  assert.equal((await formal(ruleId)).signal?.positive,1);
  assert.deepEqual((await manage('list')).practices,[]);
  assert.deepEqual(await db.all('PRAGMA foreign_key_check'),[]);
  console.log('PASS actual task acceptance, later corrections, rejected rule follow-up and role feedback deduplication');

  // A reworked delivery uses just one of the two publications. Acceptance of
  // that delivery does not turn the earlier attempt into a success.
  const firstRun=await db.get('SELECT id FROM task_runs WHERE uid=?',[uid]);
  await db.run('DELETE FROM knowledge_run_delivery WHERE run_id=?',[firstRun.id]);
  assert.equal((await formal(ruleId)).signal?.positive,1,'legacy feedback on a single unambiguous submission');
  await db.run('INSERT INTO knowledge_run_delivery VALUES(?,1)',[firstRun.id]);
  await assess(3,'revise');
  await graph.roleContinuity.claim({roleId},{uid,expectedRevision:4});
  await use('get',{space:role,id:signed.id,version:1});
  await use('feedback',{space:role,id:signed.id,version:1,feedback:'used',key:'used-again'});
  await graph.roleContinuity.updateTask({roleId},{reason:'resubmit',key:'delivery-2',task:{id:taskId,
    expectedRevision:5,title:'Inspect delivery',status:'done',progress:'Checked again'}});
  await graph.taskRegistry.assess({source:ref,decision:{uid,version:2,expectedSourceRevision:6,
    expectedReviewRevision:0,verdict:'accept',key:'accept-rework'}},admin);
  const reused=(await formal(signed.id)).signal!;
  const dropped=(await formal(ruleId)).signal!;
  assert.equal(reused.used,1);
  assert.equal(reused.positive,1);
  assert.equal(dropped.positive,0,'a new delivery must not endorse a previous attempt');
  assert.equal(dropped.contrary,1);
  assert.equal(reused.contrary,1,'keep earlier rework visible for human review');
  await db.run('DELETE FROM knowledge_run_delivery WHERE run_id IN (SELECT id FROM task_runs WHERE uid=?)',[uid]);
  assert.equal((await formal(signed.id)).signal?.positive,0,'do not guess the delivery of a legacy report after rework');
  console.log('PASS feedback follows the actual delivery across a task revision');
  const rows=()=>db.all('SELECT * FROM knowledge_use_index ORDER BY report,slot');
  const original=await rows();
  assert.equal(original.length,repeatThreshold+3);
  assert(!JSON.stringify(original).includes('Compared results'));
  // Simulate opening a data file created before this version. Backfill exactly once.
  await db.exec('DROP TRIGGER knowledge_report_index; DROP TABLE knowledge_use_index');
  // Old receipts had only IDs. Never infer a content version for one.
  await db.run(`INSERT INTO memory_recalls SELECT 'old-receipt',run_id,host_id,query_hash,json_array(?),created_at
    FROM memory_recalls WHERE id=?`,[practice.id,rootId]);
  await db.run(`INSERT INTO memory_use_reports SELECT 'old-report','old-receipt',request_hash,payload,receipt,created_at
    FROM memory_use_reports WHERE recall_id=?`,[rootId]);
  await review.init();
  await review.init();
  assert.deepEqual(await rows(),original);
  await db.run('DELETE FROM memory_recalls WHERE id=?',[rootId]);
  assert.equal((await rows()).length,original.length-1);
  assert.deepEqual(await db.all('PRAGMA foreign_key_check'),[]);
  console.log('PASS management rating isolation, versioned evidence backfill, repeat initialization and erasure');

  // A deleted space must not leave readable requests, or keep a curator busy.
  await use('observe',{space:office,key:'tool',observation:{...observation,topic:'tool'}});
  await assign(office,(await sources(office)).find(s=>s.type==='observation')!);
  const assertCleared=async(space:string)=>{
    for(const table of ['knowledge_observations','knowledge_reviews','knowledge_field_jobs','knowledge_practice_decisions'])
      assert.equal(await db.get(`SELECT 1 FROM ${table} WHERE space=?`,[space]),undefined,`${table} survived deletion of ${space}`);
  };
  const lab=await db.get("SELECT revision FROM offices WHERE id='lab'");
  await graph.roles.deleteOffice({id:'lab',expectedRevision:lab.revision},admin);
  await assertCleared(office);
  await assert.rejects(inspect(staleProposal.reviewId),/stale_version/);
  const independent=await assign(project,(await sources(project)).find(s=>s.type==='observation')!);
  const owner=await db.get('SELECT revision FROM character_roles WHERE id=?',[roleId]);
  await graph.roles.deleteRole({roleId,expectedRevision:owner.revision},admin);
  await assertCleared(role);
  assert.equal((await db.get('SELECT state FROM knowledge_field_jobs WHERE id=?',[independent.jobId])).state,'cancelled');
  assert((await sources(project)).some(s=>s.type==='observation'),'remaining project keeps its own records');
  await db.run("DELETE FROM office_projects WHERE id='quality'");
  await assertCleared(project);
  assert.deepEqual(await db.all('PRAGMA foreign_key_check'),[]);
  console.log('PASS hard deletion clears only the deleted review space and releases curator work');
}
