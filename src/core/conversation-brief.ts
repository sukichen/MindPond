import {conversationSupplement,type ConversationSupplement} from './conversation-supplement.js';
import type {RecallCard} from './local-evidence.js';
import type {SearchResult} from './graph-memory.js';
import {validateContextBudget} from './context-assembly.js';
import {MindPondError} from './errors.js';
import {rankConversation,type ConversationModels,type ConversationEvidence,type ConversationQuote} from './conversation-ranking.js';
import {inspectPassages} from './conversation-inspection.js';

export type ConversationOptions={
  limit?:number;
  contextBudgetBytes?:number;
  /** Separate limit for the optional passage inspection, in bytes of JSON. */
  inspectionBudgetBytes?:number;
  /** When an inspector is configured, supplement by default. Focus opens
   * selected records only. Fallback supplements only after an empty review. */
  inspectionMode?:'focus'|'supplement'|'fallback';
  models?:ConversationModels;
  /** Optional independent packet. Never reorders or shortens the first answer. */
  supplement?:ConversationSupplement;
};

const bytes=(data:unknown)=>Buffer.byteLength(JSON.stringify(data));

/** A budget covers the complete JSON {results}, including speaker labels,
 * dates and UTF-8 escaping. Never clip a selected quote to fill the tail. */
export async function assembleConversationBrief(query:string,hits:SearchResult[],opts:ConversationOptions={},
  cards=new Map<string,RecallCard>(),beforeModel?:()=>Promise<void>,offsets?:WeakMap<ConversationQuote,number>,peers?:number[][]){
  const {limit=10,contextBudgetBytes:budget=30000,models={},
    inspectionBudgetBytes:inspectionBudget=18000,inspectionMode:mode='supplement'}=opts;
  validateContextBudget(budget);
  if(!Number.isInteger(limit)||limit<1||limit>100)throw new MindPondError('invalid_input','limit must be 1–100');
  validateContextBudget(inspectionBudget,'inspectionBudgetBytes');
  if(mode!=='focus'&&mode!=='supplement'&&mode!=='fallback')
    throw new MindPondError('invalid_input','inspectionMode must be focus, supplement or fallback');
  const ranked=await rankConversation(query,hits,models,cards,beforeModel);
  const {parts,order,seeds,dates,diagnostics}=ranked;
  // A failed or empty review has no seeds. Keep this decision inside the
  // request so concurrent hosts never have to share a last-review flag.
  const shouldInspect=mode!=='fallback'||seeds.length===0;
  const quotes=parts.map(({role,turn,text,rawStart}):ConversationQuote=>{
    const quote={role,turn,text};
    if(rawStart!==undefined)offsets?.set(quote,rawStart);
    return quote;
  });
  const entries:ConversationEvidence[]=hits.map((h,i)=>{
    const origin=h.node.profiles?.find(p=>p.membershipId===h.membershipPath?.at(-1));
    const profile=h.node.profiles?.length?{membershipId:origin?.membershipId,revision:origin?.revision,
      freshness:h.freshness?.status??'unknown' as const}:undefined;
    const viaProfile=h.viaProfile?{...h.viaProfile,freshness:h.freshness?.status==='checked'?'checked' as const:'unknown' as const}:undefined;
    return {id:h.node.id,...(dates[i]?{date:dates[i]}:{}),...(profile?{profile}:{}),...(viaProfile?{viaProfile}:{}),quotes:[]};
  });
  const initial=order.slice(0,limit);
  const pack=(selected:number[],priorities:number[],compact:boolean)=>
    packBrief(ranked,entries,quotes,selected,priorities,compact,budget);
  const base=mode==='focus'?undefined:pack(initial,[],false);
  const fits=(i:number)=>bytes({results:[{...entries[parts[i].source],quotes:[quotes[i]]}]})<=budget;
  const read=shouldInspect&&models.inspect&&parts.length?
    await inspectPassages(query,ranked,inspectionBudget,models.inspect,beforeModel,
      base?i=>!base.contains(i)&&fits(i):undefined,peers):undefined;
  const picks=(read?.picks??[]).filter(fits);
  const focused=picks.length>0&&mode==='focus';
  const opening=picks.map(i=>parts[i].source);
  let packed=focused?pack([...new Set([...opening,...seeds])].slice(0,limit),picks,true):base??pack(initial,[],false);
  let supplemented=false;
  if(mode!=='focus'&&picks.length){
    // A selection is a positive signal. Silence is not a negative vote.
    // Leave the original brief byte-for-byte intact when nothing is missing.
    const missing=picks.filter(i=>!packed.contains(i));
    if(missing.length){
      // Keep the marked records plus as much of the original list as fits.
      // Preserve relative order and source labels when no source is displaced.
      const wanted=new Set([...new Set([...opening,...initial])].slice(0,limit));
      const selected=[...new Set([...initial,...opening])].filter(s=>wanted.has(s));
      const candidate=pack(selected,picks,false);
      if(missing.some(candidate.contains)){packed=candidate;supplemented=true;}
    }
  }
  const {used,results,sources}=packed.finish();
  const prior=focused?initial:supplemented&&base?base.finish().sources:sources;
  const inspection=read?{...read.window,selected:read.picks.length,focused,
    ...(mode!=='focus'?{supplemented}:{}),
    additionalSources:sources.filter(s=>!prior.includes(s)).length}:undefined;
  const supplement=opts.supplement?conversationSupplement(opts.supplement,ranked,entries,quotes,results):undefined;
  return {results,...(supplement?{supplement}:{}),contextBudget:{unit:'utf8_bytes' as const,limit:budget,used},
    retrieval:{...diagnostics,candidates:hits.length,...(inspection?{inspection}:{})}};
}

