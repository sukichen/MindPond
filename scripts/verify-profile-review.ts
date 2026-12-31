import assert from 'node:assert/strict';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {createOwnerMemoryServer} from '../src/role-memory-service.js';
import {CONTACT_INTRO_BYTES,roleRuntimeId} from '../src/core/roles.js';
import {memoryAccess} from '../src/core/memory-access.js';
import {testRole,approveRole} from './helpers/role-fixture.js';
import {toolJson} from './helpers/tool-json.js';

{
  await using fixture=await testRole();
  const {graph,db,admin,host,roleId}=fixture;
  const service=createOwnerMemoryServer(graph),client=new Client({name:'profile-review',version:'1'});
  const [serverTransport,remote]=InMemoryTransport.createLinkedPair();
  await Promise.all([service.server.connect(serverTransport),client.connect(remote)]);
  await using _cleanup={async [Symbol.asyncDispose](){await client.close();await service.server.close();}};
  const mcp=async(args:Record<string,unknown>,expect:'ok'|'error'='ok',session='demo')=>
    toolJson(await client.callTool({name:'memory_action',arguments:{tool:'memory_knowledge',arguments:args},
      _meta:{'ai.opencode/sessionID':session}}),expect);
  const manage=(action:string,data:object={}):Promise<any>=>graph.knowledgeReview.manage({action,...data},admin);
  const status=(id:string)=>mcp({action:'review_status',id});
  const details=(id:string)=>manage('detail',{id});
  const decide=(r:{id:string;signature:string},decision='approve',reply?:string)=>
    manage('decide',{id:r.id,signature:r.signature,decision,reply,note:'private operator note'});
  const current=()=>mcp({action:'profile'});
  const profile={identity:'质量研究员',duties:'复核发布条件，复现故障',boundary:'仅提交建议，发布由负责人确认',
    basis:'内部验收单 A 与 B 都要求复核条件，未授权发布。'};
  const original='早期角色说明'.repeat(100);
  await graph.roles.configure({roleId,name:'QA',introduction:original,workingGuidance:'Do not include this private guidance.',
    state:'active',expectedRevision:1},admin);
  const initial=await current();
  assert.equal(initial.introduction,original);
  assert.equal(initial.revision,2);
  assert.equal(initial.maxPublicBytes,CONTACT_INTRO_BYTES);
  assert(!JSON.stringify(initial).includes('private guidance'));
  const proposal={action:'propose_profile',profile,base:initial.base};
  await mcp(proposal,'error','unbound');
  for(const extras of [{space:'role:'+roleId},{name:'admin'},{roleId},{general:true},{profile:{...profile,workingGuidance:'x'}},
    {profile:{...profile,duties:' ' }},{profile:{...profile,identity:'line\nbreak'}},{profile:{...profile,boundary:'字'.repeat(81)}},
    {profile:{...profile,basis:''}}])await mcp({...proposal,...extras},'error');
  await mcp({action:'approve'},'error');
  await assert.rejects(graph.knowledge.run(proposal,admin),/scope_denied/);
  await assert.rejects(graph.knowledge.run(proposal,undefined,{access:memoryAccess(graph,{kind:'agent',id:roleId},{assignmentIds:[]}),
    guard:async()=>{}}),/scope_denied/);
  assert.equal((await manage('count')).count,0);
  const peer={...host,runtimeId:roleRuntimeId('human','host','opencode','peer'),nativeChatId:'peer'};
  const app=await graph.roles.application({action:'submit',name:'Peer',introduction:'Inspect public changes',reason:'Test',key:'peer'},peer);
  await approveRole(graph,app,admin);
  await mcp(proposal,'error','peer');
  const first=await mcp(proposal);
  assert(first.pendingReview&&!first.published);
  assert.deepEqual(await mcp(proposal),first);
  assert.equal((await graph.roles.identity(host))?.introduction,original);
  assert.equal((await graph.roles.contact(roleId,peer)).contact.introduction,original);
  await mcp({action:'review_status',id:first.reviewId},'error','peer');
  const firstDetail=await details(first.reviewId);
  assert.equal(firstDetail.request.before.introduction,original);
  assert(!JSON.stringify(firstDetail).includes('private guidance'));
  const waiting=await current();
  assert.equal(waiting.introduction,original);
  assert.deepEqual(waiting.last.profile,profile);
  assert.equal(waiting.last.reviewId,first.reviewId);
  assert.equal(waiting.last.nextAction,undefined);
  assert.equal(waiting.last.published,false);
  assert.equal(waiting.last.pendingReview,true);
  const revised={...proposal,base:(await current()).base,profile:{...profile,duties:'核对版本，复现并记录故障'}};
  await mcp({...revised,base:initial.base},'error');
  const second=await mcp(revised);
  assert.notEqual(second.reviewId,first.reviewId);
  assert.equal((await mcp(proposal)).state,'replaced');
  assert.equal((await manage('count')).count,1);
  await assert.rejects(decide(firstDetail),/stale_version/);
  const secondDetail=await details(second.reviewId);
  await assert.rejects(graph.knowledgeReview.manage({action:'decide',decision:'approve',id:second.reviewId,signature:secondDetail.signature},host),/scope_denied/);
  await assert.rejects(decide({...secondDetail,signature:'0'.repeat(64)}),/stale_version/);
  await assert.rejects(decide(secondDetail,'reject','api_key=do-not-send'),/凭据/);
  await decide(secondDetail,'reject','请说明可验收的产出');
  await assert.rejects(graph.knowledge.run({action:'review_status',id:second.reviewId},undefined,
    {access:memoryAccess(graph,{kind:'agent',id:roleId},{assignmentIds:[]}),guard:async()=>{}}),/scope_denied/);
  const returned=await current();
  assert.equal(returned.last.reply,'请说明可验收的产出');
  assert.deepEqual(returned.last.profile,revised.profile);
  assert.equal(returned.last.pendingReview,false);
  assert.equal(returned.last.published,false);
  assert.match(returned.nextAction,/rejected/);
  assert(!JSON.stringify(returned).includes('private operator note'));
  assert.equal(returned.introduction,original);
  assert.equal((await mcp(revised)).state,'rejected');
  assert.equal((await details(second.reviewId)).priorReturn,undefined);
  const third=await mcp({...revised,base:returned.base});
  const prior=(await details(third.reviewId)).priorReturn;
  assert.deepEqual(prior.profile,revised.profile);
  assert.equal(prior.note,'private operator note');
  assert.equal(prior.reply,'请说明可验收的产出');
  assert(!JSON.stringify(await current()).includes(prior.note));
  assert(!('priorReturn' in await status(third.reviewId)));
  const retract={action:'withdraw_profile',base:(await current()).base};
  assert.equal((await mcp(retract)).state,'withdrawn');
  assert.equal((await mcp(retract)).state,'withdrawn');
  assert.equal((await status(third.reviewId)).state,'withdrawn');
  assert.equal((await current()).last.profile,undefined);
  assert.equal((await manage('count')).count,0);
  const final={...proposal,base:(await current()).base,profile:{...profile,duties:'复现故障，提供含版本和验证步骤的报告'}};
  const last=await mcp(final);
  await mcp(retract,'error');
  const d=await details(last.reviewId);
  assert.deepEqual(d.priorReturn,prior,'automatic withdrawal is not a human decision');
  await db.exec(`CREATE TRIGGER fail_profile_edit BEFORE UPDATE OF introduction ON character_roles
    BEGIN SELECT RAISE(ABORT,'profile write failed'); END`);
  await assert.rejects(decide(d),/profile write failed/);
  assert.equal((await status(last.reviewId)).state,'pending');
  await db.exec('DROP TRIGGER fail_profile_edit');
  const racing=await Promise.allSettled([decide(d),decide(d)]);
  assert.equal(racing.filter(r=>r.status==='fulfilled').length,1);
  const committed=await mcp(final);
  assert.equal(committed.state,'approved');
  assert.equal(committed.profileRevision,3);
  assert.equal((await current()).last.profile,undefined);
  const badge=await graph.roles.identity(host),view=await graph.roles.contacts({},peer);
  assert.equal(badge?.name,'QA');
  assert.equal(badge?.introduction,[profile.identity,final.profile.duties,profile.boundary].join(' · '));
  assert.equal(view.contacts[0].introduction,badge?.introduction);
  assert.equal(view.contacts[0].introductionTruncated,false);
  assert(!JSON.stringify(view).includes(profile.basis));
  assert.equal((await graph.roles.workingGuidance(roleId,admin)).workingGuidance,'Do not include this private guidance.');
  await mcp({...final,base:(await current()).base},'error');
  assert.equal((await manage('list',{history:true})).reviews.length,4);
  console.log('PASS self-only profile through MCP, public byte limit, private basis, exact replay, stale tabs, withdrawal, rollback and single human approval');

  const submit=async()=>details((await mcp({...proposal,base:(await current()).base})).reviewId);
  const edit=await submit();
  assert.equal(edit.priorReturn,undefined,'new public revision');
  await graph.roles.configure({roleId,name:'QA',introduction:'Manual update',state:'active',expectedRevision:3},admin);
  assert.equal((await status(edit.id)).state,'expired');
  await assert.rejects(decide(edit),/stale_version/);
  const switched=await submit();
  await graph.roles.disconnect({roleId,expectedRevision:4,bindingId:badge!.bindingId},admin);
  assert.equal((await details(switched.id)).state,'expired');
  await assert.rejects(decide(switched),/stale_version/);
  await mcp({action:'profile'},'error');
  assert.equal((await manage('count')).count,0);
  await graph.offices.configureAgent({id:'second',principal:'human',name:'Other',host:'codex',state:'active',expectedRevision:0},admin);
  const nextHost={...host,agentId:'second',runtimeId:roleRuntimeId('human','second','codex','next-chat'),
    nativeChatId:'next-chat',runtimeMode:'codex_metadata' as const};
  await graph.roles.observeChat(nextHost);
  await graph.roles.connect({roleId,expectedRevision:5,targetRuntimeId:nextHost.runtimeId},admin);
  const next=(args:object,expect:'ok'|'error'='ok')=>client.callTool({name:'memory_action',
    arguments:{tool:'memory_knowledge',arguments:args},_meta:{threadId:'next-chat'}}).then(r=>toolJson(r,expect));
  const onCodex=await next({action:'profile'});
  assert.equal(onCodex.introduction,'Manual update');
  assert.equal(onCodex.last.state,'expired');
  assert.equal(onCodex.last.profile,undefined);
  const fresh=await next({...proposal,base:onCodex.base});
  await decide(await details(fresh.reviewId),'reject','检查第二项');
  assert.equal((await next({action:'profile'})).last.profile.duties,profile.duties);
  await graph.offices.configureAgent({id:'second',principal:'human',name:'Renamed',host:'codex',state:'active',expectedRevision:1},admin);
  const renewed=await next({action:'profile'});
  assert.equal(renewed.last.profile,undefined);
  const pending=await next({...proposal,base:renewed.base});
  assert.equal((await details(pending.reviewId)).priorReturn,undefined,'new binding fence');
  await graph.offices.configureAgent({id:'second',principal:'human',name:'Renamed',host:'codex',state:'disabled',expectedRevision:2},admin);
  await next({action:'profile'},'error');
  assert.equal((await details(pending.reviewId)).state,'expired');
  await graph.roles.deleteRole({roleId,expectedRevision:onCodex.revision},admin);
  assert.equal((await manage('list',{history:true})).reviews.length,0);
  console.log('PASS edit, disconnect, OpenCode to Codex, host revocation and role deletion leave no stale pending work');
}

