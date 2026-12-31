import {visibleEpisodes} from './schema.js';
import {randomUUID} from 'node:crypto';
import type {OrganizationJob,OrganizationPlan} from '../graph-types.js';
import {digest} from '../growth.js';
import {MindPondError} from '../errors.js';
import {episodeSuggestion,invalid,type EpisodeSuggestion,type DirectedLink,type EpisodePoint,type Member} from './model.js';
import {EpisodeStore,type Pin} from './store.js';
import {fieldReviews} from './fields.js';

export type EpisodeHint={members:string[];kind:string;cues:string[];conditions:{key:string;value:string}[];reason:string;
  fields?:{key:string;subject:string;label:string;aliases:string[]}[]};
type Snapshot={points:{p:EpisodePoint;refs:Member[];witnesses:string[]}[];links:DirectedLink[]};
// A merged original can serve multiple roles. Preserve explicit cautions
// in the pending successor until a human has checked the new source.
function mergedRole(first:string|undefined,second:string):Pin['role']{
  if(!first||first===second)return second as Pin['role'];
  if(first==='counterexample'||second==='counterexample')return 'counterexample';
  if(first==='exception'||second==='exception')return 'exception';
  return 'condition';
}
type PlacementChange={kind:string;membershipId:string;mergeInto?:string};

/** Expose only approved, in-scope context with all its original operands.
 * Never send a user's session, feedback log or unreviewed suggestion. */
export async function episodeHints(s:EpisodeStore,job:OrganizationJob){
  if(!(await s.settings()).enabled)return [];
  const keys=JSON.stringify(job.members.map(m=>m.membership.id));
  const points=await s.db.all<EpisodePoint[]>(`SELECT e.* FROM ${visibleEpisodes} e
    WHERE e.state='active' AND e.domain_kind=? AND e.domain_id=?
      AND (e.expires_at IS NULL OR e.expires_at>?) AND e.kind<>'association'
      AND e.id IN (SELECT episode FROM episode_members WHERE placement IN (SELECT value FROM json_each(?)))
      AND NOT EXISTS(SELECT 1 FROM episode_members m WHERE m.episode=e.id AND m.placement NOT IN (SELECT value FROM json_each(?)))
    ORDER BY e.seq DESC LIMIT 12`,[job.domain.kind,job.domain.id,s.u.now(),keys,keys]);
  const result:EpisodeHint[]=[];
  for(const p of points){
    const refs=await s.resolve(p);
    if(!refs)continue;
    const fields=(await fieldReviews(s,p,true)).flatMap(row=>{
      if(!row.current||!row.definition||row.definition.sourceContext)return [];
      const {key,subject,label,aliases}=row.definition;
      return [{key,subject,label,aliases}];
    });
    result.push({members:refs.map(r=>r.placement.id),kind:p.kind,cues:JSON.parse(p.cues),
      conditions:JSON.parse(p.conditions),reason:p.reason,...(fields.length?{fields}:{})});
  }
  return result;
}

/** Snapshot before a merge can remove the association rows. The trigger
 * index and the learned votes are not authority to reinterpret a new body. */
export async function beforeOrganization(s:EpisodeStore,job:OrganizationJob,plan:OrganizationPlan):Promise<Snapshot|undefined>{
  if(!(await s.settings()).enabled)return;
  const affected=plan.operations.flatMap(o=>{
    if(o.kind==='consolidate'||o.kind==='reclassify'||o.kind==='reanchor'||o.kind==='add_dimensions')return [...o.membershipIds];
    return o.kind==='synthesize'&&o.targetMembershipId?[o.targetMembershipId]:[];
  });
  if(!affected.length)return;
  await s.drain();
  const rows=await s.db.all<EpisodePoint[]>(`SELECT * FROM memory_episodes WHERE state IN ('active','pending')
    AND domain_kind=? AND domain_id=? AND (expires_at IS NULL OR expires_at>?)
    AND id IN (SELECT episode FROM episode_members WHERE node IN (
      SELECT memory_id FROM memory_memberships WHERE id IN (SELECT value FROM json_each(?))))`,
    [job.domain.kind,job.domain.id,s.u.now(),JSON.stringify(affected)]);
  const points=[];
  for(const p of rows)points.push({p,refs:await s.members(p.id),witnesses:await s.witnesses(p.id)});
  const ids=JSON.stringify(rows.map(p=>p.id));
  const links=await s.db.all<DirectedLink[]>(`SELECT * FROM episode_links WHERE state IN ('pending','active')
    AND (src IN (SELECT value FROM json_each(?)) OR dst IN (SELECT value FROM json_each(?)))`,[ids,ids]);
  return {points,links};
}

