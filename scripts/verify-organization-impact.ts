import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {GraphMemory} from '../src/core/graph-memory.js';
import {organizationPlanSchema} from '../src/core/host-contract.js';
import {organizationTask} from '../src/core/organization-policy.js';
import {MindPondError} from '../src/core/errors.js';

process.env.MINDPOND_EMBEDDING_MODE='text';
process.env.MINDPOND_SEMANTIC_BUILD='off';
const root=await mkdtemp(join(tmpdir(),'pond-impact-'));
const scope={spaceId:'memory',memoryType:'work'};
const config={memberships:[scope],dimensions:['work']};
const plan=(...operations:unknown[])=>organizationPlanSchema.parse({operations});
const now={value:Date.now()};
const open=async(name:string)=>{
  const g=new GraphMemory(root,{dbPath:join(root,name+'.db'),clock:()=>++now.value});
  await g.init();
  return g;
};
const reason='Different scopes have separate schedules.';
const change=(id:string)=>({kind:'reanchor',membershipIds:[id],anchors:[{...scope,text:'Ferry schedule',basis:'every two days'}],reason});
const defer=(id:string)=>({kind:'defer',membershipIds:[id],reason:'Check the winter exception first.'});
const save=async(g:GraphMemory,body:string)=>(await g.saveMemory(body,config)).memberships![0].id;
try{
  for(const order of ['index-first','index-last']){
    const g=await open(order);
    try{
      const a=await save(g,'The ferry used to run weekly all year.');
      const content='The ferry now runs every two days. Winter stays weekly.';
      const {id,memberships}=await g.saveMemory(content,{
        ...config,anchors:[{...scope,text:'Seasonal crossing',basis:'every two days',summary:'Every two days except winter.',
          details:[{topic:'Winter exception',basis:'Winter stays weekly.'}]}]});
      const b=memberships![0].id;
      const job=await g.claimOrganizationJob({...scope,membershipIds:[a,b]});
      assert(job);
      const index=change(b);
      const link={kind:'associate',membershipIds:[b,a],relation:'updates',context:'Off winter only.',weight:0.8,reason};
      const profile={kind:'synthesize',membershipIds:[a,b],content:'The ferry now runs every two days outside winter. Winter stays weekly.',
        profile:{title:'Ferry intervals',coverage:['Seasonal timetable'],unknowns:['Exact departure times']},reason,
        supports:[{membershipId:a,context:'Earlier schedule',claim:'Weekly all year.'},{membershipId:b,context:'New schedule',claim:'Every two days except in winter.'}]};
      for(const conflict of [[index,index],[defer(b),link],[link,defer(b)],[{kind:'keep',membershipIds:[b]},defer(b)]]){
        await assert.rejects(g.validateOrganizationPlan(job.id,plan(...conflict)),e=>{
          assert(e instanceof MindPondError&&e.code==='invalid_input');
          assert.deepEqual(e.details?.conflictingOperations,[0,1]);
          assert.equal(e.details?.membershipId,b);
          return true;
        });
      }
      const combined=order==='index-first'?plan(index,link,profile):plan(profile,link,index);
      const preview=await g.validateOrganizationPlan(job.id,combined);
      assert.equal(preview.anchorChanges.length,1);
      assert.equal(preview.anchorChanges[0].lostDetailRefs.length,1);
      assert.equal(preview.anchorChanges[0].changedSummaries.length,1);
      assert(preview.warnings.length);
      assert(preview.outcomes.every(o=>o.status==='reviewed'));
      const receipt=await g.commitOrganizationPlan(job.id,combined);
      assert.deepEqual(await g.commitOrganizationPlan(job.id,combined),receipt);
      const source=await g.getNodeById(id,{trackAccess:false});
      assert.equal(source?.content,content);
      assert.equal(source?.anchors?.[0].text,'Ferry schedule');
      const edges=await g.listAssociations(undefined,{membershipIds:[a,b]});
      assert.equal(edges.filter(e=>[e.memberAId,e.memberBId].every(v=>v===a||v===b)&&e.evidenceStatus==='supported').length,1);
      assert.equal(receipt.createdMemoryIds.length,1);
      const derived=(await g.getMemberships(receipt.createdMemoryIds[0]))[0];
      const current=await g.getProfile(derived.id,{context:{domains:[{kind:'personal',id:'default'}]}});
      assert.equal(current.supports.length,2);
      assert.notEqual(current.freshness.status,'needs_review');
      const revision=await g.claimOrganizationJob({...scope,membershipIds:[a,b,derived.id]});
      assert(revision);
      const ids=organizationTask(revision).planRefs!;
      const ref=(id:string)=>ids.find(r=>r.membershipId===id)!.ref;
      const revise=plan({...profile,membershipIds:[ref(a),b],targetMembershipId:ref(derived.id),
        reason:'Recheck '+ref(a)+' as a literal example.',supports:profile.supports.map(s=>({...s,membershipId:ref(s.membershipId)}))});
      const {operations}=await g.validateOrganizationPlan(revision.id,revise);
      const op=operations[0];
      assert(op.kind==='synthesize');
      assert.deepEqual(op.membershipIds,[a,b]);
      assert.equal(op.targetMembershipId,derived.id);
      assert.deepEqual(op.supports,profile.supports);
      assert(op.reason.includes(ref(a)),'selectors are never substituted in arbitrary text');
      const unissued=plan({...profile,supports:[{...profile.supports[0],membershipId:'mInvalid'},profile.supports[1]]});
      await assert.rejects(g.validateOrganizationPlan(revision.id,unissued));
      await g.commitOrganizationPlan(revision.id,revise);
      assert.equal((await g.getProfile(derived.id,{context:{domains:[{kind:'personal',id:'default'}]}})).supports.length,2);
    }finally{await g.close();}
  }
  let g=await open('outcomes');
  try{
    const a=await save(g,'Check the annual calendar.');
    const b=await save(g,'The freight line runs every two days.');
    const c=await save(g,'Await the regional notice.');
    const d=await save(g,'The toll remains unchanged.');
    const {requestId}=await g.organizationRequests.createRequest({...scope,batchSize:4});
    const {batch}=await g.organizationRequests.nextBatch(requestId);
    assert(batch&&batch.members.length===4);
    const mixed=plan(defer(a),change(b),{kind:'keep',membershipIds:[d],reason:'No changes.'});
    const preview=await g.validateOrganizationPlan(batch.id,mixed);
    assert.deepEqual(Object.fromEntries(preview.outcomes.map(o=>[o.membershipId,o.status])),
      {[a]:'deferred',[b]:'reviewed',[c]:'uncovered',[d]:'no_change'});
    await g.commitOrganizationPlan(batch.id,mixed);
    // A lost acknowledgement must recover from the persisted plan after restart.
    await g.close();
    g=await open('outcomes');
    await g.organizationRequests.nextBatch(requestId);
    const result=await g.organizationRequests.getRequest(requestId);
    assert.equal(result?.status,'partial');
    assert.deepEqual(result?.concluded,{reviewed:1,deferred:1,no_change:1,failed:0,uncovered:1});
    assert.deepEqual(result?.receipt?.uncovered,[{membershipId:c,reason:'omitted_from_plan'}]);
    const next=await g.organizationRequests.createRequest({...scope,batchSize:4});
    const task=await g.organizationRequests.nextBatch(next.requestId);
    assert(task.batch);
    await g.commitOrganizationPlan(task.batch.id,plan());
    await g.organizationRequests.reportBatch(next.requestId,task.batch.id,{result:'failed'});
    assert.equal((await g.organizationRequests.getRequest(next.requestId))?.concluded.no_change,task.batch.members.length);
  }finally{await g.close();}
}finally{await rm(root,{recursive:true,force:true});}
console.log('Organization preview, composable edits, conflict checks, replay, mixed outcomes and restart verified.');
