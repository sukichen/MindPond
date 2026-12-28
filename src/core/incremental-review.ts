import type { Database } from 'sqlite';
import type { MemoryDomainRef, OrganizationJob } from './graph-memory.js';
import {availableForOrganization, organizationScopeSql, type OrganizationScope} from './organization-scope.js';

import {completeTurn,feedbackReviewSchema,feedbackSeed,reviewRotation,type ReviewCheck} from './review-feedback.js';

export type ReviewMode = 'incremental' | 'maintenance';
export type ReviewFocus = {mode:ReviewMode;membershipId:string;reason:'new'|'changed'|'isolated'|'aging'|'feedback';
  order?:'recent'|'oldest';check?:ReviewCheck;otherMembershipId?:string};

type Seed = {id:string;memory_id:string;version:number;updated_at:number;reason:ReviewFocus['reason'];content:string;tags:string;
  order?:ReviewFocus['order'];check?:ReviewCheck;signals?:string[];otherId?:string;otherVersion?:number|null;otherStamp?:number|null};
export const reviewKey=(seed:Seed)=>JSON.stringify([seed.id,seed.version,seed.updated_at,seed.order,seed.reason,
  seed.signals,seed.check,seed.otherId,seed.otherVersion,seed.otherStamp]);

// Record only checked versions. Removing a link must also invalidate its former
// endpoints. Reading a memory, changing its access count or leasing a job must not.
export const reviewSchema = `
  ${feedbackReviewSchema}
  CREATE TABLE IF NOT EXISTS organization_reviews(
    membership_id TEXT PRIMARY KEY REFERENCES memory_memberships(id) ON DELETE CASCADE,
    member_version INTEGER NOT NULL, body_stamp INTEGER NOT NULL,
    policy TEXT NOT NULL, reviewed_at INTEGER NOT NULL, retry_at INTEGER);
  CREATE TRIGGER IF NOT EXISTS invalidate_review_link_insert AFTER INSERT ON memory_associations
    BEGIN DELETE FROM organization_reviews WHERE membership_id IN (NEW.member_a_id,NEW.member_b_id); END;
  CREATE TRIGGER IF NOT EXISTS invalidate_review_link_update AFTER UPDATE ON memory_associations
    BEGIN DELETE FROM organization_reviews WHERE membership_id IN (NEW.member_a_id,NEW.member_b_id,OLD.member_a_id,OLD.member_b_id); END;
  CREATE TRIGGER IF NOT EXISTS invalidate_review_link_delete AFTER DELETE ON memory_associations
    BEGIN DELETE FROM organization_reviews WHERE membership_id IN (OLD.member_a_id,OLD.member_b_id); END;
`;

// A changed or removed support can make a previously checked profile stale.
// Register these after GrowthStore has installed profile_supports.
export const invalidateSupportedReviews = ['UPDATE OF version,active', 'DELETE'].map((event,i)=>`
  CREATE TRIGGER IF NOT EXISTS invalidate_supported_review_${i} AFTER ${event} ON memory_memberships
  BEGIN
    DELETE FROM organization_reviews WHERE membership_id IN
      (SELECT profile_id FROM profile_supports WHERE source_id=OLD.id);
  END;`).join('\n');

