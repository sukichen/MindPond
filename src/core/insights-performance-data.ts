/** Read a bounded, production-only cohort. Never copy prompts, submissions,
 * chat identifiers, evidence text or review notes into the projection. */
import type {Database} from 'sqlite';
import {reconcileUsage} from './task-usage.js';
import {MindPondError} from './errors.js';
import {digest} from './growth.js';

export const sampleLimit=500;
type Context={
  uid:string;officeId:string|null;guided:number;roleId:string;active:number;name:string|null;
  creator:string|null;at:number;status:string;classification:string;plan:string|null;
  version:number;sourceRevision:number;revision:number;first:string|null;verdict:string|null;
  revised:number;returned:number;author:string|null;gates:string|null;ratings:string|null;
  packet:number;external:number;overridden:number;priorWindow:number;
};
export type Reason='error'|'corrected'|'supervision'|'clarification'|'authorization'|'dependency';
type Note={uid:string;kind:Reason;category:string;at:number;version:number;reference:string};
type Environment={roleId:string;roleName:string;roleRevision:number;host:string;
  model:{id:string;provider:string;version?:string}|null;client:{name:string;version:string}|null};
type UsageRow=Omit<Parameters<typeof reconcileUsage>[1][number],'entry'>&{root:string;payload:string};
export type Filter={days:number;officeId?:string;onlyMembers?:boolean};

export async function setup(db:Database){
  await db.exec(`
    CREATE TABLE IF NOT EXISTS performance_policy(
      revision INTEGER PRIMARY KEY, rules TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS performance_annotations(
      uid TEXT NOT NULL, version INTEGER NOT NULL, window_id INTEGER NOT NULL,
      key TEXT NOT NULL, kind TEXT NOT NULL, category TEXT NOT NULL, reference TEXT NOT NULL, at INTEGER NOT NULL,
      PRIMARY KEY(uid,key), FOREIGN KEY(uid,version) REFERENCES task_deliveries(uid,version) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS performance_windows(
      uid TEXT NOT NULL, version INTEGER NOT NULL, window_id INTEGER NOT NULL,
      PRIMARY KEY(uid,version), FOREIGN KEY(uid,version) REFERENCES task_deliveries(uid,version) ON DELETE CASCADE);
    CREATE TRIGGER IF NOT EXISTS capture_performance_window AFTER INSERT ON task_deliveries
    BEGIN
      INSERT INTO performance_windows SELECT NEW.uid,NEW.version,revision
        FROM task_recording_policy WHERE id=1 AND mode<>'off';
    END;
    CREATE TABLE IF NOT EXISTS performance_reports(
      id TEXT PRIMARY KEY, window_id INTEGER NOT NULL, at INTEGER NOT NULL,
      cohort TEXT NOT NULL, report TEXT NOT NULL);
    CREATE TRIGGER IF NOT EXISTS discard_performance_reports AFTER DELETE ON task_registry
    WHEN EXISTS(SELECT 1 FROM performance_reports)
    BEGIN
      DELETE FROM performance_reports WHERE EXISTS(
        SELECT 1 FROM json_each(cohort) WHERE value=OLD.uid);
    END;
  `);
}

