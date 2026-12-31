import {AsyncLocalStorage} from 'node:async_hooks';
import type {TrustedCallContext} from './trust.js';
import type {Database} from 'sqlite';
import {resolveReadDomains} from './domain.js';
import type {MemoryQuery} from './graph-types.js';
import {digest} from './growth.js';

type Origin={
  chat?:{source:'opencode'|'codex';id:string};
  fence:string;
  subject?:string;
  binding?:{roleId:string;bindingId:string;bindingEpoch:number;officeIds:string[]};
  workspace?:string;
  // Request-local callback only. Never serialize a caller or derive an
  // observer from a tool argument, a parent receipt or a user-supplied run ID.
  onDelivery?:(receipt:string,rows:readonly {id:string;updatedAt:number}[],receiptRun?:string)=>Promise<void>;
};
export type RecallIntent={task?:string;guidedTaskId?:string};

// Transport-only context, never merged into search arguments, identity,
// access domains, usage scope or pagination. Multiplexed calls stay isolated.
const origin=new AsyncLocalStorage<Origin>();
export function withRecallOrigin<T>(value:Origin,run:()=>T){return origin.run(value,run);}
export function roleDelivery(hostId?:string){
  const current=origin.getStore();
  if(current?.binding&&hostId==='agent:'+current.binding.roleId)return current.onDelivery;
}
export function searchBinding(){
  const source=origin.getStore();
  return source?.binding?{...source.binding,workspace:source.workspace}:undefined;
}

// A role can learn from earlier tasks, but cannot borrow a different
// principal's decisions just because both can read the same documents.
export function recallSubject(){
  const v=origin.getStore();
  return digest(v?[v.subject??v.fence]:['embedded']);
}

export function trustedOrigin(transport:'http'|'host',t:TrustedCallContext):Origin{
  const actor=[transport,t.principal,t.agentId,t.roleId,!!t.operator];
  return {subject:JSON.stringify(actor),
    fence:JSON.stringify([...actor,t.credentialId,t.connectionId,t.runtimeId,t.nativeChatId,t.sessionId,
      t.roleBindingId,t.roleBindingEpoch,t.workSessionId,t.assignmentId,t.bindingRevision])};
}

// An opaque transport binding for following a recall. Never trust a chat
// label supplied as a tool argument, and never use it as a domain grant.
export function recallFence(){
  const v=origin.getStore();
  return digest(v?[v.fence,v.chat??null,v.binding??null]:['embedded']);
}

export const usageContextSchema=`
  CREATE TABLE IF NOT EXISTS memory_usage_context(
    seq INTEGER PRIMARY KEY REFERENCES memory_usage_items(seq) ON DELETE CASCADE,
    input TEXT NOT NULL, session_source TEXT, session_id TEXT, session_domain TEXT,
    partition_key TEXT, focus TEXT, scenes TEXT, evidence_fields TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_usage_context_session ON memory_usage_context(partition_key,seq);
  CREATE INDEX IF NOT EXISTS idx_usage_context_domain ON memory_usage_context(session_domain);
`;

