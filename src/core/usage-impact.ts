import type {Database} from 'sqlite';
import {z} from 'zod';
import {MindPondError} from './errors.js';
import {contextJoin} from './usage-context.js';
import {deliveryEntries} from './usage-evidence.js';

// Local operator observations only. A use is not a memory classification,
// a vote for a graph edge, an agent decision or a task assessment.
const purposes=['skill','knowledge','history','environment','preference','rule'] as const;
export const purposeSchema=z.enum(purposes);
type Purpose=typeof purposes[number];
export const impactOptions:Record<Purpose,{label:string;check:string}>={
  skill:{label:'经验技巧',check:'更快解决，还是多了返工？'},
  knowledge:{label:'知识复用',check:'省去了哪些重复调查？'},
  history:{label:'历史接续',check:'接对了上次的进度和决定吗？'},
  environment:{label:'适应环境',check:'工具、路径和版本选对了吗？'},
  preference:{label:'用户偏好',check:'符合这位用户当下的要求吗？'},
  rule:{label:'规则约定',check:'遵守了约定，也认出了例外吗？'}
};
export const impactRequest=z.strictObject({
  action:z.literal('impact'),recallId:z.string().uuid(),memoryId:z.string().min(1).max(256),
  version:z.number().int().safe().nonnegative(),expected:z.number().int().safe().nonnegative(),
  purpose:purposeSchema,value:z.enum(['helped','problem','clear'])
});
type Request=z.infer<typeof impactRequest>;
type Marks=Partial<Record<Purpose,'helped'|'problem'>>;
type Entry=Awaited<ReturnType<typeof deliveryEntries>>[number];
type Row={id:string;version:number;revision:number|null;marks:string|null};
const stale=()=>new MindPondError('stale_version','检索、来源版本或作用记录已变化。请重新打开这条检索核对。');

// The context is the lifetime boundary. Do not copy body, query, identity,
// task or session. Keep the revision after clearing to reject stale tabs.
export const currentImpact=`n.domain_kind<>'session' AND n.layer<>'L0' AND n.dimension<>'event'
  AND n.superseded_by IS NULL`;
const marked=`FROM memory_usage_impacts u JOIN nodes n ON n.id=u.memory_id AND n.updated_at=u.version
  WHERE u.seq=x.seq AND u.marks<>'{}' AND `+currentImpact;
export const hasImpacts='EXISTS(SELECT 1 '+marked+')';
export const hasPurpose="EXISTS(SELECT 1 "+marked+" AND EXISTS(SELECT 1 FROM json_each(u.marks) p WHERE p.key=?))";
export const impactSummary="(SELECT json_group_array(json(u.marks)) "+marked+")";

// Revalidate the original receipt, not just a memory ID supplied by the UI.
// No legacy ID-only results, L0, changed or closed sources. If only the
// delivered summary disappears, let its owner withdraw a previous mark.
export async function itemImpacts(db:Database,recallId:string,entries:Entry[],retryClear=false){
  const pinned=entries.filter(e=>e.id&&e.version!=null&&!e.raw);
  const ids=pinned.map(e=>e.id);
  if(!ids.length)return [];
  const available=new Set(pinned.filter(e=>e.preview&&e.preview!=='〔已隐藏疑似凭据〕').map(e=>e.id));
  const rows=await db.all<Row[]>(`SELECT n.id,n.updated_at version,u.revision,u.marks
    FROM memory_usage_items c `+contextJoin+`
    JOIN nodes n ON n.id IN (SELECT value FROM json_each(?))
    LEFT JOIN memory_usage_impacts u ON u.seq=x.seq AND u.memory_id=n.id AND u.version=n.updated_at
    WHERE c.recall_id=? AND x.seq IS NOT NULL AND `+currentImpact,[JSON.stringify(ids),recallId]);
  return rows.flatMap(r=>{
    const withdrawOnly=!available.has(r.id);
    if(withdrawOnly&&(!r.marks||(!retryClear&&r.marks==='{}')))return [];
    return [{id:r.id,version:r.version,revision:r.revision??0,marks:JSON.parse(r.marks??'{}') as Marks,
      ...(withdrawOnly?{withdrawOnly:true}:{})}];
  });
}

// Run under the management write transaction. Repeating a completed request
// is safe, including after a lost response. A conflicting edit needs a reread.
export async function setImpact(db:Database,q:Request){
  const entries=await deliveryEntries(db,q.recallId);
  const current=(await itemImpacts(db,q.recallId,entries,q.value==='clear')).find(r=>r.id===q.memoryId&&r.version===q.version);
  if(!current||(current.withdrawOnly&&q.value!=='clear'))throw stale();
  const {marks,revision}=current;
  const value=q.value==='clear'?undefined:q.value;
  if(q.expected===revision-1&&marks[q.purpose]===value)return current;
  if(q.expected!==revision)throw stale();
  if(marks[q.purpose]===value)return current;
  if(value)marks[q.purpose]=value;
  else delete marks[q.purpose];
  const result=await db.run(`INSERT INTO memory_usage_impacts(seq,memory_id,version,revision,marks)
    VALUES((SELECT seq FROM memory_usage_items WHERE recall_id=?),?,?,?,?)
    ON CONFLICT(seq,memory_id) DO UPDATE SET revision=excluded.revision,marks=excluded.marks
    WHERE version=excluded.version AND revision=excluded.revision-1`,
    [q.recallId,current.id,current.version,revision+1,JSON.stringify(marks)]);
  if(result.changes!==1)throw stale();
  return {...current,revision:revision+1};
}

export function summarizeImpacts(raw:string):{helped:string[];problem:string[]}|undefined{
  const groups:Marks[]=JSON.parse(raw);
  if(!groups.length)return;
  const labels=(value:'helped'|'problem')=>purposes.filter(k=>groups.some(g=>g[k]===value)).map(k=>impactOptions[k].label);
  return {helped:labels('helped'),problem:labels('problem')};
}

// Personal use does not require deep task tracking. Count distinct current
// originals, never estimated tasks, across the same UTC bins as learning.
// Conflicting observations remain visible in both columns.
export async function impactHistory(db:Database,start:number,now:number,span:number){
  const rows=await db.all<{i:number;purpose:Purpose;helped:number;problem:number}[]>(`
    SELECT CAST((r.created_at-?)/? AS INTEGER) i,p.key purpose,
      COUNT(DISTINCT u.memory_id) FILTER (WHERE p.value='helped') helped,
      COUNT(DISTINCT u.memory_id) FILTER (WHERE p.value='problem') problem
    FROM memory_usage_impacts u JOIN memory_usage_items c ON c.seq=u.seq
    JOIN memory_recalls r ON r.id=c.recall_id `+contextJoin+`
    JOIN nodes n ON n.id=u.memory_id AND n.updated_at=u.version
    JOIN json_each(u.marks) p
    WHERE r.created_at BETWEEN ? AND ? AND x.seq IS NOT NULL AND `+currentImpact+`
    GROUP BY 1,2`,[start,span,start,now]);
  return purposes.flatMap(purpose=>{
    const data=rows.filter(r=>r.purpose===purpose);
    if(!data.length)return [];
    const counts=Array.from({length:4},(_,i)=>{
      const row=data.find(r=>r.i===i);
      return row?{helped:row.helped,problem:row.problem}:null;
    });
    return [{purpose,label:impactOptions[purpose].label,counts}];
  });
}
