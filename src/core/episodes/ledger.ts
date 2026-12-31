import {randomUUID} from 'node:crypto';
import {domainKey,resolveReadDomains,type DomainReadContext} from '../domain.js';
import {digest,stableJSON} from '../growth.js';
import {contextJoin,localText,recallFence,recallSubject,searchBinding} from '../usage-context.js';
import type {MemoryUseReportInput,SearchResult,MemoryWriteHooks} from '../graph-types.js';
import {readMemberships} from '../graph-records.js';
import {conditions,denied,invalid,stale,type Command,type Delivery,type ReadMethod,type ReceiptRow,type Route} from './model.js';
import {EpisodeStore,type Pin,usable} from './store.js';
import {allowed,EpisodeRetrieval,routes,scenario,type Request} from './retrieve.js';
import {commitSearch,resumeSearch,searchState} from './environment.js';

type Group={group:number;method:ReadMethod};
export type ReadPlan={parent?:string;method?:ReadMethod;tail?:SearchResult[];grouped?:Map<string,Group>};
export type ReadPin={id:string;version:number;placement:string;revision:number}&Partial<Group>;
export type Tail=ReadPin&{score:number};
export type Grants=DomainReadContext&{operatorAll?:boolean;hostId?:string};
export type RouteLog=Record<string,Route>;
export function grants(scope:Grants,current:Grants){
  if(current.operatorAll)return;
  const permitted=new Set(resolveReadDomains(current).map(domainKey));
  if(scope.operatorAll||!resolveReadDomains(scope).every(d=>permitted.has(domainKey(d))))denied();
}