export async function afterOrganization(s:EpisodeStore,job:OrganizationJob,before:Snapshot|undefined,
  replacements:Map<string,string>,changes:PlacementChange[]){
  if(!before)return;
  const moved=new Map(replacements);
  for(const c of changes)if(c.kind==='reclassify')moved.set(c.membershipId,c.mergeInto??c.membershipId);
  const migrated=new Map<string,string>();
  for(const {p,refs,witnesses} of before.points){
    if(await s.db.get("SELECT 1 FROM memory_episodes WHERE id=? AND state IN ('active','pending')",[p.id]))continue;
    const pins=new Map<string,Pin>();
    let skip=false;
    for(const ref of refs){
      const placement=moved.get(ref.placement)??ref.placement;
      const row=await s.db.get(`SELECT n.id,n.updated_at FROM nodes n JOIN memory_memberships m ON m.memory_id=n.id
        WHERE m.id=? AND m.active=1 AND n.superseded_by IS NULL AND n.domain_kind=? AND n.domain_id=?`,
        [placement,job.domain.kind,job.domain.id]);
      if(!row){skip=true;break;} // Explicit discard must never be undone.
      const existing=pins.get(row.id);
      pins.set(row.id,{nodeId:row.id,updatedAt:row.updated_at,membershipId:placement,
        role:mergedRole(existing?.role,ref.role)});
    }
    if(skip||!pins.size)continue;
    const dst=await s.insert({origin:'migration/'+digest([job.id,p.id]),kind:p.kind==='association'?'experience':p.kind,
      cues:JSON.parse(p.cues),conditions:JSON.parse(p.conditions),reason:p.reason,active:false,
      expiresAt:p.expires_at??undefined,receipt:p.receipt??undefined,witnesses,members:await s.pin([...pins.values()],false)});
    migrated.set(p.id,dst.id);
    await s.db.run("INSERT INTO episode_changes(subject,action,at) VALUES(?,'migration',?)",[dst.id,s.u.now()]);
  }
  for(const link of before.links){
    const src=migrated.get(link.src)??link.src,dst=migrated.get(link.dst)??link.dst;
    if(src===dst||src===link.src&&dst===link.dst)continue;
    const n=await s.db.get(`SELECT COUNT(*) n FROM memory_episodes WHERE id IN (?,?) AND state IN ('active','pending')
      AND domain_kind=? AND domain_id=?`,[src,dst,job.domain.kind,job.domain.id]);
    if(n.n!==2)continue;
    const now=s.u.now();
    await s.db.run(`INSERT INTO episode_links(id,src,dst,relation,reason,conditions,prior,state,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,'pending',?,?)`,[randomUUID(),src,dst,link.relation,link.reason,link.conditions,link.prior,now,now]);
  }
}

export async function checkHints(s:EpisodeStore,job:OrganizationJob){
  if(job.episodeHints&&digest(job.episodeHints)!==digest(await episodeHints(s,job)))
    throw new MindPondError('stale_version','A reviewed episode changed. Claim current evidence before organizing.');
}

/** A curator can suggest one occurrence with multiple exact passages. A
 * proposal cannot authorize its own activation, clear prior facts or override
 * a decision. Quote positions bind the proposal to the reviewed revision. */
export async function checkSuggestion(s:EpisodeStore,job:OrganizationJob,op:EpisodeSuggestion,commit=false){
  const parsed=episodeSuggestion.safeParse(op);
  if(!job.allowEpisodeSuggestions||!(await s.settings()).enabled)
    invalid('Episode suggestions were not enabled for this batch.');
  if(!parsed.success)invalid('An episode needs short cues, a reason and exact evidence for each issued member.');
  const a=parsed.data;
  if(a.fields&&(new Set(a.fields.map(f=>f.key)).size!==a.fields.length||
    a.fields.some(f=>!a.conditions?.some(c=>c.key===f.key))))
    invalid('Propose only distinct environment fields used by this occurrence.');
  if(a.membershipIds.length!==a.evidence.length)invalid('Provide one exact quote per issued member, in order.');
  if((a.use==='rule'||a.use==='skill')&&!a.conditions?.length)invalid('Guidance requires explicit conditions.');
  const marked=a.membershipIds.map((membershipId,i)=>{
    const src=job.members.find(x=>x.membership.id===membershipId);
    if(!src)invalid('The quoted membership was not issued in this job.');
    const {quote,role,offset}=a.evidence[i],body=src.memory.content;
    const start=offset??body.indexOf(quote);
    if(start<0||!body.startsWith(quote,start)||offset===undefined&&body.indexOf(quote,start+1)>=0)
      invalid('Use a unique, verbatim supporting passage, or disambiguate it with its exact UTF-16 offset.');
    return {pin:{membershipId,nodeId:src.memory.id,updatedAt:src.memory.updatedAt,role},start,size:quote.length};
  });
  const members=await s.pin(marked.map(row=>row.pin));
  if(!commit)return;
  // Retrying the same proposal on the same evidence in another batch must
  // not create more queue items or resurrect a retired proposal.
  const origin='curation/'+digest([marked,a.use,a.cues,a.reason,a.conditions]);
  const p=await s.insert({origin,kind:a.use,cues:a.cues,reason:a.reason,conditions:a.conditions,members,active:false});
  // Never overwrite a human decision or let a retry revive a rejected field.
  if(p.state==='pending')for(const field of a.fields??[])await s.db.run(
    'INSERT OR IGNORE INTO episode_fields(episode,name,proposal) VALUES(?,?,?)',[p.id,field.key,JSON.stringify(field)]);
  for(const {pin,start,size} of marked)await s.db.run(
    'INSERT OR IGNORE INTO episode_quotes(episode,node,start,size) VALUES(?,?,?,?)',[p.id,pin.nodeId,start,size]);
  return p.id;
}
