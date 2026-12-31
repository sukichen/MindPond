import type {Database} from 'sqlite';
import {OPEN_SESSION_SQL} from './domain.js';
import {digest} from './growth.js';
import {MindPondError} from './errors.js';
import {situationSchema} from './episodes/model.js';
import {contextJoin,localText} from './usage-context.js';

type ContextRow={seq:number;recallId:string;createdAt:number;channel:string;
  sessionId:string|null;sessionSource:string|null;input:string|null;focus:string|null;
  situation:string|null;runId:string|null;hostId:string|null;reported:string|null};
const reportLimit=8;
const lastTask=`(SELECT p.payload->>'task' FROM memory_use_reports p
  WHERE p.recall_id=r.id ORDER BY p.created_at DESC,p.rowid DESC LIMIT 1)`;
const calls=`FROM memory_usage_items c JOIN memory_recalls r ON r.id=c.recall_id ${contextJoin}`;
// Reuse the existing receipt, never create a parallel store of conditions.
// The context join excludes closed and forgotten sessions, even on old reads.
const situation=`CASE WHEN x.seq IS NOT NULL THEN
  (SELECT l.scope->'situation' FROM episode_reads l WHERE l.id=r.id) END`;
function scene(value?:string|null){
  const parsed=value&&situationSchema.safeParse(JSON.parse(value));
  return parsed&&parsed.success&&parsed.data.length?parsed.data:undefined;
}
export function overviewContext({situation,example}:{situation?:string|null;example?:string|null}){
  const sample=example?JSON.parse(example):undefined;
  return {situation:scene(situation),example:sample&&{disposition:sample.disposition,reason:localText(sample.reason,140)}};
}
const callColumns=`c.seq,r.id recallId,r.created_at createdAt,c.channel,
  x.session_id sessionId,x.session_source sessionSource,x.input,x.focus,r.run_id runId,r.host_id hostId,
  ${lastTask} reported,${situation} situation`;
// A report may survive deletion of the original. Never turn it into a
// searchable side channel for a closed session or an unavailable result.
const visibleDecision=`f.recall_id=r.id AND f.disposition IN ('rejected','used') AND f.reason<>''
  AND n.layer<>'L0' AND n.dimension<>'event' AND ${OPEN_SESSION_SQL}
  AND EXISTS(SELECT 1 FROM json_each(r.result_ids) j
    WHERE CASE j.type WHEN 'object' THEN j.value->>'id' WHEN 'text' THEN j.value END=n.id)`;
export const summaryColumns=`x.session_id sessionId,x.session_source sessionSource,
  (SELECT CASE WHEN w.verdict IS NOT NULL THEN w.verdict
      WHEN w.invalidated OR coalesce(CASE WHEN w.grant_revision<0 THEN t.expires ELSE m.expires END,0)<=?
      THEN 'stale' ELSE 'pending' END FROM memory_usage_reviews w
    LEFT JOIN memory_usage_review_targets t ON t.review_id=w.id
    LEFT JOIN memory_curator m ON m.id=1 AND m.revision=w.grant_revision WHERE w.recall_id=r.id) curator,
  x.focus->>'id' taskId,substr(COALESCE(x.input->>'task',x.focus->>'title'),1,160) taskTitle,
  substr(COALESCE(x.input->>'query',x.input->>'task',x.input->>'nodeId'),1,160) prompt,
  ${lastTask} reportedTask,${situation} situation,
  CASE WHEN x.seq IS NOT NULL THEN (
    SELECT json_object('disposition',f.disposition,'reason',f.reason)
    FROM memory_recall_feedback f JOIN nodes n ON n.id=f.memory_id
    WHERE ${visibleDecision}
    ORDER BY f.disposition='rejected' DESC,f.created_at DESC,f.memory_id LIMIT 1) END example`;

