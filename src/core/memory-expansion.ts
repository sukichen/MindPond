import {supplementSchema} from './episodes/model.js';
import type {Grants} from './episodes/ledger.js';
import {sourceLocator} from './conversation-memory.js';
import {relativeRelations} from './evidence-context.js';
import { z } from 'zod';
import type { GraphMemory, MemoryNode } from './graph-memory.js';
import type { DomainReadContext } from './domain.js';
import { MindPondError } from './errors.js';

const id=z.string().trim().min(1).max(160);
export const expandShape={
  supplement:supplementSchema.optional().describe('Initial brief/search recallId reuses situation. Use episode for links, source for unread text, next for more, auto if unsure.'),
  maxGroups:z.number().int().min(1).max(8).optional().describe('Supplement groups sharing one budget. Default 1.'),
  nodeId:id.optional().describe('Read one complete record. With contextBudgetBytes, returns a budgeted one-item batch.'),
  items:z.array(z.object({
    id,ref:id.optional(),query:z.string().trim().min(1).max(500).optional(),
    mode:z.enum(['related','full']).optional(),
  }).strict()).min(1).max(8).optional().describe('Use result.id and exactly one of details[].ref, query for exact passages, or mode related/full.'),
  recallId:id.optional().describe('With items, skip previously shown quotes. Supplement needs the initial brief/search receipt.'),
  contextBudgetBytes:z.number().int().min(512).max(2000000).optional(),
};
export const expandSchema=z.object(expandShape).strict();
export const expandDescription='Fill evidence gaps. Choose nodeId for one original, items with optional recallId for a batch, or supplement + initial brief/search recallId. Related lists links only.';
type Input=z.infer<typeof expandSchema>;
type Item=NonNullable<Input['items']>[number];

export function normalizeExpansion(a:Input):Input{
  if(a.supplement){
    if(!a.recallId||a.nodeId||a.items)throw new MindPondError('invalid_input','A supplement requires recallId without nodeId or items.');
    return a;
  }
  if(a.maxGroups!==undefined)throw new MindPondError('invalid_input','maxGroups requires supplement.');
  if(a.nodeId ? a.items||a.recallId : !a.items)
    throw new MindPondError('invalid_input','Use nodeId for one full record, or items with an optional recallId. Both accept contextBudgetBytes.');
  if(a.nodeId&&a.contextBudgetBytes!==undefined)
    return {items:[{id:a.nodeId,mode:'full'}],contextBudgetBytes:a.contextBudgetBytes};
  for(const item of a.items??[])if([item.ref,item.query,item.mode].filter(Boolean).length!==1)
    throw new MindPondError('invalid_input','Each item needs id and exactly one of ref, query, mode:"related" or mode:"full".');
  return a;
}

/** Keep exact passages including adjacent sentences (e.g. corrections).
 * Never synthesize a sentence, cut a long one or join non-contiguous text. */
type Location=NonNullable<ReturnType<ReturnType<typeof sourceLocator>>>;
function passages(body:string,item:Item,prior:string[],location?:Location){
  const normalize=(s:string)=>s.normalize('NFKC').toLowerCase();
  const query=normalize(item.query??'');
  const terms=[...new Set(query.match(/[\p{Script=Han}]|[\p{L}\p{N}]+/gu))]
    .filter(t=>!/^(the|was|what|when|how|for|and|with|did|that|from|this|的|了|是|我|在)$/u.test(t)).slice(0,32);
  const spans:Array<{start:number;end:number;score:number}>=[];
  let start=0;
  const add=(end:number)=>{
    const line=body.slice(start,end);
    if(line.trim()){
      const normalized=normalize(line);
      const score=query && normalized.includes(query)?100:terms.filter(t=>normalized.includes(t)).length;
      spans.push({start,end,score});
    }
    start=end;
  };
  const boundary=/[\r\n]+|(?<=[。！？])|(?<=[.!?])\s+/gu;
  for(const match of body.matchAll(boundary))add(match.index!+match[0].length);
  add(body.length);
  const ranges:Array<{start:number;end:number}>=[];
  const around=(i:number,j:number)=>{
    const left=spans[i-1],right=spans[j+1];
    const start=Math.max(location?.turnStart??0,left&&spans[j].end-left.start<=1200?left.start:spans[i].start);
    const end=Math.min(location?.turnEnd??body.length,right&&right.end-start<=1200?right.end:spans[j].end);
    if(!ranges.some(r=>start<r.end&&end>r.start))ranges.push({start,end});
  };
  if(location){
    const i=spans.findIndex(s=>s.end>location.start),j=spans.findIndex(s=>s.end>=location.end);
    if(i>=0&&j>=i)around(i,j);
  }else{
    const ranked=spans.map((s,i)=>({i,score:s.score})).filter(s=>s.score>0).sort((a,b)=>b.score-a.score);
    for(const {i} of ranked){around(i,i);if(ranges.length===3)break;}
  }
  // Remove only whole sentences already returned for this source. Splits
  // remain separate verbatim quotes, never a new statement assembled from parts.
  const shown=new Set(prior.flatMap(text=>text.split(boundary).map(line=>line.trim())));
  const quotes:string[]=[];
  for(const range of ranges){
    let offset=range.start;
    const append=(end:number)=>{
      const text=body.slice(offset,end).trim();
      if(text&&!quotes.includes(text))quotes.push(text);
    };
    if(prior.length)for(const span of spans){
      if(span.start<range.start)continue;
      if(span.start>=range.end)break;
      const sentence=body.slice(span.start,span.end).trim();
      if(shown.has(sentence)){
        append(span.start);
        offset=span.end;
      }
    }
    append(range.end);
  }
  return {quotes,matched:ranges.length>0};
}

