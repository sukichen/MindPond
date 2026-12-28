import {contextJoin} from '../usage-context.js';
import {digest} from '../growth.js';
import type {EpisodeLedger} from './ledger.js';
import type {Delivery,EpisodeSettings,ReceiptRow,Route} from './model.js';
import {visibleEpisodes,visibleVotes} from './schema.js';
import {replayChoices,type Encounter,type Option} from './choice-model.js';

const windowSize=256;
type Read={
  id:string;parent:string|null;scenario:string;scope_hash:string;channel:string;task_key:string;fence:string;
  run_id:string|null;session_id:string|null;session_source:string|null;focus:string|null;
  opened:number;reported:number;directed:number;adopted:number;rating:string|null;
};
type Arm={receipt:ReceiptRow;original:Delivery;route:Route};
type Evidence={at:number;selected:'used'|'rejected'};
type Endpoint={origin:string;label:string;relation:string;prior:number;decided:number};
type Recent=ReturnType<typeof counters>;
function counters(){
  const check={adopted:0,helpful:0,neutral:0,problem:0,usedHelped:0,usedHarmed:0,rejectedHelped:0,rejectedHarmed:0,
    examples:[] as {receipt:string;kind:'problem'|'usedHarmed'|'rejectedHelped'}[]};
  return {limit:windowSize,reads:0,searches:0,reported:0,directed:0,paired:0,unidentified:0,protected:0,manual:0,check};
}
export type ChoiceReplay=Recent&ReturnType<typeof replayChoices>&{available:boolean;halfLifeDays:number};

