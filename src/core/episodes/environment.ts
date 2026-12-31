/** Short-lived search hints for one active role binding. The only source
 * of a value is a visible, explicit situation on a real delivery receipt.
 * No file paths, user messages or duplicate snapshots in the state table. */
import type {Database} from 'sqlite';
import {randomUUID} from 'node:crypto';
import {domainKey,resolveReadDomains} from '../domain.js';
import type {MemoryQuery} from '../graph-types.js';
import {MindPondError} from '../errors.js';
import {digest} from '../growth.js';
import {projectNotice,projectStamp} from '../project-context.js';
import {contextJoin,localText,recallFence,searchBinding} from '../usage-context.js';
import {distinguishingField,fieldKey,fieldStamp,interpret,vocabulary,type Question,type Vocabulary} from './fields.js';
import type {EpisodeStore} from './store.js';
import {conditions,environmentKey,invalid,type Situation} from './model.js';

export const environmentSchema=`
CREATE TABLE IF NOT EXISTS role_search_epochs(
  binding TEXT PRIMARY KEY REFERENCES role_bindings(id) ON DELETE CASCADE,
  generation TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS role_search_environments(
  area TEXT PRIMARY KEY,
  generation TEXT NOT NULL REFERENCES role_search_epochs(generation) ON DELETE CASCADE,
  basis TEXT NOT NULL REFERENCES episode_reads(id) ON DELETE CASCADE,
  slots INTEGER NOT NULL CHECK(slots BETWEEN 1 AND 4095),
  held INTEGER NOT NULL CHECK(held IN (0,1)),
  asked INTEGER NOT NULL DEFAULT 0 CHECK(asked IN (0,1)),
  workspace TEXT, observed_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS role_search_generation ON role_search_environments(generation);
CREATE INDEX IF NOT EXISTS role_search_receipt ON role_search_environments(basis);
CREATE TRIGGER IF NOT EXISTS role_search_rebind AFTER UPDATE OF epoch,state,role_id,connector_id,runtime_id ON role_bindings
WHEN NEW.epoch<>OLD.epoch OR NEW.state<>OLD.state OR NEW.role_id<>OLD.role_id
  OR NEW.connector_id<>OLD.connector_id OR NEW.runtime_id<>OLD.runtime_id
BEGIN DELETE FROM role_search_epochs WHERE binding=OLD.id; END;
CREATE TRIGGER IF NOT EXISTS role_search_disable AFTER UPDATE OF enabled ON episode_settings
WHEN NEW.enabled=0 BEGIN DELETE FROM role_search_epochs; END;
`;

export type EnvironmentMode='remember'|'once'|'clear'|'auto';
type Status='remembered'|'cleared'|'conflict'|'confirmed'|'expired'|'workspace_changed'|'unverified'|'unavailable';
type Witness={generation:string;basis:string;slots:number;held:number;asked:number;workspace:string|null;observed_at:number;scope:string;uid:string|null};
type State={area:string;book:Vocabulary;observedAt?:number;fieldStamp?:string;
  source?:Situation;projectChanged?:boolean;
  question?:Question;checkNames?:{keys:string[];basis:string};asked?:boolean;generation?:string;basis?:string;workspace:string|null;
  update?:Exclude<Status,'confirmed'|'unavailable'>|'check';status?:Status;borrow?:Situation;
  positions?:Map<string,number>;probe?:Situation;verifyEnvironment?:string[]};
// Opaque call-local data. Never a field accepted from MCP or a read grant.
export const searchState=Symbol('role search context');
export type Situated=MemoryQuery&{[searchState]?:State};
const maxAge=24*60*60*1000;
const maxFields=4;
const maxAreas=16;
function fields(situation:Situation=[]){
  return situation.filter(({key})=>key==='environment'||environmentKey(key));
}
// Positions in a canonical, immutable receipt (up to 12 pairs). A correction
// can only narrow previously opted-in keys. Never copy additional values
// from a task into its successor, even when both report the same change.
function selected(row:Witness,pairs:Situation=JSON.parse(row.scope).situation):Situation{
  return pairs.filter((_,i)=>row.slots&(1<<i));
}
function usable(pairs:Situation){
  return pairs.length>0&&pairs.length<=maxFields&&Buffer.byteLength(conditions(pairs))<=512&&
    pairs.every(p=>localText(p.key+'='+p.value)===p.key+'='+p.value);
}

