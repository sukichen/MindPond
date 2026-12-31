import {z} from 'zod';
import type {MemoryDomainRef} from '../domain.js';
import {MindPondError} from '../errors.js';
import {digest,stableJSON} from '../growth.js';
import {localText} from '../usage-context.js';

export type EpisodeSettings={enabled:boolean;semantic:boolean;capture:boolean;hops:number;halfLifeDays:number;revision:number};
export type EpisodeState='pending'|'active'|'retired'|'stale';
export type EpisodePoint={
  seq:number;id:string;origin:string;kind:'association'|'work'|'experience'|'rule'|'skill'|'exception';
  cues:string;reason:string;conditions:string;state:EpisodeState;revision:number;created_at:number;updated_at:number;
  expires_at:number|null;cause:string|null;association_id:string|null;evidence_id:string|null;receipt:string|null;
  domain_kind:MemoryDomainRef['kind'];domain_id:string;
};
export type Member={node:string;placement:string;version:number;body_version:number;role:string};
export type DirectedLink={
  id:string;src:string;dst:string;relation:string;reason:string;conditions:string;prior:number;
  state:EpisodeState;revision:number;created_at:number;updated_at:number;
};
export type Route={
  /** Positions in the explicit source receipt. No copied names or values. */
  assumed?:number[];
  /** A reviewed spelling was used on this path. Keep the input verbatim. */
  interpreted?:Record<string,string>;
  points:string[];links:string[];revisions:number[];strength:number;role:string;semantic?:boolean;
  /** Distinct reviewed conditions matched along the path. Never repeat their values in a route. */
  matchedConditions?:number;
};
export type Delivery={id:string;updatedAt:number;contentHash:string;representation:string;shown?:[number,number][]};
export type ReadMethod='direct'|'source'|'episode'|'next'|'expand'|'batch';
export type ReceiptRow={
  envRef?:string;
  fieldStamp?:string;
  mayCheckField?:boolean;
  id:string;parent:string|null;scope:string;pins:string;fence:string;task_key:string;scenario:string;tail:string;routes:string;
  method:ReadMethod;created_at:number;input:string|null;result_ids:string;host_id:string|null;run_id:string|null;
};
export function invalid(message:string):never{throw new MindPondError('invalid_input',message);}
export function denied():never{throw new MindPondError('scope_denied','The original or episode is unavailable in this scope. Repeat the search.');}
export function stale():never{throw new MindPondError('stale_version','The evidence, conditions or review changed. Read the current originals again.');}

const id=z.string().trim().min(1).max(160);
const version=z.number().int().positive();
const safeText=(length:number)=>z.string().trim().min(1).max(length).refine(s=>localText(s,length)===s,'Remove sensitive credentials.');
// User-provided values may only narrow applicability. They are not an identity,
// authorization, proof of execution or license to carry out a rule.
export const situationSchema=z.array(z.object({key:safeText(48),value:safeText(160)}).strict()).max(12)
  .refine(a=>a.length===new Set(a.map(r=>r.key)).size,'Each condition key must be unique.');
export type Situation=z.infer<typeof situationSchema>;
export const environmentKey=(key:string)=>key.startsWith('env.')&&key.length>4;
// Only concise identifiers can be offered back to another task as prompts.
// Opaque literal conditions keep the existing situation grammar.
export const fieldName=(key:string)=>environmentKey(key)&&localText(key+'=value')===key+'=value'&&
  key.slice(4).split('.').every(part=>/^[\p{L}\p{N}][\p{L}\p{M}\p{N}_-]*$/u.test(part));
