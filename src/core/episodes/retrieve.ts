import {visibleEpisodes,visibleVotes} from './schema.js';
import {OPEN_SESSION_SQL,DOMAIN_GRANT_SQL,resolveReadDomains,sameDomain} from '../domain.js';
import {CueIndex,type CueQuery} from './cue-index.js';
import {recallSubject} from '../usage-context.js';
import {digest} from '../growth.js';
import type {SearchResult} from '../graph-types.js';
import {sourceWindows} from '../evidence-context.js';
import {adjusted,matchedKeys,conditions,contextRank,entrances,taskContext,relevance,tokens,type EpisodePoint,
  type DirectedLink,type EpisodeSettings,type Route,type Situation} from './model.js';
import {type Binding,EpisodeStore,live} from './store.js';
import {searchState,type Situated} from './environment.js';
import {distinguishingField,interpret} from './fields.js';

export type Request=Situated&{hostId?:string;runId?:string};
export const routes=new WeakMap<SearchResult,Route>();
export function interpretations(shown:SearchResult[]):{interpreted?:Record<string,string>}{
  const names=shown.flatMap(hit=>Object.entries(routes.get(hit)?.interpreted??{}));
  return names.length?{interpreted:Object.fromEntries(names)}:{};
}
// Cross-channel evidence for the current request only. Sharing a node
// with the read set alone does not establish that an episode is relevant.
export const supported=new WeakSet<SearchResult>();
// Direct shared membership is stronger provenance than a lexical cue.
// Keep the distinction only for this delivery, never in a vote or score.
export const sharedOccurrence=new WeakSet<SearchResult>();
// A terminal episode is one reading unit. Never let pagination, compact
// summaries or independent item limits drop a condition or a counterexample.
export const units=new WeakMap<SearchResult,SearchResult[]>();
export function episodePage(hits:SearchResult[],limit:number){
  const selected:SearchResult[]=[];
  for(const hit of hits){
    const group=units.get(hit);
    if(group&&hit!==group[0])continue;
    const batch=group??[hit];
    if(selected.length+batch.length<=limit)selected.push(...batch);
    if(selected.length===limit)break;
  }
  return selected;
}
export const allowed=(q:Request)=>q.episodes!==false&&!q.nodeId&&!q.eventOnly&&!q.includeSuperseded;
export function scenario(q:Request){
  const domains=resolveReadDomains(q).map(d=>[d.kind,d.id]).sort();
  const scope=digest([recallSubject(),q.operatorAll?'manager':domains,q.sourceContext??null]);
  // Without a named purpose, do not assume different tasks are equivalent.
  // A consistent situation can intentionally group differently worded tasks.
  const contexts=[q.query??'',...q.queries??[]].map(text=>[...tokens(text)].sort());
  const key=q.situation?.some(t=>t.key==='purpose')?scope:digest([scope,contexts]);
  return taskContext(q.hostId??'',q.situation??[],key);
}
// Eligibility must precede LIMIT. An unrelated deployment with the same cue
// must not exhaust the local shortlist. Both sides are canonical JSON pairs
// from conditions(). Check the actual records again on load and delivery.
const seedLimit=96;
const sharedScore=.5;
const fits=(alias:'n'|'e'|'d')=>`(${alias}.conditions='[]' OR NOT EXISTS (
  SELECT 1 FROM json_each(${alias}.conditions) rule
  WHERE rule.value NOT IN (SELECT value FROM json_each(?))))`;
type Visit={p:EpisodePoint;members:Binding[];terms:Set<string>;keys:Set<string>};
type Seed={event:Visit;semantic?:boolean;score:number;points:string[];links:string[];revisions:number[];warning?:string;
  matched:Set<string>};
const priority=(seed:Seed)=>contextRank(seed.score,seed.matched.size);
export const episodeRank=(hit:SearchResult)=>contextRank(hit.score,routes.get(hit)?.matchedConditions);
export const warning=(role:string)=>role==='exception'||role==='counterexample'?'check_exception':
  role==='rule'||role==='skill'||role==='condition'?'check_conditions':'reference';
