/** Reviewed vocabulary. Definitions describe the name of a condition, never
 * a value to believe. Their authority cannot outlive the original evidence. */
import {randomUUID} from 'node:crypto';
import {domainKey,OPEN_SESSION_SQL,DOMAIN_GRANT_SQL,resolveReadDomains,type MemoryDomainRef} from '../domain.js';
import {digest,stableJSON} from '../growth.js';
import type {MemoryQuery} from '../graph-types.js';
import {fieldName,invalid,stale,tokens,type Command,type EpisodePoint,type FieldDefinition,type Situation} from './model.js';
import {visibleEpisodes} from './schema.js';
import {EpisodeStore,live} from './store.js';

export const fieldTables=`
CREATE TABLE IF NOT EXISTS episode_fields(
  episode TEXT NOT NULL REFERENCES memory_episodes(id) ON DELETE CASCADE,
  name TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0,
  proposal TEXT, definition TEXT, pin INTEGER, edition TEXT,
  PRIMARY KEY(episode,name)
);
CREATE TABLE IF NOT EXISTS episode_field_names(
  spelling TEXT NOT NULL,episode TEXT NOT NULL,name TEXT NOT NULL,
  PRIMARY KEY(spelling,episode,name),
  FOREIGN KEY(episode,name) REFERENCES episode_fields(episode,name) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS episode_field_references ON episode_field_names(episode,name);
CREATE INDEX IF NOT EXISTS episode_question_task ON episode_reads(task_key) WHERE scope->>'envQuestion' IS NOT NULL;
CREATE INDEX IF NOT EXISTS episode_question_name ON episode_reads(json_extract(scope,'$.envAsk'))
  WHERE json_extract(scope,'$.envAsk') IS NOT NULL;
CREATE INDEX IF NOT EXISTS episode_read_order ON episode_reads(fence);
`;
type Saved={name:string;version:number;proposal:string|null;definition:string|null;pin:number|null};
export type Repair={name:string;tasks:number;examples:{ask:string;follow:string}[]};
export type FieldReview={key:string;version:number;proposal?:FieldDefinition;definition?:FieldDefinition;current:boolean;
  repairs?:Repair[]};
type Entry=FieldDefinition&{domain:MemoryDomainRef;edition:string};
export type Vocabulary=Map<string,Entry|null>;
const names=(d:FieldDefinition)=>[d.key,...d.aliases];
const source=(p:EpisodePoint):MemoryDomainRef=>({kind:p.domain_kind,id:p.domain_id});
const sameOwner=(a:MemoryDomainRef,b:MemoryDomainRef)=>domainKey(a)===domainKey(b);
const keys=(p:EpisodePoint)=>(JSON.parse(p.conditions) as Situation).map(c=>c.key).filter(fieldName);

export async function fieldReviews(s:EpisodeStore,p:EpisodePoint,current:boolean):Promise<FieldReview[]>{
  const conditions=keys(p);
  if(!conditions.length)return [];
  const rows=await s.db.all<Saved[]>('SELECT * FROM episode_fields WHERE episode=?',[p.id]);
  return conditions.map(key=>{
    const row=rows.find(r=>r.name===key);
    return {key,version:row?.version??0,current:!!row?.definition&&row.pin===p.revision&&current&&live(p,s.u.now()),
      ...(row?.proposal?{proposal:JSON.parse(row.proposal)}:{}),
      ...(row?.definition?{definition:JSON.parse(row.definition)}:{})};
  });
}
type Change=Extract<Command,{action:'defineField'|'revokeField'}>;
export async function reviewField(s:EpisodeStore,a:Change){
  const p=await s.get(a.id);
  const field=a.action==='defineField'?a.field:undefined;
  const key=a.action==='defineField'?a.field.key:a.key;
  if(!p||p.revision!==a.expected||!keys(p).includes(key))stale();
  const previous=await s.db.get<Saved>('SELECT * FROM episode_fields WHERE episode=? AND name=?',[a.id,key]);
  if((previous?.version??0)!==a.previous)stale();
  if(field){
    if(!(await s.settings()).enabled||!live(p,s.u.now())||!await s.resolve(p))stale();
    if(previous?.definition===stableJSON(field)&&previous.pin===p.revision)return {version:a.previous};
    // A name cannot denote two subjects in one project. Fail explicitly even
    // for a proposal whose conflicting evidence belongs to another episode.
    const exists=await s.db.get(`SELECT 1 FROM episode_field_names w
      JOIN episode_fields f ON f.episode=w.episode AND f.name=w.name
      JOIN ${visibleEpisodes} n ON n.id=f.episode AND n.revision=f.pin
      WHERE w.spelling IN (SELECT value FROM json_each(?)) AND f.definition->>'sourceContext' IS ?
      AND n.state='active' AND (n.expires_at IS NULL OR n.expires_at>?)
      AND n.domain_kind=? AND n.domain_id=? AND f.definition IS NOT NULL
      AND NOT(f.episode=? AND f.name=?) LIMIT 1`,
      [JSON.stringify(names(field)),field.sourceContext??null,s.u.now(),p.domain_kind,p.domain_id,p.id,key]);
    if(exists)invalid('同一归属和项目内，该字段名或别名已指向另一份定义。请先核对对象并撤销旧定义。');
  }else if(!previous?.definition&&!previous?.proposal)stale();
  await s.db.run(`INSERT INTO episode_fields(episode,name,version,definition,pin,edition)
    VALUES(?,?,?,?,?,?) ON CONFLICT(episode,name) DO UPDATE SET version=excluded.version,
    proposal=NULL,definition=excluded.definition,pin=excluded.pin,edition=excluded.edition`,
    [p.id,key,a.previous+1,field?stableJSON(field):null,field?p.revision:null,field?randomUUID():null]);
  await s.db.run('DELETE FROM episode_field_names WHERE episode=? AND name=?',[p.id,key]);
  if(field)await s.db.run(`INSERT INTO episode_field_names(spelling,episode,name)
    SELECT value,?,? FROM json_each(?)`,[p.id,key,JSON.stringify(names(field))]);
  await s.db.run('INSERT INTO episode_changes(subject,action,at) VALUES(?,?,?)',
    [p.id,field?'defineField':'revokeField',s.u.now()]);
  return {version:a.previous+1};
}

