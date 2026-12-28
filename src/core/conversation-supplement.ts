import type {ConversationEvidence,ConversationQuote,Passage} from './conversation-ranking.js';
import {MindPondError} from './errors.js';

export type ConversationSupplement={strategy?:'auto'|'source'|'next';contextBudgetBytes?:number};
type Part=Pick<Passage,'source'|'turn'>;
type Turn={source:number;turn:number;cost:number;rank:number;parts:number[]};
const bytes=(data:unknown)=>Buffer.byteLength(JSON.stringify(data));

/** Keep the primary response unchanged. Choose one source using the best
 * remaining complete turn, then use the rest of this independent budget on
 * whole remaining turns of the same source. No additional model calls. */
export function selectSupplement(opts:ConversationSupplement,parts:Part[],importance:number[],order:number[],
  delivered:Set<number>,headers:number[],costs:number[]){
  const {strategy='auto',contextBudgetBytes:limit=2048}=opts;
  if(!['auto','source','next'].includes(strategy)||!Number.isInteger(limit)||limit<512||limit>2000000)
    throw new MindPondError('invalid_input','Choose auto, source or next, and 512–2000000 supplemental bytes.');
  const current=new Set(Array.from(delivered,i=>parts[i].source));
  const priority=new Map(order.map((s,i)=>[s,i]));
  const turns=new Map<string,Turn>();
  for(const [i,{source,turn}] of parts.entries()){
    if(delivered.has(i)||!priority.has(source))continue;
    if(strategy!=='auto'&&current.has(source)!==(strategy==='source'))continue;
    const key=source+'/'+turn;
    const row:Turn=turns.get(key)??{source,turn,cost:0,rank:0,parts:[]};
    row.parts.push(i);
    row.rank=Math.max(row.rank,importance[i]);
    row.cost+=costs[i]+1;
    turns.set(key,row);
  }
  const start=bytes({results:[]})-1;
  const pool=[...turns.values()].filter(t=>t.rank>0&&start+headers[t.source]+t.cost<=limit)
    .sort((a,b)=>b.rank-a.rank||priority.get(a.source)!-priority.get(b.source)!||a.turn-b.turn);
  if(!pool.length)return;
  const source=pool[0].source,indices:number[]=[];
  let used=start+headers[source];
  for(const t of pool){
    if(t.source!==source||used+t.cost>limit)continue;
    used+=t.cost;
    indices.push(...t.parts);
  }
  const method=current.has(source)?'source' as const:'next' as const;
  return {indices:indices.sort((a,b)=>a-b),source,used,limit,method};
}

export function conversationSupplement(opts:ConversationSupplement,ranked:{parts:Passage[];importance:number[];order:number[]},
  entries:ConversationEvidence[],quotes:ConversationQuote[],primary:ConversationEvidence[]){
  const seen=new Set(primary.flatMap(r=>r.quotes));
  const delivered=new Set(quotes.flatMap((q,i)=>seen.has(q)?[i]:[]));
  const pick=selectSupplement(opts,ranked.parts,ranked.importance,ranked.order,delivered,entries.map(bytes),quotes.map(bytes));
  if(!pick)return;
  const {source,indices,method,limit,used}=pick;
  const results=[{...entries[source],quotes:indices.map(i=>quotes[i])}];
  if(bytes({results})!==used||used>limit)throw new Error('Invalid supplemental context budget');
  return {results,method,contextBudget:{unit:'utf8_bytes' as const,limit,used}};
}