function use(p:EpisodePoint,m:Binding,via?:string){
  if(via==='exception'||via==='counterexample')return via;
  if(m.role==='counterexample'||m.role==='exception')return m.role;
  if(p.kind==='exception'||p.kind==='skill'||p.kind==='rule')return p.kind;
  if(via||[m.placement.memoryType,m.node.dimension,...m.node.dimensions??[]].some(t=>['skill','rule'].includes(t.toLowerCase())))return 'condition';
  return m.role;
}
// A later hop must carry the strongest caution on the entire path, even
// when a rule precedes an exception in the same group of originals.
function pathCaution({event:{p,members},warning:via}:Seed){
  const roles=members.map(m=>use(p,m,via));
  return roles.find(x=>warning(x)==='check_exception')??roles.find(x=>warning(x)==='check_conditions');
}

// Preserve any stronger caution that raw ordering would deliver, giving
// cautions precedence in raw ties. Carry the actual path, never a warning
// copied from a different occurrence. Only delivery deduplicates originals.
function selectPaths(paths:Seed[],read?:Set<string>){
  const rows=paths.map(path=>{
    const keys=read?path.event.members.map(m=>m.node.id).filter(id=>!read.has(id)):[path.event.p.id];
    const use=warning(pathCaution(path)??'');
    return {path,keys,level:use==='check_exception'?2:use==='check_conditions'?1:0,rank:priority(path)};
  }).filter(row=>row.keys.length);
  type Row=typeof rows[number];
  const tie=(a:Row,b:Row)=>read?a.keys[0].localeCompare(b.keys[0]):0;
  const baseline=new Map<string,Row>();
  if(rows.some(r=>r.path.matched.size)){
    for(const row of [...rows].sort((a,b)=>b.path.score-a.path.score||b.level-a.level||tie(a,b))){
      if(!row.keys.some(id=>baseline.has(id)))for(const id of row.keys)baseline.set(id,row);
    }
  }
  const picked:Seed[]=[],seen=new Set<string>();
  for(const row of rows.sort((a,b)=>b.rank-a.rank||tie(a,b))){
    if(row.keys.some(id=>seen.has(id)||(baseline.get(id)?.level??0)>row.level))continue;
    for(const id of row.keys)seen.add(id);
    picked.push(row.path);
    // A preferred incoming path can have a lower raw score. The strongest
    // path may be the only one that will clear minScore on the next hop.
    // Follow at most these two alternatives, never emit the original twice.
    if(!read){
      const raw=baseline.get(row.keys[0])?.path;
      if(raw&&raw!==row.path)picked.push(raw);
    }
  }
  return picked;
}

export class EpisodeRetrieval {
  readonly cues:CueIndex;
  constructor(private s:EpisodeStore){this.cues=new CueIndex(s);}
  // Check the receipt as before. Only pay to validate an occurrence when
  // an ordinary full page has at least one indexed membership. Never
  // expose an unchecked edge, even through the presence of a hint.
  async hint(id:string,check?:{query:Request;selected:SearchResult[]}):Promise<{supplementAvailable?:boolean;companion?:boolean}>{
    const probe=check&&(check.query.minScore??0)<=sharedScore&&!check.selected.some(hit=>hit.episodeUse);
    const receipt=await this.s.db.get<{pins:string|null}>(probe?`
      SELECT (SELECT e.pins FROM json_each(e.pins) pin
        CROSS JOIN episode_members m ON m.node=json_extract(pin.value,'$.id') LIMIT 1) pins
      FROM episode_reads e WHERE e.id=?`:'SELECT NULL AS pins FROM episode_reads WHERE id=?',[id]);
    if(!receipt)return {};
    const pins=receipt.pins;
    const companion=check&&pins&&await this.s.u.read(()=>this.companion(check.query,pins,check.selected));
    return {supplementAvailable:true,...(companion?{companion:true}:{})};
  }

