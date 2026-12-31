import {localText} from '../usage-context.js';
import {digest} from '../growth.js';
import {MindPondError} from '../errors.js';
import type {TrustedCallContext} from '../trust.js';
import type {MemoryOwner,MemoryOwners} from '../memory-owners.js';
import type {CueHealth,CueBuild} from './cue-index.js';
import {EpisodeLedger,type ReadPin} from './ledger.js';
import {inspectEnvironment,searchState} from './environment.js';
import {fieldReviews,fieldStamp,reviewField,vocabulary,type FieldReview} from './fields.js';
import {fieldRepairs} from './field-repairs.js';
import {adjusted,conditions,denied,invalid,managementSchema,stale,type Command,type Delivery,
  type DirectedLink,type EpisodePoint,type EpisodeSettings,type ReadMethod,type Route,type Situation} from './model.js';
import {live} from './store.js';
import {choiceReplay,type ChoiceReplay} from './choice-replay.js';
import {episodeGraph,type EpisodeGraph} from './graph.js';
import {enqueueAssociationEvidence,hiddenWitnesses,visibleEpisodes,visibleVotes} from './schema.js';

type Counts={total:number;active:number;pending:number;stale:number;links:number;votes:number;reads:number;suppressed:number;queued:number};
type Status={settings:EpisodeSettings;counts:Counts;usageContext:boolean;cueIndex:CueHealth};
type Summary=Pick<EpisodePoint,'id'|'seq'|'kind'|'state'|'revision'|'reason'|'cause'>&{
  fields?:FieldReview[];owner?:MemoryOwner;
  domain:{kind:EpisodePoint['domain_kind'];id:string};cues:string[];conditions:Situation;
  createdAt:number;expiresAt:number|null;expired:boolean;recallId:string|null;associationId:string|null;evidenceId:string|null;
};
type Original={
  nodeId:string;membershipId:string;role:string;version:number;updatedAt:number;currentVersion:number;
  spaceId:string;memoryType:string;active:number;currentMembershipVersion:number;preview:string;quote?:string;
};
type Detail={
  fields:FieldReview[];
  enabled:boolean;point:Summary;members:Original[];history:{action:string;at:number}[];witnesses:string[];current:boolean;
  links:(Omit<DirectedLink,'conditions'>&{conditions:Situation;votes:number;otherCue:string|null})[];
  suggestions:{id:string;revision:number;shared:number;cues:string[]}[];
};
type Decision={id:string;vote:1|-1};
type Evidence={
  inherited?:{assumed:Situation;current:boolean};
  points:Summary[];method?:ReadMethod;parent?:string|null;children?:{id:string;method:ReadMethod}[];situation?:Situation;
  groups?:{method:ReadMethod;nodeIds:string[]}[];
  paths:{nodeId:string;route:Route;valid:boolean;full:boolean;independent:boolean;canVote:boolean;
    reason?:string;prior?:number;weight?:number;decision?:Decision;routeCues?:(string|null)[];
    estimate?:{helped:number;harmed:number;positive:number;negative:number}}[];
};

/** Public SDK types are explicit. Referencing private class methods here
 * would erase their return types in emitted TypeScript declarations. */
export type EpisodeResult<A extends Command['action']>={
  status:Status;
  graph:EpisodeGraph;
  choiceReplay:ChoiceReplay;
  configure:Status;
  indexCues:CueBuild;
  purge:Status;
  list:{items:Summary[];before:number|null};
  detail:Detail;
  defineField:{version:number};
  revokeField:{version:number};
  receipt:Evidence;
  forgetEnvironment:{forgotten:boolean};
  record:Summary;
  review:{id:string;forgotten?:boolean;state?:EpisodePoint['state']};
  link:{id:string;revision:number};
  reviewLink:{id:string;revision:number};
  rate:{id:string;replayed:boolean};
  resetWeights:{withdrawn:number};
  withdraw:{withdrawn:number};
}[A];