export function contextSearch(term:string){
  // Match literal values, never JSON keys. The first group was masked at
  // capture. Legacy identifiers and reports need a second check against
  // the fields visible in detail, before counting or paginating a match.
  const fields=['x.session_id',"x.input->>'query'","x.input->>'task'","x.input->>'nodeId'",
    "x.focus->>'title'","x.focus->>'id'","x.focus->>'uid'","x.focus->>'runId'",'r.id'];
  const match=(field:string)=>`instr(lower(${field}),lower(?))>0`;
  const sql=`CASE WHEN ${fields.map(match).join(' OR ')}
      OR EXISTS(SELECT 1 FROM json_each(x.input,'$.queries') q WHERE ${match('q.value')})
      OR EXISTS(SELECT 1 FROM json_each(${situation}) s
        WHERE ${match("s.value->>'key'")} OR ${match("s.value->>'value'")}) THEN 1
    WHEN ${match('r.run_id')} OR ${match('r.host_id')}
      OR EXISTS(SELECT 1 FROM memory_use_reports p WHERE p.recall_id=r.id AND ${match("p.payload->>'task'")})
      OR (x.seq IS NOT NULL AND EXISTS(SELECT 1 FROM memory_recall_feedback f
        WHERE f.recall_id=r.id AND ${match('f.reason')})) THEN 2
    ELSE 0 END`;
  const lower=term.toLowerCase();
  const visible=async(db:Database,ids:string[])=>{
    const matched=new Set<string>();
    if(!ids.length)return matched;
    // One bounded lookup per batch. Never put unmasked identifiers or
    // report bodies on the list rows, including when every match is hidden.
    const candidates=await db.all<Array<{id:string;run:string|null;host:string|null;task:string|null}>>(`
      SELECT r.id,r.run_id run,r.host_id host,p.payload->>'task' task FROM memory_recalls r
      LEFT JOIN memory_use_reports p ON p.rowid IN (
        SELECT rowid FROM memory_use_reports WHERE recall_id=r.id ORDER BY created_at DESC,rowid DESC LIMIT ${reportLimit})
      WHERE r.id IN (SELECT value FROM json_each(?))`,[JSON.stringify(ids)]);
    const contains=(value:unknown,n:number)=>localText(value,n)?.toLowerCase().includes(lower);
    for(const {id,run,host,task} of candidates)
      if(contains(run,256)||contains(host,256)||contains(task,1000))matched.add(id);
    const remaining=ids.filter(id=>!matched.has(id));
    if(remaining.length){
      // Start from the bounded receipt page, not all decisions sharing
      // a disposition. A search may have many masked candidates.
      const decisions=await db.all<{id:string;reason:string}[]>(`SELECT r.id,f.reason ${calls}
        CROSS JOIN memory_recall_feedback f ON f.recall_id=r.id JOIN nodes n ON n.id=f.memory_id
        WHERE x.seq IS NOT NULL AND r.id IN (SELECT value FROM json_each(?))
          AND ${visibleDecision} AND ${match('f.reason')}`,[JSON.stringify(remaining),term]);
      for(const {id,reason} of decisions)if(contains(reason,600))matched.add(id);
    }
    return matched;
  };
  return {sql,params:fields.concat('queries','key','value','run','host','task','reason').map(()=>term),visible};
}
function context(row:ContextRow){
  const input=row.input?JSON.parse(row.input):null,conditions=scene(row.situation);
  if(input&&conditions)input.situation=conditions;
  return {input,focus:row.focus?JSON.parse(row.focus):null,
    sessionId:row.sessionId,sessionSource:row.sessionSource,
    runId:localText(row.runId,256),hostId:localText(row.hostId,256)};
}

export async function readUsageContext(db:Database,id:string){
  const row=await db.get<ContextRow>(`SELECT ${callColumns} ${calls} WHERE r.id=?`,[id]);
  if(!row)return null;
  const tasks=await db.all<Array<{task:string;outcome:string;createdAt:number}>>(`
    SELECT payload->>'task' task,payload->>'outcome' outcome,created_at createdAt
    FROM memory_use_reports WHERE recall_id=? ORDER BY created_at DESC,rowid DESC LIMIT ${reportLimit+1}`,[id]);
  return {...context(row),createdAt:row.createdAt,channel:row.channel,
    tasks:tasks.slice(0,reportLimit).map(t=>({...t,task:localText(t.task,1000)})),moreTasks:tasks.length>reportLimit};
}