const fieldKey=safeText(48).refine(fieldName);
// The subject lives in the canonical key, not in a free text query.
// Meanings are never obtained by case folding, parsing values or fuzzy matching.
export const fieldSchema=z.strictObject({
  key:fieldKey,subject:safeText(48),label:safeText(64),
  aliases:z.array(fieldKey).max(6),minutes:z.number().int().min(0).max(1440),
  sourceContext:safeText(256).optional(),
}).refine(f=>new Set([f.key,...f.aliases]).size===1+f.aliases.length,'Use distinct field names.');
export type FieldDefinition=z.infer<typeof fieldSchema>;
export const supplementSchema=z.enum(['auto','source','episode','next']);
export type SupplementMode=z.infer<typeof supplementSchema>;
function canonicalSituation(raw:unknown){
  const result=situationSchema.safeParse(raw===undefined?[]:raw);
  if(!result.success)invalid('Use distinct situation keys and short, non-sensitive values.');
  return result.data.sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0);
}
export const conditions=(raw:unknown)=>stableJSON(canonicalSituation(raw));
/** Use one canonical order for cursors, feedback scope and continuations. */
export function normalizeSituation<Q extends {situation?:Situation}>(q:Q):Q{
  return q.situation===undefined?q:{...q,situation:canonicalSituation(q.situation)};
}
/** An empty set is unconditional. Missing or disagreeing facts reject the whole path. */
export function matchedKeys(rules:string,facts:Situation){
  const required=JSON.parse(rules) as Situation;
  if(required.every(({key,value})=>facts.some(f=>f.key===key&&value===f.value)))
    return new Set(required.map(r=>r.key));
}

/** Rank only eligible routes. One bounded preference for the entire path,
 * never per hop. With n distinct matching requirements, the multiplier
 * runs from 1 towards 2, always less than the cost of one hop. It does
 * not affect activation, score thresholds, stored weights or voting. */
export function contextRank(strength:number,matches=0){
  return strength*(1+matches/(1+matches));
}

const pin=z.strictObject({nodeId:id,membershipId:id.optional(),updatedAt:version,
  role:z.enum(['material','trigger','condition','exception','counterexample']).default('material')});
const reason=safeText(2000);
const info={cues:z.array(safeText(256)).min(1).max(12),reason,conditions:situationSchema.optional(),
  expiresAt:version.optional()};
// Proposals may only bind issued members. The submitted text is used to
// locate an exact passage, never stored as another version of the original.
export const episodeSuggestion=z.strictObject({
  kind:z.literal('suggest_episode'),membershipIds:z.array(id).min(1).max(12),
  use:z.enum(['experience','skill','rule','exception']),cues:info.cues,reason,conditions:situationSchema.optional(),
  fields:z.array(fieldSchema).min(1).max(4).optional(),
  evidence:z.array(z.strictObject({
    quote:safeText(1000),role:z.enum(['material','trigger','condition','exception','counterexample']),
    offset:z.number().int().min(0).optional(),
  })).min(1).max(12),
});
export type EpisodeSuggestion=z.infer<typeof episodeSuggestion>;
const edit={id,expected:version};
const page={before:version.optional(),limit:z.number().int().min(1).max(50).default(12)};
// Only an explicit point or receipt may locate older material outside the
// recent window. It cannot override a pin, an active filter or a grant.
const locate=z.enum(['memories','withEvents']).optional();
const graphView=z.discriminatedUnion('kind',[
  z.strictObject({kind:z.literal('browse'),nodeId:id.optional(),query:safeText(128).optional(),before:version.optional()}),
  z.strictObject({kind:z.literal('point'),id,locate,afterLink:z.strictObject({at:version,seq:version}).optional()}),
  z.strictObject({kind:z.literal('trace'),recallId:id,nodeId:id,locate}),
]);
export const managementSchema=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('status')}),
  z.strictObject({action:z.literal('graph'),view:graphView,spaceId:id.optional(),memoryType:id.optional(),
    window:z.array(z.strictObject({id,updatedAt:version})).max(2000)
      .refine(a=>a.length===new Set(a.map(x=>x.id)).size,'Duplicate graph node.')}),
  z.strictObject({action:z.literal('choiceReplay')}),
  z.strictObject({action:z.literal('indexCues'),expected:version,limit:z.number().int().min(1).max(64).default(16)}),
  z.strictObject({action:z.literal('configure'),expected:version,enabled:z.boolean(),capture:z.boolean(),semantic:z.boolean().optional(),
    hops:z.number().int().min(0).max(2),halfLifeDays:z.number().int().min(0).max(3650)}),
  z.strictObject({action:z.literal('list'),...page,state:z.enum(['all','pending','active','stale','retired']).default('all'),
    fields:z.enum(['all','proposed','defined']).optional(),
    nodeId:id.optional(),receipt:id.optional(),linkFrom:id.optional(),query:safeText(128).optional()}),
  z.strictObject({action:z.literal('detail'),id}),
  z.strictObject({action:z.literal('defineField'),...edit,field:fieldSchema,
    previous:z.number().int().nonnegative(),confirmed:z.literal(true)}),
  z.strictObject({action:z.literal('revokeField'),...edit,key:fieldKey,previous:z.number().int().nonnegative(),confirmed:z.literal(true)}),
  z.strictObject({action:z.literal('record'),...info,key:id,kind:z.enum(['experience','rule','skill','exception']).default('experience'),
    members:z.array(pin).min(1).max(12)}),
  z.strictObject({action:z.literal('review'),...edit,decision:z.enum(['approve','retire','rebind','forget']),
    cues:info.cues.optional(),reason:reason.optional(),conditions:situationSchema.optional(),members:z.array(pin).min(1).max(12).optional()}),
  z.strictObject({action:z.literal('link'),from:id,to:id,fromVersion:version,toVersion:version,
    reason,prior:z.number().positive().max(1),conditions:situationSchema.optional(),
    relation:z.enum(['recall','followup','revision','exception','counterexample']).default('recall')}),
  z.strictObject({action:z.literal('reviewLink'),...edit,decision:z.enum(['approve','retire']),reason:reason.optional(),
    prior:z.number().positive().max(1).optional(),conditions:situationSchema.optional()}),
  z.strictObject({action:z.literal('receipt'),recallId:id}),
  z.strictObject({action:z.literal('forgetEnvironment'),recallId:id,confirmed:z.literal(true)}),
  z.strictObject({action:z.literal('rate'),recallId:id,nodeId:id,vote:z.enum(['helped','harmed']),confirmed:z.literal(true)}),
  z.strictObject({action:z.literal('withdraw'),voteId:id}),
  z.strictObject({action:z.literal('resetWeights'),...edit,confirmed:z.literal(true)}),
  z.strictObject({action:z.literal('purge'),expected:version,confirmed:z.literal(true)}),
]);
export type EpisodeCommand=z.input<typeof managementSchema>;
export type Command=z.output<typeof managementSchema>;

