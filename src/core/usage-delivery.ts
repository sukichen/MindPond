import type {Database} from 'sqlite';
import {contextJoin,localText} from './usage-context.js';

// m is the receipt and x its live, visible context. Only a registered role
// run can bind a receipt to a delivery. Never match a title, free-form run ID
// or a later submission with the same task ID. A pin initially predicts a
// future version. It becomes evidence only after this run actually submits.
export const registeredDelivery=`
  LEFT JOIN task_runs run ON run.id=x.focus->>'runId' AND run.uid=x.focus->>'uid'
    AND m.host_id='agent:'||run.role_id AND run.state='closed' AND run.event='submit'
    AND EXISTS(SELECT 1 FROM task_recording_policy policy
      WHERE policy.id=1 AND policy.mode='deep' AND policy.revision=run.policy_revision)
    AND EXISTS(SELECT 1 FROM character_roles role WHERE role.id=run.role_id AND role.state='active')
  LEFT JOIN task_current job ON job.uid=run.uid AND job.role_id=run.role_id AND job.status IS NOT NULL
  LEFT JOIN knowledge_run_delivery pin ON pin.run_id=run.id
  LEFT JOIN task_deliveries delivery ON delivery.uid=job.uid AND delivery.version=pin.version
  LEFT JOIN task_definitions plan ON plan.uid=delivery.uid AND plan.revision=delivery.definition_revision
  LEFT JOIN task_assessments assessment ON assessment.uid=delivery.uid AND assessment.version=delivery.version
    AND assessment.revision=(SELECT max(a.revision) FROM task_assessments a
      WHERE a.uid=delivery.uid AND a.version=delivery.version)`;
export const latestDelivery=`(SELECT max(d.version) FROM task_deliveries d WHERE d.uid=delivery.uid)`;
export const reportedOnRun=(scope:'receipt'|'index'|'memory')=>`EXISTS(
  SELECT 1 FROM knowledge_events e JOIN memory_recall_feedback f ON f.recall_id=e.receipt
    AND f.host_id=m.host_id AND f.memory_id=e.asset AND f.disposition=e.stage
  WHERE e.receipt=m.id AND e.run_id=run.id AND e.kind='native' AND e.source='role_report'
    AND e.space='role:'||run.role_id AND e.stage IN ('used','rejected')
    ${scope==='index'?'AND e.asset=substr(i.source,8) AND e.revision=i.version AND e.space=i.space':
      scope==='memory'?'AND e.space=? AND e.asset=? AND e.revision=?':''})`;

// At most three example links and one pair on the management screen.
// Unlike the receipt view, these judgments must concern the selected source
// itself. Do not put versions, assessment data or links in a curator excerpt.
type Outcome={version:number;latestVersion:number;verdict:string|null};
export async function exampleDeliveries(db:Database,ids:string[],space:string,memory:string,revision:number){
  const results=new Map<string,Outcome>();
  if(!ids.length)return results;
  const rows=await db.all<(Outcome&{id:string})[]>(`SELECT m.id,delivery.version,${latestDelivery} latestVersion,assessment.verdict
    FROM memory_recalls m JOIN memory_usage_items c ON c.recall_id=m.id ${contextJoin}
    ${registeredDelivery}
    WHERE m.id IN (SELECT value FROM json_each(?)) AND delivery.uid IS NOT NULL AND ${reportedOnRun('memory')}`,
    [JSON.stringify(ids),space,memory,revision]);
  for(const {id,...outcome} of rows)results.set(id,outcome);
  return results;
}

// Keep the assessment note, submission body, people, evidence paths and
// raw check results out of feedback. A gate names the scope of the review.
export async function receiptDelivery(db:Database,recallId:string){
  const row=await db.get(`SELECT delivery.version,${latestDelivery} latestVersion,
    assessment.verdict,assessment.revision,assessment.details->>'source' source,
    plan.acceptance->'gates' required,assessment.details->'gates' evaluated
    FROM memory_recalls m JOIN memory_usage_items c ON c.recall_id=m.id ${contextJoin}
    ${registeredDelivery}
    WHERE m.id=? AND delivery.uid IS NOT NULL AND ${reportedOnRun('receipt')}`,[recallId]);
  if(!row)return;
  const required:string[]=JSON.parse(row.required??'[]')??[];
  const evaluated:Array<{name:string;result:string}>=JSON.parse(row.evaluated??'[]')??[];
  const gates=required.map(name=>{
    const result=evaluated.find(g=>g.name===name)?.result;
    return {name:localText(name,80),result:result==='pass'||result==='fail'?result:'unknown'};
  });
  return {version:row.version,latestVersion:row.latestVersion,verdict:row.verdict,revision:row.revision,
    ...(row.source==='manager'||row.source==='supervisor'?{source:row.source}:{}),...(gates.length?{gates}:{})};
}
