import assert from 'node:assert/strict';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {createOwnerMemoryServer} from '../src/role-memory-service.js';
import {toolJson} from './helpers/tool-json.js';
import {memoryAccess} from '../src/core/memory-access.js';
import {digest} from '../src/core/growth.js';
import {testRole} from './helpers/role-fixture.js';
import {approveKnowledge} from './helpers/knowledge-review.js';
import type {FieldDraft,FieldSource} from '../src/core/knowledge-policy.js';
import {repeatThreshold} from '../src/core/knowledge-policy.js';
import {fieldSources,practiceInbox} from '../src/core/knowledge-sources.js';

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
  const reviewCard=(await manage('list',{space:office})).reviews.find((r:any)=>r.id===submitted.reviewId);
  assert.equal(reviewCard.summary,undefined,'the first condition cannot stand for the entire packet');
  assert.equal(reviewCard.limits,undefined);
  assert.deepEqual(reviewCard.outline.map((d:any)=>[d.kind,d.title,d.revision,d.missing]),
    [['skill',skill.title,false,4],['knowledge',knowledge.title,false,4]]);
  assert(!JSON.stringify(reviewCard).includes(skill.content),'the list must not include bodies or quotes');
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
    const r=await graph.recall({query:'independent check',domains:[domain],hostId,
      situation:[{key:'constraint',value:'verify against frozen build'}]});
    assert(r.results.some(n=>n.node.id===practice.id));
    const input={recallId:r.recallId,hostId,reportId:r.recallId,task,outcome,observations:[
      {memoryId:practice.id,disposition,reason:'Compared results',context:'Offline analysis'}]};
    await graph.reportMemoryUse(input,{domains:[domain]});
    await graph.reportMemoryUse(input,{domains:[domain]});
    return r.recallId;
  };
  const repeated=await report('same task');
  await report('same task');
  assert.equal((await source()).signal?.positive,1);
  const basis=async(id:string)=>(await manage('sources',{space:role})).positiveBasis?.[id];
  assert.deepEqual(await basis('memory:'+practice.id),{delivered:0,reported:0,labels:1});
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
  assert.equal(reports.examples.length,3);
  assert.equal(reports.text.match(/Compared results/g)?.length,1);
  assert.match(reports.text,/1、2、3[.] 完成 · 采用/);
  assert.match(reports.text,/部分节选相同/);
  assert(!reports.text.includes('Offline analysis'));
  assert.match(reports.withSituation.text,/Offline analysis/);
  assert.equal(reports.withSituation.text.match(/Offline analysis/g)?.length,1);
  assert.match(reports.withSituation.text,/部分节选相同/);
  assert.match(reports.withSituation.text,/verify against frozen build/);
  assert(!reports.withSituation.text.includes('distinct task'));
  assert.notEqual(reports.fingerprint,reports.withSituation.fingerprint);
  const focused=await manage('sources',{space:role,first:pin.id});
  assert.equal(focused.sources[0].id,pin.id);
  const cross=await manage('sources',{space:office,first:pin.id});
  assert(!cross.sources.some((s:FieldSource)=>s.id===pin.id));
  await assert.rejects(manage('reports',{space:office,pin}),/stale_version/);
  const profile=await assign(role,supported);
  assert(!(await curate('field_next')).sources[0].text.includes('Compared results'));
  await manage('cancel',{jobId:profile.jobId});
  const version=(await graph.curation.status()).revision;
  await assert.rejects(manage('assign',{space:role,revision:version,pins:[{...pin,includeReports:'0'.repeat(64)}]}),/stale_version/);
  // Preserve the exact plain-text excerpt approved before duplicate lines
  // were folded. A legacy pin must still never receive the new conditions.
  const text='使用说明节选（待核实）\n'+[1,2,3].map(i=>i+'. 完成 · 采用\nCompared results').join('\n');
  const legacy=digest({space:role,source:pin.fingerprint,text});
  assert.notEqual(legacy,reports.fingerprint);
  const priorJob=await manage('assign',{space:role,revision:version,pins:[{...pin,includeReports:legacy}]});
  const priorText=(await curate('field_next')).sources[0].text;
  assert.equal(priorText,supported.text+'\n\n'+text);
  await manage('cancel',{jobId:priorJob.jobId});
  const expanded=await manage('assign',{space:role,revision:version,pins:[{...pin,includeReports:reports.withSituation.fingerprint}]});
  const issued=await curate('field_next');
  assert(issued.sources[0].text.endsWith(reports.withSituation.text));
  for(const target of reports.examples)assert(!JSON.stringify(issued).includes(target.recallId));
  assert(!JSON.stringify(issued).includes('distinct task'));
  await manage('cancel',{jobId:expanded.jobId});
  const task=await manage('assign',{space:role,revision:version,pins:[{...pin,includeReports:reports.fingerprint}]});
  assert(!JSON.stringify(await curate('field_next')).includes('Offline analysis'));
  assert.match((await curate('field_next')).sources[0].text,/Compared results/);
  assert.equal(issued.sources[0].originalLength,supported.text.length);
  await assert.rejects(propose(task.jobId,{...rule,citations:[{id:pin.id,quote:'Compared results'}]}),/repeated positive/);
  await assert.rejects(propose(task.jobId,{...rule,citations:[{id:pin.id,quote:'check.\n\n使用说明'}]}),/exact passage/);
  await assert.rejects(propose(task.jobId,{...rule,citations:[{...rule.citations[0],supports:'check'}]}),/absent/);
  const result=await propose(task.jobId,{...rule,citations:[{...rule.citations[0],supports:'content'},
    {id:pin.id,quote:'Compared results',supports:'benefit'}]});
  const audit=(await inspect(result.reviewId)).documents[0];
  assert.deepEqual(audit.citationOrigins,['original','report']);
  assert(!audit.body.includes('Compared results'));
  console.log('PASS exact citation provenance, no stitched quotes, no rule from self-report alone and no report publication');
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
  const registered=await mcp('memory_save',{idempotencyKey:'native-record',content:'Check thermal headroom before shipping the instrument.'});
  const registeredSource=async()=> (await sources(role)).find(s=>s.id==='memory:'+registered.id)!;
  const recordUsage=async(label:string)=>{
    const r=await mcp('memory_search',{query:'thermal headroom',view:'full'});
    await mcp('memory_use_report',{recallId:r.recallId,reportId:label,task:label,outcome:'completed',
      observations:[{memoryId:registered.id,disposition:'used',reason:'Measured headroom',context:'Test bench · '+label}]});
    return r.recallId;
  };
  const usage=(a:object):Promise<any>=>graph.manageUsage(a,admin);
  const link=await recordUsage('first attempt');
  const impactTarget=(await usage({action:'detail',itemId:link})).impacts.find((i:any)=>i.id===registered.id);
  await usage({action:'impact',recallId:link,memoryId:registered.id,version:impactTarget.version,
    expected:0,purpose:'skill',value:'problem'});
  const describe=async(itemId=link)=>(await usage({action:'detail',itemId})).delivery;
  assert.equal(await describe(),undefined,'the predicted next version is not a delivery');
  await recordUsage('different name, same attempt');
  assert.equal((await registeredSource()).signal?.used,1,'registered tasks deduplicate renamed reports');
  assert.equal((await registeredSource()).signal?.positive,0,'no credit before submission and assessment');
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
  const reportsForNative=async()=>{
    const {id,fingerprint}=await registeredSource();
    return manage('reports',{space:role,pin:{id,fingerprint}});
  };
  assert.equal((await describe()).version,1);
  assert.equal((await describe()).verdict,null);
  assert.deepEqual((await reportsForNative()).examples[0].delivery,{version:1,latestVersion:1,verdict:null});
  await assess(0,'accept');
  assert.equal((await registeredSource()).signal?.positive,1);
  assert.equal((await describe()).verdict,'accept');
  assert.deepEqual(await basis('memory:'+registered.id),{delivered:1,reported:0,labels:0});
  const plain={action:'reviewPreview',recallId:link};
  const noSharing=await usage(plain);
  assert(noSharing.canIncludeDelivery&&!noSharing.packet.delivery);
  const request={...plain,includeDelivery:true};
  const shared=await usage(request);
  assert.deepEqual(shared.packet.delivery,await describe());
  assert(!JSON.stringify(shared).includes('Verification result changed'));
  const confirm={action:'shareReview',recallId:link,fingerprint:shared.fingerprint,confirmed:true};
  await assert.rejects(usage(confirm),/stale_version/);
  const assigned=await usage({...confirm,includeDelivery:true});
  const packet=await curatorTool({action:'feedback',reviewId:assigned.reviewId});
  assert.deepEqual(packet.packet.delivery,shared.packet.delivery);
  assert(!JSON.stringify(packet).includes('"impacts"'),'local observations are never in a curator packet');
  assert.equal((await formal(ruleId)).signal?.positive,1);
  assert.equal((await formal(signed.id)).signal?.positive,1);
  const currentRule=await formal(ruleId);
  assert.deepEqual(await basis(currentRule.id),{delivered:1,reported:0,labels:0});
  assert.equal(currentRule.assetKind,'rule');
  const sourceSelection=[currentRule,await registeredSource(),await formal(signed.id)];
  const selectedPins=sourceSelection.map(({id,fingerprint})=>({id,fingerprint}));
  for(const index of [[0],[1],[2],[2,0,1]]){
    const got=await fieldSources(db,role,0,index.map(i=>selectedPins[i]!));
    assert(!('positiveBasis' in got),'live operator totals never change the granted packet');
    assert.deepEqual(got.sources,index.map(i=>sourceSelection[i]),'selected grants must include all evidence of each chosen item');
  }
  assert.deepEqual(await practiceInbox(db,role),(await practiceInbox(db)).filter(i=>i.space===role));
  await assert.rejects(fieldSources(db,office,0,selectedPins),/stale_version/);
  const reviewJob=await assign(role,currentRule);
  await assess(1,'reject');
  assert.equal((await describe()).revision,2);
  await assert.rejects(fieldSources(db,role,0,selectedPins),/stale_version/);
  console.log('PASS scoped and pinned sources preserve exact counts, order, fingerprints, scope and live reassessment');
  assert.equal((await registeredSource()).signal?.positive,0);
  assert.equal((await registeredSource()).signal?.contrary,1);
  await curatorTool({action:'feedback',reviewId:assigned.reviewId},'demo','error');
  await usage({action:'withdrawReview',recallId:link,reviewId:assigned.reviewId});
  await assert.rejects(usage({...confirm,includeDelivery:true}),/stale_version/);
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
  assert.equal(await describe(),undefined,'do not infer a version for unpinned usage');
  assert.equal((await reportsForNative()).examples[0].delivery,undefined);
  assert.equal((await registeredSource()).signal?.positive,0);
  assert.equal((await formal(ruleId)).signal?.positive,1,'legacy feedback on a single unambiguous submission');
  await db.run('INSERT INTO knowledge_run_delivery VALUES(?,1)',[firstRun.id]);
  await assess(3,'revise');
  await graph.roleContinuity.claim({roleId},{uid,expectedRevision:4});
  const secondLink=await recordUsage('after revision');
  await use('get',{space:role,id:signed.id,version:1});
  await use('feedback',{space:role,id:signed.id,version:1,feedback:'used',key:'used-again'});
  await graph.roleContinuity.updateTask({roleId},{reason:'resubmit',key:'delivery-2',task:{id:taskId,
    expectedRevision:5,title:'Inspect delivery',status:'done',progress:'Checked again'}});
  await graph.taskRegistry.assess({source:ref,decision:{uid,version:2,expectedSourceRevision:6,
    expectedReviewRevision:0,verdict:'accept',key:'accept-rework'}},admin);
  assert.equal((await describe()).version,1);
  assert.equal((await describe()).verdict,'revise');
  assert.equal((await describe()).latestVersion,2);
  assert.equal((await describe(secondLink)).verdict,'accept');
  assert.equal((await describe(secondLink)).version,2);
  const afterRetry=await reportsForNative();
  assert.deepEqual(afterRetry.examples[0].delivery,{version:1,latestVersion:2,verdict:'revise'});
  assert(!afterRetry.text.includes('revise')&&!JSON.stringify(afterRetry).includes('Verification result changed'));
  console.log('PASS manager sees the exact returned attempt even after a successful retry, without putting the assessment into shared text');
  const attempts=(await direct('effects',{space:role,uid}) as any).records.filter((e:any)=>e.id===registered.id&&e.stage==='used');
  assert.equal(attempts.find((e:any)=>e.recallId===link).deliveryVerdict,'revise');
  assert.deepEqual(attempts.find((e:any)=>e.recallId===link).impacts,{skill:'problem'});
  assert.equal(attempts.find((e:any)=>e.recallId===link).situation,'Test bench · first attempt');
  assert(attempts.filter((e:any)=>e.recallId!==link).every((e:any)=>!e.impacts),
    'same original, role or task cannot copy the judgment to another receipt');
  assert.equal(attempts.find((e:any)=>e.recallId===secondLink).deliveryVerdict,'accept');
  const selected={space:role,id:registered.id,roleId,uid,version:attempts[0].version,fingerprint:attempts[0].sha256};
  await assert.rejects(direct('verify',selected),/stale_version/);
  await direct('verify',{...selected,runId:firstRun.id});
  assert.deepEqual((await db.all("SELECT run_id FROM knowledge_events WHERE stage='verified' AND asset=?",[registered.id])),[{run_id:firstRun.id}]);
  assert.equal((await registeredSource()).signal?.used,1);
  assert.equal((await registeredSource()).signal?.positive,1);
  assert.equal((await registeredSource()).signal?.contrary,1);
  console.log('PASS registered usage separates renamed attempts, exact delivery, corrected assessment, approval scope and deliberately selected verification');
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
  assert.equal(original.length,repeatThreshold+3+3); // plus the three registered recall reports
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

  // Clearing automatic task links must not turn a deep-recording rejection
  // into an ordinary self-reported success. Basic recording has no automatic
  // knowledge events. Its observations must still be usable at that level.
  await graph.taskRecording.configure({mode:'basic',expectedRevision:1},admin);
  assert.equal(await describe(),undefined);
  assert.equal((await registeredSource()).signal?.positive??0,0);
  assert.equal((await formal(signed.id)).signal?.positive??0,0);
  const plainTask=await graph.roleContinuity.assign({roleId,human:true},{goal:'Confirm the measurement',key:'basic'});
  await graph.roleContinuity.claim({roleId},{uid:plainTask.uid,expectedRevision:1});
  const plainLink=await recordUsage('measurement');
  await recordUsage('same observation');
  assert.equal((await registeredSource()).signal?.positive,1,'basic self-reports remain usable without requirement of deep recording');
  assert.equal(await describe(plainLink),undefined);
  await graph.roleContinuity.updateTask({roleId},{reason:'submit',key:'measured',task:{id:plainTask.taskId,
    expectedRevision:2,title:'Confirm the measurement',status:'done',progress:'Reviewed'}});
  assert.equal(await describe(plainLink),undefined);
  console.log('PASS changing recording mode clears deep links without upgrading evidence and basic self-reports still count once');
  // Opposing observations need not fit in the same three-line overview.
  const contrast=await mcp('memory_save',{idempotencyKey:'pairing',content:'Check the cable gauge before a load test.'});
  const other=async(key:string,disposition:string,level:string)=>{
    const {recallId}=await mcp('memory_search',{query:'cable gauge',view:'full',situation:[
      {key:'environment',value:'workshop'},{key:'level',value:level},
      ...(disposition==='used'?[{key:'comment',value:'Test pair'}]:[])]});
    await mcp('memory_use_report',{recallId,reportId:key,task:'private-label-'+key,outcome:'completed',
      observations:[{memoryId:contrast.id,disposition,actionCheck:{action:'Test cable',
        prerequisites:disposition==='used'?'met':level==='3'?'unknown':'unmet'},
        reason:'cable-'+level,context:'test rig'}]});
    return recallId;
  };
  const beforeUse=await other('used','used','1');
  const earliest=await other('early','rejected','3');
  for(let i=0;i<14;i++)await other('reject-'+i,'rejected','2');
  const choice=(await sources(role)).find(s=>s.id==='memory:'+contrast.id)!;
  const point={id:choice.id,fingerprint:choice.fingerprint};
  const overview=await manage('reports',{space:role,pin:point});
  const pair=overview.comparison;
  assert(pair&&pair.receipts.used===beforeUse);
  assert.equal(pair.used.fit,'applies');
  assert.equal(pair.used.checkedAction,'Test cable');
  assert.equal(pair.rejected.checkedAction,'Test cable');
  assert.equal(pair.rejected.fit,'excluded');
  assert(overview.text.includes('条件不符'));
  assert(!overview.deliveries.used&&!overview.deliveries.rejected);
  assert(!overview.text.includes('cable-1')&&!overview.text.includes('workshop'));
  assert.deepEqual(pair.rows.map((f:any)=>[f.key,f.status]),[['level','different'],['comment','missing'],['environment','same']]);
  assert(pair.text.includes('cable-1')&&pair.text.includes('cable-2')&&!pair.text.includes('private-label-'));
  assert(!pair.text.includes(beforeUse));
  assert(!pair.text.includes('cable gauge'));
  assert(!pair.compareFrom&&!pair.focus&&pair.receipts.rejected!==earliest);
  const anchored=(await manage('reports',{space:role,pin:point,fromRecall:earliest})).comparison;
  assert(anchored&&anchored.focus==='rejected'&&anchored.receipts.rejected===earliest&&anchored.compareFrom>0);
  assert(anchored.text.includes('cable-3')&&!anchored.text.includes('cable-2'));
  assert(!(await manage('reports',{space:role,pin:point,fromRecall:link})).comparison,'unrelated receipts must not produce a substitute');
  const anchoredPin={...point,includeReports:anchored.fingerprint,compareFrom:anchored.compareFrom};
  const assignPair=(pin:object)=>manage('assign',{space:role,revision:version,pins:[pin]});
  await assert.rejects(assignPair({...anchoredPin,compareFrom:undefined}),/stale_version/);
  await assert.rejects(assignPair({...anchoredPin,includeReports:overview.fingerprint}),/stale_version/);
  const pairedJob=await assignPair(anchoredPin);
  const answer=await curatorTool({action:'field_next',jobId:pairedJob.jobId});
  assert.equal(answer.sources[0].text,choice.text+'\n\n'+anchored.text);
  assert.equal(anchored.rejected.fit,'unknown');
  assert(answer.sources[0].text.includes('"fit":"unknown"'));
  assert(!JSON.stringify(answer).includes(earliest)&&!JSON.stringify(answer).includes('compareFrom'));
  await manage('cancel',{jobId:pairedJob.jobId});
  console.log('PASS older direct review keeps the requested receipt across the sampling limit and issues only its approved paired excerpt');
  for(const sample of [overview,overview.withSituation,pair]){
    const assigned=await manage('assign',{space:role,revision:version,pins:[{...point,includeReports:sample.fingerprint}]});
    const given=await curatorTool({action:'field_next',jobId:assigned.jobId});
    assert.equal(given.sources[0].text,choice.text+'\n\n'+sample.text);
    assert(!JSON.stringify(given).includes(beforeUse)&&!JSON.stringify(given).includes('private-label-'));
    await manage('cancel',{jobId:assigned.jobId});
  }
  await db.run('DELETE FROM memory_usage_context WHERE seq=(SELECT seq FROM memory_usage_items WHERE recall_id=?)',[beforeUse]);
  assert(!(await manage('reports',{space:role,pin:point})).comparison);
  await assert.rejects(assignPair(anchoredPin),/stale_version/);
  await assert.rejects(manage('assign',{space:role,revision:version,pins:[{...point,includeReports:pair.fingerprint}]}),/stale_version/);
  console.log('PASS opted-in same-revision comparison preserves both choices, unknown conditions, exact grant, erasure and private receipt links');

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
