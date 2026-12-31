import {routes as episodeRoutes,units as episodeUnits} from './episodes/retrieve.js';
import {localEvidence,originalPassages,type RecallCard} from './local-evidence.js';
import { createHash } from 'node:crypto';
import type { GraphMemory, SearchResult } from './graph-memory.js';
import { MindPondError } from './errors.js';

// HTTP and MCP expose the same public fields. Never forward raw vectors.
export function connectionEntry({node, edge, direction}: Awaited<ReturnType<GraphMemory['getConnections']>>[number]) {
  return {
    edgeId: edge.id, label: edge.label, weight: edge.weight, direction,
    node: {id:node.id, dimension:node.dimension, layer:node.layer, content:node.content, importance:node.importance},
  };
}
export function duplicateEntry({keep, duplicates}: Awaited<ReturnType<GraphMemory['findDuplicates']>>[number]) {
  return {
    keep: {id:keep.id, content:keep.content, importance:keep.importance, accessCount:keep.accessCount},
    duplicates: duplicates.map(({node, similarity}) => ({id:node.id, content:node.content, importance:node.importance, similarity})),
  };
}

/** Shared wire shape makes the budget identical for HTTP and MCP. */
export function recallEntry(r:SearchResult) {
  return {...(r.assumed?{assumed:r.assumed}:{}),...(r.episodeUse?{episodeUse:r.episodeUse}:{}),id:r.node.id,updatedAt:r.node.updatedAt,routes:r.routes,domain:r.node.domain,dimension:r.node.dimension,dimensions:r.node.dimensions,kind:r.node.kind,
    matchedAnchors:r.matchedAnchors,dimensionBridges:r.dimensionBridges,layer:r.node.layer,content:r.node.content,
    importance:r.node.importance,tags:r.node.tags,score:r.score,...(r.rerankScore===undefined?{}:{rerankScore:r.rerankScore}),depth:r.depth,path:r.path,membershipPath:r.membershipPath,
    associationPath:r.associationPath,...(r.sourceWindows?{sourceWindows:r.sourceWindows}:{}),spaceId:r.spaceId,memoryType:r.memoryType,sourceRefs:r.node.sourceRefs,
    profiles:r.node.profiles,freshness:r.freshness,nearDuplicates:r.nearDuplicates};
}
export interface RecallBudget {
  unit:'utf8_bytes'; limit:number; used:number; candidates:number; selected:number;
  omitted:Array<{memoryId:string;reason:'over_budget'|'result_limit';requiredBytes?:number;updatedAt?:number;read?:{tool:'memory_get';arguments:{nodeId:string}}}>;
  appliesTo:'JSON.stringify({results})';
}
export function validateContextBudget(budget:unknown,field:'contextBudgetBytes'|'inspectionBudgetBytes'='contextBudgetBytes'): asserts budget is number|undefined {
  if(budget!==undefined&&(!Number.isInteger(budget)||Number(budget)<32||Number(budget)>2000000))
    throw new MindPondError('invalid_input',field+' must be an integer from 32 to 2000000',{field,nextAction:'Choose a byte budget for complete result records; this is not an exact tokenizer count.'});
}
function rankedUnique(results:SearchResult[]) {
  const unique=new Map<string,SearchResult>();
  for(const result of results) {
    const previous=unique.get(result.node.id);
    if(!previous||result.score>previous.score) unique.set(result.node.id,result);
  }
  // Search already chose an order across channels, time and reranker.
  return [...unique.values()];

}

function recallBudget(limit:number,candidates:number,maxRecords:number) {
  validateContextBudget(limit);
  const budget:RecallBudget={unit:'utf8_bytes',limit,used:Buffer.byteLength(JSON.stringify({results:[]})),candidates,
    selected:0,omitted:[],appliesTo:'JSON.stringify({results})'};
  return {
    budget,
    reachedLimit(memoryId:string) {
      if(budget.selected<maxRecords) return false;
      budget.omitted.push({memoryId,reason:'result_limit'});
      return true;
    },
    remaining(){return budget.limit-budget.used-(budget.selected?1:0);},
    fits(memoryId:string,entry:unknown) {
      const added=Buffer.byteLength(JSON.stringify(entry),'utf8')+(budget.selected?1:0);
      if(budget.used+added>limit) {
        budget.omitted.push({memoryId,reason:'over_budget'});
        return false;
      }
      budget.used+=added;
      budget.selected++;
      return true;
    },
  };
}

export function assembleRecall(results:SearchResult[],limit:number,maxRecords=500) {
  const ordered=rankedUnique(results);
  const {budget,reachedLimit,fits}=recallBudget(limit,ordered.length,maxRecords);
  const selected=ordered.filter(result=>!reachedLimit(result.node.id)&&fits(result.node.id,recallEntry(result)));
  return {results:selected,contextBudget:budget};
}

