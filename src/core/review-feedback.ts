import type { Database } from 'sqlite';
import type { MemoryDomainRef, OrganizationJob } from './graph-memory.js';
import { digest } from './growth.js';
import { availableBody, organizationScopeSql, type OrganizationScope } from './organization-scope.js';
import { contextJoin } from './usage-context.js';

export type ReviewCheck = 'incorrect' | 'outdated' | 'incomplete' | 'missing_anchor' | 'co_use' | 'multiple';

// One cursor per exact filter. An abandoned lease is not a completed turn.
// The small assignment table refers to existing suggestions, never to notes,
// queries or session text. Resolving a suggestion remains a separate decision.
export const feedbackReviewSchema = `
  CREATE TABLE IF NOT EXISTS organization_review_rotation(
    domain_kind TEXT NOT NULL, domain_id TEXT NOT NULL, space_id TEXT NOT NULL, memory_type TEXT NOT NULL,
    last_job TEXT NOT NULL REFERENCES organization_jobs(id) ON DELETE CASCADE,
    last_feedback INTEGER NOT NULL, oldest_next INTEGER NOT NULL,
    PRIMARY KEY(domain_kind,domain_id,space_id,memory_type));
  CREATE TABLE IF NOT EXISTS organization_feedback_progress(
    signal_id TEXT PRIMARY KEY REFERENCES memory_improvement_signals(id) ON DELETE CASCADE,
    job_id TEXT REFERENCES organization_jobs(id) ON DELETE SET NULL,
    checked_at INTEGER, retry_at INTEGER);
  CREATE INDEX IF NOT EXISTS idx_org_feedback_job ON organization_feedback_progress(job_id);
  CREATE INDEX IF NOT EXISTS idx_org_feedback_sources
    ON memory_improvement_signals(memory_a_id,memory_b_id) WHERE status='pending';
`;

const scopeKey=(domain:MemoryDomainRef,scope:OrganizationScope)=>
  [domain.kind,domain.id,scope.spaceId??'',scope.memoryType??''];

export async function reviewRotation(db:Database,domain:MemoryDomainRef,scope:OrganizationScope){
  return db.get<{last_feedback:number;oldest_next:number}>(`SELECT last_feedback,oldest_next
    FROM organization_review_rotation WHERE domain_kind=? AND domain_id=? AND space_id=? AND memory_type=?`,
    scopeKey(domain,scope));
}

type Candidate={
  created:number; ordinal:number; id:string; memory_id:string; version:number; updated_at:number; content:string; tags:string;
  other_id:string|null; other_version:number|null; other_content:string|null; other_stamp:number|null;
  a_hash:string; b_hash:string|null; concern:ReviewCheck;
};

// An explicit co-use supplies a classification. A single-body issue
// without a recorded placement can only be assigned to a unique entrance.
// Neither is transferable across conflicting placement pins or revisions.
const matchesPlacement=(alias:'m'|'b')=>`CASE
  WHEN EXISTS(SELECT 1 FROM json_each(read.pins) d WHERE d.value->>'id'=${alias}.memory_id)
    THEN EXISTS(SELECT 1 FROM json_each(read.pins) d WHERE d.value->>'id'=${alias}.memory_id
      AND d.value->>'placement'=${alias}.id AND d.value->>'revision'=${alias}.version)
  ELSE s.kind='review_association' OR NOT EXISTS(SELECT 1 FROM memory_memberships peer
    WHERE peer.memory_id=${alias}.memory_id AND peer.id<>${alias}.id AND peer.active=1)
  END`;