// Only local, authorized management can request this snapshot. Reuse the
// existing visibility, expiry and withdrawal checks in one read transaction.
// Do not introduce a parallel log of search strings, identities or answers.
export async function choiceReplay(ledger:EpisodeLedger,cfg:EpisodeSettings):Promise<ChoiceReplay>{
  const {db}=ledger.s;
  const counts=counters();
  const encounters:Encounter[]=[];
  const available=cfg.enabled&&cfg.hops>0&&process.env.MINDPOND_USAGE_CONTEXT!=='off';
  const result=()=>({...counts,available,halfLifeDays:cfg.halfLifeDays,...replayChoices(encounters,cfg.halfLifeDays)});
  if(!available)return result();
  const reads=await db.all<Read[]>(`WITH recent AS MATERIALIZED (
    SELECT * FROM memory_usage_items ORDER BY seq DESC LIMIT ?
  ) SELECT e.id,e.parent,e.scenario,c.scope_hash,c.channel,e.task_key,e.fence,r.run_id,
    x.session_source,x.session_id,json_extract(x.focus,'$.uid') focus,r.created_at opened,
    EXISTS(SELECT 1 FROM memory_use_reports u WHERE u.recall_id=e.id) reported,
    EXISTS(SELECT 1 FROM memory_recall_feedback f WHERE f.recall_id=e.id AND f.disposition='used') adopted,
    (SELECT value FROM memory_usage_events v WHERE v.root_id=e.id AND v.action='rate' AND v.previous=0) rating,
    EXISTS(SELECT 1 FROM json_each(e.routes) t WHERE json_array_length(t.value,'$.links')>0) directed
    FROM recent c JOIN episode_reads e ON c.recall_id=e.id JOIN memory_recalls r ON r.id=e.id
    ${contextJoin} WHERE x.seq IS NOT NULL AND c.channel<>'workbench' ORDER BY c.seq`,[windowSize]);

  // A child of a hidden, omitted or workbench root never stands on its own.
  const families=new Map<string,Read[]>();
  for(const r of reads){
    if(!r.parent)families.set(r.id,[]);
    const family=families.get(r.parent??r.id);
    if(!family)continue;
    const root=family[0];
    if(root&&(r.scenario!==root.scenario||r.task_key!==root.task_key||r.fence!==root.fence||
      r.scope_hash!==root.scope_hash))continue;
    family.push(r);
    counts.reads++;
    if(r.reported)counts.reported++;
  }
  counts.searches=families.size;
  await humanChecks(ledger,cfg,[...families.values()].flat(),counts.check);

  const cache=new Map<string,Endpoint|null>();
  async function endpoint(a:Arm){
    const {route,receipt:r,original:d}=a;
    const key=digest([r.scenario,r.scope,route.links,route.points,route.revisions,!!route.semantic,d.id,d.updatedAt,d.contentHash]);
    if(cache.has(key))return cache.get(key);
    cache.set(key,null);
    if(!await ledger.ranking.valid(route,d.id,ledger.query(r),cfg))return;
    const e=await db.get<Endpoint&{content:string;updated_at:number}>(`SELECT l.relation,l.prior,
      json_extract(src.cues,'$[0]') origin,json_extract(dst.cues,'$[0]') label,n.content,n.updated_at,
      EXISTS(SELECT 1 FROM ${visibleVotes} v WHERE v.link=l.id AND v.scenario=?
        AND v.withdrawn_at IS NULL AND (v.valid_until IS NULL OR v.valid_until>?)) decided
      FROM episode_links l JOIN ${visibleEpisodes} src ON l.src=src.id JOIN ${visibleEpisodes} dst ON l.dst=dst.id
      JOIN episode_members m ON m.episode=l.dst JOIN nodes n ON n.id=m.node
      WHERE l.id=? AND l.relation IN ('recall','followup') AND m.role='material' AND m.node=?
        AND NOT EXISTS (SELECT 1 FROM episode_members o WHERE o.episode=l.dst AND o.node<>m.node)
        AND NOT EXISTS (SELECT 1 FROM episode_members o WHERE o.episode=l.src AND o.node=m.node)`,
      [r.scenario,ledger.s.u.now(),route.links[0],d.id]);
    if(!e||e.updated_at!==d.updatedAt||digest(e.content)!==d.contentHash)return;
    const proof:Endpoint={origin:e.origin,label:e.label,relation:e.relation,prior:e.prior,decided:e.decided};
    cache.set(key,proof);
    return proof;
  }

  for(const family of families.values()){
    if(!family.some(r=>r.directed))continue;
    counts.directed++;
    const root=family[0];
    // Prefer verified work IDs. Keep the same native conversation together
    // across reconnects. A report ID or one anonymous SDK call is no task.
    const task=root.focus?digest(['work',root.focus]):root.session_id?digest([root.session_source,root.session_id]):
      root.run_id?.trim()?digest(['run',root.run_id]):null;
    if(!task){counts.unidentified++;continue;}
    const pair=await firstPair(ledger,family);
    if(!pair)continue;
    counts.paired++;
    const [a,b]=pair;
    const left=await endpoint(a),right=await endpoint(b);
    if(!left||!right||left.relation!==right.relation||!await ledger.independent(a.receipt,a.route)||
      !await ledger.independent(b.receipt,b.route)){
      counts.protected++;continue;
    }
    if(left.decided||right.decided){counts.manual++;continue;}
    const option=(arm:Arm,proof:Endpoint):Option=>({link:arm.route.links[0],receipt:arm.receipt.id,
      strength:arm.route.strength,prior:proof.prior,cue:proof.label});
    const first=option(a,left),later=option(b,right);
    const group=digest([root.scenario,root.scope_hash,root.channel,a.receipt.scope,a.route.points[0],
      [first.link,later.link].sort(),!!a.route.semantic]);
    const q=ledger.query(a.receipt);
    const row:Encounter={root:root.id,opened:root.opened,group,task,cue:left.origin,
      first,later,situation:q.situation??[]};
    const one=await choiceFor(ledger,a),two=await choiceFor(ledger,b);
    if(one&&two&&one.selected!==two.selected){
      row.decision={at:Math.max(one.at,two.at),selected:one.selected==='used'?first.link:later.link};
    }
    encounters.push(row);
  }
  return result();
}

