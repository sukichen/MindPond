import type {Database} from 'sqlite';
import {digest} from './growth.js';
import {OPEN_SESSION_SQL} from './domain.js';
import {contextJoin} from './usage-context.js';
import {reviewStatus} from './usage-review.js';

type Focus={position:number,issue:'incorrect'|'outdated'|'disagreement',receipts:number};
type Grant=Parameters<typeof reviewStatus>[2];

/** Optional manager view, never run during retrieval or normal paging. Keep
 * receipt order and all original signals. A single co-use, declined result,
 * unknown condition or failed task alone is not a dispute. */
export async function focusReceipts(db:Database,grant:Grant,now:number){
  const result=new Map<number,Focus[]>();
  const add=(seq:number,item:Focus)=>result.set(seq,[...result.get(seq)??[],item]);
  // Pin the visible, current revision. Rank before filtering by resolution:
  // handling the latest report must not make an older one look new. Group
  // separately by issue, not by text. Counts are receipts, never tasks.
  const questions=await db.all<Array<Focus&{seq:number;id:string;hash:string}>>(`WITH observations AS (
    SELECT c.seq,h.key+1 position,n.id,n.updated_at,h.value->>'contentHash' hash,
      j.value->>'issue' issue,s.status,s.rowid ordinal
    FROM memory_improvement_signals s JOIN memory_use_reports p ON p.id=s.report_id
      JOIN memory_recalls r ON r.id=p.recall_id JOIN memory_usage_items c ON c.recall_id=r.id
      ${contextJoin}
      JOIN nodes n ON n.id=s.memory_a_id AND n.domain_kind=s.domain_kind AND n.domain_id=s.domain_id
      JOIN json_each(p.payload,'$.observations') j ON j.value->>'memoryId'=n.id
      JOIN json_each(r.result_ids) h ON CASE WHEN h.type='object' THEN h.value->>'id'=n.id
        AND h.value->>'updatedAt'=n.updated_at AND length(h.value->>'contentHash')=64 END
    WHERE s.kind='review_memory' AND j.value->>'issue' IN ('incorrect','outdated')
      AND n.superseded_by IS NULL AND n.layer!='L0' AND n.dimension!='event' AND x.seq IS NOT NULL AND ${OPEN_SESSION_SQL}
  ), ranked AS (
    SELECT *,row_number() OVER(PARTITION BY id,updated_at,hash,issue ORDER BY seq DESC,ordinal DESC) latest,
      dense_rank() OVER(PARTITION BY id,updated_at,hash,issue ORDER BY seq) receipts
    FROM observations
  ) SELECT seq,id,hash,position,issue,receipts FROM ranked WHERE latest=1 AND status='pending' ORDER BY seq DESC,position`);
  // Recheck the delivered content, even for timestamp collisions. Hash only
  // shortlisted originals in bounded batches. Do not copy bodies into SQL
  // windows or cache text in a separate index.
  const ids=[...new Set(questions.map(q=>q.id))],hashes=new Map<string,string>();
  for(let i=0;i<ids.length;i+=64){
    const rows=await db.all<Array<{id:string;content:string}>>(
      'SELECT id,content FROM nodes WHERE id IN (SELECT value FROM json_each(?))',[JSON.stringify(ids.slice(i,i+64))]);
    for(const row of rows)hashes.set(row.id,digest(row.content));
  }
  for(const {seq,id,hash,position,issue,receipts} of questions)
    if(hash===hashes.get(id))add(seq,{position,issue,receipts});

  // A disagreement is local to this task, not transferable to another
  // session. Resolve against the original evidence and current visibility
  // before displaying any judgment. A new or erased source invalidates it.
  // A structural prefilter avoids resolving every historical agreement
  // when opening one page. It is never sufficient to trust the judgment.
  const candidates=await db.all<Array<{seq:number;id:string}>>(`SELECT c.seq,r.id
    FROM memory_usage_reviews w JOIN memory_usage_review_checks k ON k.review_id=w.id
      JOIN memory_recalls r ON r.id=w.recall_id JOIN memory_usage_items c ON c.recall_id=r.id ${contextJoin}
    WHERE w.verdict='reviewed' AND x.seq IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM memory_usage_events e WHERE e.item_id=c.id)
      AND EXISTS(SELECT 1 FROM json_each(CASE WHEN json_valid(k.refs) THEN k.refs END,'$.refs') v
        JOIN json_each(r.result_ids) h ON v.type='object' AND h.key+1=v.value->>'position'
        JOIN memory_use_reports p ON p.recall_id=r.id
        JOIN json_each(p.payload,'$.observations') j ON j.value->>'memoryId'=CASE h.type
          WHEN 'object' THEN h.value->>'id' WHEN 'text' THEN h.value END
        WHERE j.value->>'fit'=CASE v.value->>'fit' WHEN 'applies' THEN 'excluded' WHEN 'excluded' THEN 'applies' END)`);
  for(const {seq,id} of candidates){
    const review=await reviewStatus(db,id,grant,now);
    if(!review||!('checks' in review))continue;
    for(const check of review.checks??[]){
      if('reportedFit' in check&&((check.reportedFit==='applies'&&check.fit==='excluded')||
        (check.reportedFit==='excluded'&&check.fit==='applies')))
        add(seq,{position:check.position,issue:'disagreement',receipts:1});
    }
  }
  return result;
}
