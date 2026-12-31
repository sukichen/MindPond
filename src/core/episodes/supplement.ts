import {MindPondError} from '../errors.js';
import {readMemberships} from '../graph-records.js';
import type {MemoryNode,SearchResult} from '../graph-types.js';
import {conciseEntry} from '../mcp-recall.js';
import {digest} from '../growth.js';
import {sourceWindows} from '../evidence-context.js';
import type {CueQuery} from './cue-index.js';
import type {RecallHistory} from '../graph-recall-history.js';
import {type Grants,EpisodeLedger,type Tail,type ReadPin} from './ledger.js';
import {denied,entrances,invalid,relevance,stale,tokens,type Delivery,type SupplementMode,type ReadMethod} from './model.js';
import {episodeRank,interpretations,routes,sharedOccurrence,supported,units,warning,type Request} from './retrieve.js';
import {usable} from './store.js';
import {assumptions,searchState} from './environment.js';
import {distinguishingField,fieldStamp,vocabulary} from './fields.js';

export type SupplementInput={recallId:string;supplement:SupplementMode;contextBudgetBytes?:number;maxGroups?:number};
type OriginalFields=Pick<MemoryNode,'sourceRefs'|'profiles'>;
type Sent=OriginalFields & {representation?:string;content?:unknown;evidence?:string[];offsets?:number[]};
export type Metadata=(hit:SearchResult)=>Promise<ReturnType<typeof conciseEntry>>;
type Entry=Omit<ReturnType<typeof conciseEntry>,'content'>&{
  representation:'full'|'excerpts';content?:string;evidence?:string[];
};
type Packet={hit:SearchResult;entry:Entry;shown:Sent;utility:number;method:ReadMethod};
// A native retrieval score and a decayed graph path are not calibrated
// against each other. Give at most the first group to the best supported
// episode if the ordinary continuation supplies no missing query terms.
// Preserve source continuations, explicit modes and the remaining queue.
function choose(options:Packet[][],automatic:boolean,vectors:Set<string>[],seen:Set<string>){
  options.sort((a,b)=>b[0].utility-a[0].utility);
  const best=options[0]?.[0];
  if(automatic&&best?.method==='next'){
    const index=options.findIndex(([p])=>p.method==='episode'&&supported.has(p.hit));
    if(index>0){
      const words=tokens(best.entry.evidence?.join(' ')??best.entry.content??'');
      if(!vectors.some(v=>[...v].some(t=>!seen.has(t)&&words.has(t))))return options.splice(index,1)[0];
    }
  }
  return options.shift();
}
const bytes=(results:Entry[])=>Buffer.byteLength(JSON.stringify({results}));
const key=(n:Pick<MemoryNode,'id'|'updatedAt'>)=>n.id+'/'+n.updatedAt;