  // One optional cue about a shared occurrence, never an expansion or a
  // claim about the next ranked result. Do not walk the graph or run the
  // encoder during ordinary recall. The absence of this cue is inconclusive.
  private async companion(q:Request,pins:string,shown:SearchResult[]){
    const now=this.s.u.now();
    const point=await this.s.db.get<EpisodePoint>(`
      -- Bound the optional probe before checking visibility/conditions.
      -- Explicit retrieval below always filters before its ranking limit.
      WITH local AS MATERIALIZED (
        SELECT m.episode,m.body_version,m.placement,m.version,pin.value AS stamp
        FROM json_each(?) pin CROSS JOIN episode_members m ON m.node=json_extract(pin.value,'$.id')
        LIMIT ${seedLimit}
      )
      SELECT n.* FROM local m CROSS JOIN ${visibleEpisodes} n ON n.id=m.episode
      WHERE m.body_version=json_extract(m.stamp,'$.version') AND m.placement=json_extract(m.stamp,'$.placement')
        AND m.version=json_extract(m.stamp,'$.revision')
        AND n.state='active' AND (n.expires_at IS NULL OR n.expires_at>?) AND ${fits('n')}
        AND EXISTS (SELECT 1 FROM episode_members other WHERE other.episode=n.id
          AND other.node NOT IN (SELECT value FROM json_each(?)))
      LIMIT 1`,[pins,now,conditions(q.situation),JSON.stringify(shown.map(h=>h.node.id))]);
    if(!point||!matchedKeys(point.conditions,q.situation??[]))return false;
    // A raw edge or matching cue is insufficient. Validate every original
    // in this occurrence, including grants, filters, versions and freshness.
    const members=await this.s.resolve(point,q);
    if(!members)return false;
    const texts=new Set(shown.map(h=>h.node.content.normalize('NFKC').trim()));
    return members.some(m=>!texts.has(m.node.content.normalize('NFKC').trim()));
  }

