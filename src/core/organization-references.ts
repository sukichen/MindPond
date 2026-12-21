import type {OrganizationJob,OrganizationPlan,OrganizationOperation} from './graph-types.js';
import {digest} from './growth.js';

/** Short, copyable selectors for this immutable batch. The prefix keeps
 * slots distinct. The suffix detects transcription and cross-batch mistakes.
 * A selector is not a capability. Every resolved ID must pass the usual checks. */
export function organizationRefs(job:OrganizationJob){
  return job.members.map(({membership},i)=>{
    const n=Number.parseInt(digest([job.id,membership.id,membership.version]).slice(0,10),16)%1_000_000;
    return {ref:'m'+String(i+1).padStart(2,'0')+'-'+String(n).padStart(6,'0'),membershipId:membership.id};
  });
}

/** Resolve selectors only in structured input fields, never in memory,
 * explanations or quoted text. Unknown values go through the same rejection
 * as an unissued full ID. The input may also be a raw HTTP/SDK proposal. */
export function resolveOrganizationPlan(job:OrganizationJob,plan:OrganizationPlan):OrganizationPlan{
  if(!Array.isArray(plan?.operations)||!plan.operations.length||plan.operations.length>48)return plan;
  const refs=new Map(organizationRefs(job).map(r=>[r.ref,r.membershipId]));
  const resolve=(id:string)=>refs.get(id)??id;
  return {...plan,operations:plan.operations.map(op=>{
    if(!Array.isArray(op?.membershipIds))return op;
    const resolved={...op,membershipIds:op.membershipIds.map(resolve)} as OrganizationOperation;
    if(resolved.kind==='synthesize'){
      if(resolved.targetMembershipId)resolved.targetMembershipId=resolve(resolved.targetMembershipId);
      if(Array.isArray(resolved.supports))resolved.supports=resolved.supports.map(s=>
        s&&typeof s==='object'?{...s,membershipId:resolve(s.membershipId)}:s);
    }
    return resolved;
  })};
}