export class EpisodeManagement {
  constructor(private ledger:EpisodeLedger,private owners:Pick<MemoryOwners,'labelGraphNodes'>){}
  private get s(){return this.ledger.s;}
  private get db(){return this.s.db;}

  async run(input:unknown,actor:TrustedCallContext):Promise<EpisodeResult<Command['action']>>{
    const authorize=()=>{
      if(!actor?.operator||!(actor.expiresAt>Date.now()))denied();
    };
    authorize();
    const request=managementSchema.safeParse(input);
    if(!request.success)invalid('Invalid episode operation. '+request.error.issues.map(e=>e.path.join('.')).join(', '));
    const a=request.data;
    // First access after an upgrade can be the graph, before any search.
    // Reuse existing association projections exactly as list/detail do.
    // Replaying a receipt never needs to create an index entry.
    const catalog=['list','detail','status','indexCues'].includes(a.action)||(a.action==='graph'&&a.view.kind!=='trace'&&a.window.length>0);
    if(catalog&&(await this.s.settings()).enabled)await this.s.sync();
    if(a.action==='indexCues'){
      const report=await this.ledger.ranking.cues.build(a.expected,a.limit,authorize);
      authorize();
      return report;
    }
    const execute=['list','detail','status','receipt','choiceReplay','graph'].includes(a.action)?this.s.u.read:this.s.u.write;
    return execute(async()=>{
      authorize();
      const value=await this.dispatch(a);
      authorize();
      return value;
    });
  }