// A receipt is the only selector. Never accept a session ID or file path
// as a capability. The external/native namespace cannot be used to read L0.
export async function sessionEvidence(db:Database,id:string){
  const root=await db.get<{seq:number;key:string;domain:string|null;scenes:string|null;uid:string|null;run:string|null}>(`
    SELECT c.seq,x.partition_key key,x.session_domain AS domain,x.scenes,x.focus->>'uid' uid,x.focus->>'runId' run
    ${calls} WHERE r.id=?`,[id]);
  if(!root?.key)throw new MindPondError('not_found','这条回执没有可查阅的会话。');
  const neighbours=async(before:boolean)=>db.all<ContextRow[]>(`
    SELECT ${callColumns} ${calls} WHERE x.partition_key=? AND c.seq${before?'<':'>'}?
    ORDER BY c.seq ${before?'DESC':'ASC'} LIMIT 4`,[root.key,root.seq]);
  const earlier=(await neighbours(true)).reverse(),later=await neighbours(false);
  const timeline=[...earlier,...later].map(row=>{
    const {input,focus}=context(row);
    // Only use the execution recorded by the task registry. Neither free text,
    // an agent-supplied run ID nor proximity in a chat establishes task identity.
    const relation=!root.uid||!focus?.uid?'unknown':root.uid!==focus.uid?'other_task':
      !root.run&&!focus.runId?'same_task':!root.run||!focus.runId?'unknown':
      root.run===focus.runId?'same_run':'other_run';
    return {recallId:row.recallId,createdAt:row.createdAt,channel:row.channel,before:row.seq<root.seq,relation,
      query:localText(input?.query??input?.nodeId,320),task:localText(input?.task??focus?.title??row.reported,240)};
  });
  const scenes=root.domain&&root.scenes?await db.all<Array<{createdAt:number;text:string}>>(`
    SELECT n.created_at createdAt,substr(n.content,1,3000) text FROM json_each(?) p
    JOIN nodes n ON n.id=p.value->>'id' AND n.updated_at=p.value->>'version'
    WHERE n.domain_kind='session' AND n.domain_id=? AND n.layer='L0' AND n.superseded_by IS NULL
      AND ${OPEN_SESSION_SQL} ORDER BY p.key DESC`,[root.scenes,root.domain]):[];
  return {timeline,scenes:scenes.map(s=>({...s,text:localText(s.text,600)}))};
}

type EntryRow={id:string|null;reviewSpace:string|null;version:number|null;depth:number|null;disposition:string|null;reason:string|null;changed:number|null;raw:number;
  content:string|null;shown:string|null;summaryHash:string|null;representation:string|null;slot:number};