// Suppress the whole field for common credential forms. This is a backstop,
// not a general classifier for sensitive data. No raw protocol arguments.
export function localText(value:unknown,max=2000){
  if(typeof value!=='string'||!value.trim())return undefined;
  const s=value.trim();
  if(/-----BEGIN [A-Z ]*PRIVATE KEY-----|\bbearer\s+\S{8,}|\b(?:ark-[\w-]{16,}|sk-[\w-]{16,}|gh[pousr]_[\w]{16,}|github_pat_\w{16,}|AKIA[A-Z0-9]{16})|(?:password|passwd|secret|api[_-]?key|token|authorization|cookie|密码|密钥)["']?\s*[:=：]\s*\S|:\/\/[^\s/:@]+:[^\s/@]+@/i.test(s))
    return '〔已隐藏疑似凭据〕';
  if(s.length<=max)return s;
  return s.slice(0,max).replace(/[\uD800-\uDBFF]$/,'')+'…〔节选〕';
}
function labels(value:unknown){
  if(Array.isArray(value))return value.slice(0,16).map(v=>localText(v,128)).filter(Boolean);
  return localText(value,128);
}

async function focusAtDelivery(db:Database,b:NonNullable<Origin['binding']>,guided?:string){
  // A guided resume names its actual task. Otherwise require exactly one
  // active execution for this live binding and recording window. A title
  // describes the active work; it is not proof that the query was relevant.
  const rows=await db.all<Array<{uid:string;id:string;title:string;office:string|null;runId:string|null}>>(`
    SELECT t.uid,COALESCE(g.id,c.id) id,COALESCE(g.title,c.payload->>'title') title,
      COALESCE(g.office_id,c.scope) office,r.id runId
    FROM role_bindings b JOIN task_recording_policy p ON p.id=1 AND p.mode<>'off'
    ${guided?`JOIN task_registry t ON t.guided_id=?
      LEFT JOIN task_runs r ON r.uid=t.uid AND r.binding_id=b.id AND r.binding_epoch=b.epoch
        AND r.state='active' AND r.policy_revision=p.revision AND r.role_id=b.role_id`:
      `JOIN task_runs r ON r.binding_id=b.id AND r.binding_epoch=b.epoch AND r.role_id=b.role_id
        AND r.state='active' AND r.policy_revision=p.revision
      JOIN task_registry t ON t.uid=r.uid`}
    LEFT JOIN office_guided_tasks g ON g.id=t.guided_id AND g.owner_id=b.role_id
    LEFT JOIN role_continuity_tasks c ON c.id=t.task_id AND c.role_id=t.role_id AND c.role_id=b.role_id
    WHERE b.id=? AND b.epoch=? AND b.role_id=? AND b.state='active' LIMIT 2`,
    [...(guided?[guided]:[]),b.bindingId,b.bindingEpoch,b.roleId]);
  if(rows.length>1)return {ambiguous:true};
  const row=rows[0];
  if(!row?.id||row.office&&!b.officeIds.includes(row.office))return;
  return {id:row.id,uid:row.uid,title:localText(row.title,200),runId:row.runId??undefined,source:guided?'guided':'active'};
}

// Only record the presence of known structured fields in the presented rows.
// No values, source locators, new body hashes or copies of the result IDs.
// Keep this separate from the search input used for replay and repair.
export const evidenceFields=['sourceRefs','dates','sourceWindows','profiles','unknowns',
  'freshness','episodeUse','check','lead'] as const;
function fieldNames(rows:readonly object[]){
  return JSON.stringify(rows.map(item=>evidenceFields.filter(k=>{
    const value=(item as Record<string,unknown>)[k];
    if(Array.isArray(value))return value.length>0;
    return !!value&&(typeof value!=='object'||Object.keys(value).length>0);
  })));
}

export async function captureUsageContext(db:Database,seq:number,query:MemoryQuery&{hostId?:string},intent:RecallIntent,
    presented?:readonly object[]){
  if(process.env.MINDPOND_USAGE_CONTEXT==='off')return;
  const source=origin.getStore();
  const focus=source?.binding?await focusAtDelivery(db,source.binding,intent.guidedTaskId):undefined;
  const queryText=localText(query.query);
  const input={
    query:queryText,task:intent.task!==query.query?localText(intent.task):undefined,
    queries:Array.isArray(query.queries)?query.queries.slice(0,4).map(q=>localText(q,512)).filter(Boolean):undefined,
    nodeId:localText(query.nodeId,160),spaceId:labels(query.spaceId),memoryType:labels(query.memoryType),
    tags:labels(query.tags),dimension:labels(query.dimension),layer:labels(query.layer),asOf:localText(query.asOf,10),
    ...(query.eventOnly?{events:true}:{}),
  };
  const logical=query.sessionId&&resolveReadDomains(query).some(d=>d.kind==='session'&&d.id===query.sessionId)
    ?query.sessionId:undefined;
  // An accidentally supplied credential must not become a searchable
  // session label. Never group different hidden IDs together.
  if([logical,source?.chat?.id].some(id=>id&&localText(id,256)!==id))return;
  if(logical&&await db.get(`SELECT 1 FROM session_tombstones WHERE session_id=? UNION ALL
    SELECT 1 FROM memory_domains WHERE kind='session' AND id=? AND status='closed' LIMIT 1`,[logical,logical]))return;
  // A native chat ID is a correlation label only. It never opens a session
  // domain, even when a Codex thread and an L0 session have identical IDs.
  const chat=source?.chat??(logical?{source:'session',id:logical}:undefined);
  const partition=chat?digest([chat.source,chat.id,source?.fence??null,query.hostId??null,logical??null]):null;
  // Pin references, never transcript bodies. A message saved after the
  // search (even in the same millisecond) cannot enter an older review.
  const scenes=logical?await db.all(`SELECT id,updated_at version FROM nodes
    WHERE domain_kind='session' AND domain_id=? AND layer='L0' AND superseded_by IS NULL
    ORDER BY created_at DESC,rowid DESC LIMIT 4`,[logical]):[];
  await db.run(`INSERT INTO memory_usage_context(seq,input,session_source,session_id,session_domain,partition_key,focus,scenes,evidence_fields)
    VALUES(?,?,?,?,?,?,?,?,?)`,[seq,JSON.stringify(input),chat?.source??null,chat?.id??null,logical??null,
    partition,focus?JSON.stringify(focus):null,scenes.length?JSON.stringify(scenes):null,
    partition&&presented?.length?fieldNames(presented):null]);
  // A guided prefetch may name an offered task with no matching active run.
  // An ambiguous, redacted or disabled context cannot establish attribution.
  return focus?.runId;
}

// Only the local management endpoint can search these columns. A closed
// logical session is excluded at read time, including from neighbouring calls.
export const contextJoin=`LEFT JOIN memory_usage_context x ON x.seq=c.seq
  AND (x.session_domain IS NULL OR (NOT EXISTS (SELECT 1 FROM memory_domains d
    WHERE d.kind='session' AND d.id=x.session_domain AND d.status='closed')
    AND NOT EXISTS (SELECT 1 FROM session_tombstones t WHERE t.session_id=x.session_domain)))`;
