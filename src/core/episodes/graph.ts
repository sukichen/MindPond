import type {EpisodeLedger,RouteLog} from './ledger.js';
import type {Command,Delivery,DirectedLink,EpisodePoint,EpisodeSettings,ReadMethod,Situation} from './model.js';
import {visibleEpisodes} from './schema.js';

type GraphRequest=Extract<Command,{action:'graph'}>;
type Point=Pick<EpisodePoint,'id'|'kind'|'reason'> & {
  cues:string[];conditions:Situation;expiresAt:number|null;
  members:{nodeId:string;role:string;memoryType:string;spaceId:string}[];
};
type Link=Pick<DirectedLink,'id'|'src'|'dst'|'relation'|'reason'|'prior'> & {
  conditions:Situation;currentWeight?:number;
};
export type EpisodeGraph={
  enabled:boolean;hops:number;roots:string[];points:Point[];links:Link[];
  before:number|null;limited:boolean;
  afterLink?:{at:number;seq:number};
  located?:{id:string;updatedAt:number;dimension:string;title:string}[];
  trace?:{at:number;method:ReadMethod;nodeId:string;strength:number;full:boolean;matchedConditions:number};
};

const PAGE=12,LINKS=24;

/** Read-only operator view. Resolve whole points, including witnesses and
 * the exact placement/version of every member. Do not infer a relationship
 * from proximity, expose other members through a partial match, or include
 * a second copy of the text, search input or session identifiers. */
