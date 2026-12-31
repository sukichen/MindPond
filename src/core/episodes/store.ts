import {visibleEpisodes} from './schema.js';
import {randomUUID} from 'node:crypto';
import type {CueEncoder} from './cue-index.js';
import type {Database} from 'sqlite';
import {sameDomain,OPEN_SESSION_SQL} from '../domain.js';
import {readMemberships,rowToMembership} from '../graph-records.js';
import type {AssociationEvidence,MemoryMembership,MemoryNode,MemoryQuery} from '../graph-types.js';
import {digest,stableJSON} from '../growth.js';
import {sourceWindows} from '../evidence-context.js';
import {localText} from '../usage-context.js';
import {conditions,denied,invalid,stale,tokens,type DirectedLink,type EpisodePoint,type EpisodeSettings,
  type Member,type Situation,type Command} from './model.js';

export type Utilities={
  now:()=>number;
  encoder:(profile?:string)=>Promise<CueEncoder|undefined>;
  closing:()=>boolean;
  node:(id:string)=>Promise<MemoryNode|null>;
  nodes:(ids:string[])=>Promise<Map<string,MemoryNode>>;
  readable:(node:MemoryNode,scope:MemoryQuery)=>Promise<boolean>;
  placement:(member:MemoryMembership,scope:MemoryQuery)=>boolean;
  fresh:(member:string,context?:string)=>Promise<boolean>;
  write:<T>(work:()=>Promise<T>)=>Promise<T>;
  read:<T>(work:()=>Promise<T>)=>Promise<T>;
};
export type Pin=Extract<Command,{action:'record'}>['members'][number];
export type Binding={node:MemoryNode;placement:MemoryMembership;role:string};
export type Draft={
  origin:string;kind:EpisodePoint['kind'];cues:string[];reason:string;conditions?:Situation;
  members:Binding[];active:boolean;witnesses?:string[];expiresAt?:number;associationId?:string;evidenceId?:string;receipt?:string;
};
export type EdgeDraft={from:string;to:string;relation:string;prior:number;reason:string;conditions?:Situation};
export const usable=(n:MemoryNode)=>!n.quarantined&&!n.supersededBy&&n.kind!=='event'&&n.layer!=='L0';
export const live=(p:EpisodePoint,now:number)=>p.state==='active'&&(p.expires_at===null||p.expires_at>now);
const contextual=(members:Binding[])=>members.some(({placement,node})=>
  [placement.memoryType,node.dimension,...(node.dimensions??[])].some(t=>['skill','rule'].includes(t.toLowerCase())));

export class EpisodeStore {
  constructor(readonly db:Database,readonly u:Utilities){}
  async settings():Promise<EpisodeSettings>{
    const r=await this.db.get('SELECT *, (SELECT enabled FROM episode_cue_settings WHERE id=1) semantic FROM episode_settings WHERE id=1');
    return {enabled:!!r.enabled,semantic:!!r.semantic,capture:!!r.capture,hops:r.hops,halfLifeDays:r.half_life,revision:r.revision};
  }
  async get(id:string,version?:number){
    const p=await this.db.get<EpisodePoint>(`SELECT * FROM ${visibleEpisodes} WHERE id=?`,[id]);
    if(!p)denied();
    if(version!==undefined&&version!==p.revision)stale();
    return p;
  }
  async witnesses(id:string){
    return (await this.db.all<{receipt:string}[]>('SELECT receipt FROM episode_witnesses WHERE episode=?',[id])).map(e=>e.receipt);
  }
  members(id:string){
    return this.db.all<Member[]>('SELECT * FROM episode_members WHERE episode=? ORDER BY rowid',[id]);
  }
  async pin(pins:Pin[],checkFresh=true){
    if(!pins.length||pins.length>12||new Set(pins.map(p=>p.nodeId)).size!==pins.length)
      invalid('Choose 1–12 distinct originals.');
    const rows=await readMemberships(this.db,pins.map(p=>p.nodeId),true);
    const members:Binding[]=[];
    for(const pin of pins){
      const node=await this.u.node(pin.nodeId);
      if(!node||!usable(node)||members.length&&!sameDomain(node.domain,members[0].node.domain))denied();
      if(node.updatedAt!==pin.updatedAt)stale();
      if(node.domain.kind==='session'&&!await this.u.readable(node,{sessionId:node.domain.id}))denied();
      const choices=rows.get(node.id)!.filter(m=>!pin.membershipId||m.id===pin.membershipId);
      if(choices.length!==1)invalid('Select one active membershipId for each ambiguous original.');
      const placement=choices[0];
      if(checkFresh&&!await this.u.fresh(placement.id))stale();
      members.push({node,placement,role:pin.role});
    }
    return members;
  }

