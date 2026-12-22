import type {OrganizationJob,OrganizationPlan} from './graph-types.js';
import {MindPondError} from './errors.js';

/** Empty means an explicit check of all members. Once the plan mentions
 * specific members, coverage must be attributed separately to each one. */
export function memberOutcome(plan:OrganizationPlan,id:string){
  if(!plan.operations.length)return 'no_change';
  const uses=plan.operations.filter(op=>op.membershipIds.includes(id)||
    (op.kind==='synthesize'&&op.targetMembershipId===id));
  if(!uses.length)return 'uncovered';
  if(uses.some(op=>op.kind==='defer'))return 'deferred';
  return uses.every(op=>op.kind==='keep')?'no_change':'reviewed';
}

/** Index edits preserve the source body and membership version. They can be
 * combined with reads of that version, but not with competing replacements. */
export function checkCombinedOperations(plan:OrganizationPlan){
  const uses=new Map<string,number[]>();
  for(const [i,op] of plan.operations.entries()){
    for(const id of op.membershipIds){
      const prior=uses.get(id)??[];
      for(const j of prior){
        const other=plan.operations[j];
        if(op.kind==='discard'||other.kind==='discard'||
           (op.kind==='reclassify'&&other.kind!=='associate')||
           (other.kind==='reclassify'&&op.kind!=='associate'))
          throw new MindPondError('invalid_input','删除的记忆不能同时做其他操作。每条来源只能迁移一次，可同时提出关联。');
        const defer=op.kind==='defer'||other.kind==='defer';
        const duplicate=op.kind==='reanchor'&&other.kind==='reanchor';
        if(!defer&&!duplicate)continue;
        throw new MindPondError('invalid_input',defer?'A deferred member needs a single, separate conclusion.':'Supply one complete reanchor per member.',{
          field:'operations['+i+'].membershipIds',
          details:{membershipId:id,conflictingOperations:[j,i]},
          nextAction:defer?'Either defer this member or finish the supported change. Remove the conflicting operation.':
            'Combine the entrances into one reanchor, keeping useful prior details and conditions.'});
      }
      prior.push(i);
      uses.set(id,prior);
    }
  }
}

/** Describe loss without copying evidence or the full source into feedback. */
export function organizationImpact(job:OrganizationJob,plan:OrganizationPlan){
  const outcomes=job.members.map(({membership:{id}})=>({membershipId:id,status:memberOutcome(plan,id)}));
  const anchorChanges=[];
  const warnings:string[]=[];
  for(const [index,op] of plan.operations.entries()){
    if(op.kind!=='reanchor')continue;
    const id=op.membershipIds[0];
    const n=job.members.findIndex(r=>r.membership.id===id);
    const {membership}=job.members[n];
    const old=(job.members[n].memory.anchors??[]).filter(a=>a.spaceId===membership.spaceId&&a.memoryType===membership.memoryType);
    const missing=old.filter(a=>!op.anchors.some(b=>b.text.trim()===a.text&&b.basis.trim()===a.basis&&b.turn===a.turn));
    const lostDetails=old.flatMap(a=>(a.details??[]).flatMap((d,i)=>
      op.anchors.some(b=>b.details?.some(v=>v.topic.trim()===d.topic&&v.basis.trim()===d.basis&&v.turn===d.turn))?[]:[a.id+'.'+i]));
    const summaries=old.filter(a=>a.summary&&!op.anchors.some(b=>b.summary?.trim()===a.summary));
    const hints=old.filter(a=>a.hint&&!op.anchors.some(b=>b.hint?.trim()===a.hint));
    anchorChanges.push({operation:index,membershipId:id,before:old.length,after:op.anchors.length,
      removedOrChanged:missing.map(a=>a.id),lostDetailRefs:lostDetails,changedSummaries:summaries.map(a=>a.id),changedHints:hints.map(a=>a.id)});
    if(missing.length||lostDetails.length||summaries.length||hints.length)
      warnings.push(`来源 ${n+1} 重建后将替换或移除 ${missing.length} 个入口、${lostDetails.length} 项细节、${summaries.length} 份摘要、${hints.length} 条提醒。请核对条件、例外及原文依据。`);
  }
  return {outcomes,anchorChanges,warnings};
}