  private async status():Promise<Status>{
    const settings=await this.s.settings();
    const counts=await this.db.get<Counts>(`SELECT count(*) total,
      count(*) FILTER (WHERE state='active' AND (expires_at IS NULL OR expires_at>?)) active,
      count(*) FILTER (WHERE state='pending') pending,count(*) FILTER (WHERE state='stale') stale,
      (SELECT count(*) FROM episode_links l JOIN ${visibleEpisodes} a ON a.id=l.src JOIN ${visibleEpisodes} b ON b.id=l.dst
        WHERE l.state='active' AND (a.expires_at IS NULL OR a.expires_at>?1) AND (b.expires_at IS NULL OR b.expires_at>?1)) links,
      (SELECT count(*) FROM ${visibleVotes} WHERE withdrawn_at IS NULL AND (valid_until IS NULL OR valid_until>?1)) votes,
      (SELECT count(*) FROM episode_reads) reads,
      (SELECT count(*) FROM episode_suppressed) suppressed,
      (SELECT count(*) FROM episode_projection_queue) queued
      FROM ${visibleEpisodes}`,[this.s.u.now()]);
    if(!counts)throw new Error('Uninitialized episode statistics');
    const cueIndex=await this.ledger.ranking.cues.status(settings,counts.active);
    return {settings,counts,cueIndex,usageContext:process.env.MINDPOND_USAGE_CONTEXT!=='off'};
  }
  private point(p:EpisodePoint):Summary{
    return {id:p.id,seq:p.seq,kind:p.kind,state:p.state,revision:p.revision,domain:{kind:p.domain_kind,id:p.domain_id},
      cues:JSON.parse(p.cues) as string[],conditions:JSON.parse(p.conditions),reason:p.reason,cause:p.cause,
      createdAt:p.created_at,expiresAt:p.expires_at,expired:p.expires_at!==null&&p.expires_at<=this.s.u.now(),
      recallId:p.receipt,associationId:p.association_id,evidenceId:p.evidence_id};
  }
  private async list(a:Extract<Command,{action:'list'}>):Promise<EpisodeResult<'list'>>{
    const filter=['e.seq<?'],values:unknown[]=[a.before??Number.MAX_SAFE_INTEGER];
    if(a.state!=='all'){filter.push('e.state=?');values.push(a.state);}
    if(a.receipt){filter.push('e.receipt=?');values.push(a.receipt);}
    if(a.fields){
      const matches=a.fields==='proposed'?' AND f.proposal IS NOT NULL':a.fields==='defined'?' AND f.definition IS NOT NULL':'';
      filter.push(`EXISTS (SELECT 1 FROM json_each(e.conditions) c LEFT JOIN episode_fields f
        ON f.episode=e.id AND f.name=c.value->>'key' WHERE substr(c.value->>'key',1,4)='env.'
        AND length(c.value->>'key')>4${matches})`);
    }
    if(a.nodeId){filter.push('EXISTS (SELECT 1 FROM episode_members m WHERE m.episode=e.id AND m.node=?)');values.push(a.nodeId);}
    if(a.linkFrom){
      const from=await this.s.get(a.linkFrom);
      if(!live(from,this.s.u.now())||!await this.s.resolve(from))stale();
      filter.push("e.id<>? AND e.domain_kind=? AND e.domain_id=? AND e.state='active' AND (e.expires_at IS NULL OR e.expires_at>?)");
      values.push(from.id,from.domain_kind,from.domain_id,this.s.u.now());
    }
    if(a.query){
      const terms=a.fields?`||' '||e.conditions||' '||coalesce((SELECT group_concat(coalesce(definition,proposal),' ')
        FROM episode_fields WHERE episode=e.id),'')`:'';
      filter.push(`(instr(lower(e.cues||' '||e.reason${terms}),lower(?))>0 OR e.id=?)`);
      values.push(a.query,a.query);
    }
    const rows=await this.db.all<EpisodePoint[]>(`SELECT e.* FROM ${visibleEpisodes} e
      WHERE ${filter.join(' AND ')} ORDER BY e.seq DESC LIMIT ?`,[...values,a.limit+1]);
    const visible=rows.slice(0,a.limit),items=await this.owners.labelGraphNodes(visible.map(p=>this.point(p)));
    if(a.fields){
      const current=await this.s.resolveMany(visible);
      for(const [i,p] of visible.entries())items[i].fields=await fieldReviews(this.s,p,current.has(p.id));
    }
    return {items,before:rows.length>a.limit?rows[a.limit-1].seq:null};
  }
  private async detail(id:string):Promise<Detail>{
    const p=await this.s.get(id);
    type Row=Omit<Original,'preview'|'quote'>&{content:string;start:number|null;size:number|null};
    const members=await this.db.all<Row[]>(`SELECT m.node nodeId,m.placement membershipId,m.role,m.version,
      m.body_version updatedAt,n.updated_at currentVersion,mm.space_id spaceId,mm.memory_type memoryType,
      mm.active,mm.version currentMembershipVersion,n.content,
      q.start,q.size FROM episode_members m JOIN memory_memberships mm ON mm.id=m.placement JOIN nodes n ON n.id=m.node
      LEFT JOIN episode_quotes q ON q.episode=m.episode AND q.node=m.node
      WHERE m.episode=? ORDER BY m.rowid`,[id]).then(rows=>rows.map(({content,start,size,...m})=>({
        ...m,preview:content.slice(0,320),...(start!=null&&size!=null&&m.currentVersion===m.updatedAt?{quote:content.slice(start,start+size)}:{}),
      })));
    const links=await this.db.all<Array<DirectedLink&{votes:number;otherCue:string|null}>>(`SELECT l.*,
      json_extract(other.cues,'$[0]') otherCue,
      (SELECT count(*) FROM ${visibleVotes} v WHERE v.link=l.id AND v.withdrawn_at IS NULL AND (valid_until IS NULL OR valid_until>?)) votes
      FROM episode_links l JOIN ${visibleEpisodes} other ON other.id=CASE WHEN l.src=? THEN l.dst ELSE l.src END
      WHERE l.src=? OR l.dst=? ORDER BY l.updated_at DESC LIMIT 100`,[this.s.u.now(),id,id,id]);
    const history=await this.db.all<Detail['history']>('SELECT action,at FROM episode_changes WHERE subject=? ORDER BY seq DESC LIMIT 30',[id]);
    const related=await this.s.related(p);
    const current=await this.s.resolve(p);
    const [point]=await this.owners.labelGraphNodes([this.point(p)]);
    const {enabled}=await this.s.settings();
    const fields=await fieldReviews(this.s,p,!!current);
    if(enabled&&current&&live(p,this.s.u.now()))for(const field of fields){
      const repairs=await fieldRepairs(this.ledger,p,field);
      if(repairs.length)field.repairs=repairs;
    }
    return {enabled,point,members,history,witnesses:await this.s.witnesses(id),current:!!current,fields,
      links:links.map(l=>({...l,conditions:JSON.parse(l.conditions)})),
      suggestions:related.map(r=>({...r,cues:JSON.parse(r.cues)}))};
  }
  private async inherited(id:string){
    const row=await this.ledger.findReceipt(id);
    if(!row)return;
    const basis=row.envRef;
    if(!basis)return;
    const routes=Object.values(JSON.parse(row.routes) as Record<string,Route>);
    const positions=new Set(routes.flatMap(route=>route.assumed??[]));
    if(!positions.size)return;
    const proof=await this.ledger.findReceipt(basis);
    if(!proof||proof.fence!==row.fence)return;
    const assumed=this.ledger.query(proof).situation?.filter((_,i)=>positions.has(i));
    if(assumed?.length!==positions.size)return;
    return {basis,assumed,current:await inspectEnvironment(this.s,basis,assumed)};
  }
  private async evidence(id:string):Promise<Evidence>{
    const r=await this.ledger.findReceipt(id);
    if(!r)return {points:[],paths:[]};
    const points=(await this.db.all<EpisodePoint[]>(`SELECT * FROM ${visibleEpisodes}
      WHERE id IN (SELECT episode FROM episode_witnesses WHERE receipt=?) ORDER BY seq DESC LIMIT 20`,[id]))
      .map(p=>this.point(p));
    const cfg=await this.s.settings();
    const paths:Evidence['paths']=[];
    const q=this.ledger.query(r);
    if(r.fieldStamp){
      const book=await vocabulary(this.s,q);
      if(fieldStamp(book,q.situation)===r.fieldStamp)
        q[searchState]={area:'audit',workspace:null,book,fieldStamp:r.fieldStamp};
    }
    const results=JSON.parse(r.result_ids) as Delivery[];
    // Routes are serialized by key. The delivery, not the order of random
    // IDs in that object, defines the positions shown in the feedback UI.
    const routes=JSON.parse(r.routes) as Record<string,Route>;
    for(const delivery of results){
      const nodeId=delivery.id;
      if(!Object.hasOwn(routes,nodeId))continue;
      const route=routes[nodeId];
      const valid=await this.ledger.ranking.valid(route,nodeId,q,cfg);
      // A different, still-open task may have traversed the hidden point.
      // Do not reveal its path or link reason through that later receipt.
      if(!valid&&await this.db.get(`SELECT 1 FROM ${hiddenWitnesses}
        WHERE episode IN (SELECT value FROM json_each(?)) LIMIT 1`,[JSON.stringify(route.points)]))continue;
      const link=route.links.at(-1);
      const edge=link?await this.db.get<DirectedLink>('SELECT * FROM episode_links WHERE id=?',[link]):undefined;
      const votes=edge?await this.db.all<Array<{id:string;task_key:string;created_at:number;vote:number}>>(
        `SELECT * FROM ${visibleVotes} WHERE link=? AND scenario=? AND withdrawn_at IS NULL AND (valid_until IS NULL OR valid_until>?)`,
        [edge.id,r.scenario,this.s.u.now()]):[];
      const own=edge?await this.db.get<Decision>(`SELECT id,vote FROM ${visibleVotes} WHERE link=? AND task_key=? AND withdrawn_at IS NULL`,
        [edge.id,r.task_key]):undefined;
      const independent=valid&&!!edge&&await this.ledger.independent(r,route);
      const full=delivery.representation==='full';
      const canVote=independent&&full&&!own&&!route.interpreted,now=this.s.u.now();
      // Show the operator what a decision would change in this scenario.
      // A host's use report is deliberately not a vote.
      const project=(vote:number)=>adjusted(edge!.prior,[...votes,{vote,created_at:now}],cfg.halfLifeDays,now);
      paths.push({nodeId,route,valid,full,independent,canVote,
        ...(edge?{reason:edge.reason,prior:edge.prior,weight:adjusted(edge.prior,votes,cfg.halfLifeDays,now)}:{}),
        ...(canVote?{estimate:{helped:project(1),harmed:project(-1),
          positive:votes.filter(v=>v.vote===1).length,negative:votes.filter(v=>v.vote===-1).length}}:{}),
        ...(own?{decision:{id:own.id,vote:own.vote}}:{})});
    }
    // Short, human-readable labels are local management data. Never look
    // up a cue from an invalid path or send it with a search result.
    const ids=[...new Set(paths.flatMap(p=>p.valid?p.route.points:[]))];
    if(ids.length){
      const entries=await this.db.all<{id:string;cue:string}[]>(`SELECT id,cues->>0 cue FROM ${visibleEpisodes}
        WHERE state='active' AND id IN (SELECT value FROM json_each(?))`,[JSON.stringify(ids)]);
      const labels=new Map(entries.map(p=>[p.id,localText(p.cue,48)]));
      for(const p of paths)if(p.valid)p.routeCues=p.route.points.map(id=>labels.get(id)??null);
    }
    const children=await this.db.all<NonNullable<Evidence['children']>>('SELECT id,method FROM episode_reads WHERE parent=? ORDER BY created_at,rowid LIMIT 64',[id]);
    // Method boundaries stay on the receipt. They do not enlarge the model's context.
    const groups:NonNullable<Evidence['groups']>=[];
    if(r.method==='batch')for(const {id,method,group} of JSON.parse(r.pins) as ReadPin[]){
      if(method&&group!==undefined)(groups[group]??={method,nodeIds:[]}).nodeIds.push(id);
    }
    const context=paths.some(p=>p.route.assumed)?await this.inherited(id):undefined;
    return {points,paths,method:r.method,parent:r.parent,children,situation:q.situation,
      ...(context?{inherited:{assumed:context.assumed,current:context.current}}:{}),...(groups.length?{groups}:{})};
  }

