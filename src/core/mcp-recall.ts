import type {SearchResult,RetrievalDiagnostics} from './graph-types.js';
import type {MemoryOwner} from './memory-owners.js';
import type {recallEntry,RecallBudget,RecallPresentation} from './context-assembly.js';

// The save preview already restricts duplicate lookup to the target domain
// and zero hops. Project only after selection, independently of linkReview.
export function duplicatePreview(entry:ReturnType<typeof recallEntry>){
  if(entry.depth||entry.associationPath?.length)return entry;
  // Even an empty evidence array is part of the record contract.
  const {routes,domain,layer,score,rerankScore,depth,path,membershipPath,associationPath,...evidence}=entry;
  return evidence;
}

// Project before measuring the result budget. The unabridged hits still
// drive ranking, version checks, audit paths, and the delivery receipt.
export function conciseEntry(hit:SearchResult, placement?:{
  owner:MemoryOwner; inheritedReadOnly?:boolean; officePolicy?:{locked:number};
}, actor?:MemoryOwner) {
  const {node,sourceWindows,associationPath}=hit;
  const owner=placement?.owner;
  const different=owner&&(owner.kind!==actor?.kind||owner.id!==actor?.id);
  const review=hit.freshness?.status==='needs_review'||associationPath?.some(e=>e.evidenceStatus==='needs_review');
  const relations=[...new Set(associationPath?.flatMap(e=>
    e.relations?.filter(r=>r.relation!=='complements').map(r=>r.relation)??[]))];
  // Never shorten conditions or copy the entire graph as evidence. Preserve
  // date boundaries and uncertainty, including when returning a summary.
  const unknowns=[...new Set(node.profiles?.flatMap(p=>p.unknowns))];
  const dates=node.sourceRefs?.flatMap(({effectiveFrom,effectiveUntil},index)=>
    effectiveFrom||effectiveUntil?[{index,effectiveFrom,effectiveUntil}]:[]);
  return {
    ...(hit.episodeUse?{episodeUse:hit.episodeUse}:{}),id:node.id,updatedAt:node.updatedAt,content:node.content,
    ...(different?{owner}:{}),
    ...(!placement&&(node.domain.kind!=='personal'||node.domain.id!=='default')?{domain:node.domain}:{}),
    ...(node.kind==='event'||node.layer==='L0'?{kind:'event'}:{}),
    ...(placement?.inheritedReadOnly?{inheritedReadOnly:true}:{}),
    ...(placement?.officePolicy?.locked?{locked:true}:{}),
    ...(review?{freshness:'needs_review'}:{}),
    ...(relations.length?{check:'Check '+relations.join(', ')+' direction and conditions via memory_connections.'}:{}),
    ...(hit.routes?.includes('associationLead')?{lead:true}:{}),
    ...(unknowns.length?{unknowns}:{}),
    ...(sourceWindows?{sourceWindows}:{}),
    ...(dates?.length?{dates}:{}),
  };
}

type Page<T>={supplementAvailable?:boolean;recallId:string;results:T[];remaining?:number;nextCursor?:string|null;
  retrieval?:RetrievalDiagnostics;contextBudget?:RecallBudget;expansionHint?:string;
  suggestions?:Array<{kind:string;ids:string[];basis:string}>};

export function conciseRecall<T extends RecallPresentation>(page:Page<T>,explicitBudget=false,situation?:readonly unknown[]){
  const {recallId,results,nextCursor,retrieval,contextBudget:budget}=page;
  const check=page.suggestions?.filter(s=>s.kind==='compare_versions'||s.kind==='possible_conflict');
  const fallback=retrieval?.profile?.fallbackReason;
  const unavailable=retrieval?.channels.filter(c=>c.status==='failed'||c.status==='unavailable').map(c=>c.channel);
  // An over-budget original is never recorded as delivered. Keep a route
  // to it without duplicating its ID or emitting an unbounded candidate log.
  const omitted=budget?.omitted??[];
  return {
    recallId,results,
    // Only suggest a mode on a real supplement receipt. A caller looking
    // for a situated link can go straight there. Auto can also choose a
    // source or the next ordinary result. Never echo the supplied facts.
    ...(page.expansionHint?{expansionHint:'For missing details use memory_expand or memory_get(nodeId=id).'}:
      page.supplementAvailable&&(results.length||omitted.length)?{expansionHint:situation?.length
        ?'Links? memory_expand({recallId, supplement:"episode"}).'
        :'If needed, memory_expand({recallId,supplement:"auto"}).'}:{}),
    ...(nextCursor?{nextCursor}:{}),
    ...(retrieval?.degraded||fallback?{degraded:fallback||unavailable?.join(', ')||true}:{}),
    ...(check?.length?{suggestions:check}:{}),
    ...(budget&&(explicitBudget||omitted.length)?{contextBudget:{used:budget.used,limit:budget.limit,
      ...(omitted.length?{omitted:omitted.slice(0,5).map(({memoryId,requiredBytes})=>({memoryId,requiredBytes})),
        ...(omitted.length>5?{moreOmitted:omitted.length-5}:{}),
        retry:omitted.some(o=>o.reason==='result_limit')
          ?'Raise limit for complete groups or use memory_expand with enough contextBudgetBytes.'
          :'Use memory_get or a larger contextBudgetBytes.'}:{})}}:{}),
  };
}