function packet(hit:SearchResult,method:ReadMethod,vectors:Set<string>[],budget:number,previous:[number,number][],
  metadata:ReturnType<typeof conciseEntry>,continueSource:boolean){
  const {node,episodeUse}=hit;
  const {content:_body,...base}=metadata;
  const guidance=episodeUse&&episodeUse!=='reference'||[hit.memoryType,node.dimension,...node.dimensions??[]]
    .some(t=>t&&['skill','rule'].includes(t.toLowerCase()));
  const original:Entry={...base,representation:'full',content:node.content};
  const importance=method==='episode'?episodeRank(hit):Math.min(1,Math.max(0,hit.score));
  if((!previous.length||guidance)&&bytes([original])<=budget){
    const utility=Math.max(relevance(vectors,tokens(node.content)),importance);
    return {hit,entry:original,shown:original,utility,method};
  }
  // Do not trim a rule, counterexample or applicable condition. A larger
  // explicit read is preferable to presenting a fragment as complete advice.
  if(guidance)return;
  const spans:Array<{text:string;at:number;score:number}>=[];
  const segmenter=new Intl.Segmenter(undefined,{granularity:'sentence'});
  for(const {segment,index} of segmenter.segment(node.content)){
    const text=segment.trim(),at=index+segment.indexOf(text);
    if(!text||previous.some(([i,n])=>i<at+text.length&&i+n>at))continue;
    const score=relevance(vectors,tokens(text));
    // An explicit request to continue a source can include adjacent
    // clarification even when the matching sentence was already delivered.
    // Automatic reads still require positive evidence.
    if(score>0||continueSource)spans.push({text,at,score});
  }
  const chosen:typeof spans=[];
  const seen=new Set(previous.map(([at,len])=>node.content.slice(at,at+len).trim()));
  const after=Math.max(0,...previous.map(([i,n])=>i+n));
  const order=(at:number)=>at>=after?at-after:node.content.length+after-at;
  for(const span of spans.sort((a,b)=>b.score-a.score||order(a.at)-order(b.at))){
    if(seen.has(span.text))continue;
    const evidence=[...chosen,span].map(x=>x.text);
    if(bytes([{...base,representation:'excerpts',evidence}])>budget)continue;
    chosen.push(span);seen.add(span.text);
    if(chosen.length>=12)break;
  }
  if(!chosen.length)return;
  const utility=chosen[0].score;
  chosen.sort((a,b)=>a.at-b.at);
  const evidence=chosen.map(x=>x.text);
  const entry:Entry={...base,representation:'excerpts',evidence};
  return {hit,entry,shown:{representation:'excerpts',evidence,offsets:chosen.map(x=>x.at)},utility,method};
}

export class Supplements {
  constructor(private ledger:EpisodeLedger,private history:RecallHistory){}
  private get s(){return this.ledger.s;}
  private async original(q:Request,{id,version,placement,revision}:ReadPin,score=0){
    const n=await this.s.u.node(id);
    if(!n||!usable(n)||n.updatedAt!==version||!await this.s.u.readable(n,q))return;
    if(n.domain.kind==='session'&&!await this.s.u.readable(n,{sessionId:n.domain.id}))return;
    const rows=(await readMemberships(this.s.db,[id],true)).get(id)!;
    const m=rows.find(m=>m.id===placement&&m.version===revision&&this.s.u.placement(m,q));
    if(!m||!await this.s.u.fresh(m.id,q.sourceContext))return;
    const hit:SearchResult={node:n,score,depth:0,path:[n.id],membershipPath:[m.id],spaceId:m.spaceId,
      memoryType:m.memoryType,...(q.asOf?{sourceWindows:sourceWindows(n.sourceRefs,q.asOf)}:{})};
    return hit;
  }