// Link the classification and acceptance policy to the actual submission.
// Only records scorable under the current capture policy are visible.
async function tasks(db:Database,filter:Filter,from:number,window:number){
  const rows=await db.all<Context[]>(`SELECT c.uid,c.office_id officeId,c.guided_id IS NOT NULL guided,
    c.role_id roleId,role.name,c.creator,c.status,c.source_revision sourceRevision,
    role.state='active' AND (c.office_id IS NULL OR EXISTS(
      SELECT 1 FROM role_seats rs JOIN office_seats s ON s.id=rs.seat_id
      JOIN offices o ON o.id=s.office_id WHERE rs.role_id=c.role_id AND s.enabled=1
        AND s.office_id=c.office_id AND o.state='active')) active,
    d.version,d.created_at at,coalesce(def.classification,'{}') classification,def.acceptance plan,
    coalesce(a.revision,0) revision,a.verdict,a.actor author,first.verdict first,
    EXISTS(SELECT 1 FROM task_assessments x WHERE x.uid=c.uid AND x.verdict='revise') revised,
    EXISTS(SELECT 1 FROM task_assessments x WHERE x.uid=c.uid AND x.verdict='accept' AND EXISTS(
      SELECT 1 FROM task_assessments y WHERE y.uid=x.uid AND y.version=x.version AND y.revision>x.revision AND y.verdict='reject')) returned,
    json_extract(a.details,'$.gates') gates,json_extract(a.details,'$.ratings') ratings,
    json_extract(a.details,'$.packetId') IS NOT NULL packet,
    json_extract(a.details,'$.externalReference') IS NOT NULL external,
    coalesce(json_extract(a.details,'$.auditOverride'),0) overridden,
    EXISTS(SELECT 1 FROM task_deliveries old LEFT JOIN performance_windows pw ON pw.uid=old.uid AND pw.version=old.version
      WHERE old.uid=c.uid AND old.version<d.version AND pw.window_id IS NOT ?) priorWindow
    FROM task_current c JOIN character_roles role ON role.id=c.role_id
    JOIN task_deliveries d ON d.uid=c.uid AND d.version=(SELECT max(version) FROM task_deliveries WHERE uid=c.uid)
    JOIN performance_windows w ON w.uid=c.uid AND w.version=d.version
    LEFT JOIN task_definitions def ON def.uid=c.uid AND def.revision=d.definition_revision
    LEFT JOIN task_assessments first ON first.uid=c.uid AND first.version=1 AND first.revision=1
    LEFT JOIN task_assessments a ON a.uid=c.uid AND a.version=d.version AND a.revision=(
      SELECT max(revision) FROM task_assessments x WHERE x.uid=c.uid AND x.version=d.version)
    WHERE w.window_id=? AND d.created_at>=? AND c.parent_uid IS NULL
    AND (? IS NULL OR (c.office_id=? AND c.guided_id IS NOT NULL))
    AND (?=0 OR active)
    ORDER BY d.created_at DESC,c.uid LIMIT ?`,
    [window,window,from,filter.officeId??null,filter.officeId??null,Number(filter.onlyMembers??false),sampleLimit+1]);
  return {rows:rows.slice(0,sampleLimit),limited:rows.length>sampleLimit};
}

function groupBy<T>(rows:T[],key:(t:T)=>string){
  const result=new Map<string,T[]>();
  for(const row of rows){
    const k=key(row);
    if(!result.has(k))result.set(k,[]);
    result.get(k)!.push(row);
  }
  return result;
}

// One batched read instead of resolving each root and every child separately.
// Counter continuity and duplicate selection use the same rules as A06.
async function usage(db:Database,roots:string,window:number){
  const rows=await db.all<UsageRow[]>(`WITH RECURSIVE tree(root,uid) AS (
    SELECT value,value FROM json_each(?) UNION SELECT t.root,d.uid FROM tree t
      JOIN task_definitions d ON d.parent_uid=t.uid JOIN task_registry r ON r.uid=d.uid AND d.revision=r.revision)
    SELECT t.root,a.uid,a.origin,a.payload,a.executor,a.ambiguous,a.policy_revision AS window,
      CASE WHEN p.policy_revision=a.policy_revision AND p.uid=a.uid AND p.executor IS a.executor AND p.ambiguous=0
        AND json_extract(p.payload,'$.attempt') IS json_extract(a.payload,'$.attempt')
        AND json_extract(p.payload,'$.model')=json_extract(a.payload,'$.model')
        AND json_extract(p.payload,'$.phase')=json_extract(a.payload,'$.phase')
        AND json_extract(p.payload,'$.meter')=json_extract(a.payload,'$.meter')
      THEN json_extract(p.payload,'$.totalTokens') END previous
    FROM tree t JOIN task_usage_receipts a ON a.uid=t.uid AND a.policy_revision=?
    LEFT JOIN task_usage_receipts p ON p.stream=a.stream AND p.seq=a.seq-1
    UNION ALL SELECT t.root,t.uid,'manual',g.entry,NULL,0,0,NULL FROM tree t
      JOIN task_registry r ON r.uid=t.uid JOIN office_guided_usage g ON g.task_id=r.guided_id
      WHERE ?=0 LIMIT 20001`,[roots,window,window]);
  if(rows.length>20000)throw new MindPondError('material_over_budget','超过 20,000 条用量回执，请缩短时间范围。');
  return groupBy(rows,r=>r.root);
}