function packBrief(ranked:Awaited<ReturnType<typeof rankConversation>>,entries:ConversationEvidence[],
  quotes:ConversationQuote[],selected:number[],picks:number[],compact:boolean,budget:number){
  const {parts,importance}=ranked;
  const bySource=new Map(selected.map((s,r)=>[s,{rank:r,added:new Set<number>()}]));
  const best=new Map<number,number>();
  for(const [i,part] of parts.entries()){
    if(!bySource.has(part.source))continue;
    const previous=best.get(part.source);
    if(previous===undefined||importance[i]>importance[previous])best.set(part.source,i);
  }
  let used=bytes({results:[]}),count=0;
  function add(i:number){
    const src=parts[i].source;
    const target=bySource.get(src)!;
    if(target.added.has(i))return;
    const delta=target.added.size?1:bytes(entries[src])+(count?1:0);
    const needed=delta+bytes(quotes[i]);
    if(used+needed>budget)return;
    if(!target.added.size)count++;
    used+=needed;
    target.added.add(i);
  }
  // Reserve the best quote of each session first. Extra history must not
  // crowd out a second source that contributes a separate event or update.
  const markedTurns=new Map<number,Set<number>>();
  for(const i of picks){
    const {source,turn}=parts[i],bucket=bySource.get(source);
    if(!bucket)continue;
    const turns=markedTurns.get(source)??new Set<number>();
    turns.add(turn);markedTurns.set(source,turns);
    if(!bucket.added.size)add(i);
  }
  for(const s of selected){
    const i=best.get(s);
    if(i!==undefined&&!bySource.get(s)!.added.size)add(i);
  }
  for(const i of picks)if(bySource.has(parts[i].source))add(i);
  // User statements and standalone notes are primary records. Keep them
  // across sources, then add replies. Rank whole replies using both the
  // reply's best passage and the question immediately preceding it. This
  // keeps the exchange readable without guessing intent from query wording.
  const turns=new Map<number,Map<number,number>>();
  const rest:number[]=[];
  for(const [i,p] of parts.entries()){
    const bucket=bySource.get(p.source);
    if(!bucket)continue;
    // Open the record around a marked turn. Keep the speaker's firsthand
    // history and the selected replies, without padding with unrelated advice.
    if(compact&&p.role==='assistant'&&!markedTurns.get(p.source)?.has(p.turn))continue;
    const peaks=turns.get(p.source)??new Map<number,number>();
    peaks.set(p.turn,Math.max(peaks.get(p.turn)??0,importance[i]));
    turns.set(p.source,peaks);
    if(!bucket.added.has(i))rest.push(i);
  }
  const priority=(i:number)=>{
    const {source,role,turn}=parts[i];
    if(role!=='assistant')return importance[i];
    const peaks=turns.get(source)!;
    return Math.max(peaks.get(turn)!,peaks.get(turn-1)??0);
  };
  const rank=(i:number)=>bySource.get(parts[i].source)!.rank;
  const marked=(i:number)=>Number(!!markedTurns.get(parts[i].source)?.has(parts[i].turn));
  rest.sort((a,b)=>marked(b)-marked(a)||Number(parts[a].role==='assistant')-Number(parts[b].role==='assistant')
    ||rank(a)-rank(b)||priority(b)-priority(a)||a-b);
  for(const i of rest)add(i);
  const contains=(i:number)=>bySource.get(parts[i].source)?.added.has(i)??false;
  // Decide what to open before filling vacant slots. A single automatic
  // quote can otherwise suppress a request to read the rest of its source.
  function finish(){
    // A source that contributed no text should not consume a result slot.
    // Use only the residual budget. Never displace a quote or undo a host
    // decision to open a deliberately focused subset.
    if(!compact&&count<selected.length&&used<budget&&ranked.order.length>count){
      const spare=new Map<number,number[]>();
      for(const s of ranked.order)if(!bySource.has(s))spare.set(s,[]);
      for(const [i,p] of parts.entries())spare.get(p.source)?.push(i);
      for(const [source,options] of spare){
        if(count===selected.length)break;
        if(!options.length)continue;
        bySource.set(source,{rank:bySource.size,added:new Set()});
        const previous=count;
        for(const i of options.sort((a,b)=>importance[b]-importance[a])){
          add(i);
          if(count>previous)break;
        }
      }
    }
    const results:ConversationEvidence[]=[];
    for(const [s,bucket] of bySource){
      if(!bucket.added.size)continue;
      const excerpts=[...bucket.added].sort((a,b)=>parts[a].position-parts[b].position).map(i=>quotes[i]);
      results.push({...entries[s],quotes:excerpts});
    }
    const sources=[...bySource.keys()].filter(s=>bySource.get(s)!.added.size>0);
    return {results,used,sources};
  }
  return {contains,finish};
}
