/** On-demand evidence for a human reviewing a name. A successful retry may
 * reflect any number of differences. Never turn these pairs into synonyms,
 * votes or a value assumption. Scope suppression applies to BOTH receipts. */
import {digest,stableJSON} from '../growth.js';
import {fieldName,type EpisodePoint,type Situation} from './model.js';
import type {EpisodeLedger,RouteLog} from './ledger.js';
import type {FieldReview,Repair} from './fields.js';
import {visibleEpisodes} from './schema.js';

type Pair={ask:string;follow:string;uid:string};
type Evidence=Pair&{value:string};
function substitution(left:Situation,right:Situation,key:string){
  const removed=left.filter(a=>!right.some(b=>a.key===b.key&&a.value===b.value));
  const added=right.filter(a=>!left.some(b=>a.key===b.key&&a.value===b.value));
  if(removed.length!==1||added.length!==1||added[0].key!==key||added[0].value!==removed[0].value)return;
  if(!fieldName(removed[0].key)||left.some(a=>a.key===key)||right.some(a=>a.key===removed[0].key))return;
  return removed[0];
}

// Two different values in independent tasks exclude the common single-value
// coincidence. Even these are weak evidence, offered only with both originals.
export async function fieldRepairs(ledger:EpisodeLedger,p:EpisodePoint,field:FieldReview):Promise<Repair[]>{
  if(process.env.MINDPOND_USAGE_CONTEXT==='off'||field.version&&!field.current)return [];
  const key=field.key;
  const rows=await ledger.s.db.all<Pair[]>(`SELECT a.id ask,b.id follow,x.focus->>'uid' uid
    FROM episode_reads a JOIN episode_reads b ON b.rowid=(
      SELECT r.rowid FROM episode_reads r WHERE r.fence=a.fence AND r.rowid>a.rowid ORDER BY r.rowid LIMIT 1)
    JOIN memory_usage_items c ON c.recall_id=a.id JOIN memory_usage_items d ON d.recall_id=b.id
    JOIN memory_usage_context x ON x.seq=c.seq JOIN memory_usage_context y ON y.seq=d.seq
    WHERE json_extract(a.scope,'$.envAsk') IS NOT NULL AND json_extract(a.scope,'$.envAsk')=?
      AND a.method='direct' AND b.method='direct' AND a.parent IS NULL AND b.parent IS NULL
      AND a.task_key=b.task_key AND c.channel=d.channel AND x.input=y.input
      AND x.focus->>'uid'=y.focus->>'uid' AND x.focus->>'runId'=y.focus->>'runId'
      AND b.created_at BETWEEN a.created_at AND a.created_at+600000
      AND EXISTS(SELECT 1 FROM json_each(b.scope,'$.domains') g
        WHERE g.value->>'kind'=? AND g.value->>'id'=?)
    ORDER BY a.rowid DESC LIMIT 32`,[digest(key),p.domain_kind,p.domain_id]);
  if(!rows.length)return [];
  const cfg=await ledger.s.settings();
  const groups=new Map<string,Evidence[]>();
  for(const pair of rows){
    const a=await ledger.findReceipt(pair.ask),b=await ledger.findReceipt(pair.follow);
    if(!a||!b||a.host_id!==b.host_id||JSON.parse(a.result_ids).length||!ledger.query(a).query)continue;
    const {situation:left,...before}=JSON.parse(a.scope),{situation:right,...after}=JSON.parse(b.scope);
    if(stableJSON(before)!==stableJSON(after)||after.sourceContext!==(field.definition??field.proposal)?.sourceContext)continue;
    const change=substitution(left,right,key);
    if(!change||field.definition?.aliases.includes(change.key))continue;
    for(const [id,route] of Object.entries(JSON.parse(b.routes) as RouteLog)){
      if(route.assumed||route.interpreted||route.points.length!==1||
        !await ledger.ranking.valid(route,id,ledger.query(b),cfg))continue;
      const proof=await ledger.s.db.get(`SELECT 1 FROM ${visibleEpisodes} n
        WHERE n.id=? AND n.domain_kind=? AND n.domain_id=? AND EXISTS(
          SELECT 1 FROM json_each(n.conditions) WHERE value->>'key'=? AND value->>'value'=?)`,
        [route.points[0],p.domain_kind,p.domain_id,key,change.value]);
      if(!proof)continue;
      if(!groups.has(change.key))groups.set(change.key,[]);
      groups.get(change.key)!.push({...pair,value:change.value});
      break;
    }
  }
  const result:Repair[]=[];
  for(const [name,examples] of groups){
    const one=examples.find(a=>examples.some(b=>a.uid!==b.uid&&a.value!==b.value));
    const two=one&&examples.find(b=>b.uid!==one.uid&&b.value!==one.value);
    if(one&&two)result.push({name,tasks:new Set(examples.map(x=>x.uid)).size,
      examples:[one,two].map(({ask,follow})=>({ask,follow}))});
  }
  return result.sort((a,b)=>b.tasks-a.tasks).slice(0,3);
}
