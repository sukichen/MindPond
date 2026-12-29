import type {Database} from 'sqlite';
import {inventoryAt} from './memory-inventory.js';
import {impactHistory} from './usage-impact.js';
import {DAY,type UsageReport} from './usage-report.js';

// A local management view, independent of the versioned export. Four
// adjacent UTC periods, plus a hidden predecessor for the first intersection.
// A late rating belongs to its original use. Never count a bare impression,
// an unassessed result or an unchanged review as a successful outcome.
export async function usageLearning(db:Database,now:number,days:UsageReport['days']){
  const endDay=Math.floor(now/DAY);
  const ends=Array.from({length:4},(_,i)=>endDay-(3-i)*days);
  const {since,stocks}=await inventoryAt(db,ends);
  const periods=ends.map((last,i)=>({
    from:(last-days+1)*DAY,until:Math.min(now+1,(last+1)*DAY),stock:stocks[i],
    batches:0,feedbackBatches:0,assessedReads:0,adopted:0,alsoPrevious:0,onlyLater:0,
    rated:0,helpful:0,checked:0,helped:0,recurred:0,relapsed:0,recovered:0
  }));
  const start=periods[0].from;
  const span=days*DAY;
  const bucket=(time:string)=>`((${time}-${start}+${span})/${span}-1)`;
  type Row={i:number};
  const merge=(rows:(Row&Partial<typeof periods[number]>)[])=>{
    for(const {i,...values} of rows)Object.assign(periods[i],values);
  };
  merge(await db.all(`SELECT ${bucket('j.updated_at')} i,COUNT(*) batches,
    COUNT(*) FILTER(WHERE EXISTS(SELECT 1 FROM organization_feedback_progress f
      WHERE f.job_id=j.id AND f.checked_at IS NOT NULL)) feedbackBatches
    FROM organization_jobs j WHERE j.status='completed' AND j.domain_kind<>'session'
    AND j.updated_at BETWEEN ? AND ? GROUP BY 1`,[start,now]));

  // Keep all pages, including supplements. A memory reported used on
  // several receipts or through several paths earns one place per period.
  const decisions=`FROM memory_recalls r JOIN memory_usage_items c ON c.recall_id=r.id
    JOIN memory_recall_feedback f ON f.recall_id=r.id`;
  merge(await db.all(`SELECT ${bucket('r.created_at')} i,COUNT(DISTINCT r.id) assessedReads
    ${decisions} WHERE r.created_at BETWEEN ? AND ? AND c.channel<>'workbench'
      AND f.disposition IN ('used','rejected') GROUP BY 1`,[start,now]));
  merge(await db.all(`WITH uses AS (
    SELECT ${bucket('r.created_at')} i,f.memory_id,
      MIN(c.continuation=1 OR e.parent IS NOT NULL) later
      ${decisions} LEFT JOIN episode_reads e ON e.id=r.id
      WHERE r.created_at BETWEEN ? AND ? AND c.channel<>'workbench' AND f.disposition='used'
      GROUP BY 1,2
    ), paired AS (
      SELECT *,lag(i) OVER(PARTITION BY memory_id ORDER BY i) prior FROM uses
    ) SELECT i,COUNT(*) adopted,COUNT(*) FILTER(WHERE prior=i-1) alsoPrevious,
      SUM(later) onlyLater FROM paired WHERE i>=0 GROUP BY 1`,[start-span,now]));
  merge(await db.all(`SELECT ${bucket('r.created_at')} i,COUNT(*) rated,
    COUNT(*) FILTER(WHERE e.value='helpful') helpful
    FROM memory_recalls r JOIN memory_usage_events e ON e.item_id=r.id
    WHERE e.action='rate' AND e.value<>'neutral' AND r.created_at BETWEEN ? AND ? GROUP BY 1`,[start,now]));

  // One latest verdict per original problem per period. Keep both directions
  // of change visible even if an issue relapses and is repaired in one period.
  // Look across intervening edits and across the left edge of the chart.
  merge(await db.all(`WITH checks AS (
    SELECT ${bucket('r.created_at')} i,e.root_id,e.id,e.value,
      (SELECT p.value FROM memory_usage_events p WHERE p.root_id=e.root_id
        AND p.action='verify' AND p.id<e.id ORDER BY p.id DESC LIMIT 1) prior
    FROM memory_recalls r JOIN memory_usage_events e ON e.item_id=r.id
    WHERE e.action='verify' AND r.created_at BETWEEN ? AND ?
  ), trajectories AS (
    SELECT i,root_id,MAX(id) last_id,
      MAX(CASE WHEN prior='helped' AND value='recurred' THEN 1 ELSE 0 END) relapse,
      MAX(CASE WHEN prior='recurred' AND value='helped' THEN 1 ELSE 0 END) recovery
    FROM checks GROUP BY i,root_id
  ) SELECT t.i,COUNT(*) checked,COUNT(*) FILTER(WHERE e.value='helped') helped,
      COUNT(*) FILTER(WHERE e.value='recurred') recurred,SUM(relapse) relapsed,SUM(recovery) recovered
    FROM trajectories t JOIN memory_usage_events e ON e.id=t.last_id GROUP BY t.i`,[start,now]));
  return {days,inventorySince:since,periods,impacts:await impactHistory(db,start,now,span)};
}