// Repeat no values across results. Include only the keys that the delivered
// paths actually used. This header is outside the results-only byte budget.
export function assumptions(shown:readonly {assumed?:Record<string,string>}[],state?:State){
  const pairs=shown.flatMap(hit=>Object.entries(hit.assumed??{}));
  return pairs.length?{assumed:Object.fromEntries(pairs),...(state?.projectChanged?projectNotice:{})}:{};
}
function identity(q:MemoryQuery){
  const b=searchBinding();
  if(!b)return;
  const area=digest([recallFence(),resolveReadDomains(q).map(domainKey).sort(),q.sourceContext??null]);
  return {area,binding:b.bindingId,workspace:b.workspace??null,role:b.roleId,offices:b.officeIds};
}
const changed=()=>new MindPondError('stale_version','The role search context changed. Repeat without cursor using current facts.');
async function read(db:Database,area:string,binding:string){
  return db.get<Witness>(`SELECT a.*,r.scope,x.focus->>'uid' uid
    FROM role_search_environments a JOIN role_search_epochs g ON g.generation=a.generation
    JOIN episode_reads r ON r.id=a.basis JOIN memory_usage_items c ON c.recall_id=r.id
    ${contextJoin}
    WHERE a.area=? AND g.binding=? AND r.fence=? AND x.seq IS NOT NULL`,[area,binding,recallFence()]);
}
function invalidation(row:Witness,workspace:string|null,now:number){
  if(row.workspace!==workspace)return 'workspace_changed' as const;
  if(now<row.observed_at||now-row.observed_at>=maxAge)return 'expired' as const;
}

function reusable(book:Vocabulary,name:string){
  return (book.get(name)?.minutes??1440)*60_000;
}
function maySave(book:Vocabulary,situation:Situation){
  const seen=new Set<string>();
  return fields(situation).filter(({key})=>{
    const name=fieldKey(book,key);
    if(!reusable(book,key)||seen.has(name))return false;
    seen.add(name);
    return true;
  });
}

// Use under the graph's coordinator. Only an explicit opt-in may open an
// epoch. A concurrent sync or clear must fence even an in-flight first set.
export async function planSearch(s:EpisodeStore,q:MemoryQuery,mode:EnvironmentMode,now:number):Promise<State|undefined>{
  if(mode==='once')return;
  const db=s.db;
  const key=identity(q);
  if(!key){
    if(mode!=='auto')invalid('Only a bound role can manage its own search environment.');
    return;
  }
  const {area,binding,workspace}=key;
  if(mode==='clear')return q.cursor?undefined:{area,workspace,book:new Map(),update:'cleared'};
  if(q.asOf||q.episodes===false||process.env.MINDPOND_USAGE_CONTEXT==='off'){
    if(mode==='remember')invalid('Remember requires current episode recall and permitted usage context.');
    return;
  }
  const row=mode==='auto'?await read(db,area,binding):undefined;
  const receipt=row?JSON.parse(row.scope):undefined;
  const source:Situation=receipt?.situation??[];
  const book=await vocabulary(s,q,source.map(p=>p.key));
  const plain={area,workspace,book,fieldStamp:fieldStamp(book,q.situation)};
  const explicit=fields(q.situation);
  const reading=interpret(book,explicit);
  if(mode==='remember'){
    if(reading.conflict||!usable(explicit)||!maySave(book,explicit).length)
      invalid('Remember 1–4 unambiguous, reusable situation pairs named environment or env.* (512 bytes total).');
    if(q.cursor)return plain;
    if(!await db.get('SELECT 1 FROM episode_settings WHERE id=1 AND enabled=1'))
      invalid('Enable episode recall before remembering a search environment.');
    await db.run('INSERT OR IGNORE INTO role_search_epochs(binding,generation) VALUES(?,?)',[binding,randomUUID()]);
    const {generation}=await db.get('SELECT generation FROM role_search_epochs WHERE binding=?',[binding]);
    const current=await read(db,area,binding);
    return {...plain,generation,basis:current?.basis,update:'remembered'};
  }
  if(!row)return reading.conflict?{...plain,status:'unverified'}:plain;
  const prior={...plain,generation:row.generation,basis:row.basis,observedAt:row.observed_at,source};
  const reset=invalidation(row,workspace,now);
  if(reset)return q.cursor?plain:{...prior,update:reset};
  if(receipt.fieldStamp!==fieldStamp(book,source)){
    // Narrowing a search to a different type can hide the witness. Skip
    // this time without treating a temporary filter as an environment change.
    if(!explicit.length&&fieldStamp(await vocabulary(s,receipt),source)===receipt.fieldStamp)return plain;
    return q.cursor?plain:{...prior,update:'unverified'};
  }
  if(reading.conflict)return q.cursor?plain:{...prior,update:'unverified'};
  const known=selected(row,source).filter(p=>now-row.observed_at<reusable(book,p.key))
    .map(p=>({key:fieldKey(book,p.key),value:p.value}));
  if(!known.length)return q.cursor?plain:{...prior,update:'expired'};
  const disagrees=reading.facts.some(p=>known.some(old=>old.key===p.key&&old.value!==p.value));
  if(disagrees)return q.cursor?plain:{...prior,update:'conflict'};
  const missing=known.filter(p=>!reading.facts.some(x=>x.key===p.key));
  if(!missing.length)return row.held&&!q.cursor?{...prior,update:'check'}:plain;
  // An unseen name may be a correction in another dialect. Only two
  // separately reviewed fields establish independence. Never guess synonyms.
  const novel=reading.facts.filter(x=>!known.some(p=>p.key===x.key));
  if(novel.length&&[...novel,...missing].some(p=>!book.get(p.key)))
    return q.cursor?plain:{...prior,update:'unverified',checkNames:{basis:row.basis,keys:missing.map(p=>p.key)}};
  if(missing.length+(q.situation?.length??0)>12)return plain;
  if(row.held)return !row.asked&&!q.cursor?{...prior,probe:missing}:{...plain,asked:true};
  return {...prior,borrow:missing,positions:new Map(selected(row,source).map(p=>[fieldKey(book,p.key),source.indexOf(p)]))};
}