// Only authorized, currently readable sources. Reject ambiguous names across
// readable namespaces. A role can select its office with the existing officeId.
export async function vocabulary(s:EpisodeStore,q:MemoryQuery,additional:string[]=[]):Promise<Vocabulary>{
  const result:Vocabulary=new Map();
  const wanted=new Set([...(q.situation??[]).map(c=>c.key),...additional].filter(fieldName));
  if(!wanted.size)return result;
  const domains=JSON.stringify(resolveReadDomains(q));
  // Probe only named keys. Include their canonical names to catch an alias
  // that would shadow a different subject in a second readable namespace.
  const rows=await s.db.all<(EpisodePoint&{definition:string;edition:string})[]>(`
    WITH wanted AS (SELECT value FROM json_each(?)),
    requested AS (SELECT value FROM wanted UNION SELECT w.name FROM episode_field_names w
      JOIN memory_episodes n ON n.id=w.episode WHERE w.spelling IN (SELECT value FROM wanted) AND ${DOMAIN_GRANT_SQL}),
    slots AS (SELECT DISTINCT episode,name FROM episode_field_names WHERE spelling IN (SELECT value FROM requested))
    SELECT n.*,f.definition,f.edition FROM slots w
    JOIN episode_fields f ON f.episode=w.episode AND f.name=w.name
    JOIN ${visibleEpisodes} n ON n.id=f.episode AND n.revision=f.pin
    WHERE f.definition IS NOT NULL AND n.state='active' AND (n.expires_at IS NULL OR n.expires_at>?)
      AND f.definition->>'sourceContext' IS ? AND ${DOMAIN_GRANT_SQL} AND ${OPEN_SESSION_SQL}
      AND EXISTS(SELECT 1 FROM episode_settings WHERE id=1 AND enabled=1)
    ORDER BY n.seq,f.name`,[JSON.stringify([...wanted]),domains,s.u.now(),q.sourceContext??null,domains]);
  if(!rows.length)return result;
  const valid=await s.resolveMany([...new Map(rows.map(r=>[r.id,r])).values()],q);
  for(const row of rows){
    if(!valid.has(row.id))continue;
    const field:Entry={...JSON.parse(row.definition),domain:source(row),edition:row.edition};
    for(const key of names(field))result.set(key,result.has(key)?null:field);
  }
  // A unique alias cannot disambiguate a shared canonical name.
  for(const [name,d] of result)if(d&&result.get(d.key)!==d)result.set(name,null);
  return result;
}
export function fieldStamp(book:Vocabulary,values:Situation=[]){
  const entries=values.flatMap(({key})=>book.has(key)?[[key,book.get(key)?.edition??null]]:[]);
  return entries.length?digest(entries):undefined;
}
export function fieldKey(book:Vocabulary,name:string){return book.get(name)?.key??name;}
// Resolve synonyms only for a second, narrowed attempt. No fact is rewritten
// on the original request, receipt or episode. Never mix two owners' aliases.
export function interpret(book:Vocabulary,input:Situation=[]){
  const mapped=new Map<string,string>(),aliases=new Map<string,string>();
  let owner:MemoryDomainRef|undefined;
  for(const {key,value} of input){
    const entry=book.get(key);
    const name=entry?.key??key;
    if(entry===null||mapped.has(name)&&mapped.get(name)!==value)return {conflict:true} as const;
    if(entry&&key!==name){
      if(owner&&!sameOwner(owner,entry.domain))return {conflict:true} as const;
      owner=entry.domain;
      aliases.set(name,key);
    }
    mapped.set(name,value);
  }
  return {conflict:false,aliases,owner,facts:[...mapped].map(([key,value])=>({key,value}))} as const;
}
/** Ask only about a decision we can actually distinguish. A lexical cue,
 * all other preconditions, a readable bundle and two disjoint alternatives
 * are required. Count unique pairs of bundles separated by each question,
 * so copying an occurrence cannot give its key extra votes. */