  // Resolve every member before scoring. A partial grant, changed member,
  // hidden source or closed session suppresses the entire conjunction.
  async resolve(p:EpisodePoint,scope?:MemoryQuery){
    return (await this.resolveMany([p],scope)).get(p.id);
  }
  async resolveMany(points:EpisodePoint[],scope?:MemoryQuery){
    const found=new Map<string,Binding[]>();
    if(!points.length)return found;
    const refs=await this.db.all<(Member&{episode:string})[]>(
      'SELECT * FROM episode_members WHERE episode IN (SELECT value FROM json_each(?)) ORDER BY rowid',
      [JSON.stringify(points.map(p=>p.id))]);
    const groups=new Map<string,Member[]>();
    for(const ref of refs){
      if(!groups.has(ref.episode))groups.set(ref.episode,[]);
      groups.get(ref.episode)!.push(ref);
    }
    const ids=[...new Set(refs.map(m=>m.node))];
    const placements=await readMemberships(this.db,ids,true);
    const nodes=await this.u.nodes(ids);
    const checked=new Map<string,boolean>();
    for(const p of points){
      const members=groups.get(p.id);
      if(!members?.length)continue;
      const result:Binding[]=[];
      for(const ref of members){
        const placement=placements.get(ref.node)!.find(m=>m.id===ref.placement);
        if(!placement||placement.version!==ref.version||scope&&!this.u.placement(placement,scope))break;
        const n=nodes.get(ref.node);
        if(!n||n.updatedAt!==ref.body_version||!usable(n)||n.domain.kind!==p.domain_kind||n.domain.id!==p.domain_id)break;
        if(!checked.has(placement.id)){
          const readable=(!scope||await this.u.readable(n,scope))&&
            (n.domain.kind!=='session'||await this.u.readable(n,{sessionId:n.domain.id}));
          const fresh=readable&&(!n.sourceRefs?.length&&!n.profiles?.length||await this.u.fresh(placement.id,scope?.sourceContext));
          checked.set(placement.id,fresh);
        }
        if(!checked.get(placement.id))break;
        result.push({node:n,placement,role:ref.role});
      }
      if(result.length!==members.length)continue;
      // A dated procedure outside its stated validity window can still be
      // found as historical text, but cannot drive a guidance link.
      if(scope&&(p.kind==='skill'||p.kind==='rule'||contextual(result))){
        const date=scope.asOf??new Date(this.u.now()).toISOString().slice(0,10);
        if(result.some(m=>sourceWindows(m.node.sourceRefs,date)?.windows.some(w=>w.status!=='within_window')))continue;
      }
      found.set(p.id,result);
    }
    return found;
  }
  async index(id:string,cues:string[],reason:string){
    const terms=tokens([...cues,reason].join(' '));
    await this.db.run('DELETE FROM episode_terms WHERE episode=?',[id]);
    if(terms.size)await this.db.run('INSERT INTO episode_terms(term,episode) SELECT value,? FROM json_each(?)',
      [id,JSON.stringify([...terms])]);
  }
  async insert(d:Draft){
    const old=await this.db.get<EpisodePoint>('SELECT * FROM memory_episodes WHERE origin=?',[d.origin]);
    if(old)return old;
    const [id]=await this.append([d]);
    return this.get(id);
  }