export class EpisodeLedger {
  constructor(readonly s:EpisodeStore,readonly ranking:EpisodeRetrieval){}
  // Called in the same transaction as the durable, post-budget result set.
  async stamp(id:string,q:Request,hits:SearchResult[],plan:ReadPlan={}){
    await this.record(id,q,hits,plan);
    // Even an omitted trail must invalidate an unsafe prior. A delivery
    // that fails validation or rolls back must leave it untouched.
    if(q[searchState])await commitSearch(this.s,q,id,this.s.u.now(),hits.some(h=>h.assumed));
  }
  private async record(id:string,q:Request,hits:SearchResult[],plan:ReadPlan){
    if(!allowed(q))return;
    const cfg=await this.s.settings();
    const log:RouteLog=Object.create(null);
    for(const hit of hits){
      const route=routes.get(hit);
      if(!route)continue;
      if(!await this.ranking.valid(route,hit.node.id,q,cfg))stale();
      log[hit.node.id]=route;
    }
    if(!cfg.enabled||process.env.MINDPOND_USAGE_CONTEXT==='off')return;
    const {domains,sessionId,operatorAll,sourceContext,dimension,layer,spaceId,memoryType,tags,asOf,minScore,maxDepth}=q;
    const {parent,method='direct'}=plan;
    const state=q[searchState];
    // A role that chose a one-off, historical or literal-only read did not
    // opt in to a later field suggestion. Don't infer that from missing keys.
    const mayCheckField=!parent&&hits.length&&state&&!state.update&&!state.status&&
      !state.asked&&!state.question&&!state.probe&&!state.borrow;
    const scope={domains,sessionId,operatorAll,sourceContext,retrievalProfile:q.retrievalProfile,dimension,layer,spaceId,memoryType,tags,asOf,minScore,maxDepth,
      ...(mayCheckField?{mayCheckField:true}:{}),
      ...(q[searchState]?.borrow?{envRef:q[searchState]?.basis}:{}),
      ...(q[searchState]?.fieldStamp?{fieldStamp:q[searchState]?.fieldStamp}:{}),
      situation:JSON.parse(conditions(q.situation))};
    const fence=recallFence();
    // A redacted parent can still have an in-memory SDK continuation.
    // Do not turn it into a stored trail or fail an otherwise valid read.
    if(parent&&!await this.s.db.get('SELECT 1 FROM episode_reads WHERE id=?',[parent]))return;
    const root=parent?await this.receipt(parent):undefined;
    if(root){if(root.fence!==fence)denied();grants(JSON.parse(root.scope),q);}
    const context=await this.s.db.get(`SELECT c.focus,c.partition_key FROM memory_usage_items u
      JOIN memory_usage_context c ON u.seq=c.seq WHERE u.recall_id=?`,[id]);
    const focus=context?.focus?JSON.parse(context.focus):undefined;
    // Retries in the same verified task/session cannot multiply a vote.
    const task=digest([recallSubject(),q.hostId,focus?.uid??context?.partition_key??q.runId??fence]);
    // Do not retain an extra set of filters or source identities for a
    // suppressed context (redacted session, closed session or owner opt-out).
    if(!context)return;
    // Do not keep a second copy of redacted filter values. Dropping the
    // receipt is safer than dropping a constraint and widening the next read.
    const labels=[sessionId,sourceContext,dimension,layer,spaceId,memoryType,tags,domains?.map(x=>x.id)].flat();
    if(labels.some(x=>typeof x==='string'&&localText(x,512)!==x.trim()))return;
    const selected=new Set(hits.map(h=>h.node.id));
    const rest=(plan.tail??[]).filter(h=>!selected.has(h.node.id)&&usable(h.node)&&!routes.has(h)).slice(0,32);
    const active=await readMemberships(this.s.db,[...selected,...rest.map(h=>h.node.id)],true);
    const pin=(hit:SearchResult):ReadPin[]=>{
      const placement=hit.membershipPath?.at(-1);
      const choices=active.get(hit.node.id)!.filter(m=>(!placement||m.id===placement)&&this.s.u.placement(m,q));
      if(choices.length!==1||!usable(hit.node))return [];
      return [{id:hit.node.id,version:hit.node.updatedAt,placement:choices[0].id,revision:choices[0].version,...plan.grouped?.get(hit.node.id)}];
    };
    const pins=hits.flatMap(pin);
    const tail:Tail[]=rest.flatMap(h=>pin(h).map(p=>({...p,score:h.score})));
    await this.s.db.run(`INSERT INTO episode_reads
      (id,parent,fence,task_key,scenario,scope,pins,tail,method,routes,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      [id,parent??null,fence,root?.task_key??task,root?.scenario??scenario(q),stableJSON(scope),stableJSON(pins),
        stableJSON(tail),method,stableJSON(log),this.s.u.now()]);
  }
  async findReceipt(id:string){
    const row=await this.s.db.get<ReceiptRow>(`SELECT e.*,r.result_ids,r.host_id,r.run_id,x.input FROM episode_reads e
      JOIN memory_recalls r ON r.id=e.id JOIN memory_usage_items c ON c.recall_id=e.id
      ${contextJoin} WHERE e.id=? AND x.seq IS NOT NULL`,[id]);
    if(!row)return;
    // Continuation identity is not task evidence. In particular a new
    // confirmation must not fragment otherwise identical replay groups.
    const {envRef,fieldStamp,envQuestion,envAsk,projectStamp,mayCheckField,...scope}=JSON.parse(row.scope);
    return envRef||fieldStamp||envQuestion||envAsk||projectStamp||mayCheckField?
      {...row,envRef,fieldStamp,mayCheckField,scope:stableJSON(scope)}:row;
  }
  async receipt(id:string){
    const row=await this.findReceipt(id);
    if(!row)denied();
    return row;
  }
  async visible(id:string,current:Grants){
    const row=await this.receipt(id);
    if(process.env.MINDPOND_USAGE_CONTEXT==='off'||row.fence!==recallFence()||current.hostId!==undefined&&row.host_id!==current.hostId)denied();
    const query=this.query(row);
    grants(query,current);
    if(row.envRef||row.fieldStamp)await resumeSearch(this.s,query,row.envRef,row.fieldStamp);
    if(query.sessionId&&!await this.s.db.get(`SELECT 1 WHERE NOT EXISTS
      (SELECT 1 FROM session_tombstones WHERE session_id=?) AND NOT EXISTS
      (SELECT 1 FROM memory_domains WHERE kind='session' AND id=? AND status='closed')`,
      [query.sessionId,query.sessionId]))denied();
    return {row,query};
  }
  query(r:ReceiptRow):Request{
    const input=r.input?JSON.parse(r.input):{};
    const clean=(q:unknown)=>typeof q==='string'&&localText(q)===q&&!q.includes('〔已隐藏')&&!q.endsWith('…〔节选〕')?q:undefined;
    return {...JSON.parse(r.scope),hostId:r.host_id??undefined,runId:r.run_id??undefined,
      query:clean(input.query)??clean(input.task),queries:input.queries?.map(clean).filter(Boolean)};
  }

  // Advisory work runs under an existing writer. No partial suggestion or
  // raw payload can escape, and a rejected suggestion cannot undo a save.
  async advisory(work:()=>Promise<void>){
    if(process.env.MINDPOND_USAGE_CONTEXT==='off')return;
    const cfg=await this.s.settings();
    if(!cfg.enabled||!cfg.capture)return;
    await this.s.db.exec('SAVEPOINT capture_episode');
    try{
      await work();
      await this.s.db.exec('RELEASE capture_episode');
    }catch{
      await this.s.db.exec('ROLLBACK TO capture_episode; RELEASE capture_episode');
      await this.s.db.run("INSERT INTO episode_changes(subject,action,at) VALUES('capture','skipped',?)",[this.s.u.now()]);
    }
  }

  // Report replay is handled before this point. Rejecting an item, a failed
  // task or a generic issue says nothing about the working environment.
  async mismatch(input:MemoryUseReportInput){
    const actor=searchBinding();
    if(!actor||process.env.MINDPOND_USAGE_CONTEXT==='off')return false;
    const r=await this.findReceipt(input.recallId);
    if(!r||r.fence!==recallFence())return false;
    const {envRef}=r;
    const paths=JSON.parse(r.routes) as RouteLog;
    if(!envRef||!input.observations.some(o=>paths[o.memoryId]?.assumed))return false;
    const result=await this.s.db.run(`DELETE FROM role_search_environments WHERE basis=? AND held=0
      AND generation IN (SELECT generation FROM role_search_epochs WHERE binding=?)`,[envRef,actor.bindingId]);
    return !!result.changes;
  }

  // An assessment is a private suggestion only. Nothing becomes searchable
  // until the operator sees the context and approves its exact participants.
  async capture(input:MemoryUseReportInput){
    const r=await this.findReceipt(input.recallId);
    if(!r?.input||r.fence!==recallFence())return;
    // A provisional match is not training evidence or a new work cue.
    const paths=JSON.parse(r.routes) as RouteLog;
    const task=localText(input.task,1000);
    if(!task||task!==input.task.trim())return;
    const proof=new Map<string,Delivery>((JSON.parse(r.result_ids) as Delivery[]).filter(d=>d.representation==='full').map(d=>[d.id,d]));
    const used=input.observations.filter(o=>o.disposition==='used'&&!o.issue&&proof.has(o.memoryId)&&
      !paths[o.memoryId]?.assumed&&!paths[o.memoryId]?.interpreted);
    if(!used.length)return;
    const rows=await readMemberships(this.s.db,used.map(t=>t.memoryId),true);
    const q=this.query(r);
    const positions=new Map((JSON.parse(r.pins) as ReadPin[]).map(p=>[p.id,p]));
    const verified=new Set<string>();
    for(const {memoryId} of used){
      const d=proof.get(memoryId)!;
      const n=await this.s.u.node(memoryId);
      if(n&&usable(n)&&n.updatedAt===d.updatedAt&&digest(n.content)===d.contentHash&&await this.s.u.readable(n,q))
        verified.add(memoryId);
    }
    const suggest=async(ids:string[],why:string,context?:string,pair?:NonNullable<MemoryUseReportInput['coUses']>[number])=>{
      const pins:Pin[]=[];
      for(const id of ids){
        if(!verified.has(id))return false;
        const position=positions.get(id);
        const m=rows.get(id)!.filter(p=>position?.placement===p.id&&position.revision===p.version&&this.s.u.placement(p,q)&&
          (!pair||p.spaceId===pair.spaceId&&p.memoryType===pair.memoryType));
        if(m.length!==1||!await this.s.u.fresh(m[0].id,q.sourceContext))return false;
        pins.push({nodeId:id,membershipId:m[0].id,updatedAt:proof.get(id)!.updatedAt,role:'material'});
      }
      const reason=localText(why);
      const detail=localText(context);
      if(!reason||reason!==why.trim()||context&&detail!==context.trim())return false;
      const cues=[...new Set([detail,task,q.query].filter((x):x is string=>!!x&&x.length<=256))];
      // A long qualification must survive review in full, or not at all.
      const note=[reason,...[detail,task].filter(x=>x&&x.length>256)].join('\n');
      if(!cues.length||note.length>2000)return false;
      // A host may have found the original by phrasing the task differently.
      // Only propose intact, already sanitized alternatives from this receipt.
      // Each is editable before approval. Never widen the original conditions.
      for(const alternative of q.queries??[]){
        if(alternative.length<=256&&!/[\r\n]/u.test(alternative)&&!cues.includes(alternative))
          cues.push(alternative);
      }
      await this.s.insert({origin:'work/'+digest([r.id,pins,reason,detail]),kind:'work',cues,reason:note,
        conditions:q.situation,members:await this.s.pin(pins),active:false,receipt:r.id});
      return true;
    };
    // Only an explicit co-use warrants a joint occurrence. Two pairs A–B
    // and B–C do not constitute evidence for either A–C or A–B–C.
    const grouped=new Set<string>();
    for(const pair of input.coUses??[])
      if(await suggest(pair.memoryIds,pair.reason,pair.context,pair))pair.memoryIds.forEach(id=>grouped.add(id));
    for(const o of used)if(!grouped.has(o.memoryId))await suggest([o.memoryId],o.reason,o.context);
  }
  async saved(id:string,hooks:MemoryWriteHooks){
    const reads=hooks.workingReads?.reads.filter(r=>r.signal!=='presented'&&r.id!==id&&r.receipt);
    if(!reads?.length)return;
    await hooks.authorize?.();
    const ids=[id,...reads.map(t=>t.id)];
    const nodes=await this.s.u.nodes(ids),n=nodes.get(id);
    if(!n||!usable(n))return;
    const all=await readMemberships(this.s.db,ids,true);
    const places=all.get(id)!;
    const target=places.length===1?places:places.filter(p=>p.memoryType===n.dimension);
    if(target.length!==1||!await this.s.u.fresh(target[0].id))return;
    const tags=n.tags.filter(t=>localText(t,128)===t&&!!t.trim()).slice(0,6);
    const selected:Pin={nodeId:id,membershipId:target[0].id,updatedAt:n.updatedAt,role:'material'};
    let taskKey:string|undefined;
    for(const ref of reads){
      const other=nodes.get(ref.id);
      if(!ref.receipt||!other||other.updatedAt!==ref.updatedAt||!usable(other)||domainKey(other.domain)!==domainKey(n.domain))continue;
      const row=await this.findReceipt(ref.receipt);
      if(!row?.input||row.fence!==recallFence()||taskKey&&taskKey!==row.task_key)continue;
      const route=(JSON.parse(row.routes) as RouteLog)[ref.id];
      if(route?.assumed||route?.interpreted)continue;
      const delivered=(JSON.parse(row.result_ids) as Delivery[]).find(d=>d.id===ref.id&&d.representation==='full');
      if(!delivered||delivered.updatedAt!==ref.updatedAt||digest(other.content)!==delivered.contentHash)continue;
      const pos=(JSON.parse(row.pins) as ReadPin[]).find(p=>p.id===ref.id);
      const placement=all.get(ref.id)!.find(m=>pos?.placement===m.id&&pos.revision===m.version);
      const q=this.query(row);
      if(!placement||!await this.s.u.readable(other,q)||!await this.s.u.fresh(placement.id,q.sourceContext))continue;
      await hooks.authorizeAssociation?.(id,ref.id);
      taskKey=row.task_key;
      // Independent reads support separate proposals. Never infer a single
      // joint experience from every original visited during a long task.
      const cues=[...tags];
      if(q.query&&q.query.length<=256&&!cues.includes(q.query))cues.unshift(q.query);
      const source:Pin={nodeId:ref.id,membershipId:placement.id,updatedAt:ref.updatedAt,role:'material'};
      await this.s.insert({origin:'save/'+digest([id,n.updatedAt,ref.id,row.id]),kind:'work',cues,
        conditions:q.situation,receipt:row.id,reason:'保存新记忆前在同一任务查阅了这份原件，请核实它是否影响了本次工作。',
        active:false,members:await this.s.pin([selected,source])});
    }
  }

  async independent(r:ReceiptRow,route:Route){
    return !await this.s.db.get(`SELECT 1 FROM episode_witnesses w JOIN episode_reads e ON e.id=w.receipt
      WHERE w.episode IN (SELECT value FROM json_each(?)) AND e.task_key=? LIMIT 1`,[JSON.stringify(route.points),r.task_key]);
  }

  async rate(a:Extract<Command,{action:'rate'}>){
    const r=await this.receipt(a.recallId);
    const route:Route|undefined=JSON.parse(r.routes)[a.nodeId];
    const delivered=(JSON.parse(r.result_ids) as Delivery[]).find(x=>x.id===a.nodeId);
    const link=route?.links?.at(-1);
    if(route?.assumed||route?.interpreted)invalid('Repeat with confirmed conditions before rating a link.');
    if(!delivered||delivered.representation!=='full'||!route||!link)
      invalid('Only a fully opened original reached through a directed link can receive a vote.');
    const cfg=await this.s.settings();
    if(!await this.ranking.valid(route,a.nodeId,this.query(r),cfg))stale();
    if(!await this.independent(r,route))invalid('A task cannot validate a link through its own work evidence.');
    const old=await this.s.db.get<{receipt:string;vote:number;id:string}>('SELECT * FROM episode_votes WHERE link=? AND task_key=? AND withdrawn_at IS NULL',
      [link,r.task_key]);
    const value=a.vote==='helped'?1:-1;
    if(old){
      if(old.receipt===a.recallId&&old.vote===value)return {id:old.id,replayed:true};
      invalid('This task already has a decision. Withdraw it before correcting the outcome.');
    }
    const id=randomUUID();
    const end=await this.s.db.get('SELECT min(expires_at) until FROM memory_episodes WHERE id IN (SELECT value FROM json_each(?))',
      [JSON.stringify(route.points)]);
    await this.s.db.run('INSERT INTO episode_votes(id,receipt,link,scenario,task_key,vote,created_at,valid_until) VALUES(?,?,?,?,?,?,?,?)',
      [id,a.recallId,link,r.scenario,r.task_key,value,this.s.u.now(),end.until]);
    await this.s.db.run('INSERT INTO episode_vote_path(vote,link) SELECT ?,value FROM json_each(?)',[id,JSON.stringify(route.links)]);
    return {id,replayed:false};
  }
}