export const EXPANSION_HINT='Use the evidence above if sufficient. Only for a specific missing or disputed fact, batch memory_expand once with items [{id,query}] or [{id,ref}].';
export type RecallPresentation={
  representation?:'summary'|'excerpts';
  details?:{ref:string;topic:string}[];
  read?:{tool:'memory_get';arguments:{nodeId:string}};
  evidence?:string[];
};
// The cursor identifies a position in the freshly authorized, ranked set.
// A changed body, query, order or scope must not silently skip a record.
export async function assemblePresentedRecall<T>(
  candidates:SearchResult[],limit:number|undefined,maxRecords:number,present:(result:SearchResult)=>Promise<T>,
  page:{cursor?:string;scope:string;softLimit?:boolean;excerpts?:boolean;cards?:Map<string,RecallCard>;query?:string;concise?:boolean},
) {
  const ordered=rankedUnique(candidates);
  const hash=createHash('sha256').update(page.scope);
  for(const hit of ordered){
    const {node}=hit;
    hash.update(JSON.stringify([node.id,node.updatedAt])).update(node.content);
    const route=episodeRoutes.get(hit);
    if(route)hash.update(JSON.stringify([route.points,route.links,route.revisions,hit.episodeUse]));
    if(hit.assumed)hash.update(JSON.stringify(hit.assumed));
  }
  if(page.cards?.size)hash.update(JSON.stringify([...page.cards]));
  const signature=hash.digest('base64url');
  const offset=page.cursor===undefined?0:Number(String(page.cursor).split('.')[0]);
  if(page.cursor!==undefined&&(!Number.isSafeInteger(offset)||offset<=0||offset>=ordered.length||page.cursor!==offset+'.'+signature))
    throw new MindPondError('stale_version','Recall results or scope changed. Repeat the original query without cursor.');
  const selected:SearchResult[]=[],results:T[]=[];
  const digests=new Map<number,RecallCard>();
  const meter=limit===undefined?undefined:recallBudget(limit,ordered.length,maxRecords);
  let index=offset;
  for(;index<ordered.length&&selected.length<maxRecords;index++){
    const hit=ordered[index],card=page.cards?.get(hit.node.id);
    const group=episodeUnits.get(hit);
    if(group){
      if(group.some((item,i)=>item!==ordered[index+i]))
        throw new MindPondError('stale_version','An episode changed. Restart the search.');
      if(group.length>maxRecords){
        for(const h of group)meter?.budget.omitted.push({memoryId:h.node.id,reason:'result_limit'});
        index+=group.length-1;
        continue;
      }
      if(selected.length+group.length>maxRecords)break;
      const entries:T[]=[];
      for(const item of group)entries.push(await present(item));
      if(meter){
        const requiredBytes=Buffer.byteLength(JSON.stringify({results:entries}));
        const delta=requiredBytes-Buffer.byteLength('{"results":[]}')+(selected.length?1:0);
        if(requiredBytes>meter.budget.limit){
          for(const h of group)meter.budget.omitted.push({memoryId:h.node.id,reason:'over_budget',requiredBytes});
          index+=group.length-1;
          continue;
        }
        if(delta+meter.budget.used>meter.budget.limit)break;
        meter.budget.used+=delta;meter.budget.selected+=group.length;
      }
      selected.push(...group);results.push(...entries);
      index+=group.length-1;
      continue;
    }
    let entry=await present(hit),compact=false;
    if((card||page.excerpts) && entry && typeof entry==='object' && 'content' in entry && entry.content===hit.node.content){
      const [first,...rest]=page.excerpts?originalPassages(hit.node.content,page.query??''):[];
      const brief={...entry,content:card?.summary??first,representation:card?'summary':'excerpts',
        ...(rest.length?{evidence:rest}:{}),
        ...(page.concise?{}:{read:{tool:'memory_get',arguments:{nodeId:hit.node.id}}})};
      // Avoid returning a second copy of the summary in anchor metadata.
      if('anchors' in brief)delete brief.anchors;
      if(brief.content&&Buffer.byteLength(JSON.stringify(brief))<Buffer.byteLength(JSON.stringify(entry))){
        entry=brief;
        compact=true;
      }
    }
    if(meter){
      const size=Buffer.byteLength(JSON.stringify(entry));
      const requiredBytes=size+Buffer.byteLength('{"results":[]}');
      // An implicit brief budget is a target. One long memory gets its own page.
      if(page.softLimit && !selected.length && requiredBytes>meter.budget.limit && requiredBytes<=2000000)
        meter.budget.limit=requiredBytes;
      if(requiredBytes>meter.budget.limit){
        if(page.softLimit&&selected.length)break;
        meter.budget.omitted.push({memoryId:hit.node.id,updatedAt:hit.node.updatedAt,reason:'over_budget',requiredBytes,
          read:{tool:'memory_get',arguments:{nodeId:hit.node.id}}});
        continue;
      }
      if(size>meter.remaining())break;
      meter.budget.used+=size+(meter.budget.selected?1:0);
      meter.budget.selected++;
    }
    if(compact&&card)digests.set(selected.length,card);
    selected.push(hit);results.push(entry);
  }
  // Give every selected source its own slot before spending spare bytes
  // on exact evidence. Round robin prevents the first hit taking all space.
  function addOptional(i:number,patch:RecallPresentation) {
    const next={...results[i],...patch};
    if(meter){
      const delta=Buffer.byteLength(JSON.stringify(next))-Buffer.byteLength(JSON.stringify(results[i]));
      if(delta+meter.budget.used>meter.budget.limit)return false;
      meter.budget.used+=delta;
    }
    results[i]=next;
    return true;
  }
  const evidence=[...digests].map(([i,card])=>({
    i,...localEvidence(selected[i].node.content,card,page.query??''),included:[] as string[],
  }));
  for(let round=0;round<2;round++)for(const {i,evidence:items,included} of evidence){
    if(!items[round])continue;
    if(addOptional(i,{evidence:[...included,items[round]]}))included.push(items[round]);
  }
  for(const {i,details,unreadDetail,included} of evidence)if(details.length){
    const alternative=page.concise&&unreadDetail(included);
    if(!alternative||!addOptional(i,{details:alternative}))addOptional(i,{details});
  }
  const nextCursor=index<ordered.length?index+'.'+signature:null;
  return {selected,results:results as (T & RecallPresentation)[],nextCursor,remaining:ordered.length-index,contextBudget:meter?.budget};
}