  // All calls run under one writer. Group the inserts without interpolating
  // user values. The projection page is bounded to 64 x 15 SQL parameters.
  private async append(drafts:Draft[]){
    const now=this.u.now();
    type Row=(string|number|null)[];
    const points:Row[]=[],members:Row[]=[],witnesses:Row[]=[],terms:[string,string][]=[];
    const ids=drafts.map(d=>{
      const id=randomUUID(),domain=d.members[0].node.domain;
      if(d.expiresAt!==undefined&&d.expiresAt<=now)invalid('Choose a future expiry.');
      const rules=conditions(d.conditions);
      const needsCondition=d.kind==='skill'||d.kind==='rule'||contextual(d.members);
      if(needsCondition&&d.active&&rules==='[]'&&d.kind!=='association')invalid('A skill or rule requires explicit conditions.');
      const active=d.active&&(!needsCondition||rules!=='[]');
      if(active&&!d.cues.length)invalid('Add a verified trigger before activation.');
      points.push([id,d.origin,d.kind,domain.kind,domain.id,stableJSON(d.cues),d.reason,rules,
        active?'active':'pending',now,now,d.expiresAt??null,d.associationId??null,d.evidenceId??null,d.receipt??null]);
      for(const {node,placement,role} of d.members){
        if(!sameDomain(domain,node.domain)||node.id!==placement.memoryId)denied();
        members.push([id,node.id,placement.id,placement.version,node.updatedAt,role]);
      }
      for(const r of new Set([...(d.witnesses??[]),...(d.receipt?[d.receipt]:[])]))witnesses.push([id,r]);
      if(active)for(const term of tokens([...d.cues,d.reason].join(' ')))terms.push([term,id]);
      return id;
    });
    const write=async(statement:string,rows:Row[])=>{
      if(!rows.length)return;
      const slot='('+rows[0].map(()=>'?').join(',')+')';
      await this.db.run(statement+' VALUES '+rows.map(()=>slot).join(','),rows.flat());
    };
    await write(`INSERT INTO memory_episodes
      (id,origin,kind,domain_kind,domain_id,cues,reason,conditions,state,created_at,updated_at,expires_at,association_id,evidence_id,receipt)`,points);
    await write('INSERT INTO episode_members(episode,node,placement,version,body_version,role)',members);
    await write('INSERT INTO episode_witnesses(episode,receipt)',witnesses);
    if(terms.length)await this.db.run(`INSERT INTO episode_terms(term,episode)
      SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]') FROM json_each(?)`,[JSON.stringify(terms)]);
    return ids;
  }

  async connect(d:EdgeDraft,active:boolean,fromVersion?:number,toVersion?:number){
    const from=await this.get(d.from,fromVersion),to=await this.get(d.to,toVersion),now=this.u.now();
    if(from.id===to.id||from.domain_id!==to.domain_id||from.domain_kind!==to.domain_kind)denied();
    if(!live(from,now)||!live(to,now)||!await this.resolve(from)||!await this.resolve(to))stale();
    const rules=conditions(d.conditions);
    const prior=await this.db.get<DirectedLink>(`SELECT * FROM episode_links WHERE src=? AND dst=?
      AND relation=? AND conditions=? AND state IN ('active','pending')`,[d.from,d.to,d.relation,rules]);
    if(prior){
      if(!active||prior.state==='active'&&prior.reason===d.reason&&prior.prior===d.prior)return prior;
      invalid('Review the existing directed link first.');
    }
    const id=randomUUID();
    await this.db.run(`INSERT INTO episode_links(id,src,dst,relation,prior,reason,conditions,state,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`,[id,d.from,d.to,d.relation,d.prior,d.reason,rules,active?'active':'pending',now,now]);
    return (await this.db.get<DirectedLink>('SELECT * FROM episode_links WHERE id=?',[id]))!;
  }