  private async dispatch(a:Exclude<Command,{action:'indexCues'}>):Promise<EpisodeResult<Command['action']>>{
    const cfg=await this.s.settings(),now=this.s.u.now();
    switch(a.action){
      case 'status':return this.status();
      case 'graph':return episodeGraph(this.ledger,cfg,a);
      case 'choiceReplay':return choiceReplay(this.ledger,cfg);
      case 'configure':{
        if(cfg.revision!==a.expected)stale();
        if(a.capture&&(!a.enabled||process.env.MINDPOND_USAGE_CONTEXT==='off'))
          invalid('Work capture needs episode recall and permitted local usage context.');
        await this.db.run(`UPDATE episode_settings SET enabled=?,capture=?,hops=?,half_life=?,revision=revision+1 WHERE id=1`,
          [+a.enabled,+a.capture,a.hops,a.halfLifeDays]);
        const semantic=a.enabled&&(a.semantic??cfg.semantic);
        if(semantic!==cfg.semantic){
          await this.db.run('UPDATE episode_cue_settings SET enabled=? WHERE id=1',[+semantic]);
          if(!semantic)await this.db.run('DELETE FROM episode_cue_vectors');
        }
        if(a.enabled){
          if(!cfg.enabled)await enqueueAssociationEvidence(this.db);
          await this.s.drain();
        }
        return this.status();
      }
      case 'purge':{
        if(cfg.revision!==a.expected||cfg.enabled)invalid('Switch off episode recall and refresh settings before purging its data.');
        await this.db.exec(`DELETE FROM episode_reads; DELETE FROM memory_episodes; DELETE FROM episode_suppressed;
          DELETE FROM episode_projection_queue; DELETE FROM episode_changes; UPDATE episode_settings SET revision=revision+1 WHERE id=1`);
        return this.status();
      }
      case 'list':return this.list(a);
      case 'detail':return this.detail(a.id);
      case 'receipt':return this.evidence(a.recallId);
      case 'forgetEnvironment':{
        // Version-bound. Never let a stale tab erase a newer confirmation.
        const context=await this.inherited(a.recallId);
        if(!context?.current)return {forgotten:false};
        const result=await this.db.run('DELETE FROM role_search_environments WHERE basis=?',[context.basis]);
        return {forgotten:!!result.changes};
      }
      case 'defineField':case 'revokeField':return reviewField(this.s,a);
      case 'record':{
        if(!cfg.enabled)denied();
        const members=await this.s.pin(a.members);
        const origin='manual/'+digest([members[0].node.domain,a.key]);
        const exists=await this.db.get('SELECT id FROM memory_episodes WHERE origin=?',[origin]);
        const point=await this.s.insert({...a,origin,members,active:true});
        if(exists){
          const pins=await this.s.members(point.id);
          if(point.cues!==JSON.stringify(a.cues)||point.reason!==a.reason||point.conditions!==conditions(a.conditions)
            ||point.kind!==a.kind||point.expires_at!==(a.expiresAt??null)||members.length!==pins.length||
            members.some((b,i)=>b.placement.id!==pins[i].placement||b.node.updatedAt!==pins[i].body_version||b.role!==pins[i].role))
            throw new MindPondError('idempotency_conflict','A different episode already used this key.');
        }
        return this.point(point);
      }
      case 'review':
        if(!cfg.enabled&&['approve','rebind'].includes(a.decision))denied();
        return this.s.review(a);
      case 'link':{
        if(!cfg.enabled)denied();
        const e=await this.s.connect(a,true,a.fromVersion,a.toVersion);
        return {id:e.id,revision:e.revision};
      }
      case 'reviewLink':case 'resetWeights':{
        const e=await this.db.get<DirectedLink>('SELECT * FROM episode_links WHERE id=?',[a.id]);
        if(!e||e.revision!==a.expected)stale();
        if(a.action==='resetWeights'){
          const count=await this.db.run('UPDATE episode_votes SET withdrawn_at=? WHERE link=? AND withdrawn_at IS NULL',[now,e.id]);
          // Invalidate outstanding votes on views opened before this reset.
          await this.db.run('UPDATE episode_links SET updated_at=?,revision=revision+1 WHERE id=?',[now,e.id]);
          await this.db.run("INSERT INTO episode_changes(subject,action,at) VALUES(?,'reset',?)",[e.id,now]);
          return {withdrawn:count.changes??0};
        }
        if(a.decision==='approve'){
          if(!cfg.enabled||e.state!=='pending')stale();
          for(const id of [e.src,e.dst]){
            const p=await this.s.get(id);
            if(!live(p,now)||!await this.s.resolve(p))stale();
          }
        }
        await this.db.run(`UPDATE episode_links SET state=?,reason=?,conditions=?,prior=?,updated_at=?,revision=revision+1 WHERE id=?`,
          [a.decision==='approve'?'active':'retired',a.reason??e.reason,a.conditions?conditions(a.conditions):e.conditions,
           a.prior??e.prior,now,e.id]);
        return {id:e.id,revision:e.revision+1};
      }
      case 'rate':return this.ledger.rate(a);
      case 'withdraw':{
        const row=await this.db.run('UPDATE episode_votes SET withdrawn_at=? WHERE id=? AND withdrawn_at IS NULL',[now,a.voteId]);
        return {withdrawn:row.changes??0};
      }
    }
  }
}