export async function productionSamples(db:Database,filter:Filter,at:number,window:number){
  const {rows,limited}=await tasks(db,filter,filter.days?at-filter.days*86400000:0,window);
  const roots=JSON.stringify(rows.map(row=>row.uid));
  const receipts=await usage(db,roots,window);
  const runs=await db.all<{uid:string;snapshot:string|null;attempt:number}[]>(`
    SELECT r.uid,e.snapshot,r.attempt FROM task_runs r LEFT JOIN task_run_environments e ON e.run_id=r.id
      WHERE r.policy_revision=? AND r.uid IN (SELECT value FROM json_each(?)) ORDER BY r.uid,r.attempt LIMIT 10001`,[window,roots]);
  const annotations=await db.all<Note[]>(`SELECT uid,kind,category,at,version,reference FROM performance_annotations
      WHERE window_id=? AND uid IN (SELECT value FROM json_each(?)) ORDER BY at LIMIT 10001`,[window,roots]);
  if(runs.length>10000||annotations.length>10000)
    throw new MindPondError('material_over_budget','执行记录或标注超过 10,000 条，请缩短时间范围。');
  const intervals=await db.all<{uid:string;duration:number}[]>(`
    SELECT uid,sum(stopped-started) duration FROM (
      SELECT r.uid,e.state,e.at started,lead(e.at) OVER(PARTITION BY r.id ORDER BY e.revision) stopped
      FROM task_runs r JOIN task_run_events e ON e.run_id=r.id
      WHERE r.policy_revision=? AND r.uid IN (SELECT value FROM json_each(?))
    ) WHERE state='active' AND stopped>=started GROUP BY uid`,[window,roots]);
  const elapsed=new Map(intervals.map(x=>[x.uid,x.duration]));
  const byTask=groupBy(runs,r=>r.uid),notes=groupBy(annotations,n=>n.uid);
  const samples=rows.map(row=>{
    const history=byTask.get(row.uid)??[];
    const environments=history.map(h=>h.snapshot?JSON.parse(h.snapshot) as Environment:null);
    const env=environments.at(-1);
    const identity=(e:Environment|null)=>e&&[e.roleId,e.roleRevision,e.host,e.client,e.model];
    const mixed=new Set(environments.map(e=>JSON.stringify(identity(e)))).size>1;
    const verified=!mixed&&env?.roleId===row.roleId&&!row.priorWindow?env:null;
    const labels=JSON.parse(row.classification) as Record<string,string>;
    const plan=row.plan?JSON.parse(row.plan):null;
    const {inclusive,groups,groupCount,warnings}=reconcileUsage(row.uid,(receipts.get(row.uid)??[]).map(r=>({...r,entry:JSON.parse(r.payload)})));
    const costKnown=!warnings.length&&groups.length===groupCount&&!!groups.length&&groups.every(g=>
      g.meter==='billable'&&g.reportedMicrousd!=null&&!g.missingCostEntries&&g.estimatedMicrousd==null)
      &&history.length>0&&history.every(h=>groups.some(g=>!g.child&&g.phase==='work'&&g.attempt===h.attempt));
    const gates=JSON.parse(row.gates??'[]') as {name:string;result:string}[];
    const verdict=row.status==='done'?row.verdict:null;
    const gateFailed=gates.some(g=>g.result==='fail');
    const gateMissing=!!plan?.gates?.some((name:string)=>!gates.some(g=>g.name===name&&g.result==='pass'));
    const final=verdict==='accept'&&!gateFailed&&!gateMissing?true:verdict==='reject'?false:null;
    return {uid:row.uid,officeId:row.officeId,roleId:row.roleId,active:!!row.active,guided:!!row.guided,
      roleName:verified?.roleName??row.name,roleRevision:verified?.roleRevision??null,
      model:verified?.model??null,host:verified?.host??null,client:verified?.client??null,mixed,
      at:row.at,version:row.version,sourceRevision:row.sourceRevision,revision:row.revision,
      labels,template:plan?.template??null,templateVersion:plan?.version??null,templateHash:digest(plan),
      eligible:!!row.creator&&(!!row.guided||row.creator==='human')&&row.creator!==row.roleId&&!row.priorWindow,
      status:row.status,final,first:row.priorWindow?null:row.first==='accept'?true:['reject','revise'].includes(row.first??'')?false:null,
      reworked:!!row.revised,lateReturn:!!row.returned,gateFailed,gateMissing,
      reviewer:!row.author?null:row.author==='human'?'human':'supervisor',
      proof:row.overridden?'override':row.packet?'packet':row.external?'reference':'none',
      ratings:JSON.parse(row.ratings??'[]') as {name:string;score:number|null}[],
      notes:notes.get(row.uid)??[],activeMs:elapsed.get(row.uid)??null,attempts:history.length,costKnown,usage:inclusive,
      meters:groups.length===groupCount?groups:[],warnings:groups.length===groupCount?warnings:[...warnings,'too_many_groups']};
  });
  // Also invalidate pinned aggregates if a cost-contributing child is deleted.
  const contributors=new Set(rows.map(r=>r.uid));
  for(const list of receipts.values())for(const r of list)contributors.add(r.uid);
  return {samples,limited,roots:JSON.stringify([...contributors].sort())};
}
export type Sample=Awaited<ReturnType<typeof productionSamples>>['samples'][number];