// Deduplication is local to this request and its explicit receipt. It must
// never hide evidence merely because a different chat read the same record.
export async function expandBatch(graph:GraphMemory,input:Input,context:DomainReadContext|undefined,
  tracking?:{grants:Grants;hostId?:string;guard?:()=>Promise<void>}){
  const items=normalizeExpansion(input).items;
  if(!items)throw new MindPondError('invalid_input','Batch expansion requires items.');
  const nodes=new Map<string,MemoryNode>();
  for(const {id} of items){
    if(nodes.has(id))continue;
    const node=await graph.getNodeById(id,{context,trackAccess:false});
    if(!node)throw new MindPondError('not_found','Memory unavailable. Repeat the search in the current scope.');
    nodes.set(id,node);
  }
  const seen=input.recallId?await graph.recallExcerpts(input.recallId,nodes):new Map<string,string[]>();
  const limit=input.contextBudgetBytes??8000;
  const results:object[]=[],omitted:Array<{index:number;reason:string;requiredBytes?:number}>=[];
  const size=(rows:object[])=>Buffer.byteLength(JSON.stringify({results:rows}));
  const requested=new Set<string>(),complete=new Set<string>();
  for(const [index,item] of items.entries()){
    const {id,ref,mode,query}=item,node=nodes.get(id)!;
    const key=JSON.stringify([id,ref,mode,query]);
    if(requested.has(key))continue;
    requested.add(key);
    if(complete.has(id)&&mode!=='related'){omitted.push({index,reason:'already_shown'});continue;}
    const base={index,id,updatedAt:node.updatedAt};
    let result:object,quotes:string[]=[];
    if(mode==='related'){
      const edges=(await graph.listAssociations(id,{context})).sort((a,b)=>b.weight-a.weight);
      const related=new Map<string,object>();
      for(const edge of edges){
        const other=edge.memoryA!.id===id?edge.memoryB!:edge.memoryA!;
        if(!related.has(other.id))related.set(other.id,{id:other.id,...relativeRelations(edge,id),weight:edge.weight,evidenceStatus:edge.evidenceStatus,preview:other.content.slice(0,160)});
      }
      result={...base,related:[...related.values()].slice(0,6),total:related.size};
    }else if(mode==='full'){
      result={...base,representation:'full',content:node.content};
    }else{
      const [parent,slot]=ref?.split('.')??[];
      const anchor=ref?node.anchors?.find(a=>a.id===parent&&a.status==='active'):undefined;
      const entry=slot===undefined?anchor:ref===parent+'.'+Number(slot)?anchor?.details?.[Number(slot)]:undefined;
      const basis=entry?.basis;
      if(ref&&(!anchor||!basis||!node.content.includes(basis)||!(await graph.getMemberships(id,{activeOnly:true})).some(m=>m.spaceId===anchor.spaceId&&m.memoryType===anchor.memoryType))){
        omitted.push({index,reason:'stale_ref_repeat_search'});continue;
      }
      const location=basis?sourceLocator(node.content)(basis,entry?.turn):undefined;
      if(ref&&!location){omitted.push({index,reason:'ambiguous_ref_read_full'});continue;}
      // Keep neighboring context for an unambiguous excerpt. With an
      // explicit turn, constrain the passage and don't suppress it merely
      // because the same words appeared in a different speaker's message.
      const window=location&&entry?.turn===undefined?{start:location.start,end:location.end}:location;
      const matches=passages(node.content,item,entry?.turn!==undefined?[]:seen.get(id)??[],window);
      quotes=matches.quotes;
      if(!quotes.length){omitted.push({index,reason:matches.matched?'already_shown':'no_literal_match_try_another_query_or_memory_get'});continue;}
      const source=location?.role?{turn:location.turn,role:location.role,start:location.start,end:location.end,unit:'utf16'}:undefined;
      result={...base,representation:'excerpt',evidence:quotes,...(source?{source}:{})};
    }
    const requiredBytes=size([result]);
    if(size([...results,result])>limit){omitted.push({index,reason:'over_budget',requiredBytes});continue;}
    results.push(result);
    if(mode==='full')complete.add(id);
    if(quotes.length)seen.set(id,[...(seen.get(id)??[]),...quotes]);
  }
  const opened=results.filter((r):r is {id:string;updatedAt:number;representation:string}=>'representation' in r);
  const recallId=await graph.trackExpansion(opened,tracking?.grants??context??{},tracking?.hostId,input.recallId,tracking?.guard);
  return {...(recallId?{recallId}:{}),results,omitted,contextBudget:{used:size(results),limit,unit:'utf8_bytes',appliesTo:'JSON.stringify({results})'}};
}