{
  await using fixture=await testRole();
  const {graph,roleId,admin}=fixture;
  const review=(action:string,data:object={}):Promise<any>=>graph.knowledgeReview.manage({action,...data},admin);
  const direct=(action:string,args:object={})=>graph.knowledge.run({action,...args},admin);
  const chat={access:memoryAccess(graph,{kind:'agent',id:roleId},undefined),guard:async()=>{}};
  const use=(action:string,args:object={})=>graph.knowledge.run({action,...args},undefined,chat);
  const role='role:'+roleId,space=(await direct('create',{title:'Field resources'})).space;
  const grant=(level:string,expectedRevision:number)=>direct('grant',{space,level,roleId,expectedRevision});
  await grant('maintain',0);
  const emptyShared=await use('list',{space});
  assert.match(emptyShared.coverage,/save/);
  assert.doesNotMatch(emptyShared.coverage,/observe/,'shared grants do not enable field observations');
  assert.match((await use('list')).coverage,/observe/);
  assert.equal((await use('list',{space,kind:'skill'})).coverage,undefined);
  const sample={expectedRevision:0,title:'Test release',body:'Check the owner before release.'};
  const personal=await use('save',{...sample,kind:'skill'});
  const ordinary=await use('save',{...sample,space,kind:'case'});
  assert(personal.id&&ordinary.id);
  assert(!('reviewedAt' in await use('get',{id:personal.id})));
  assert.equal((await review('count')).count,0);
  const approved=async(id:string)=>{
    const {signature}=await review('detail',{id});
    return review('decide',{id,signature,decision:'approve'});
  };
  for(const kind of ['rule','prompt','knowledge','skill']){
    const change={...sample,kind,space};
    const draft=await use('save',change);
    assert(draft.pendingReview&&!draft.published);
    assert.equal((await use('list',{space,kind})).assets.length,0);
    const asset=await approved(draft.reviewId);
    const loaded=await use('get',{space,id:asset.id});
    assert.equal(loaded.body,sample.body);
    assert(loaded.reviewedAt>0);
    assert((await use('save',{...change,id:asset.id,body:'Later edition',expectedRevision:1})).pendingReview);
    await assert.rejects(use('withdraw',{id:asset.id,space,kind:'case',expectedRevision:1}),/scope_denied/);
    await assert.rejects(use('link',{id:ordinary.id,otherId:asset.id,space,expectedRevision:1}),/scope_denied/);
  }
  const rule=await direct('save',{...sample,kind:'rule',space:role});
  await direct('link',{id:rule.id,otherId:personal.id,space:role,expectedRevision:1});
  await assert.rejects(use('withdraw',{id:personal.id,expectedRevision:1}),/scope_denied/);
  const rows=(await review('list',{priority:true})).reviews;
  assert.equal(rows.length,4);
  assert(rows.every((r:any)=>r.priority===1&&r.space===space));
  await grant('none',1);
  await grant('maintain',2);
  await assert.rejects(approved(rows[0].id),/stale_version/);
  await assert.rejects(review('sources',{space}),/invalid_input/);
  console.log('PASS role-private skill and ordinary case stay local to their scope, shared directives, revisions and incident edges protected by kind and current grant');
}
