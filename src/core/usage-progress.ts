import type {Database} from 'sqlite';
import {contextJoin,evidenceFields} from './usage-context.js';
import type {deliveryEntries} from './usage-evidence.js';

type Field=typeof evidenceFields[number];
type Stamp={id:string;updatedAt?:number;contentHash?:string;representation?:string};
type Row={seq:number;partition:string;scope:string;uid:string|null;run:string|null;ambiguous:number|null;
  results:string;fields:string|null};
type Observation={stamp:Stamp;fields?:Field[]};
type Entries=Awaited<ReturnType<typeof deliveryEntries>>;

// The management screen can compare delivery records. It cannot observe the
// model's working context, the order it read parallel responses, or usefulness.
// Never join on a prompt, a user-supplied task label or an external chat ID.
const select=`SELECT x.seq,x.partition_key AS partition,c.scope_hash AS scope,
  x.focus->>'uid' uid,x.focus->>'runId' run,x.focus->>'ambiguous' ambiguous,
  r.result_ids results,x.evidence_fields fields
  FROM memory_usage_items c JOIN memory_recalls r ON r.id=c.recall_id ${contextJoin}`;

function parse(value:string|null):unknown{
  if(value)try{return JSON.parse(value);}catch{/* Unknown is not an empty list. */}
}

function observations(row:Row):Observation[]|undefined{
  const stamps=parse(row.results);
  if(!Array.isArray(stamps)||!stamps.every(s=>typeof s==='string'||typeof s?.id==='string'))return;
  const fields=parse(row.fields);
  return stamps.map((s,i)=>{
    const stamp=typeof s==='string'?{id:s}:s;
    // A legacy receipt is not evidence that a field was absent.
    const names=Array.isArray(fields)&&fields.length===stamps.length?fields[i]:undefined;
    const known=Array.isArray(names)&&names.every(k=>evidenceFields.includes(k));
    return {stamp,fields:known?evidenceFields.filter(k=>names.includes(k)):undefined};
  });
}

function compare(current:Observation,history:Observation[]){
  const {stamp,fields}=current;
  if(!history.length)return {text:'first'};
  const last=history[0].stamp;
  if(!Number.isSafeInteger(last.updatedAt))return;
  if(stamp.updatedAt!==last.updatedAt)return {text:'version'};
  if(!stamp.contentHash)return;
  const same=history.filter(({stamp:s})=>s.updatedAt===stamp.updatedAt&&s.contentHash===stamp.contentHash);
  if(!same.length||same[0].stamp!==last||same.some(o=>!['summary','excerpts','full'].includes(o.stamp.representation??'')))return;
  const added=fields&&same.every(o=>o.fields)
    ?fields.filter(k=>!same.some(o=>o.fields!.includes(k))):undefined;
  let text='partial';
  if(same.some(o=>o.stamp.representation==='full')){
    text=stamp.representation==='full'?'sameFull':'afterFull';
  }else if(stamp.representation==='full'){
    text='toFull';
  }
  // A summary can carry extra quotes. Matching summary hashes or some of
  // the recorded offsets is insufficient proof of identical selections.
  return {text,...(added?.length?{added}:{})};
}

/** Bounded operator-only comparison. No extra reads on the recall path.
 * Restrict output to positions the current detail can still show and
 * never return prior identities, versions, hashes, source values or text. */
export async function readProgress(db:Database,id:string,entries:Entries){
  const visible=entries.filter(e=>e.id&&e.version!=null&&!e.raw&&e.preview&&e.preview!=='〔已隐藏疑似凭据〕');
  if(!visible.length||process.env.MINDPOND_USAGE_CONTEXT==='off')return;
  const root=await db.get<Row>(select+' WHERE r.id=?',[id]);
  if(!root?.partition||root.ambiguous)return;
  const earlier=await db.all<Row[]>(select+` WHERE x.partition_key=? AND x.seq<?
    ORDER BY x.seq DESC LIMIT 4`,[root.partition,root.seq]);
  const seen=new Map<string,Observation[]>();
  let count=0;
  for(const row of earlier){
    // Do not skip a boundary and resurrect an earlier execution.
    if(row.ambiguous||row.scope!==root.scope||row.uid!==root.uid||row.run!==root.run)break;
    const previous=observations(row);
    if(!previous)break;
    count++;
    for(const prior of previous){
      const old=seen.get(prior.stamp.id)??[];
      old.push(prior);
      seen.set(prior.stamp.id,old);
    }
  }
  if(!count)return;
  const current=observations(root);
  if(!current)return;
  const items=visible.flatMap(({id,version,position})=>{
    const entry=current[position-1];
    if(entry?.stamp.id!==id||entry.stamp.updatedAt!==version||
       !['summary','excerpts','full'].includes(entry.stamp.representation??''))return [];
    const result=compare(entry,seen.get(entry.stamp.id)??[]);
    return result?[{position,...result}]:[];
  });
  if(!items.length)return;
  return {count,basis:root.run?'run':root.uid?'task':'session',items};
}

/** The opt-in list shows the same comparison as detail without positions,
 * field names, historical identities or any per-result text. */
export function rereadSummary(progress:Awaited<ReturnType<typeof readProgress>>){
  if(!progress)return;
  const {basis,count,items}=progress;
  const repeats=items.filter(item=>item.text!=='first');
  if(!repeats.length)return;
  const forms:Record<string,number>={};
  for(const row of repeats)forms[row.text]=(forms[row.text]??0)+1;
  return {basis,count,forms,withAdded:repeats.filter(item=>item.added?.length).length};
}