/** Sparse, local cue vectors. A separate vector for each occurrence prevents
 * joining a context from one experience to a symptom from another one. */
export function tokens(text:string){
  const words=new Set<string>();
  for(const [word] of text.normalize('NFKC').toLowerCase().matchAll(
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])[\p{L}\p{N}\p{M}])+|\p{Extended_Pictographic}/gu)){
    if(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(word)){
      const units=[...word];
      if(units.length===1)words.add(word);
      for(let i=1;i<units.length&&words.size<512;i++)words.add(units[i-1]+units[i]);
    }else if(word.length<=128)words.add(word);
    if(words.size>=512)break;
  }
  return words;
}
export function similarity(a:Set<string>,b:Set<string>){
  if(!a.size||!b.size)return 0;
  let matched=0;
  for(const t of a)if(b.has(t))matched++;
  return matched/Math.sqrt(a.size*b.size);
}
export function entrances(texts:string[]){
  return [...new Set(texts.filter(Boolean))].map(tokens).filter(a=>a.size);
}
export function relevance(vectors:Set<string>[],terms:Set<string>){
  let result=0;
  for(const v of vectors){
    const cos=similarity(v,terms);
    if(!cos)continue;
    const coverage=cos*Math.sqrt(terms.size/v.size);
    result=Math.max(result,Math.min(1,(coverage+cos)/2));
  }
  return result;
}
export function taskContext(fence:string,facts:Situation,scope:string){
  return digest([fence,scope,conditions(facts)]);
}
export function adjusted(prior:number,votes:{vote:number;created_at:number}[],halfLifeDays:number,now:number){
  let good=0,mass=0;
  for(const row of votes){
    const weight=halfLifeDays?2**(-Math.max(0,now-row.created_at)/(halfLifeDays*86400000)):1;
    mass+=weight;
    if(row.vote===1)good+=weight;
  }
  return (2*prior+good)/(2+mass);
}