export async function episodeGraph(ledger:EpisodeLedger,cfg:EpisodeSettings,a:GraphRequest):Promise<EpisodeGraph>{
  const {s}=ledger,{db}=s,now=s.u.now(),{view}=a;
  const empty=():EpisodeGraph=>({enabled:cfg.enabled,hops:cfg.hops,roots:[],points:[],links:[],before:null,limited:false});
  const locate=view.kind!=='browse'&&!a.spaceId&&!a.memoryType&&view.locate;
  if(!cfg.enabled||(!a.window.length&&!locate))return empty();
  const versions=new Map(a.window.map(n=>[n.id,n.updatedAt]));
  const located=new Map<string,NonNullable<EpisodeGraph['located']>[number]>();
  const extra=()=>located.size?{located:[...located.values()]}:{};
  const scope={operatorAll:true,spaceId:a.spaceId,memoryType:a.memoryType};
  async function resolve(rows:EpisodePoint[],direct=false){
    const found=await s.resolveMany(rows,scope);
    const points=new Map<string,Point>();
    for(const p of rows){
      const members=found.get(p.id);
      if(!members?.every(({node:n})=>versions.has(n.id)?versions.get(n.id)===n.updatedAt:
        direct&&locate&&(locate==='withEvents'||n.dimension!=='event'&&n.layer!=='L0')))continue;
      // At most 12 originals per verified point, and at most 3 points in
      // one delivery. Never extend a neighbor or send the whole body.
      for(const {node:n} of members)if(!versions.has(n.id)){
        located.set(n.id,{id:n.id,updatedAt:n.updatedAt,dimension:n.dimension,
          title:n.content.trim().split('\n',1)[0].replace(/^#{1,6}\s+/,'').slice(0,52)});
        versions.set(n.id,n.updatedAt);
      }
      points.set(p.id,{id:p.id,kind:p.kind,cues:JSON.parse(p.cues),reason:p.reason,
        conditions:JSON.parse(p.conditions),expiresAt:p.expires_at,
        members:members.map(({node,placement,role})=>({nodeId:node.id,role,
          memoryType:placement.memoryType,spaceId:placement.spaceId}))});
    }
    return points;
  }
  const load=(ids:string[])=>db.all<EpisodePoint[]>(`SELECT * FROM ${visibleEpisodes}
    WHERE id IN (SELECT value FROM json_each(?)) AND state='active' AND (expires_at IS NULL OR expires_at>?)`,
    [JSON.stringify(ids),now]);
  const link=(l:DirectedLink):Link=>({id:l.id,src:l.src,dst:l.dst,relation:l.relation,
    prior:l.prior,conditions:JSON.parse(l.conditions),reason:l.reason});

  if(view.kind==='trace'){
    // The task and the ordered route must come from one actual delivery.
    // Do not accept a client-selected scenario or stitch paths together.
    if(process.env.MINDPOND_USAGE_CONTEXT==='off'||!locate&&!versions.has(view.nodeId))return empty();
    const r=await ledger.findReceipt(view.recallId);
    if(!r)return empty();
    const routes=JSON.parse(r.routes) as RouteLog;
    const delivery=(JSON.parse(r.result_ids) as Delivery[]).find(d=>d.id===view.nodeId);
    if(!delivery||!Object.hasOwn(routes,view.nodeId))return empty();
    const route=routes[view.nodeId];
    if(!await ledger.ranking.valid(route,view.nodeId,ledger.query(r),cfg))return empty();
    const points=await resolve(await load(route.points),true);
    if(points.size!==route.points.length)return empty();
    const edges=await db.all<DirectedLink[]>(`SELECT l.* FROM json_each(?) k
      JOIN episode_links l ON l.id=k.value AND l.state='active' ORDER BY k.key`,[JSON.stringify(route.links)]);
    if(edges.length!==route.links.length)return empty();
    const weights=edges.length?await ledger.ranking.weights(edges,r.scenario,cfg):new Map<string,number>();
    return {...empty(),...extra(),roots:route.points,points:route.points.map(id=>points.get(id)!),
      links:edges.map(e=>({...link(e),currentWeight:weights.get(e.id)})),
      trace:{at:r.created_at,method:r.method,nodeId:view.nodeId,strength:route.strength,
        full:delivery.representation==='full',matchedConditions:route.matchedConditions??0}};
  }

  // Start at the graph window, even for a text search, so unrelated
  // owners cannot crowd out the page or cause gaps in its cursor.
  const result=empty();
  const args=[JSON.stringify(a.window),a.spaceId??null,a.memoryType??null];
  const eligible=`WITH shown(id,stamp) AS (
      SELECT value->>'id',value->>'updatedAt' FROM json_each(?1)
    ), candidates AS (
      SELECT m.episode FROM shown w JOIN episode_members m ON m.node=w.id AND m.body_version=w.stamp
      JOIN memory_memberships p ON p.id=m.placement AND p.active=1 AND p.version=m.version
      WHERE (?2 IS NULL OR p.space_id=?2) AND (?3 IS NULL OR p.memory_type=?3)
      GROUP BY m.episode HAVING count(*)=(SELECT count(*) FROM episode_members allm WHERE allm.episode=m.episode)
    )`;
  let rows:EpisodePoint[];
  if(view.kind==='point')rows=await load([view.id]);
  else{
    if(view.nodeId&&!versions.has(view.nodeId))return result;
    rows=await db.all<EpisodePoint[]>(`${eligible}
      SELECT e.* FROM candidates c JOIN ${visibleEpisodes} e ON e.id=c.episode
      WHERE (?4 IS NULL OR EXISTS(SELECT 1 FROM episode_members m WHERE m.episode=e.id AND m.node=?4))
        AND e.state='active' AND (e.expires_at IS NULL OR e.expires_at>?5) AND e.seq<?6
        AND (?7 IS NULL OR instr(lower(e.cues||' '||e.reason),lower(?7))>0)
      ORDER BY e.seq DESC LIMIT ?8`,[...args,
        view.nodeId??null,now,view.before??Number.MAX_SAFE_INTEGER,view.query??null,PAGE+1]);
    if(rows.length>PAGE){result.before=rows[PAGE-1].seq;rows.length=PAGE;}
  }
  const roots=await resolve(rows,view.kind==='point');
  if(!roots.size)return result;
  if(located.size)args[0]=JSON.stringify([...versions].map(([id,updatedAt])=>({id,updatedAt})));
  result.roots=[...roots.keys()];
  result.points=[...roots.values()];
  // Only explicit, directed edges. Window and lifecycle checks also apply
  // to neighbors outside this page. Expand one point to inspect dense areas.
  // A single point can have more than a page of links. Seek by update
  // time and a unique tie-breaker, never by a count of previous results.
  const after=view.kind==='point'?view.afterLink:undefined;
  const edges=await db.all<(DirectedLink&{seq:number})[]>(`${eligible}, root(id) AS (SELECT value FROM json_each(?4))
    SELECT l.*,l.rowid seq FROM episode_links l JOIN ${visibleEpisodes} x ON x.id=l.src
    JOIN ${visibleEpisodes} y ON y.id=l.dst AND x.domain_kind=y.domain_kind AND x.domain_id=y.domain_id
    WHERE (l.src IN root OR l.dst IN root) AND l.state='active' AND x.state='active' AND y.state='active'
      AND l.src IN candidates AND l.dst IN candidates
      AND (x.expires_at IS NULL OR x.expires_at>?5) AND (y.expires_at IS NULL OR y.expires_at>?5)
      AND (?6 IS NULL OR (l.updated_at,l.rowid)<(?6,?7))
    ORDER BY l.updated_at DESC,l.rowid DESC LIMIT ?8`,[...args,JSON.stringify(result.roots),now,after?.at??null,after?.seq??null,LINKS+1]);
  if(edges.length>LINKS){
    edges.length=LINKS;result.limited=true;
    const last=edges[LINKS-1];
    if(view.kind==='point')result.afterLink={at:last.updated_at,seq:last.seq};
  }
  const ids=[...new Set(edges.flatMap(e=>[e.src,e.dst]).filter(id=>!roots.has(id)))];
  const other=ids.length?await resolve(await load(ids)):new Map<string,Point>();
  for(const e of edges){
    if((roots.has(e.src)||other.has(e.src))&&(roots.has(e.dst)||other.has(e.dst)))result.links.push(link(e));
  }
  result.points.push(...other.values());
  return {...result,...extra()};
}