  async weights(edges:DirectedLink[],bucket:string,config:EpisodeSettings){
    // Two virtual observations at the reviewed prior. Only live, independent
    // decisions from this task context can alter a directed link.
    const now=this.s.u.now();
    const rows=await this.s.db.all<Array<{link:string;vote:number;created_at:number}>>(
      `SELECT link,vote,created_at FROM ${visibleVotes} WHERE link IN (SELECT value FROM json_each(?))
       AND scenario=? AND withdrawn_at IS NULL AND (valid_until IS NULL OR valid_until>?)`,[JSON.stringify(edges.map(e=>e.id)),bucket,now]);
    const counts=new Map<string,typeof rows>();
    for(const r of rows){
      if(!counts.has(r.link))counts.set(r.link,[]);
      counts.get(r.link)!.push(r);
    }
    return new Map(edges.map(e=>[e.id,adjusted(e.prior,counts.get(e.id)??[],config.halfLifeDays,now)]));
  }
  async search(q:Request,config:EpisodeSettings,read?:string[],prepared?:CueQuery,allowAssumptions=true){
    // Give the full budget to explicitly supported paths first. An extra
    // entrance cannot evict an ordinary result, group, or stronger warning.
    const state=q[searchState];
    const reading=state?.book.size?interpret(state.book,q.situation):undefined;
    // A contradiction cannot be resolved by the order of the supplied keys.
    const direct=reading?.conflict?{...q,situation:q.situation?.filter(c=>!state!.book.has(c.key))}:q;
    const found=await this.find(direct,config,read,prepared);
    if(found.length||!state||reading?.conflict)return found;
    let request=q;
    if(reading?.owner){
      request={...q,domains:[reading.owner],situation:reading.facts};
      const named=await this.find(request,config,read,prepared,undefined,reading.aliases);
      if(named.length)return named;
    }
    const hints=state?.borrow??state?.probe;
    const miss=async()=>{
      if(!read&&!q.cursor&&!state.asked&&!state.probe&&config.enabled&&allowed(q))
        state.question=await distinguishingField(this.s,q,state.book,state.checkNames);
      return found;
    };
    if(!allowAssumptions)return found;
    if(!hints?.length)return miss();
    // A reviewed name cannot supply a fact to a different office.
    let owner=reading?.owner;
    for(const hint of hints){
      const d=state.book.get(hint.key)?.domain;
      if(d&&owner&&!sameDomain(d,owner))return found;
      owner??=d;
    }
    const extra=await this.find({...request,...(owner?{domains:[owner]}:{}),
      situation:[...request.situation??[],...hints]},config,read,prepared,hints,reading?.aliases);
    if(!state.probe)return extra.length?extra:miss();
    // Keep each candidate's requirements intact. Ask for the smallest
    // sufficient set of keys, never their provisional values or materials.
    const keys=extra.map(hit=>Object.keys(hit.assumed??{})).filter(group=>group.length);
    if(keys.length)state.verifyEnvironment=keys.reduce((a,b)=>a.length<=b.length?a:b);
    return [];
  }
  private async find(q:Request,config:EpisodeSettings,read?:string[],prepared?:CueQuery,hints?:Situation,aliases?:Map<string,string>){
    const situation=conditions(q.situation);
    const facts:Situation=JSON.parse(situation);
    // Only the search cue can seed a lexical entrance. Purpose may direct
    // a link. Incidental environment/constraint text never seeds a search.
    const vectors=entrances([q.query??'',...q.queries??[]]);
    const goal=[...vectors,...entrances(facts.filter(x=>x.key==='purpose').map(x=>x.value))];
    const words=[...new Set(vectors.flatMap(v=>[...v]))];
    const base=new Set(read);
    if(!allowed(q)||!config.enabled||(!words.length&&!base.size&&!prepared))return [];
    const now=this.s.u.now(),bucket=scenario(q);
    const scope=q.operatorAll?'1':DOMAIN_GRANT_SQL;
    const entries=await this.s.db.all<Array<EpisodePoint&{shared:number}>>(`
      WITH matches AS (
        SELECT episode,count(*) matches,0 shared FROM episode_terms WHERE term IN (SELECT value FROM json_each(?)) GROUP BY episode
        UNION ALL
        SELECT episode,0,1 FROM episode_members WHERE node IN (SELECT value FROM json_each(?))
      )
      SELECT n.*,max(m.shared) shared FROM matches m JOIN ${visibleEpisodes} n ON n.id=m.episode
      WHERE n.state='active' AND (n.expires_at IS NULL OR n.expires_at>?) AND ${scope} AND ${OPEN_SESSION_SQL}
        AND ${fits('n')}
      GROUP BY n.id ORDER BY sum(m.matches) DESC,max(m.shared) DESC,json_array_length(n.conditions) DESC,n.seq DESC LIMIT ${seedLimit}`,
      [JSON.stringify(words),JSON.stringify(read??[]),now,...(q.operatorAll?[]:[JSON.stringify(resolveReadDomains(q))]),situation]);
    const cache=new Map<string,Visit|null>();
    const load=async(points:EpisodePoint[])=>{
      const eligible=points.flatMap(p=>{
        if(cache.has(p.id))return [];
        cache.set(p.id,null);
        const keys=live(p,now)&&matchedKeys(p.conditions,facts);
        return keys?[{p,keys}]:[];
      });
      const groups=await this.s.resolveMany(eligible.map(e=>e.p),q);
      for(const {p,keys} of eligible){
        const members=groups.get(p.id);
        if(members)cache.set(p.id,{p,members,keys,terms:tokens([...JSON.parse(p.cues),p.reason].join(' '))});
      }
    };
    await load(entries);
    const seeds:Seed[]=[];
    for(const p of entries){
      const event=cache.get(p.id);
      if(!event)continue;
      const cues=entrances(JSON.parse(p.cues));
      const score=Math.max(relevance(vectors,event.terms),...cues.map(c=>relevance(vectors,c)),p.shared ? sharedScore : 0);
      if(score>0&&score>=(q.minScore??.3))seeds.push({event,matched:event.keys,score,points:[p.id],links:[],revisions:[p.revision]});
    }
    // If a single occurrence covers a complete entrance, do not manufacture
    // co-occurrence by unioning every partial keyword match from other events.
    const joint=seeds.filter(x=>vectors.some(v=>v.size>1&&[...v].every(t=>x.event.terms.has(t))));
    // An exact occurrence still wins. A successful ordinary or lexical first
    // read is never displaced. A follow-up may compare both kinds of cue.
    if(!joint.length&&(!seeds.length||read!==undefined)&&config.semantic&&prepared?.version===config.revision){
      const semantic=await this.cues.rank(prepared,q,facts);
      const ids=[...semantic.keys()].filter(id=>!cache.has(id));
      if(ids.length)await load(await this.s.db.all<EpisodePoint[]>(
        `SELECT * FROM ${visibleEpisodes} WHERE id IN (SELECT value FROM json_each(?))`,[JSON.stringify(ids)]));
      for(const [id,score] of semantic){
        const event=cache.get(id);
        if(event)seeds.push({event,matched:event.keys,score,semantic:true,points:[id],links:[],revisions:[event.p.revision]});
      }
    }
    const reached:Seed[]=[];
    const hops=Math.min(config.hops,Math.max(0,Math.floor(q.maxDepth??2)));
    // An already delivered original is not a warrant to splice its other
    // occurrences into an exact match. Only reviewed directed links can
    // continue from that match. With no complete match, use the read set.
    let frontier=joint.length?joint:seeds;
    for(let hop=0;hop<=hops&&frontier.length;hop++){
      const eligible=frontier.filter(p=>p.score>=(q.minScore??0));
      reached.push(...eligible);
      if(hop===hops||!eligible.length)break;
      const keep=new Map<string,Seed[]>();
      for(const path of selectPaths(eligible)){
        const id=path.event.p.id;
        if(!keep.has(id))keep.set(id,[]);
        keep.get(id)!.push(path);
      }
      const edges=await this.s.db.all<DirectedLink[]>(`SELECT e.* FROM episode_links e
        JOIN ${visibleEpisodes} d ON d.id=e.dst
        WHERE e.src IN (SELECT value FROM json_each(?)) AND e.state='active' AND d.state='active'
          AND (d.expires_at IS NULL OR d.expires_at>?) AND ${fits('e')} AND ${fits('d')}
        ORDER BY e.prior DESC,max(json_array_length(e.conditions),json_array_length(d.conditions)) DESC,e.id LIMIT 512`,
        [JSON.stringify([...keep.keys()]),now,situation,situation]);
      if(!edges.length)break;
      const relevant=edges.flatMap(e=>{
        const parents=keep.get(e.src)!.filter(p=>!p.points.includes(e.dst));
        const keys=parents.length&&matchedKeys(e.conditions,facts);
        return keys?[{...e,keys,parents}]:[];
      });
      const targets=[...new Set(relevant.map(e=>e.dst).filter(id=>!cache.has(id)))];
      if(targets.length)await load(await this.s.db.all<EpisodePoint[]>(
        `SELECT * FROM ${visibleEpisodes} WHERE id IN (SELECT value FROM json_each(?))`,[JSON.stringify(targets)]));
      const weights=await this.weights(relevant,bucket,config);
      frontier=[];
      for(const edge of relevant){
        const source=edge.parents[0].event.p,dest=cache.get(edge.dst);
        if(!dest||dest.p.domain_id!==source.domain_id||dest.p.domain_kind!==source.domain_kind)continue;
        // A deliberately specified purpose can activate a non-semantic
        // link without guessing a permission from a word in the query.
        const direct=edge.keys.has('purpose');
        const attention=direct?1:Math.max(relevance(goal,tokens(edge.reason)),relevance(goal,dest.terms));
        if(!attention)continue;
        for(const parent of edge.parents){
          const score=parent.score*.5*weights.get(edge.id)!*attention;
          if(!(score>0))continue;
          const warning=['exception','counterexample'].includes(edge.relation)?edge.relation:pathCaution(parent);
          const matched=new Set([...parent.matched,...edge.keys,...dest.keys]);
          frontier.push({event:dest,score,matched,semantic:parent.semantic,points:[...parent.points,edge.dst],links:[...parent.links,edge.id],
            revisions:[...parent.revisions,edge.revision,dest.p.revision],warning});
        }
      }
    }
    const hits:SearchResult[]=[];
    for(const path of selectPaths(reached,base)){
      const {event:{members},score,points,links,revisions}=path;
      const role=pathCaution(path);
      // An explicit condition was met, or the cue independently activated
      // a multi-original occurrence. Do not inherit the latter across hops.
      const directGroup=!links.length&&members.length>1&&(path.semantic||
        vectors.some(v=>[...v].every(t=>path.event.terms.has(t))));
      const batch:SearchResult[]=[];
      const borrowed=hints?.filter(p=>path.matched.has(p.key));
      const interpreted=aliases&&[...aliases].filter(([key])=>path.matched.has(key)).map(([key,alias])=>[alias,key]);
      const assumed=borrowed?.length?Object.fromEntries(borrowed.map(p=>[p.key,p.value])):undefined;
      const positions=q[searchState]?.positions;
      for(const {node,placement,role:originalRole} of members){
        if(base.has(node.id))continue;
        const useAs=role??originalRole;
        const hit:SearchResult={node,score,depth:links.length,path:[node.id],routes:['episode'],
          membershipPath:[placement.id],memoryType:placement.memoryType,spaceId:placement.spaceId,
          ...(assumed?{assumed}:{}),episodeUse:assumed&&warning(useAs)==='reference'?'check_conditions':warning(useAs),
          ...(q.asOf?{sourceWindows:sourceWindows(node.sourceRefs,q.asOf)}:{})};
        routes.set(hit,{points,links,revisions,strength:score,role:useAs,...(path.semantic?{semantic:true}:{}),
          ...(interpreted?.length?{interpreted:Object.fromEntries(interpreted)}:{}),
          ...(assumed&&positions?{assumed:Object.keys(assumed).map(key=>positions.get(key)!)}:{}),
          ...(path.matched.size?{matchedConditions:path.matched.size}:{})});
        batch.push(hit);
      }
      const shared=!links.length&&members.some(m=>base.has(m.node.id));
      for(const hit of batch){
        if(shared)sharedOccurrence.add(hit);
        if(path.matched.size||directGroup)supported.add(hit);
        if(batch.length>1||hit.episodeUse!=='reference')units.set(hit,batch);
        hits.push(hit);
      }
    }
    return hits;
  }