export type Question={key:string;edition:string;proof:string};
export async function distinguishingField(s:EpisodeStore,q:MemoryQuery,book:Vocabulary,
  prior?:{keys:string[];basis:string}):Promise<Question|undefined>{
  const cues=[...new Set([q.query,...q.queries??[]].filter((v):v is string=>!!v).map(v=>v.trim()))];
  const reading=interpret(book,q.situation);
  if(!cues.length||reading.conflict||reading.facts.length>=12)return;
  if(!prior&&!await s.db.get('SELECT 1 FROM episode_field_names LIMIT 1'))return;
  const words=[...new Set(cues.flatMap(cue=>[...tokens(cue)]))];
  if(!words.length)return;
  const candidates=await s.db.all<EpisodePoint[]>(`
    SELECT n.* FROM ${visibleEpisodes} n WHERE n.state='active'
    AND (n.expires_at IS NULL OR n.expires_at>?) AND ${DOMAIN_GRANT_SQL} AND ${OPEN_SESSION_SQL}
    AND n.id IN (SELECT episode FROM episode_terms WHERE term IN (SELECT value FROM json_each(?)))
    AND n.conditions<>'[]' AND EXISTS(SELECT 1 FROM json_each(n.cues) WHERE value IN (SELECT value FROM json_each(?)))
    ORDER BY n.seq DESC LIMIT 97`,[s.u.now(),JSON.stringify(resolveReadDomains(q)),JSON.stringify(words),JSON.stringify(cues)]);
  if(candidates.length>96)return;
  const missing=candidates.flatMap(p=>{
    const rules:Situation=JSON.parse(p.conditions);
    const pending=rules.filter(c=>!reading.facts.some(f=>f.key===c.key&&f.value===c.value));
    if(pending.length!==1)return [];
    const {key,value}=pending[0];
    if(!fieldName(key)||reading.facts.some(f=>f.key===key))return [];
    const context=rules.filter(c=>c.key!==key);
    return [{p,key,value,context}];
  });
  if(missing.length<2)return;
  const targets=await vocabulary(s,q,missing.map(c=>c.key));
  const eligible=missing.flatMap(({p,key,value,context})=>{
    const entry=targets.get(key);
    // A previously opted-in literal name can be checked after a novel
    // spelling, but can never translate it or suggest either value.
    if(!entry&&!(entry===undefined&&prior?.keys.includes(key)))return [];
    if(entry&&(entry.key!==key||!sameOwner(entry.domain,source(p)))||
      reading.owner&&!sameOwner(reading.owner,source(p)))return [];
    return (JSON.parse(p.cues) as string[]).filter(c=>cues.includes(c))
      .map(cue=>({p,key,value,group:digest([source(p),key,cue,context])}));
  });
  if(eligible.length<2)return;
  const members=await s.resolveMany([...new Map(eligible.map(e=>[e.p.id,e.p])).values()],q);
  const groups=new Map<string,{key:string;alternatives:Map<string,Set<string>>}>();
  for(const {group,key,value,p} of eligible){
    const refs=members.get(p.id);
    if(!refs||refs.length>(q.limit??20))continue;
    if(!groups.has(group))groups.set(group,{key,alternatives:new Map()});
    const {alternatives}=groups.get(group)!;
    if(!alternatives.has(value))alternatives.set(value,new Set());
    alternatives.get(value)!.add(digest(refs.map(r=>digest(r.node.content.normalize('NFC').trim())).sort()));
  }
  const splits=new Map<string,Set<string>>();
  for(const {key,alternatives} of groups.values()){
    const sets=[...alternatives.values()];
    for(const [i,left] of sets.entries())for(const right of sets.slice(i+1)){
      if([...left].some(item=>right.has(item)))continue;
      if(!splits.has(key))splits.set(key,new Set());
      for(const a of left)for(const b of right)splits.get(key)!.add(digest([a,b].sort()));
    }
  }
  const first=[...splits].sort(([a,aa],[b,bb])=>bb.size-aa.size||(a<b?-1:a>b?1:0))[0];
  if(!first)return;
  const [key,decisions]=first;
  return {key,edition:targets.get(key)?.edition??digest([prior?.basis,key]),proof:digest([...decisions].sort())};
}