  // Only a suggestion. Co-occurrence is never an approval or a reverse edge.
  async related(p:EpisodePoint){
    return this.db.all<Array<{id:string;revision:number;shared:number;cues:string}>>(`
      SELECT e.id,e.revision,count(*) shared,e.cues FROM episode_members x JOIN episode_members y ON x.node=y.node
      JOIN ${visibleEpisodes} e ON e.id=y.episode
      WHERE x.episode=? AND e.id<>? AND e.domain_kind=? AND e.domain_id=? AND e.state='active'
        AND (e.expires_at IS NULL OR e.expires_at>?) AND NOT EXISTS
          (SELECT 1 FROM episode_links l WHERE l.dst=e.id AND l.src=? AND l.state IN ('active','pending'))
      GROUP BY e.id ORDER BY shared DESC,e.seq DESC LIMIT 6`,[p.id,p.id,p.domain_kind,p.domain_id,this.u.now(),p.id]);
  }

  // Project each separate evidence occurrence, including historical data.
  // Never form a Cartesian product of conditions and reasons of the same pair.
  async drain(){
    type Pending={seq:number;association_id:string;evidence_id:string;payload:string;a:string;b:string};
    for(;;){
      const queue=await this.db.all<Pending[]>(`SELECT q.rowid seq,q.*,e.payload,r.member_a_id a,r.member_b_id b
        FROM episode_projection_queue q JOIN association_evidence e
          ON e.association_id=q.association_id AND e.id=q.evidence_id
        JOIN memory_associations r ON r.id=e.association_id ORDER BY q.rowid LIMIT 64`);
      if(!queue.length)return;
      const occurrences=queue.flatMap(row=>{
        const e:AssociationEvidence=JSON.parse(row.payload);
        if(e.review?.decision==='retire'||e.id!==row.evidence_id)return [];
        const basis=e.review?.decision==='confirm'?e.review:e;
        const reason=localText(e.reason,2000),context=localText(e.context,2000);
        if(!reason||!context||reason!==e.reason.trim()||context!==e.context.trim())return [];
        return [{row,basis,reason,context,origin:'basis/'+digest([row.association_id,e.id,basis])}];
      });
      const origins=JSON.stringify(occurrences.map(o=>o.origin));
      const known=new Set((await this.db.all<{origin:string}[]>(`SELECT origin FROM memory_episodes
        WHERE origin IN (SELECT value FROM json_each(?1)) UNION ALL
        SELECT origin FROM episode_suppressed WHERE origin IN (SELECT value FROM json_each(?1))`,[origins])).map(r=>r.origin));
      const fresh=occurrences.filter(o=>!known.has(o.origin));
      if(fresh.length){
        const bindings=await this.projectMembers(fresh.flatMap(({row})=>[row.a,row.b]));
        const drafts:Draft[]=[];
        for(const {row,basis,reason,context,origin} of fresh){
          const versions=new Map([[basis.memberAId,basis.versionA],[basis.memberBId,basis.versionB]]);
          const a=bindings.get(row.a),b=bindings.get(row.b);
          if(!a||!b||a.node.id===b.node.id||!sameDomain(a.node.domain,b.node.domain)||
            versions.get(row.a)!==a.placement.version||versions.get(row.b)!==b.placement.version)continue;
          drafts.push({origin,kind:'association',cues:[context],reason,members:[a,b],active:!a.shared,
            associationId:row.association_id,evidenceId:row.evidence_id});
        }
        await this.append(drafts);
      }
      await this.db.run('DELETE FROM episode_projection_queue WHERE rowid IN (SELECT value FROM json_each(?))',
        [JSON.stringify(queue.map(r=>r.seq))]);
    }
  }