  async open(input:SupplementInput,current:Grants,guard?:()=>Promise<void>,present?:Metadata){
    const budget=input.contextBudgetBytes??2048,mode=input.supplement;
    const maxGroups=input.maxGroups===undefined?1:input.maxGroups;
    if(!Number.isInteger(maxGroups)||maxGroups<1||maxGroups>8)invalid('Choose 1 to 8 groups for this supplement.');
    if(!Number.isInteger(budget)||budget<512||budget>2000000||!['auto','source','episode','next'].includes(mode))
      invalid('Choose auto, source, episode or next, and a budget from 512 to 2000000 bytes.');
    const initial=await this.s.settings();
    if(!initial.enabled)denied();
    await guard?.();
    await this.s.sync();
    let prepared:CueQuery|undefined;
    if(initial.semantic&&(mode==='episode'||mode==='auto')){
      // Verify before local inference and again in the delivery transaction.
      const {query}=await this.s.u.read(()=>this.ledger.visible(input.recallId,current));
      prepared=await this.ledger.ranking.cues.prepare(query,initial);
    }
    return this.s.u.write(async()=>{
      await guard?.();
      const cfg=await this.s.settings();
      if(!cfg.enabled)denied();
      const {row,query:q}=await this.ledger.visible(input.recallId,current);
      if(row.parent)invalid('Use the first recallId again for further independent expansions.');
      const vectors=entrances([q.query??'',...q.queries??[]]);
      const batches=await this.s.db.all<Array<{result_ids:string;routes:string;pins:string}>>(`
        SELECT r.result_ids,e.routes,e.pins FROM episode_reads e JOIN memory_recalls r ON e.id=r.id
        WHERE e.parent=? AND e.fence=? LIMIT 65`,[row.id,row.fence]);
      if(batches.length>=64)invalid('Repeat the search to start a fresh expansion window.');
      const shown=new Map<string,[number,number][]>(),full=new Set<string>(),read=new Set<string>();
      const openings=new Map<string,SearchResult>();
      const previousText=new Set<string>(),priorTerms=new Set<string>();
      const remember=(text:string)=>{
        previousText.add(text.normalize('NFKC').trim());
        if(priorTerms.size<4096)for(const term of tokens(text))priorTerms.add(term);
      };
      for(const item of [row,...batches]){
        const initialRoutes:Record<string,RouteForRead>=JSON.parse(item.routes);
        const pins=new Map((JSON.parse(item.pins) as ReadPin[]).map(p=>[p.id,p]));
        for(const d of JSON.parse(item.result_ids) as Delivery[]){
          const stamp=d.id+'/'+d.updatedAt;
          const pin=pins.get(d.id);
          if(!pin||pin.version!==d.updatedAt||full.has(stamp))continue;
          const initial=initialRoutes[d.id];
          if(initial&&!await this.ledger.ranking.valid(initial,d.id,q,cfg))continue;
          read.add(d.id);
          if(d.representation==='full'){
            const hit=await this.original(q,pin);
            if(hit&&digest(hit.node.content)===d.contentHash){
              full.add(stamp);
              remember(hit.node.content);
            }
            openings.delete(stamp);
            continue;
          }
          const hit=await this.original(q,pin);
          if(!hit||digest(hit.node.content)!==d.contentHash)continue;
          if(initial){
            hit.episodeUse=warning(initial.role);
            routes.set(hit,initial);
          }
          for(const [start,len] of d.shown??[])remember(hit.node.content.slice(start,start+len));
          openings.set(stamp,hit);
          shown.set(stamp,[...shown.get(stamp)??[],...d.shown??[]]);
        }
      }
      const options:Packet[][]=[];
      let requiredBytes:number|undefined;
      const consider=async(hit:SearchResult,method:ReadMethod,target=options)=>{
        if(full.has(key(hit.node)))return false;
        const metadata=present?await present(hit):conciseEntry(hit);
        const result=packet(hit,method,vectors,budget,shown.get(key(hit.node))??[],metadata,mode==='source');
        if(!result)return false;
        if(mode==='auto'){
          const passages=result.entry.evidence??[result.entry.content!];
          if(result.utility<=0||passages.every(t=>previousText.has(t.normalize('NFKC').trim())))return false;
          // Rank by additional evidence. A manual read remains available for
          // duplicate originals, dates or provenance the host wants to verify.
          const terms=tokens(passages.join(' '));
          const novel=[...terms].filter(t=>!priorTerms.has(t)).length;
          if(terms.size)result.utility*=.5+.5*novel/terms.size;
        }
        target.push([result]);
        return true;
      };
      if(mode==='source'||mode==='auto')for(const hit of openings.values())await consider(hit,'source');
      const tail:Tail[]=mode==='next'||mode==='auto'?JSON.parse(row.tail):[];
      const grouped=new Map<string,{group:number;method:ReadMethod}>();
      let index=0;
      const queueNext=async(target:Packet[][])=>{
        while(index<tail.length){
          const t=tail[index++];
          if(read.has(t.id)||grouped.has(t.id))continue;
          const hit=await this.original(q,t,t.score);
          if(hit&&await consider(hit,'next',target))break;
        }
      };
      // Check the actual next candidate, not the size of a historical queue.
      // An exhausted, stale or over-budget tail provides no current evidence.
      // Append it in the original position so existing ties resolve as before.
      const pending:Packet[][]=[];
      await queueNext(pending);
      if(mode==='episode'||mode==='auto'){
        const starts=[...full].map(k=>k.slice(0,k.lastIndexOf('/')));
        // A speculative link must not compete with a source or ordinary
        // continuation. The caller can still explicitly request episodes.
        const canTry=mode==='episode'||(!options.length&&!pending.length);
        const related=await this.ledger.ranking.search(q,cfg,starts,prepared,canTry);
        for(const hit of related.slice(0,24)){
          const group=units.get(hit);
          if(!group){await consider(hit,'episode');continue;}
          if(hit!==group[0])continue;
          const packets:Packet[]=[];
          for(const item of group){
            const entry:Entry={...(present?await present(item):conciseEntry(item)),representation:'full'};
            packets.push({entry,shown:entry,hit:item,utility:episodeRank(item),method:'episode'});
          }
          const cost=bytes(packets.map(p=>p.entry));
          if(cost>budget){
            requiredBytes=Math.min(requiredBytes??Infinity,cost);
            continue;
          }
          if(mode==='auto'&&packets.every(p=>previousText.has(p.entry.content!.normalize('NFKC').trim())))continue;
          options.push(packets);
        }
      }
      // Rank only once. A group read in this response cannot seed more
      // hops or authorize a new traversal during the same call.
      options.push(...pending);
      const selected:Packet[]=[];
      let count=0,used=bytes([]);
      while(count<maxGroups&&selected.length<24){
        if(!options.some(group=>group[0].method==='next'))await queueNext(options);
        const group=choose(options,mode==='auto'&&!count,vectors,priorTerms);
        if(!group)break;
        // Leave overlapping or too-large occurrences intact for a future read.
        if(selected.length+group.length>24||group.some(p=>grouped.has(p.hit.node.id)))continue;
        const cost=bytes(group.map(p=>p.entry))-bytes([])+(count?1:0);
        if(used+cost>budget)continue;
        const passages=group.flatMap(p=>p.entry.evidence??[p.entry.content!]);
        if(mode==='auto'&&count&&passages.every(t=>previousText.has(t.normalize('NFKC').trim())))continue;
        for(const p of group)grouped.set(p.hit.node.id,{group:count,method:p.method});
        selected.push(...group);
        used+=cost;
        count++;
        if(mode==='auto'&&count<maxGroups)for(const t of passages)remember(t);
      }
      const results=selected.map(p=>p.entry);
      const contextBudget={limit:budget,used:bytes(results),unit:'utf8_bytes' as const,appliesTo:'JSON.stringify({results})'};
      // Silence is not a negative vote and does not create a fake read.
      if(!selected.length){
        // Only on a deliberate request for links. A normal hit stays quiet.
        // Use current reviewed alternatives in the original authorized scope.
        // No guessed value, hidden body, new receipt or implicit feedback.
        let verifyEnvironment:string[]|undefined;
        if(mode==='episode'&&!requiredBytes&&row.mayCheckField){
          const book=await vocabulary(this.s,q);
          if(fieldStamp(book,q.situation)===row.fieldStamp){
            const question=await distinguishingField(this.s,q,book);
            if(question)verifyEnvironment=[question.key];
          }
          await guard?.();
        }
        // Source mode reads remaining original text, not the external
        // document or its metadata. Never call stale or partial text complete.
        const originals:Delivery[]=mode==='source'?JSON.parse(row.result_ids):[];
        const complete=originals.length>0&&!openings.size&&originals.every(d=>full.has(key(d)));
        return {recallId:undefined,results,contextBudget,...(requiredBytes?{requiredBytes}:{}),
          ...(complete?{textStatus:'Full text already returned. For sourceRefs use memory_get.'}:{}),
          ...(verifyEnvironment?{verifyEnvironment}:{})};
      }
      const recallId=await this.history.recordRecall(q,selected.map(p=>p.hit),guard,selected.map(p=>p.shown),'api',{},
        {parent:row.id,...(count>1?{method:'batch',grouped}:{method:selected[0].method})});
      await guard?.();
      const delivered=selected.map(p=>p.hit);
      // Describe why this group surfaced without serializing the route.
      // No claim for a mixed batch, a directed hop, or a cue-only match.
      const shared=count===1&&delivered.every(hit=>sharedOccurrence.has(hit));
      return {recallId,...assumptions(delivered,q[searchState]),...interpretations(delivered),
        ...(shared?{via:'same episode as a prior original'}:{}),results,contextBudget};
    });
  }