  async valid(route:Route,nodeId:string,q:Request,settings:EpisodeSettings){
    if(!settings.enabled||route.semantic&&!settings.semantic||route.links.length>settings.hops||route.points.length!==route.links.length+1)return false;
    const state=q[searchState];
    const extra=route.assumed?state?.borrow?.filter(p=>route.assumed!.includes(state.positions?.get(p.key)??-1)):undefined;
    if(route.assumed&&extra?.length!==route.assumed.length)return false;
    const named=route.interpreted&&state?interpret(state.book,q.situation):undefined;
    if(route.interpreted&&(!named||named.conflict||!named.owner||
      Object.entries(route.interpreted).some(([alias,key])=>named.aliases.get(key)!==alias)))return false;
    const explicit=named&&!named.conflict?named.facts:q.situation??[];
    const facts:Situation=JSON.parse(conditions([...explicit,...extra??[]]));
    for(const [k,id] of route.points.entries()){
      const p=await this.s.db.get<EpisodePoint>(`SELECT * FROM ${visibleEpisodes} WHERE id=?`,[id]);
      if(!p||!live(p,this.s.u.now())||p.revision!==route.revisions[2*k]||!matchedKeys(p.conditions,facts))return false;
      if(named&&!named.conflict&&named.owner&&!sameDomain(named.owner,{kind:p.domain_kind,id:p.domain_id}))return false;
      const members=await this.s.resolve(p,q);
      if(!members||k===route.points.length-1&&!members.some(m=>m.node.id===nodeId))return false;
      if(k){
        const e=await this.s.db.get<DirectedLink>('SELECT * FROM episode_links WHERE id=?',[route.links[k-1]]);
        if(!e||e.state!=='active'||e.src!==route.points[k-1]||e.dst!==p.id||
          e.revision!==route.revisions[2*k-1]||!matchedKeys(e.conditions,facts))return false;
      }
    }
    return true;
  }
}