// Runs inside the same transaction as episode_reads. Retry, page, task
// success, non-use or elapsed time cannot turn an assumption into a fact.
export async function commitSearch(s:EpisodeStore,q:Situated,id:string,now:number,assumed:boolean) {
  const db=s.db;
  const state=q[searchState];
  if(!state)return;
  const key=identity(q);
  if(!key||key.area!==state.area)throw changed();
  const {generation,basis,area,workspace,update}=state;
  if(update==='cleared'){
    await db.run('DELETE FROM role_search_epochs WHERE binding=?',[key.binding]);
    state.status=update;
    return;
  }
  const book=state.book;
  if(book.size||generation||state.question){
    const pinned=[...q.situation??[],...state.source??[]];
    const next=await vocabulary(s,q,pinned.map(p=>p.key));
    if(fieldStamp(next,pinned)!==fieldStamp(book,pinned))throw changed();
    for(const p of state.borrow??state.probe??[]){
      if(now-state.observedAt!>=reusable(next,p.key))throw changed();
    }
    if(state.question){
      const checked=await distinguishingField(s,q,next,state.checkNames);
      if(checked?.edition!==state.question.edition||checked.proof!==state.question.proof)throw changed();
      // An optional hint belongs to the original task receipt. No extra
      // history, copied queries or durable user profile for a cold miss.
      const tag=digest([area,checked.edition]);
      const result=await db.run(`UPDATE episode_reads SET scope=json_set(scope,'$.envQuestion',?,'$.envAsk',?)
        WHERE id=? AND NOT EXISTS(SELECT 1 FROM episode_reads old
          WHERE old.task_key=episode_reads.task_key AND old.scope->>'envQuestion' IS NOT NULL
          AND old.scope->>'envQuestion'=?)`,[tag,digest(checked.key),id,tag]);
      if(result.changes)state.verifyEnvironment=[checked.key];
    }
  }
  if(!generation)return;
  const current=await read(db,area,key.binding);
  if(current?.basis!==basis||!await db.get('SELECT 1 FROM role_search_epochs WHERE generation=? AND binding=?',[generation,key.binding]))
    throw changed();
  if(!update){
    if(!current||invalidation(current,workspace,now))throw changed();
    const stamp=assumed&&state.borrow&&JSON.parse(current.scope).projectStamp;
    if(stamp)state.projectChanged=stamp!==await projectStamp(db,key.role,key.offices);
    if(state.probe&&state.verifyEnvironment){
      const result=await db.run('UPDATE role_search_environments SET asked=1 WHERE area=? AND basis=? AND held=1 AND asked=0',[area,basis]);
      if(!result.changes)delete state.verifyEnvironment;
    }
    return;
  }
  if(update==='expired'||update==='workspace_changed'||update==='unverified'){
    await db.run('DELETE FROM role_search_environments WHERE area=?',[area]);
    state.status=update;
    return;
  }
  if(current&&update!=='remembered'&&invalidation(current,workspace,now))throw changed();
  const receipt=await db.get(`SELECT x.focus->>'uid' uid FROM episode_reads r
    JOIN memory_usage_items c ON c.recall_id=r.id ${contextJoin}
    WHERE r.id=? AND r.fence=? AND x.seq IS NOT NULL`,[id,recallFence()]);
  const known=current&&update!=='remembered'?selected(current).filter(p=>now-current.observed_at<reusable(book,p.key)):undefined;
  const explicit=maySave(book,q.situation??[]).filter(p=>!known||known.some(k=>fieldKey(book,k.key)===fieldKey(book,p.key)));
  if(!receipt||!usable(explicit)){
    await db.run('DELETE FROM role_search_environments WHERE area=?',[area]);
    state.status='unavailable';return;
  }
  if(update==='check'){
    // A second independent registered task must corroborate the same
    // replacement. Two retries / sessions or two spellings are insufficient.
    if(!current||!receipt.uid||current.uid===receipt.uid)return;
    // A contradiction outside a registered task is sufficient to suspend,
    // but the first *registered* observation remains provisional.
    state.status=current.uid?'confirmed':'conflict';
  }else state.status=update;
  const slots=q.situation!.reduce((mask,p,i)=>explicit.includes(p)?mask|(1<<i):mask,0);
  await db.run("UPDATE episode_reads SET scope=json_set(scope,'$.projectStamp',?) WHERE id=?",
    [await projectStamp(db,key.role,key.offices),id]);
  await db.run(`INSERT INTO role_search_environments(area,generation,basis,slots,held,workspace,observed_at)
    VALUES(?,?,?,?,?,?,?) ON CONFLICT(area) DO UPDATE SET
    generation=excluded.generation,basis=excluded.basis,slots=excluded.slots,held=excluded.held,asked=0,
    workspace=excluded.workspace,observed_at=excluded.observed_at`,
    [area,generation,id,slots,state.status==='conflict'?1:0,workspace,now]);
  await db.run(`DELETE FROM role_search_environments WHERE area IN
    (SELECT area FROM role_search_environments WHERE generation=? ORDER BY observed_at DESC,rowid DESC LIMIT -1 OFFSET ?)`,
    [generation,maxAreas]);
}

// An old supplemental receipt never acquires a later environment. On a
// change the ordinary source, tail and explicitly supported paths still work.
export async function resumeSearch(s:EpisodeStore,q:Situated,basis:string|undefined,stamp:string|undefined){
  const state=await planSearch(s,q,'auto',s.u.now());
  if(!state||state.fieldStamp!==stamp)return;
  if(basis&&state.basis===basis&&state.borrow)q[searchState]=state;
  else if(stamp)q[searchState]={area:state.area,workspace:state.workspace,book:state.book,fieldStamp:stamp};
}

// Management reads link to the original observation, never today's state.
export async function inspectEnvironment(s:EpisodeStore,basis:string,assumed:Situation){
  const row=await s.db.get(`SELECT a.held,a.observed_at,r.scope FROM role_search_environments a
    JOIN episode_reads r ON r.id=a.basis WHERE a.basis=?`,[basis]);
  const now=s.u.now();
  if(!row||row.held||row.observed_at>now)return false;
  const scope=JSON.parse(row.scope);
  const book=await vocabulary(s,scope);
  return fieldStamp(book,scope.situation)===scope.fieldStamp&&assumed.every(p=>now-row.observed_at<reusable(book,p.key));
}