// Resolve the delivered representation against the unchanged, readable
// original. Never substitute today's body for a vanished or edited version.
export async function deliveryEntries(db:Database,recallId:string){
  // Early receipts can contain a bare ID. Preserve its position and link
  // without interpreting the ID as JSON or assuming a version and path.
  const rows=await db.all<EntryRow[]>(`WITH delivered AS (
      SELECT r.id recall_id,j.key,CASE j.type WHEN 'object' THEN j.value
        WHEN 'text' THEN json_object('id',j.value) ELSE '{}' END value
      FROM memory_recalls r,json_each(r.result_ids) j WHERE r.id=?
    ) SELECT n.id,j.key slot,j.value->>'depth' depth,
      CASE WHEN n.updated_at=j.value->>'updatedAt' AND n.domain_kind='personal' AND n.layer<>'L0'
          AND n.dimension<>'event' AND n.superseded_by IS NULL
          AND EXISTS (SELECT 1 FROM memory_memberships m WHERE m.memory_id=n.id AND m.active=1)
          AND NOT EXISTS (SELECT 1 FROM role_knowledge_copies cp WHERE cp.copy_id=n.id AND cp.origin LIKE 'Clone dispatch %')
        THEN coalesce(
          (SELECT 'role:'||ns.role_id FROM memory_role_namespaces ns JOIN character_roles a ON a.id=ns.role_id
            WHERE ns.domain_id=n.domain_id AND a.state='active'),
          (SELECT 'office:'||ns.office_id FROM memory_office_namespaces ns JOIN offices o ON o.id=ns.office_id
            WHERE ns.domain_id=n.domain_id AND o.state='active')) END reviewSpace,
      CASE WHEN n.updated_at=j.value->>'updatedAt' THEN n.updated_at END version,
      f.disposition,f.reason,j.value->>'shown' shown,j.value->>'summaryHash' summaryHash,
      j.value->>'representation' representation,
      CASE WHEN n.layer='L0' OR n.dimension='event' THEN 1 ELSE 0 END raw,
      CASE WHEN j.value->>'updatedAt' IS NULL THEN NULL WHEN n.updated_at=j.value->>'updatedAt' THEN 0 ELSE 1 END changed,
      CASE WHEN n.updated_at=j.value->>'updatedAt' THEN
        CASE WHEN json_array_length(j.value,'$.shown')>0 THEN n.content
             WHEN j.value->>'representation'='full' THEN substr(n.content,1,600) END END content
    FROM delivered j
    LEFT JOIN nodes n ON n.id=j.value->>'id' AND ${OPEN_SESSION_SQL}
    LEFT JOIN memory_recall_feedback f ON f.recall_id=j.recall_id AND f.memory_id=j.value->>'id'
    ORDER BY j.key`,[recallId]);
  // An observation may describe the working context even without a formal
  // improvement signal. Respect the same current visibility as its memory.
  // Keep fit and context attached to the same observation. Never infer
  // applicability from the disposition or the outcome of the whole task.
  type Observation={id:string;context:string|null;fit:string|null;checkedAction:string|null};
  const contexts=new Map<string,Observation>();
  if(rows.some(r=>r.id&&r.disposition)){
    const observations=await db.all<Observation[]>(`SELECT o.value->>'memoryId' id,o.value->>'context' context,
      o.value->>'fit' fit,o.value->>'checkedAction' checkedAction
      FROM memory_use_reports p,json_each(p.payload,'$.observations') o
      WHERE p.recall_id=? AND (o.value->>'context' IS NOT NULL OR o.value->>'fit' IS NOT NULL)
      ORDER BY p.created_at DESC,p.rowid DESC LIMIT 64`,[recallId]);
    for(const o of observations)if(!contexts.has(o.id))contexts.set(o.id,o);
  }
  const summaries=new Map<string,string>();
  if(rows.some(r=>r.summaryHash&&r.id&&r.changed===0)){
    const items=await db.all<Array<{id:string;summary:string}>>(`SELECT a.memory_id id,s.summary
      FROM memory_anchors a JOIN memory_anchor_summaries s ON s.anchor_id=a.id
      WHERE a.memory_id IN (SELECT value FROM json_each(?))`,
      [JSON.stringify(rows.filter(r=>r.summaryHash&&r.id&&r.changed===0).map(r=>r.id))]);
    for(const s of items)summaries.set(s.id+':'+digest(s.summary),s.summary);
  }
  return rows.map(({id,slot,content,shown,summaryHash,reason,representation,...rest})=>{
    const offsets:[number,number][]=shown?JSON.parse(shown):[];
    const form=representation??(offsets.length?'excerpts':'unknown');
    const preview=form==='summary'?summaries.get(id+':'+summaryHash):
      form==='excerpts'?offsets.map(([start,n])=>content?.slice(start,start+n)).filter(Boolean).join(' … '):
      form==='full'?content:undefined;
    const report=id?contexts.get(id):undefined;
    const checkedAction=report?.fit&&localText(report.checkedAction,96);
    return {id,...rest,position:slot+1,representation:form,
      preview:localText(preview,280),reason:id?localText(reason,600):undefined,
      ...(report?.fit?{fit:report.fit}:{}),...(checkedAction?{checkedAction}:{}),
      context:localText(report?.context,600)};
  });
}