// Independent checks are descriptive, never training targets. A receipt
// rating is about the whole result. Only a uniquely attributable, still
// valid link judgement on the EXACT receipt can check one use decision.
async function humanChecks(ledger:EpisodeLedger,cfg:EpisodeSettings,visible:Read[],out:Recent['check']){
  const problems:string[]=[];
  for(const row of visible)if(row.adopted){
    out.adopted++;
    if(!row.rating)continue;
    if(row.rating==='helpful')out.helpful++;
    else if(row.rating==='neutral')out.neutral++;
    else{out.problem++;problems.push(row.id);}
  }
  const ids=visible.filter(r=>r.directed).map(r=>r.id);
  if(ids.length){
    const votes=await ledger.s.db.all<{receipt:string;link:string;vote:number}[]>(`SELECT receipt,link,vote
      FROM ${visibleVotes} WHERE receipt IN (SELECT value FROM json_each(?)) AND withdrawn_at IS NULL
      AND (valid_until IS NULL OR valid_until>?) ORDER BY created_at DESC,id`,[JSON.stringify(ids),ledger.s.u.now()]);
    for(const v of votes){
      const receipt=await ledger.findReceipt(v.receipt);
      if(!receipt)continue;
      const matches=Object.entries(JSON.parse(receipt.routes) as Record<string,Route>).filter(([,p])=>p.links.at(-1)===v.link);
      if(matches.length!==1)continue;
      const [[id,route]]=matches;
      const item=await ledger.s.db.get<{disposition:string}>(`SELECT disposition FROM memory_recall_feedback
        WHERE recall_id=? AND memory_id=? AND disposition IN ('used','rejected')`,[v.receipt,id]);
      if(!item||!await ledger.ranking.valid(route,id,ledger.query(receipt),cfg))continue;
      const kind=item.disposition==='used'?(v.vote===1?'usedHelped':'usedHarmed'):(v.vote===1?'rejectedHelped':'rejectedHarmed');
      out[kind]++;
      if((kind==='usedHarmed'||kind==='rejectedHelped')&&out.examples.length<3)out.examples.push({receipt:v.receipt,kind});
    }
  }
  for(const receipt of problems.reverse().slice(0,2))out.examples.push({receipt,kind:'problem'});
}

// Pick a single comparison in delivery order before looking at outcomes.
// Match siblings, including material opened through independent supplements.
// Never take a preference between fragments, cautions or imputed paths.
async function firstPair(ledger:EpisodeLedger,family:Read[]):Promise<[Arm,Arm]|undefined>{
  const earlier=new Map<string,Arm>();
  for(const r of family){
    if(!r.directed)continue;
    const receipt=await ledger.findReceipt(r.id);
    if(!receipt)continue;
    const routes:Record<string,Route>=JSON.parse(receipt.routes);
    for(const original of JSON.parse(receipt.result_ids) as Delivery[]){
      const route=routes[original.id];
      if(original.representation!=='full'||!route||route.links.length!==1||route.role!=='material'||!(route.strength>0))continue;
      const branch=digest([receipt.scope,route.points[0],route.revisions[0],!!route.semantic,route.matchedConditions??0]);
      const previous=earlier.get(branch);
      const arm={receipt,original,route};
      if(!previous){earlier.set(branch,arm);continue;}
      if(previous.original.id!==original.id&&previous.route.links[0]!==route.links[0]&&previous.route.strength>=route.strength)
        return [previous,arm];
    }
  }
}

// Use the first report per delivery only. A later replay must neither
// refresh the evidence nor erase an earlier prediction. Two items in the
// same receipt must be explicitly contrasted in that one report. Avoid
// projecting free text such as the rejection reason into the experiment.
async function choiceFor(ledger:EpisodeLedger,{receipt,original}:Arm):Promise<Evidence|undefined>{
  const rows=await ledger.s.db.all<Evidence[]>(`SELECT u.created_at at,json_extract(o.value,'$.disposition') selected
    FROM (SELECT * FROM memory_use_reports WHERE recall_id=? ORDER BY rowid LIMIT 1) u
    JOIN memory_recalls r ON r.id=u.recall_id JOIN json_each(u.payload,'$.observations') o
    WHERE u.created_at>=r.created_at AND json_extract(u.payload,'$.outcome')='completed'
      AND json_extract(o.value,'$.memoryId')=? AND json_extract(o.value,'$.issue') IS NULL
      AND json_extract(o.value,'$.disposition') IN ('used','rejected')
    LIMIT 2`,[receipt.id,original.id]);
  if(rows.length===1)return rows[0];
}