// Match the exact version actually delivered, including the second body for
// a co-use. Do not turn a rejection, outcome or weak similarity into a signal.
// The original feedback remains available to its authorized reviewer even
// when it is ineligible here (partial delivery, erased context, stale version).
export async function feedbackSeed(db:Database,domain:MemoryDomainRef,scope:OrganizationScope,now:number){
  if(process.env.MINDPOND_USAGE_CONTEXT==='off')return;
  const filter=organizationScopeSql(scope);
  const from=`FROM memory_improvement_signals s
    LEFT JOIN organization_feedback_progress f ON f.signal_id=s.id
    JOIN memory_memberships m ON m.memory_id=s.memory_a_id AND m.active=1
    JOIN nodes n ON n.id=m.memory_id AND n.domain_kind=s.domain_kind AND n.domain_id=s.domain_id
    LEFT JOIN memory_memberships b ON b.memory_id=s.memory_b_id AND b.active=1
      AND b.space_id=s.space_id AND b.memory_type=s.memory_type
    LEFT JOIN nodes t ON t.id=b.memory_id AND t.domain_kind=s.domain_kind AND t.domain_id=s.domain_id
    JOIN memory_use_reports p ON p.id=s.report_id
    JOIN memory_recalls r ON r.id=p.recall_id
    JOIN memory_usage_items c ON c.recall_id=r.id
    ${contextJoin}
    LEFT JOIN episode_reads read ON read.id=r.id
    JOIN json_each(CASE WHEN json_valid(r.result_ids) THEN r.result_ids END) a
      ON CASE WHEN a.type='object' THEN a.value->>'id'=n.id
        AND a.value->>'representation'='full' AND a.value->>'updatedAt'=n.updated_at END
    LEFT JOIN json_each(CASE WHEN b.id IS NOT NULL AND json_valid(r.result_ids) THEN r.result_ids END) z
      ON CASE WHEN z.type='object' THEN z.value->>'id'=t.id
        AND z.value->>'representation'='full' AND z.value->>'updatedAt'=t.updated_at END
    WHERE s.domain_kind=? AND s.domain_id=? AND s.status='pending' AND x.seq IS NOT NULL
      AND f.checked_at IS NULL AND (f.retry_at IS NULL OR f.retry_at<=?)
      AND ${filter.sql} AND n.superseded_by IS NULL AND n.layer!='L0' AND n.dimension!='event'
      AND ${availableBody('m')}
      AND ${matchesPlacement('m')}
      AND ((s.kind='review_memory' AND s.memory_b_id IS NULL) OR
        (s.kind='review_association' AND m.space_id=s.space_id AND m.memory_type=s.memory_type
        AND t.id<>n.id AND z.key IS NOT NULL AND t.superseded_by IS NULL AND t.layer!='L0' AND t.dimension!='event'
        AND ${matchesPlacement('b')} AND ${availableBody('b')}))`;
  const args=[domain.kind,domain.id,now,...filter.params,now,now];
  const concern=`CASE WHEN s.kind='review_association' THEN 'co_use' ELSE (
    SELECT j.value->>'issue' FROM json_each(CASE WHEN json_valid(p.payload) THEN p.payload END,'$.observations') j
    WHERE CASE WHEN j.type='object' THEN j.value->>'memoryId'=n.id
      AND j.value->>'issue' IN ('incorrect','outdated','incomplete','missing_anchor') END LIMIT 1) END`;

  // Timestamps need not be unique. Skip same-clock replacements without
  // hiding the next eligible signal. No user text crosses the job boundary.
  // Seek from the previous row instead of repeatedly scanning all skipped
  // suggestions. The pending index ends in created_at, then rowid.
  let cursor:[number,number]|undefined;
  for(;;){
    const row:Candidate|undefined=await db.get<Candidate>(`SELECT s.created_at created,s.rowid ordinal,
      m.id,m.memory_id,m.version,n.updated_at,n.content,n.tags,
      b.id other_id,b.version other_version,t.updated_at other_stamp,t.content other_content,
      a.value->>'contentHash' a_hash,z.value->>'contentHash' b_hash,${concern} concern
      ${from} ${cursor?'AND (s.created_at,s.rowid)>(?,?)':''}
      ORDER BY s.created_at,s.rowid LIMIT 1`,cursor?[...args,...cursor]:args);
    if(!row)return;
    if(!row.concern||digest(row.content)!==row.a_hash||
       (row.other_content!==null&&digest(row.other_content)!==row.b_hash)){
      cursor=[row.created,row.ordinal];
      continue;
    }
    // Coalesce repeated suggestions about the same issued bodies in this
    // snapshot. New signals received during the lease must survive the commit.
    const group=await db.all<{id:string;concern:ReviewCheck}[]>(`SELECT DISTINCT s.id,${concern} concern
      ${from} AND m.id=? AND b.id IS ? AND a.value->>'contentHash'=? AND z.value->>'contentHash' IS ?
      ORDER BY s.id`,[...args,row.id,row.other_id,row.a_hash,row.b_hash]);
    const signals=group.filter(g=>g.concern).map(g=>g.id);
    if(!signals.length)return;
    const check:ReviewCheck=group.some(g=>g.concern&&g.concern!==row.concern)?'multiple':row.concern;
    return {id:row.id,memory_id:row.memory_id,version:row.version,updated_at:row.updated_at,content:row.content,tags:row.tags,
      reason:'feedback' as const,check,signals,otherId:row.other_id??undefined,
      otherVersion:row.other_version,otherStamp:row.other_stamp};
  }
}

export async function assignFeedback(db:Database,jobId:string,signals:string[]){
  await db.run(`INSERT INTO organization_feedback_progress(signal_id,job_id)
    SELECT value,? FROM json_each(?) WHERE 1
    ON CONFLICT(signal_id) DO UPDATE SET job_id=excluded.job_id`,[jobId,JSON.stringify(signals)]);
}

export async function completeTurn(db:Database,job:OrganizationJob,reviewed:Set<string>,now:number){
  const focus=job.focus;
  if(focus?.mode!=='incremental')return;
  const feedback=focus.reason==='feedback';
  if(feedback){
    const done=reviewed.has(focus.membershipId)&&(!focus.otherMembershipId||reviewed.has(focus.otherMembershipId));
    await db.run(`UPDATE organization_feedback_progress SET checked_at=?,retry_at=?
      WHERE job_id=? AND checked_at IS NULL`,[done?now:null,done?null:now+86400000,job.id]);
  }
  await db.run(`INSERT INTO organization_review_rotation VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(domain_kind,domain_id,space_id,memory_type) DO UPDATE SET
      last_job=excluded.last_job,last_feedback=excluded.last_feedback,
      oldest_next=CASE WHEN ? THEN excluded.oldest_next ELSE oldest_next END`,
    [...scopeKey(job.domain,job),job.id,Number(feedback),Number(focus.order==='recent'),Number(!!focus.order)]);
}