  // Like pin(), but the expected placement version comes from the original
  // evidence. Check each participant once per page without reading embeddings.
  private async projectMembers(ids:string[]){
    const rows=await this.db.all(`SELECT m.*,EXISTS(SELECT 1 FROM memory_office_namespaces o
         WHERE o.domain_id=n.domain_id) office FROM memory_memberships m JOIN nodes n ON n.id=m.memory_id
       WHERE m.id IN (SELECT value FROM json_each(?)) AND m.active=1 AND n.superseded_by IS NULL AND ${OPEN_SESSION_SQL}`,
       [JSON.stringify([...new Set(ids)])]);
    const nodes=await this.u.nodes([...new Set<string>(rows.map(row=>row.memory_id))]);
    const bindings=new Map<string,Binding&{shared:boolean}>();
    for(const row of rows){
      const node=nodes.get(row.memory_id);
      if(!node||!usable(node))continue;
      if(node.domain.kind==='session'&&!await this.u.readable(node,{sessionId:node.domain.id}))continue;
      if((node.sourceRefs?.length||node.profiles?.length)&&!await this.u.fresh(row.id))continue;
      // A prior association is not approval for a new shared entrance.
      const shared=node.domain.kind==='team'||node.domain.kind==='personal'&&!!row.office;
      bindings.set(row.id,{node,placement:rowToMembership(row),role:'material',shared});
    }
    return bindings;
  }
  async sync(){
    if(await this.db.get('SELECT 1 FROM episode_projection_queue LIMIT 1'))await this.u.write(async()=>{
      if((await this.settings()).enabled)await this.drain();
    });
  }
  async review(a:Extract<Command,{action:'review'}>){
    const p=await this.get(a.id,a.expected),now=this.u.now();
    if(a.decision==='forget'){
      await this.db.run('DELETE FROM memory_episodes WHERE id=?',[p.id]);
      // A projection may be rebuilt after restart. Retain only a tombstone
      // for this evidence revision until its original evidence is deleted.
      if(p.association_id)await this.db.run('INSERT OR IGNORE INTO episode_suppressed VALUES(?,?,?)',
        [p.origin,p.association_id,p.evidence_id]);
      return {id:p.id,forgotten:true};
    }
    if(a.decision==='retire'){
      await this.db.run("UPDATE memory_episodes SET state='retired',cause='retired',updated_at=?,revision=revision+1 WHERE id=?",[now,p.id]);
      return {id:p.id,state:'retired' as const};
    }
    if(p.expires_at!==null&&p.expires_at<=now)stale();
    if(a.decision==='rebind'){
      if(!a.members||!a.reason||p.state!=='stale')invalid('Rebinding requires the current originals, a reason and a stale episode.');
      const members=await this.pin(a.members);
      if(members.some(m=>m.node.domain.kind!==p.domain_kind||m.node.domain.id!==p.domain_id))denied();
      // Make a new occurrence. Never revive an old link or transfer votes.
      const next=await this.insert({origin:'rebind/'+digest([p.id,a]),kind:p.kind==='association'?'experience':p.kind,
        cues:a.cues??JSON.parse(p.cues),reason:a.reason,conditions:a.conditions??JSON.parse(p.conditions),
        members,active:true,expiresAt:p.expires_at??undefined,receipt:p.receipt??undefined,witnesses:await this.witnesses(p.id)});
      await this.db.run("UPDATE memory_episodes SET state='retired',cause='rebound',revision=revision+1,updated_at=? WHERE id=?",[now,p.id]);
      return {id:next.id,state:next.state};
    }
    if(p.state!=='pending'||a.members)stale();
    const members=await this.resolve(p);
    if(!members)stale();
    const rules=a.conditions?conditions(a.conditions):p.conditions;
    if((contextual(members)||p.kind==='rule'||p.kind==='skill')&&rules==='[]')invalid('Set conditions for guidance.');
    // An operator may have changed the proposed facts. A suggestion for
    // removed or changed evidence must not follow it to a new condition.
    if(rules!==p.conditions)await this.db.run(`DELETE FROM episode_fields WHERE episode=? AND version=0
      AND name NOT IN (SELECT incoming.value->>'key' FROM json_each(?) incoming
        JOIN json_each(?) prior ON prior.value=incoming.value)`,[p.id,rules,p.conditions]);
    const cues:string[]=a.cues??JSON.parse(p.cues),reason=a.reason??p.reason;
    if(!cues.length)invalid('Add a verified trigger before approval.');
    await this.db.run(`UPDATE memory_episodes SET state='active',cues=?,reason=?,conditions=?,revision=revision+1,
      updated_at=?,cause=NULL WHERE id=?`,[stableJSON(cues),reason,rules,now,p.id]);
    await this.index(p.id,cues,reason);
    return {id:p.id,state:'active' as const};
  }
}
