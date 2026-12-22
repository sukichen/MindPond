import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {GraphMemory,type OrganizationPlan} from '../src/core/graph-memory.js';
import {organizationPlanSchema} from '../src/core/host-contract.js';
import {normalizeAnchors} from '../src/core/anchors.js';

process.env.MINDPOND_EMBEDDING_MODE='text';
process.env.MINDPOND_SEMANTIC_BUILD='off';
const root=await mkdtemp(path.join(os.tmpdir(),'mindpond-classification-'));
const open=()=>new GraphMemory('.',{dbPath:path.join(root,'memory.db')});
let g=open();
const placement=(spaceId:string,memoryType:string)=>({spaceId,memoryType});
const save=(content:string,memoryType:string,spaceId='memory')=>g.saveMemory(content,{dimensions:[memoryType],memberships:[placement(spaceId,memoryType)]});
const claim=async(...membershipIds:string[])=>{
  const job=await g.claimOrganizationJob({membershipIds});
  assert(job);
  assert.deepEqual(job.members.map(m=>m.membership.id),membershipIds);
  return job;
};
const plan=(...operations:unknown[])=>organizationPlanSchema.parse({operations});
const link=(a:string,b:string)=>({kind:'associate',membershipIds:[a,b],weight:.82,relation:'prerequisite',reason:'Offline build requires a signed cache.',context:'Only during offline releases.'});
const migrate=(ids:string[],targetSpaceId?:string,targetMemoryType?:string)=>({kind:'reclassify',membershipIds:ids,targetSpaceId,targetMemoryType,reason:'Obsolete import folders covered by a maintained category.'});
const approve=async(jobId:string,p:OrganizationPlan)=>{
  const {classification}=await g.validateOrganizationPlan(jobId,p);
  assert(classification?.reviewId);
  await assert.rejects(g.commitOrganizationPlan(jobId,p),{code:'scope_denied'});
  const hooks={reviewedImpact:classification.reviewId};
  const result=await g.commitOrganizationPlan(jobId,p,undefined,undefined,hooks);
  assert.deepEqual(await g.commitOrganizationPlan(jobId,p,undefined,undefined,hooks),result);
  return {result,classification};
};
try{
  await g.init();
  const config=await save('Cache service amber42 uses offline build releases with signed indexes.','environment');
  const steps=await save('For amber42 offline build releases, check cache index signatures before use.','practice');
  const a=config.memberships[0].id,b=steps.memberships[0].id;
  const foreign=await g.saveMemory('Private amber42 offline build releases.',{sessionId:'other',dimensions:['work'],memberships:[placement('memory','work')]});
  await assert.rejects(claim(a,foreign.memberships[0].id));
  const scoped=await g.organizationCandidates({domain:{kind:'session',id:'other'},membershipId:foreign.memberships[0].id,query:'amber42'});
  assert.deepEqual(scoped.candidates.map(c=>c.memory.id),[foreign.id]);
  await assert.rejects(g.organizationCandidates({membershipId:foreign.memberships[0].id}));
  await assert.rejects(g.claimOrganizationJob({memoryType:''}));
  const review=await g.claimOrganizationJob({reviewMode:'incremental'});
  assert.deepEqual(new Set(review?.members.map(m=>m.memory.id)),new Set([config.id,steps.id]));
  assert(review?.linkCandidates?.length);
  await g.releaseOrganizationJob(review!.id);
  const job=await claim(a,b);
  await assert.rejects(g.validateOrganizationPlan(job.id,plan({kind:'consolidate',membershipIds:[a,b],content:'wrong'})));
  const p=plan(link(a,b));
  await g.validateOrganizationPlan(job.id,p);
  assert.equal((await g.listAssociations(config.id)).length,0);
  await g.commitOrganizationPlan(job.id,p);
  const original=(await g.listAssociations(config.id))[0];
  const existingAssociation={id:original.id,updatedAt:original.updatedAt};
  const basis={reason:'Release checks require verifying the cache.',context:'Offline only.'};
  await assert.rejects(g.upsertAssociation(a,b,'memory','',.82,basis));
  await assert.rejects(g.upsertAssociation(a,b,undefined,undefined,.82,basis,undefined,undefined,
    {existingAssociation:{...existingAssociation,id:'not-an-approved-link'}}),{code:'stale_version'});
  const changed=await g.upsertAssociation(b,a,undefined,undefined,.82,basis,undefined,undefined,{existingAssociation});
  assert.equal(changed.id,original.id);
  assert.equal(changed.evidence?.length,2);
  await assert.rejects(g.upsertAssociation(a,b,undefined,undefined,.4,basis,undefined,undefined,
    {existingAssociation}),{code:'stale_version'});
  for(const [source,target] of [[config,steps],[steps,config]]){
    const hit=(await g.search({nodeId:source.id,maxDepth:1,minScore:0})).find(h=>h.node.id===target.id);
    assert.equal(hit?.score,.82);
    assert.equal(hit?.depth,1);
    assert.equal(hit?.associationPath?.[0].evidenceStatus,'supported');
    assert(hit?.associationPath?.[0].placementA);
    assert.equal((await g.getMemberships(source.id)).length,1);
    assert.deepEqual((await g.search({nodeId:source.id,memoryType:source.memberships[0].memoryType,maxDepth:2})).map(h=>h.node.id),[source.id]);
  }
  const old=placement('old import','fact'),body='Offline build amber42 instructions, with an approved cache digest.';
  const imported=await g.saveMemory(body,{memberships:[old],dimensions:['fact'],anchors:[{...old,text:'How to check the cache?',basis:'an approved cache digest'}]});
  const oldId=imported.memberships[0].id,move=await claim(oldId,b);
  await assert.rejects(g.validateOrganizationPlan(move.id,plan(migrate([oldId],'unknown-project'))));
  await assert.rejects(g.validateOrganizationPlan(move.id,plan(migrate([oldId],undefined,'invented-type'))));
  const mp=plan(migrate([oldId],'memory','work'),link(oldId,b));
  const preview=await g.validateOrganizationPlan(move.id,mp);
  assert(preview.classification);
  assert.deepEqual(preview.classification.empty,{spaces:['old import'],types:['fact']});
  assert.deepEqual(preview.classification.before,{spaces:2,types:3});
  assert.deepEqual(preview.classification.after,{spaces:1,types:3});
  assert.equal(preview.classification.crossings.length,0);
  assert.equal((await g.getMemberships(imported.id))[0].spaceId,'old import');
  await assert.rejects(g.commitOrganizationPlan(move.id,plan(migrate([oldId],'memory','work')),undefined,undefined,{reviewedImpact:preview.classification?.reviewId}),{code:'scope_denied'});
  const migration=await approve(move.id,mp);
  assert.deepEqual(migration.result.updatedMemoryIds,[imported.id]);
  await g.close();g=open();await g.init();
  const after=(await g.getNodeById(imported.id,{trackAccess:false}))!;
  assert.equal(after.content,body);
  assert.equal(after.dimension,'work');
  assert.deepEqual(after.dimensions,['work']);
  assert.equal(after.anchors?.[0].spaceId,'memory');
  assert.equal(after.anchors?.[0].memoryType,'work');
  assert.equal((await g.getMemberships(imported.id))[0].id,oldId);
  assert(!(await g.listSpaces()).some(s=>s.spaceId==='old import'&&s.active));
  assert((await g.search({nodeId:imported.id,maxDepth:1})).some(h=>h.node.id===steps.id));
  assert.equal((await g.listAssociations(imported.id))[0].evidence?.length,1);

  const inputs=[placement('memory','practice'),placement('memory','work')];
  const redundant=await g.saveMemory('Cache proxy health check',{dimensions:['practice','work'],memberships:inputs,
    anchors:inputs.map(p=>({...p,text:'Check proxy health',basis:'Cache proxy',summary:'Check the proxy.',
      details:[{topic:'health',basis:'health check'}]}))});
  const source=redundant.memberships.find(m=>m.memoryType==='practice')!.id;
  const target=redundant.memberships.find(m=>m.memoryType==='work')!.id;
  await assert.rejects(claim(source,target));
  const cancelled=await claim(source);
  await g.cancelOrganizationJob(cancelled.id);
  await assert.rejects(g.commitOrganizationPlan(cancelled.id,{operations:[]}),/stale_work_lease/);
  const prior=await claim(target,a);
  await g.commitOrganizationPlan(prior.id,plan({...link(target,a),weight:.61,reason:'Earlier cache health review.'}));
  const fold=await claim(source,a);
  await assert.rejects(claim(target));
  const folded=await approve(fold.id,plan(link(source,a),migrate([source],undefined,'work')));
  const foldChange=folded.classification.changes[0];
  assert(foldChange.kind==='reclassify'&&foldChange.duplicateAnchorIds?.length===1);
  assert.deepEqual((await g.getMemberships(redundant.id,{activeOnly:true})).map(m=>m.id),[target]);
  const retained=(await g.getNodeById(redundant.id,{trackAccess:false}))!;
  const normalized=normalizeAnchors(retained.anchors,retained.content,[inputs[1]]);
  assert.equal(normalized.length,1);
  assert.equal(normalized[0].details?.[0].basis,'health check');
  assert((await g.search({nodeId:redundant.id,maxDepth:1})).some(h=>h.node.id===config.id));
  const mergedEdges=await g.listAssociations(redundant.id);
  assert.equal(mergedEdges.length,1);
  assert.equal(mergedEdges[0].weight,.82);
  assert.equal(mergedEdges[0].evidenceStatus,'needs_review');
  assert.deepEqual(new Set(mergedEdges[0].evidence?.map(e=>e.reason)),new Set(['Earlier cache health review.',link(source,a).reason]));

  const conflict=await g.saveMemory('Separate checks for proxy and client.',{dimensions:['practice','work'],memberships:inputs,
    anchors:inputs.map((p,i)=>({...p,text:i?'Check   health':'check health',basis:i?'proxy':'client'}))});
  const conflictId=conflict.memberships.find(m=>m.memoryType==='practice')!.id;
  const conflictJob=await claim(conflictId);
  await assert.rejects(g.validateOrganizationPlan(conflictJob.id,plan(migrate([conflictId],undefined,'work'))),/同名检索锚点/);
  assert.equal((await g.getNodeById(conflict.id,{trackAccess:false}))?.anchors?.length,2);
  await g.releaseOrganizationJob(conflictJob.id);

  const scratch=await save('empty test record','lesson','scratch');
  const discard=(id:string)=>({kind:'discard',membershipIds:[id],reason:'Accidental empty test import, explicitly checked.'});
  const cleanup=await claim(scratch.memberships[0].id,b);
  await assert.rejects(g.validateOrganizationPlan(cleanup.id,plan(discard(b))));
  const clear=plan(discard(scratch.memberships[0].id));
  const {result,classification}=await approve(cleanup.id,clear);
  assert.deepEqual(result.deletedMemoryIds,[scratch.id]);
  assert.deepEqual(classification.empty,{spaces:['scratch'],types:['lesson']});
  assert(!await g.getNodeById(scratch.id,{trackAccess:false}));

  const remote=await save('Separate project requiring amber42 signing verification.','practice','other-project');
  const crossing=await claim(b,remote.memberships[0].id);
  const cross=await approve(crossing.id,plan(link(b,remote.memberships[0].id)));
  assert.equal(cross.classification.crossings.length,1);
  assert((await g.search({nodeId:steps.id,maxDepth:1})).some(h=>h.node.id===remote.id));
  assert(!(await g.search({nodeId:steps.id,spaceId:'memory',maxDepth:2})).some(h=>h.node.id===remote.id));
  const narrow=await g.claimOrganizationJob({membershipIds:[b],spaceId:'memory'});
  assert(narrow);
  assert(narrow.associations?.some(edge=>edge.outsideFilters));
  assert(!JSON.stringify(narrow).includes('Separate project requiring amber42'));
  await g.releaseOrganizationJob(narrow.id);
  const typesOnly=await g.claimOrganizationJob({memoryType:'practice'});
  assert.deepEqual(new Set(typesOnly?.members.map(m=>m.membership.spaceId)),new Set(['memory','other-project']));
  await g.releaseOrganizationJob(typesOnly!.id);
  const both=await g.saveMemory('Multi-category record.',{dimensions:['environment','work'],memberships:[placement('memory','work')]});
  const request=await g.organizationRequests.createRequest({batchSize:24});
  const batch=await g.organizationRequests.nextBatch(request.requestId);
  assert(batch.batch);
  assert.equal(batch.batch.members.filter(m=>m.memory.id===both.id).length,1);
  assert(!batch.batch.members.some(m=>m.memory.id===foreign.id));
  assert.equal(batch.batch.members.length,request.total);
  await g.commitOrganizationPlan(batch.batch.id,{operations:[]});
  assert.equal((await g.organizationRequests.nextBatch(request.requestId)).batch,null);
  assert.equal((await g.organizationRequests.getRequest(request.requestId))?.status,'completed');
  await save('Legacy staging area A','lesson','obsolete-name');
  await save('Legacy staging area B','fact','obsolete-name');
  const pass=await g.organizationRequests.createRequest({spaceId:'obsolete-name',reviewMode:'classification',batchSize:1,idempotencyKey:'cleanup'});
  assert.equal(pass.total,2);
  await assert.rejects(g.organizationRequests.createRequest({spaceId:'obsolete-name',batchSize:1,idempotencyKey:'cleanup'}),{code:'idempotency_conflict'});
  for(let i=0;i<2;i++){
    await g.close();g=open();await g.init();
    const next=await g.organizationRequests.nextBatch(pass.requestId);
    assert(next.batch?.classificationReview);
    assert.deepEqual(next.batch.classificationContext?.spaces,[{spaceId:'obsolete-name',active:2-i}]);
    const id=next.batch.members[0].membership.id;
    await approve(next.batch.id,plan(migrate([id],'memory','work')));
  }
  assert.equal((await g.organizationRequests.nextBatch(pass.requestId)).batch,null);
  const done=await g.organizationRequests.getRequest(pass.requestId);
  assert.equal(done?.concluded.reviewed,2);
  assert.equal(done?.receipt?.stats?.reclassifiedMembers,2);
  assert.equal(done?.receipt?.stats?.deletedContents,0);
  assert(!(await g.listSpaces()).some(s=>s.spaceId==='obsolete-name'&&s.active));
  const accidental=await save('Temporary import marker','fact','obsolete-test');
  const removal=await g.organizationRequests.createRequest({spaceId:'obsolete-test',reviewMode:'classification'});
  const removeBatch=await g.organizationRequests.nextBatch(removal.requestId);
  assert(removeBatch.batch);
  await approve(removeBatch.batch.id,plan(discard(accidental.memberships[0].id)));
  await g.close();g=open();await g.init();
  const settled=await g.organizationRequests.nextBatch(removal.requestId);
  assert(!settled.batch);
  assert.equal(settled.progress.receipt?.stats?.deletedContents,1);
  assert.equal(settled.progress.receipt?.stats?.modifiedItems,0);
  assert.equal(settled.progress.receipt?.mutations,1);
  assert(!await g.getNodeById(accidental.id,{trackAccess:false}));
  const cleanupBatch=await g.claimOrganizationJob({reviewMode:'classification'});
  assert(cleanupBatch?.classificationReview);
  assert.equal(cleanupBatch.classificationContext?.spaces[0].spaceId,'memory');
  assert(!cleanupBatch.classificationContext?.types.some(t=>t.memoryType==='lesson'));
  assert.equal(new Set(cleanupBatch.members.map(m=>m.memory.id)).size,cleanupBatch.members.length);
  await g.releaseOrganizationJob(cleanupBatch.id);

  // Two legacy types represent the same project knowledge. Keep a genuinely
  // different procedure and its link, and remove only a standalone placeholder.
  const demo={kind:'session' as const,id:'migration-demo'};
  const example=async(content:string,spaceId:string,memoryType:string)=>{
    const item=await g.saveMemory(content,{sessionId:demo.id,dimensions:[memoryType],memberships:[placement(spaceId,memoryType)]});
    return item.memberships[0].id;
  };
  const main=await example('Release project overview','release','work');
  const procedure=await example('Verify signed offline package before deployment','release','practice');
  const left=await example('The release project uses the signed package index.','import-a','fact');
  const right=await example('The release project stores signing logs in its artifact store.','import-b','lesson');
  const placeholder=await example('Empty staging import marker','test','decision');
  const before=await g.claimOrganizationJob({domain:demo,membershipIds:[left,procedure]});
  await approve(before!.id,plan(link(left,procedure)));
  const demoBatch=await g.claimOrganizationJob({domain:demo,reviewMode:'classification'});
  assert(demoBatch);
  const proposed=plan(migrate([left,right],'release','work'),discard(placeholder));
  const demoResult=await approve(demoBatch.id,proposed);
  assert.deepEqual(demoResult.classification.before,{spaces:4,types:5});
  assert.deepEqual(demoResult.classification.after,{spaces:1,types:2});
  const domainContext={domains:[demo],sessionId:demo.id};
  const remaining=await g.listSpaces(domainContext,false,true);
  assert.deepEqual(remaining.map(r=>[r.spaceId,r.memoryType,r.active]),[['release','practice',1],['release','work',3]]);
  const kept=(await g.organizationCandidates({domain:demo})).candidates.map(c=>c.membership.id);
  assert.deepEqual(new Set(kept),new Set([main,procedure,left,right]));
  const incident=await g.listAssociations(undefined,{context:domainContext,membershipIds:[left]});
  assert.equal(incident.length,1);
  assert(incident[0].evidence?.length);
  assert.equal(incident[0].evidenceStatus,'needs_review');
  // Another import can change which categories disappear even when no
  // issued document changed. Require a new preview in that case.
  const stale=await example('Stale preview fixture','last-record','work');
  const leased=await g.claimOrganizationJob({domain:demo,membershipIds:[stale]});
  const removeLast=plan(discard(stale));
  const staleReview=await g.validateOrganizationPlan(leased!.id,removeLast);
  assert.deepEqual(staleReview.classification?.empty.spaces,['last-record']);
  await example('Another independent release record','last-record','work');
  await assert.rejects(g.commitOrganizationPlan(leased!.id,removeLast,undefined,undefined,
    {reviewedImpact:staleReview.classification!.reviewId}),{code:'scope_denied'});
  const fresh=await g.validateOrganizationPlan(leased!.id,removeLast);
  assert.deepEqual(fresh.classification?.empty.spaces,[]);
  await example('Separate project appeared during review','additional-range','work');
  await assert.rejects(g.commitOrganizationPlan(leased!.id,removeLast,undefined,undefined,
    {reviewedImpact:fresh.classification!.reviewId}),{code:'scope_denied'});
  await g.releaseOrganizationJob(leased!.id);
  console.log('PASS reviewed cleanup: 4 spaces to 1, 5 types to 2, 4 useful originals and 1 association retained');
  console.log('PASS mixed organization, scoped recall, reviewed migration, duplicate folds, cleanup and owner watermark');
}finally{
  await g.close();
  await rm(root,{recursive:true,force:true});
}
