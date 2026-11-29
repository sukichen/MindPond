/** Deterministic, model-free assembly. A budget never truncates a knowledge unit. */
import type { SearchResult } from './graph-memory.js';
import { MindPondError } from './errors.js';

/** Shared wire shape makes the budget identical for HTTP and MCP. */
export function recallEntry(r:SearchResult) {
  return {id:r.node.id,domain:r.node.domain,dimension:r.node.dimension,dimensions:r.node.dimensions,kind:r.node.kind,
    matchedAnchors:r.matchedAnchors,dimensionBridges:r.dimensionBridges,layer:r.node.layer,content:r.node.content,
    importance:r.node.importance,tags:r.node.tags,score:r.score,...(r.rerankScore===undefined?{}:{rerankScore:r.rerankScore}),depth:r.depth,path:r.path,membershipPath:r.membershipPath,
    associationPath:r.associationPath,spaceId:r.spaceId,memoryType:r.memoryType,sourceRefs:r.node.sourceRefs,
    profiles:r.node.profiles,freshness:r.freshness,nearDuplicates:r.nearDuplicates};
}
export interface RecallBudget {
  unit:'utf8_bytes'; limit:number; used:number; candidates:number; selected:number;
  omitted:Array<{memoryId:string;reason:'over_budget'|'result_limit'}>;
  appliesTo:'JSON.stringify({results})';
}
export function validateContextBudget(budget:unknown): asserts budget is number|undefined {
  if(budget!==undefined&&(!Number.isInteger(budget)||Number(budget)<32||Number(budget)>2000000))
    throw new MindPondError('invalid_input','contextBudgetBytes must be an integer from 32 to 2000000',{field:'contextBudgetBytes',nextAction:'Choose a byte budget for complete result records; this is not an exact tokenizer count.'});
}
function rankedUnique(results:SearchResult[]) {
  const unique=new Map<string,SearchResult>();
  for(const result of results) {
    const previous=unique.get(result.node.id);
    if(!previous||result.score>previous.score) unique.set(result.node.id,result);
  }
  return [...unique.values()].sort((a,b)=>a.rerankScore!==undefined&&b.rerankScore!==undefined?b.rerankScore-a.rerankScore||b.score-a.score:
    a.rerankScore!==undefined?-1:b.rerankScore!==undefined?1:b.score-a.score||a.depth-b.depth||a.node.id.localeCompare(b.node.id));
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

/** Pack final wire entries and keep the matching source records for audit. */
export async function assemblePresentedRecall<T>(
  candidates:SearchResult[],limit:number|undefined,maxRecords:number,present:(result:SearchResult)=>Promise<T>,
) {
  const ordered=limit===undefined?candidates:rankedUnique(candidates);
  const meter=limit===undefined?undefined:recallBudget(limit,ordered.length,maxRecords);
  const selected:SearchResult[]=[],results:T[]=[];
  for(const result of ordered) {
    if(meter?.reachedLimit(result.node.id)) continue;
    if(!meter&&selected.length>=maxRecords) break;
    const entry=await present(result);
    if(meter&&!meter.fits(result.node.id,entry)) continue;
    selected.push(result);
    results.push(entry);
  }
  return {selected,results,contextBudget:meter?.budget};
}