  /** Explicit expand reads become citable by the same mechanism as recall.
   * A related-only listing is not evidence of opening either original. */
  async track(entries:Array<OriginalFields & {id:string;updatedAt:number;representation:string;content?:string;evidence?:string[]}>,
    current:Grants,hostId?:string,parent?:string,guard?:()=>Promise<void>,implicit=false){
    if(!entries.length||process.env.MINDPOND_USAGE_CONTEXT==='off'||!(await this.s.settings()).enabled)return;
    return this.s.u.write(async()=>{
      await guard?.();
      if(!(await this.s.settings()).enabled)return;
      const explicit:Request={...current,hostId};
      let q:Request=explicit;
      const requested=parent;
      if(parent){
        // An opt-out, redacted or legacy receipt cannot grow an episode trail.
        if(!await this.s.db.get('SELECT 1 FROM episode_reads WHERE id=?',[parent]))return;
        try{
          const {row,query}=await this.ledger.visible(parent,current);
          if(hostId!==undefined&&row.host_id!==hostId)denied();
          q=query;
          parent=row.parent??row.id;
          const count=await this.s.db.get('SELECT count(*) n FROM episode_reads WHERE parent=?',[parent]);
          if(count.n>=64){
            if(implicit)return;
            invalid('Repeat the search to start a fresh expansion window.');
          }
        }catch(error){
          // Forget an inferred trail if grants changed. The independently
          // authorized read remains possible and creates no cross-scope link.
          if(implicit&&error instanceof MindPondError&&error.code==='scope_denied')return;
          throw error;
        }
      }
      const selected=new Map<string,{hit:SearchResult;shown:Sent}>();
      for(const e of entries){
        const node=await this.s.u.node(e.id);
        if(!node||node.updatedAt!==e.updatedAt)stale();
        const scope={...explicit,includeEvents:true,includeL0:true,includeSuperseded:true};
        if(!await this.s.u.readable(node,scope))denied();
        if(parent&&(!await this.s.u.readable(node,q)||!(await readMemberships(this.s.db,[node.id],true))
            .get(node.id)!.some(m=>this.s.u.placement(m,q)))){
          // A manual batch may intentionally include other authorized IDs.
          // Preserve that read without treating it as part of the first task.
          parent=undefined;
          q=explicit;
        }
        if(node.domain.kind==='session'&&!await this.s.u.readable(node,{sessionId:node.domain.id,includeEvents:true,includeL0:true,includeSuperseded:true}))denied();
        const old=selected.get(e.id);
        const hit:SearchResult={node,depth:0,path:[e.id],score:1};
        if(e.representation==='full'){
          if(e.content!==node.content)stale();
          // Only direct opens carry source references and profiles. Body-only
          // expansions must not acquire them from the record in storage.
          selected.set(e.id,{hit,shown:{representation:'full',sourceRefs:e.sourceRefs,profiles:e.profiles}});
        }else if(e.evidence?.length&&old?.shown.representation!=='full'){
          if(e.evidence.some(t=>!node.content.includes(t)))stale();
          selected.set(e.id,{hit,shown:{representation:'excerpts',evidence:[...old?.shown.evidence??[],...e.evidence]}});
        }
      }
      if(!selected.size)return;
      if(parent){
        const prior=await this.ledger.receipt(requested!);
        const log:Record<string,RouteForRead>=JSON.parse(prior.routes);
        const pins=new Map((JSON.parse(prior.pins) as ReadPin[]).map(p=>[p.id,p]));
        for(const [id,{hit}] of selected){
          const pin=pins.get(id);
          if(pin?.version===hit.node.updatedAt)hit.membershipPath=[pin.placement];
          if(log[id]&&await this.ledger.ranking.valid(log[id],id,q,await this.s.settings()))routes.set(hit,log[id]);
        }
      }
      const rows=[...selected.values()];
      return this.history.recordRecall(q,rows.map(r=>r.hit),guard,rows.map(r=>r.shown),'api',{},{method:'expand',parent});
    });
  }
}
type RouteForRead=import('./model.js').Route;