export async function reviewSeed(db:Database,domain:MemoryDomainRef,scope:OrganizationScope,mode:ReviewMode,policy:string,now:number):Promise<Seed|undefined> {
  const filter=organizationScopeSql(scope);
  const maintenance=mode==='maintenance';
  const isolated='NOT EXISTS (SELECT 1 FROM memory_associations a WHERE a.member_a_id=m.id OR a.member_b_id=m.id)';
  // Alternate streams on committed work. If only one is ready it can use
  // every turn. Alternate the ends of the ordinary backlog only on a choice.
  const rotation=maintenance?undefined:await reviewRotation(db,domain,scope);
  if(!maintenance&&!rotation?.last_feedback){
    const feedback=await feedbackSeed(db,domain,scope,now);
    if(feedback)return feedback;
  }
  const oldest=!!rotation?.oldest_next;
  const rows=await db.all<Seed[]>(`
    SELECT m.id,m.memory_id,m.version,n.updated_at,n.content,n.tags,
      ${maintenance ? "CASE WHEN "+isolated+" THEN 'isolated' ELSE 'aging' END" :
        "CASE WHEN m.last_reviewed_at IS NULL AND r.membership_id IS NULL THEN 'new' ELSE 'changed' END"} reason
    FROM memory_memberships m JOIN nodes n ON n.id=m.memory_id
    LEFT JOIN organization_reviews r ON r.membership_id=m.id
    WHERE m.active=1 AND ${filter.sql} AND n.domain_kind=? AND n.domain_id=?
      AND n.superseded_by IS NULL AND n.layer!='L0' AND n.dimension!='event'
      AND ${availableForOrganization}
      AND ${maintenance ? 'COALESCE(r.reviewed_at,m.last_reviewed_at,m.created_at) <= ?' :
        '(r.membership_id IS NULL OR r.member_version!=m.version OR r.body_stamp!=n.updated_at OR r.policy!=? OR r.retry_at<=?)'}
    ORDER BY ${maintenance?'('+isolated+') DESC,COALESCE(r.reviewed_at,m.last_reviewed_at,m.created_at)':'m.updated_at '+(oldest?'ASC':'DESC')},m.id LIMIT ${maintenance?1:2}`,
    [...filter.params,domain.kind,domain.id,now,...(maintenance?[now-7*86400000]:[policy,now])]);
  if(rows.length>1)rows[0].order=oldest?'oldest':'recent';
  if(!rows.length&&rotation?.last_feedback)return feedbackSeed(db,domain,scope,now);
  return rows[0];
}

// A new observation can change a conclusion based on much older material.
// Bring direct dependencies into scope before filling remaining slots by search.
export async function reviewDependencies(db:Database,id:string) {
  const rows=await db.all<{id:string}[]>(`
    SELECT profile_id id FROM profile_supports WHERE source_id=?
    UNION ALL SELECT source_id FROM profile_supports WHERE profile_id=?
    UNION ALL SELECT CASE WHEN member_a_id=? THEN member_b_id ELSE member_a_id END
      FROM memory_associations WHERE member_a_id=? OR member_b_id=? LIMIT 24`,[id,id,id,id,id]);
  return rows.map(r=>r.id);
}

export async function markReviewed(db:Database,job:OrganizationJob,ids:Set<string>,policy:string,now:number) {
  // A partial plan may leave the focus untouched. Retry it later without
  // suppressing unexamined neighbours or spinning on the same focus.
  await completeTurn(db,job,ids,now);
  for(const {membership:{id}} of job.members) {
    const deferred = !ids.has(id) && job.focus?.membershipId===id;
    if (!deferred && !ids.has(id)) continue;
    // An already checked body deferred only for a suggestion has its own
    // retry above. Do not schedule a second identical ordinary review.
    if(deferred&&job.focus?.reason==='feedback'&&await db.get(`SELECT 1 FROM organization_reviews r
      JOIN memory_memberships m ON m.id=r.membership_id JOIN nodes n ON n.id=m.memory_id
      WHERE m.id=? AND r.member_version=m.version AND r.body_stamp=n.updated_at
        AND r.policy=? AND r.retry_at IS NULL`,[id,policy]))continue;
    await db.run(`INSERT OR REPLACE INTO organization_reviews(membership_id,member_version,body_stamp,policy,reviewed_at,retry_at)
      SELECT m.id,m.version,n.updated_at,?,?,? FROM memory_memberships m JOIN nodes n ON n.id=m.memory_id
      WHERE m.id=? AND m.active=1 AND n.superseded_by IS NULL`,[policy,now,deferred?now+86400000:null,id]);
  }
}
