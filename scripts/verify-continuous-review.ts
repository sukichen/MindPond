import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {GraphMemory,type MemoryUseReportInput} from '../src/core/graph-memory.js';
import {organizationTask} from '../src/core/organization-policy.js';

process.env.MINDPOND_EMBEDDING_MODE='text';
process.env.MINDPOND_SEMANTIC_BUILD='off';
process.env.ORGANIZATION_MATERIAL_BUDGET_CHARS='48000';
delete process.env.MINDPOND_USAGE_CONTEXT;
const root=await mkdtemp(path.join(os.tmpdir(),'mp-continuous-'));
let now=Date.now()+1000;
const graph=()=>new GraphMemory('.',{dbPath:path.join(root,'review.db'),clock:()=>++now});
let g=graph();
const scope={spaceId:'main',memoryType:'work'};
const opts={memberships:[scope],dimensions:['work']};
const review={...scope,reviewMode:'incremental' as const,maxMembers:2};
const claim=()=>g.claimOrganizationJob(review);
const pass=async(id:string)=>g.commitOrganizationPlan(id,{operations:[]});
const save=(content:string)=>g.saveMemory(content,opts);
const actor={v:1 as const,operator:true,principal:'human',issuedAt:0,expiresAt:Number.MAX_SAFE_INTEGER};
const receipts=(jobId:string,before?:number):Promise<any>=>g.manageUsage({action:'reviewReceipts',jobId,before},actor);
const secret='private-note-'+randomUUID();
try{
  await g.init();
  const a=await save('Index refresh after the warehouse closes.');
  const b=await save('Index logging, night operator handover.');
  const x=a.memberships[0].id,y=b.memberships[0].id;
  const first=(await g.claimOrganizationJob({membershipIds:[x,y]}))!;
  await pass(first.id);
  const read=async(q={})=>{
    const result=await g.recall({query:'Index',...q});
    assert([a,b].every(target=>result.results.some(hit=>hit.node.id===target.id)));
    return result.recallId;
  };
  const send=(recallId:string,observations:MemoryUseReportInput['observations'],coUses?:MemoryUseReportInput['coUses'])=>
    g.reportMemoryUse({reportId:randomUUID(),recallId,task:secret,outcome:'failed',observations,coUses});
  const issue=async(kind:MemoryUseReportInput['observations'][number]['issue']='incomplete',id?:string)=>
    send(id??await read(),[{memoryId:a.id,disposition:'rejected',reason:secret,context:secret,issue:kind}]);
  const pair=async()=>send(await read(),[a,b].map(({id})=>({memoryId:id,disposition:'used',reason:secret})),
    [{memoryIds:[b.id,a.id],...scope,reason:secret,context:secret}]);

  // Failure, rejection, missing context and partial delivery are not a
  // reason to put already reviewed versions back into the ordinary queue.
  await send(await read(),[{memoryId:a.id,disposition:'rejected',reason:secret}]);
  assert.equal(await claim(),null);
  process.env.MINDPOND_USAGE_CONTEXT='off';
  await issue();
  delete process.env.MINDPOND_USAGE_CONTEXT;
  const partial=await g.recallPresented({query:'Index'},async hit=>({id:hit.node.id,representation:'summary',content:'Index'}));
  await issue('outdated',partial.recallId);
  const sessionId=randomUUID();
  await g.saveMessage(sessionId,'Private work','user','start');
  await issue('incomplete',await read({sessionId}));
  await g.setSessionState(sessionId,'closed');
  assert.equal(await claim(),null);
  await g.purgeClosedSession(sessionId);
  assert.equal(await claim(),null);
  const resolved=await issue();
  await g.resolveImprovementSignal({signalId:resolved.signals[0].id,context:undefined,status:'dismissed',reason:'checked'});
  assert.equal(await claim(),null);

  await issue('incorrect');await issue('incomplete');
  for(let i=0;i<4;i++)await issue('incorrect');
  assert.equal(await g.claimOrganizationJob({...review,spaceId:'other'}),null);
  const released=(await claim())!;
  assert.equal(released.focus?.check,'multiple');
  assert.equal(released.focus?.membershipId,x);
  assert(!JSON.stringify(organizationTask(released)).includes(secret));
  assert.equal(await claim(),null);
  const links=await receipts(released.id);
  assert.equal(links.rows.length,5);
  assert.equal((await receipts(released.id,links.before)).rows.length,1);
  await assert.rejects(g.manageUsage({action:'reviewReceipts',jobId:released.id},{...actor,operator:false}),{code:'scope_denied'});
  await g.releaseOrganizationJob(released.id);
  assert.deepEqual((await receipts(released.id)).rows,[]);
  const job=(await claim())!;
  assert.equal(job.focus?.reason,'feedback');
  const late=await issue('missing_anchor');
  assert.equal((await receipts(job.id,links.before)).rows.length,1);
  await pass(job.id);await pass(job.id);
  assert.equal((await receipts(job.id)).rows.length,5);
  const detail:any=await g.manageUsage({action:'detail',itemId:links.rows[0].recallId},actor);
  assert(detail.signals[0].checkedAt);
  assert.equal(detail.signals[0].status,'pending');
  await g.close();g=graph();await g.init();
  assert((await g.listImprovementSignals(undefined,50)).some((s:{id:string})=>s.id===late.signals[0].id));
  const retry=(await claim())!;
  assert.equal(retry.focus?.check,'missing_anchor');
  await g.commitOrganizationPlan(retry.id,{operations:[{kind:'defer',membershipIds:[x],reason:'More evidence needed'}]});
  assert.equal(await claim(),null);
  now+=86400001;
  const ready=(await claim())!;
  await pass(ready.id);
  assert.equal(ready.focus?.reason,'feedback');
  assert.equal(await claim(),null);

  await pair();await pair();
  const lease=(await g.claimOrganizationJob({membershipIds:[y]}))!;
  assert.equal(await claim(),null,'never silently issue half a pair');
  await g.releaseOrganizationJob(lease.id);
  const co=(await claim())!;
  assert.equal(co.focus?.check,'co_use');
  assert.equal(co.focus?.otherMembershipId,co.members[1].membership.id);
  assert.deepEqual(new Set(co.members.map(m=>m.membership.id)),new Set([x,y]));
  assert(!JSON.stringify(organizationTask(co)).includes(secret));
  await g.commitOrganizationPlan(co.id,{operations:[{kind:'keep',membershipIds:[co.focus!.membershipId]}]});
  assert.equal(await claim(),null,'an omitted second source waits for retry');
  now+=86400001;
  const coRetry=(await claim())!;
  assert.equal(coRetry.focus?.check,'co_use');
  await pass(coRetry.id);
  assert.equal(await claim(),null);
  assert.equal((await g.listAssociations()).length,0,'suggestions never create links by themselves');
  // The same bodies are available in two spaces. Neither an issue nor a
  // co-use should jump from an explicitly recorded entrance to the other.
  const elsewhere={...scope,spaceId:'alternative'};
  const otherA=await g.addMembership(a.id,elsewhere.spaceId,scope.memoryType);
  const otherB=await g.addMembership(b.id,elsewhere.spaceId,scope.memoryType);
  const manual=(await g.claimOrganizationJob({membershipIds:[otherA.id,otherB.id]}))!;
  await pass(manual.id);
  await issue('missing_anchor',await read(elsewhere));
  await issue('incorrect',await read({episodes:false}));
  await send(await read(elsewhere),[a,b].map(({id})=>({memoryId:id,disposition:'used',reason:secret})),
    [{memoryIds:[a.id,b.id],...scope,reason:secret,context:secret}]);
  assert.equal(await claim(),null);
  const alternate=(await g.claimOrganizationJob({...review,...elsewhere}))!;
  assert.equal(alternate.focus?.check,'missing_anchor');
  assert.equal(alternate.focus?.membershipId,otherA.id);
  await pass(alternate.id);
  assert.equal(await g.claimOrganizationJob({...review,...elsewhere}),null);
  const historical=await read(scope);
  await g.editMemory(a.id,{content:'Index refresh moved to morning.',reason:'new policy',expectedUpdatedAt:(await g.getNodeById(a.id,{trackAccess:false}))!.updatedAt});
  await issue('outdated',historical);
  const updated=(await claim())!;
  assert.equal(updated.focus?.reason,'changed');
  await pass(updated.id);
  assert.equal(await claim(),null);

  // A continuous stream of both new arrivals and reports must leave room
  // for earlier work. Inspect only the focus, not neighbours found by search.
  const backlog=await save(randomUUID());
  const turns:string[]=[];
  for(let round=0;round<6;round++){
    await issue();
    const incoming=await save(randomUUID());
    const next=(await claim())!;
    const focus=next.focus!;
    turns.push(focus.reason==='feedback'?'feedback':focus.order??'only');
    if(focus.order==='recent')assert.equal(focus.membershipId,incoming.memberships[0].id);
    if(focus.order==='oldest'&&!turns.slice(0,-1).includes('oldest'))assert.equal(focus.membershipId,backlog.memberships[0].id);
    await g.commitOrganizationPlan(next.id,{operations:[{kind:'keep',membershipIds:[focus.membershipId]}]});
  }
  assert.equal(turns.filter(t=>t==='feedback').length,3);
  assert(turns.includes('recent')&&turns.includes('oldest'));
  // Force a whole pair over the one-shot limit. A failed claim must not
  // lose either its assignments or the ability to finish the same review.
  const longScope={...scope,spaceId:'manuals'};
  const docs=await Promise.all(['First','Second'].map(label=>g.saveMemory(
    'Freight '+label+' '+('guidance. '.repeat(2600)),{...opts,memberships:[longScope]})));
  const reading=await g.recall({query:'Freight',...longScope});
  const ref=await send(reading.recallId,docs.map(({id})=>({memoryId:id,disposition:'used',reason:secret})),
    [{memoryIds:[docs[0].id,docs[1].id],...longScope,reason:secret,context:secret}]);
  assert.equal(ref.signals.length,1);
  const mode={...review,...longScope};
  await assert.rejects(g.claimOrganizationJob(mode),{code:'material_over_budget'});
  const pages=(await g.claimOrganizationJob({...mode,pageSizeChars:3200}))!;
  assert.equal(pages.focus?.check,'co_use');
  assert.equal(pages.members.length,2);
  await assert.rejects(pass(pages.id),{code:'invalid_input'});
  let page=await g.organizationPage(pages.id);
  const seen=new Set<string>();
  while(!page.complete){
    for(const p of page.parts)if(p.kind==='content'&&p.last)seen.add(p.id);
    page=await g.organizationPage(pages.id,page.token);
  }
  assert.deepEqual(seen,new Set(docs.map(d=>d.id)));
  await pass(pages.id);
  assert.equal((await receipts(pages.id)).rows[0].recallId,reading.recallId);
  assert.equal(await g.claimOrganizationJob(mode),null);
  console.log('PASS continuous review: privacy, versions, co-use, placement, pages, lease, late reports, defer, fair rotation');
}finally{await g.close();await rm(root,{recursive:true,force:true});}
