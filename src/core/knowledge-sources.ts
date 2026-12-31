import type {Database} from 'sqlite';
import {contextJoin,localText} from './usage-context.js';
import {compareReports} from './knowledge-contrast.js';
import {exampleDeliveries,latestDelivery,registeredDelivery,reportedOnRun} from './usage-delivery.js';
import {situationSchema} from './episodes/model.js';
import {digest} from './growth.js';
import {repeatThreshold,scopeOf,stale,type FieldPin,type FieldSource} from './knowledge-policy.js';

// This is a live, scope-bound view. No file crawls, script bodies, messages,
// credentials, task text or copies of the private library enter a collection.
function inventory(kind:ReturnType<typeof scopeOf>){
  const parts=[
    `SELECT 'note:'||id source,'observation' type,title,detail text,id revision,created_at at
       FROM knowledge_observations WHERE space=$space`,
    `SELECT 'asset:'||a.id,'publication',v.title,v.body,a.revision,v.created_at
       FROM knowledge_assets a JOIN knowledge_versions v ON a.id=v.asset AND a.revision=v.revision
       WHERE a.space=$space AND a.active=1 AND a.kind IN ('memory','case','knowledge','skill'${kind==='role'?",'prompt','rule'":""})`
  ];
  if(kind==='project'){
    parts.push(`SELECT 'project:'||id,'project',title,title,revision,0
      FROM office_projects WHERE id=$owner AND enabled=1`);
  }else{
    parts.push(`SELECT 'script:'||id,'script',filename,
        filename||char(10)||language||char(10)||description||char(10)||usage,revision||'/'||sha256,updated_at
        FROM office_scripts WHERE `+kind+'_id=$owner');
    parts.push(`SELECT 'memory:'||n.id,'memory',substr(n.content,1,80),n.content,n.updated_at,n.updated_at
      FROM nodes n JOIN memory_`+kind+`_namespaces ns ON ns.domain_id=n.domain_id
      WHERE ns.`+kind+`_id=$owner AND n.domain_kind='personal' AND n.superseded_by IS NULL
        AND n.layer!='L0' AND n.dimension!='event'
        AND EXISTS(SELECT 1 FROM memory_memberships m WHERE m.memory_id=n.id AND m.active=1)
        AND NOT EXISTS(SELECT 1 FROM role_knowledge_copies c WHERE c.copy_id=n.id AND c.origin LIKE 'Clone dispatch %')`);
    if(kind==='office'){
      parts.push(`SELECT 'office:'||id,'office',title,title||char(10)||goal||char(10)||acceptance,revision,created_at
        FROM offices WHERE id=$owner AND state='active'`);
      parts.push(`SELECT 'policy:'||office_id,'convention','办公室规范',rules,revision,0
        FROM office_rule_policies WHERE office_id=$owner`);
    }else parts.push(`SELECT 'guidance:'||role_id,'guidance','角色工作指引',text,0,0
        FROM role_working_guidance WHERE role_id=$owner AND length(trim(text))>0`);
  }
  return parts.join('\n UNION ALL \n');
}

// A recall has one task label, fixed by its first report. Otherwise relabelling
// one receipt and reusing the old label on a second receipt inflates both
// distinct counts. Use the recall index, without copying task text to the index.
const taskLabel=`(SELECT CASE WHEN json_valid(first.payload) THEN lower(trim(first.payload->>'task')) END
  FROM memory_use_reports first WHERE first.recall_id=p.recall_id ORDER BY first.rowid LIMIT 1)`;

// Relabeling a retry on a second receipt must not inflate a registered
// task's count. A label is a fallback for hosts without a task registry only.
// Prefixes keep even a user-supplied task UID in a separate namespace.
// A recording policy change clears focus. Do not resurrect old deep
// records as fresh, unregistered successes by falling back to task labels.
const taskKey=`CASE WHEN x.focus->>'uid' IS NOT NULL THEN 'task:'||(x.focus->>'uid')
  WHEN x.focus IS NOT NULL OR EXISTS(SELECT 1 FROM knowledge_events old
    WHERE old.kind='native' AND old.source='role_report' AND old.receipt=p.recall_id) THEN NULL
  ELSE 'label:'||${taskLabel} END`;
// Ordinary basic recording has no per-memory delivery pin. Count its
// explicit self-reports at the same level as an unregistered host. Never
// claim a verified outcome or enable deep recording on the operator's behalf.
// Evaluate the delivery join only for registered deep work. A missing
// assignment has no automatic credit. Keep both assessment outcomes in
// one projection, with a separate state for withheld session evidence.
const assessmentSignal=`CASE
  WHEN x.seq IS NULL AND EXISTS(SELECT 1 FROM memory_usage_context hidden WHERE hidden.seq=c.seq) THEN 'withheld'
  WHEN x.focus IS NULL THEN 'reported'
  WHEN x.focus->>'uid' IS NULL THEN 'ambiguous'
  WHEN (SELECT mode FROM task_recording_policy WHERE id=1)='basic' THEN 'reported'
  ELSE (SELECT CASE WHEN assessment.verdict IN ('reject','revise') THEN 'returned'
    WHEN job.status='done' AND delivery.version=${latestDelivery} AND (assessment.verdict='accept'
      OR (assessment.verdict IS NULL AND plan.acceptance IS NULL)) THEN 'delivered' END
    FROM memory_recalls m ${registeredDelivery}
    WHERE m.id=p.recall_id AND ${reportedOnRun('index')})
  END`;

// Count at most one positive per task, tied to the delivered content.
// Rejects, reported issues and failed attempts remain visible even on retry.
// A human's non-positive verdict covers an entire recall. Withhold credit,
// without concluding that any particular returned document was wrong.
// Filter before materializing the per-report evidence. A pinned batch
// only needs the groups for its selected sources. Do not narrow individual
// groups: all retries, rejected reports and revisions still participate.
const roleSignals=(scope:'all'|'space'|'pins')=>`
  reports AS MATERIALIZED (
    SELECT i.space,i.source,i.version,i.hash,p.recall_id recall,${taskKey} task,
      i.used,i.positive AND (u.value IS NULL OR u.value IN ('helpful','helped')) positive,i.contrary,
      ${assessmentSignal} assessment
    FROM knowledge_use_index i JOIN memory_use_reports p ON p.id=i.report
      LEFT JOIN memory_usage_items c ON c.recall_id=p.recall_id ${contextJoin}
      LEFT JOIN memory_usage_events u ON u.item_id=p.recall_id
    WHERE ${scope==='all'?'$space IS NULL':'i.space=$space'}
      ${scope==='pins'?'AND i.source IN (SELECT value FROM json_each($ids))':''}
  ),
  formal_reports AS (
    SELECT e.space,e.asset,e.revision,r.uid,e.stage,t.status,a.verdict,f.acceptance,
      d.version=(SELECT max(last.version) FROM task_deliveries last WHERE last.uid=t.uid) current_delivery
    FROM knowledge_events e JOIN knowledge_assets k ON k.id=e.asset AND k.active=1
      AND k.space=e.space AND k.revision=e.revision AND k.kind=e.kind
      JOIN task_runs r ON r.id=e.run_id
      JOIN task_recording_policy policy ON policy.id=1 AND policy.mode='deep' AND policy.revision=r.policy_revision
      JOIN task_current t ON t.uid=r.uid AND t.role_id=r.role_id
      LEFT JOIN knowledge_run_delivery pin ON pin.run_id=r.id
      -- A legacy report with no pin is attributable only on an unambiguous single submission.
      LEFT JOIN task_deliveries d ON d.uid=t.uid AND r.state='closed' AND r.event='submit' AND d.version=coalesce(pin.version,1)
        AND (pin.version IS NOT NULL OR (r.event='submit' AND NOT EXISTS(
          SELECT 1 FROM task_deliveries newer WHERE newer.uid=t.uid AND newer.version>1)))
      LEFT JOIN task_definitions f ON f.uid=d.uid AND f.revision=d.definition_revision
      LEFT JOIN task_assessments a ON a.uid=d.uid AND a.version=d.version AND a.revision=(
        SELECT max(latest.revision) FROM task_assessments latest WHERE latest.uid=d.uid AND latest.version=d.version)
    WHERE ${scope==='all'?'$space IS NULL':'e.space=$space'}
      ${scope==='pins'?"AND e.asset IN (SELECT substr(value,7) FROM json_each($ids) WHERE substr(value,1,6)='asset:')":''}
      AND e.space='role:'||r.role_id AND e.stage IN ('used','rejected') AND e.source='role_report'
  ),
  signals AS (
    SELECT space,source,version,hash,
      count(DISTINCT task) FILTER(WHERE used) used,
      count(DISTINCT task) FILTER(WHERE positive AND assessment IN ('reported','delivered')) positive,
      ${scope==='space'?`count(DISTINCT task) FILTER(WHERE task LIKE 'task:%' AND positive
        AND assessment IN ('reported','delivered')) identified,
      count(DISTINCT task) FILTER(WHERE positive AND assessment='delivered') delivered,`:''}
      count(DISTINCT CASE WHEN task LIKE 'task:%' THEN task ELSE 'receipt:'||recall END) FILTER(WHERE contrary OR assessment='returned') contrary
    FROM reports GROUP BY space,source,version,hash
    UNION ALL
    SELECT space,'asset:'||asset,revision,NULL,
      count(DISTINCT uid) FILTER(WHERE stage='used'),
      count(DISTINCT uid) FILTER(WHERE stage='used' AND status='done' AND current_delivery
        AND (verdict='accept' OR (verdict IS NULL AND acceptance IS NULL))),
      ${scope==='space'?'NULL,NULL,':''}
      count(DISTINCT uid) FILTER(WHERE stage='rejected' OR verdict IN ('reject','revise'))
    FROM formal_reports GROUP BY space,asset,revision
  ),
  practice AS (
    SELECT *,CASE WHEN contrary>0 THEN 'counter' WHEN positive>=${repeatThreshold} THEN 'positive' ELSE 'frequent' END tier
    FROM signals
  ),
  attention AS (
    SELECT p.*,(p.used>=${repeatThreshold} OR (p.contrary>0 AND p.source LIKE 'asset:%' AND EXISTS(
      SELECT 1 FROM knowledge_endorsements e WHERE e.asset=substr(p.source,7) AND e.revision=p.version
    ))) AND d.source IS NULL due
    FROM practice p LEFT JOIN knowledge_practice_decisions d
      ON d.space=p.space AND d.source=p.source AND d.revision=cast(p.version AS TEXT) AND d.tier=p.tier
  ),`;

// One aggregate for the management inbox. Never send task titles or roll the
// feedback of prior revisions into a new one. No scan on the normal recall path.
export async function practiceInbox(db:Database,space?:string){
  return db.all<{space:string,count:number}[]>(`WITH ${roleSignals(space==null?'all':'space')}
    current AS (
      SELECT t.space,t.source FROM attention t JOIN nodes n ON n.id=substr(t.source,8) AND n.updated_at=t.version
      JOIN memory_role_namespaces ns ON ns.domain_id=n.domain_id AND 'role:'||ns.role_id=t.space
      WHERE t.due=1 AND t.source LIKE 'memory:%' AND n.domain_kind='personal' AND n.superseded_by IS NULL
        AND n.dimension!='event' AND n.layer!='L0'
        AND EXISTS(SELECT 1 FROM memory_memberships m WHERE m.memory_id=n.id AND m.active=1)
        AND NOT EXISTS(SELECT 1 FROM role_knowledge_copies c WHERE c.copy_id=n.id AND c.origin LIKE 'Clone dispatch %')
      UNION
      SELECT t.space,t.source FROM attention t JOIN knowledge_assets a ON a.space=t.space AND a.id=substr(t.source,7)
      WHERE t.due=1 AND t.source LIKE 'asset:%' AND a.active=1 AND a.revision=t.version AND a.kind IN ('skill','knowledge','case','prompt','rule')
    )
    SELECT c.space,count(*) count FROM current c JOIN character_roles r ON 'role:'||r.id=c.space
    WHERE r.state='active' GROUP BY c.space ORDER BY count DESC,c.space`,{$space:space??null});
}

export async function markPractice(db:Database,space:string,source:FieldSource,at:number,reviewId?:string){
  if(!source.reviewDue||!source.signal)return;
  const tier=source.signal.contrary?'counter':source.signal.eligible?'positive':'frequent';
  await db.run('INSERT OR IGNORE INTO knowledge_practice_decisions VALUES(?,?,?,?,?,?)',
    [space,source.id,source.revision,tier,reviewId??null,at]);
}

type Row={source:string,type:string,assetKind?:string,title:string,text:string,revision:string|number,hash?:string,
  used?:number,positive?:number,contrary?:number,due?:number,identified?:number|null,delivered?:number|null};
function present(space:string,r:Row):FieldSource{
  const {type,title,text}=r;
  const signal=r.used!=null&&(!r.hash||r.hash===digest(text))?{
    used:r.used,positive:r.positive!,contrary:r.contrary!,eligible:r.positive!>=repeatThreshold&&!r.contrary
  }:undefined;
  // Pin the *entire* original even if the reader only sees a bounded excerpt.
  const revision=String(r.revision),id=r.source;
  const fragment=Array.from(text).slice(0,2400).join('');
  return {id,type,...(r.assetKind?{assetKind:r.assetKind}:{}),title:title.slice(0,160),revision,text:fragment,partial:fragment.length<text.length,signal,...(signal&&r.due?{reviewDue:true}:{}),
    fingerprint:digest({space,id,type,assetKind:r.assetKind??null,title,text,revision,signal:signal??null})};
}

export async function fieldSources(db:Database,space:string,offset=0,pins?:FieldPin[],first?:string){
  const kind=scopeOf(space),role=kind==='role';
  const rows=await db.all<Row[]>(`WITH `+(role?roleSignals(pins?'pins':'space'):'')+`items AS (`+inventory(kind)+`)
    SELECT i.*,CASE WHEN i.type='publication' THEN (
      SELECT kind FROM knowledge_assets WHERE id=substr(i.source,7) AND space=$space
    ) END assetKind`+(role?',s.hash,s.used,s.positive,s.contrary,s.due':'')+(role&&!pins?',s.identified,s.delivered':'')+
    ' FROM items i '+(role?'LEFT JOIN attention s ON s.source=i.source AND s.version=i.revision ':'')+
    (pins?'WHERE i.source IN (SELECT value FROM json_each($ids)) ':
      'ORDER BY (i.source=$first) DESC, '+(role?'coalesce(s.due,0) DESC,coalesce(s.used,0) DESC,coalesce(s.contrary,0) DESC,':'')+
      "i.type='observation' DESC, i.at DESC,i.source LIMIT 21 OFFSET $offset"),
    {$space:space,$owner:space.slice(kind.length+1),...(pins?{$ids:JSON.stringify(pins.map(p=>p.id))}:{$first:first??null,$offset:offset})});
  const sources=rows.map(r=>present(space,r));
  if(pins){
    const selected=[];
    for(const pin of pins){
      const found=sources.find(s=>s.id===pin.id&&s.fingerprint===pin.fingerprint);
      if(!found)stale();
      if(pin.compareFrom&&!pin.includeReports)stale();
      if(pin.includeReports){
        const reports=await sampleReports(db,space,found,pin.includeReports,pin.compareFrom);
        // Only attach the exact excerpt the operator previewed. In particular,
        // adding conditions later must not expand an older grant.
        const grant=[reports,reports.withSituation,reports.comparison].find(part=>part?.fingerprint===pin.includeReports);
        if(!grant||(pin.compareFrom&&grant!==reports.comparison))stale();
        selected.push({...found,originalLength:found.text.length,text:found.text+'\n\n'+grant.text});
      }else selected.push(found);
    }
    return {sources:selected,nextOffset:null};
  }
  // The live breakdown belongs to the human picker only. Keep selected
  // sources, their fingerprints, eligibility and sharing grants unchanged.
  const page=sources.slice(0,20);
  const positiveBasis:Record<string,{delivered:number;reported:number;labels:number}>={};
  page.forEach((s,n)=>{
    if(!s.signal?.positive)return;
    const {positive}=s.signal;
    // Formal publication credit already requires a current delivery.
    const identified=rows[n].identified??positive,delivered=rows[n].delivered??positive;
    positiveBasis[s.id]={delivered,reported:identified-delivered,labels:positive-identified};
  });
  return {sources:page,nextOffset:rows.length>20?offset+20:null,...(Object.keys(positiveBasis).length?{positiveBasis}:{})};
}

// Only management sees jump targets. Workers receive the chosen text alone.
// Optional context is limited to the reported observation and search facts.
// Never append the conversation, task title, raw query, IDs or source URIs.
export async function sampleReports(db:Database,space:string,source:FieldSource,pinned?:string,anchor?:number){
  if(scopeOf(space)!=='role'||source.type!=='memory'||!source.signal)stale();
  const node=await db.get(`SELECT n.content FROM nodes n JOIN memory_role_namespaces ns ON n.domain_id=ns.domain_id
    WHERE 'role:'||ns.role_id=? AND n.domain_kind='personal' AND n.id=? AND n.updated_at=? AND n.superseded_by IS NULL`,
    [space,source.id.slice('memory:'.length),source.revision]);
  if(!node)stale();
  // A successful retry should not hide the first, returned attempt.
  // No delivery join is needed when there was no contrary evidence.
  const priority=source.signal.contrary?
    `CASE WHEN i.contrary OR (x.focus IS NOT NULL AND (${assessmentSignal})='returned') THEN 1 ELSE 0 END`:'i.contrary';
  const rows=await db.all(`WITH candidates AS MATERIALIZED (
    SELECT i.report,i.slot,${priority} contrary,p.created_at at,${taskKey} task
    FROM knowledge_use_index i JOIN memory_use_reports p ON p.id=i.report
    LEFT JOIN memory_usage_items c ON c.recall_id=p.recall_id ${contextJoin}
    WHERE i.space=? AND i.source=? AND i.version=? AND i.hash=? AND (i.used OR i.contrary)
  ), samples AS (
    SELECT *,row_number() OVER(PARTITION BY task ORDER BY contrary DESC,at DESC,report) choice FROM candidates
  ), selected AS (
    SELECT * FROM samples WHERE choice=1 ORDER BY contrary DESC,at DESC,report LIMIT 3
  )
  SELECT p.payload->>'outcome' outcome,json_extract(p.payload,'$.observations['||s.slot||'].disposition') disposition,
    json_extract(p.payload,'$.observations['||s.slot||'].issue') issue,
    json_extract(p.payload,'$.observations['||s.slot||'].fit') fit,
    json_extract(p.payload,'$.observations['||s.slot||'].checkedAction') checkedAction,
    json_extract(p.payload,'$.observations['||s.slot||'].reason') reason,
    CASE WHEN x.seq IS NOT NULL THEN c.recall_id END recallId,
    CASE WHEN x.seq IS NOT NULL THEN json_extract(p.payload,'$.observations['||s.slot||'].context') END context,
    x.focus->>'title' taskTitle,l.scope->'situation' situation
    FROM selected s JOIN memory_use_reports p ON p.id=s.report
    LEFT JOIN memory_usage_items c ON c.recall_id=p.recall_id ${contextJoin}
    LEFT JOIN episode_reads l ON x.seq IS NOT NULL AND l.id=c.recall_id
    ORDER BY s.contrary DESC,s.at DESC,s.report`,
    [space,source.id,Number(source.revision),digest(node.content)]);
  if(!rows.length)stale();
  const labels:Record<string,string>={completed:'完成',failed:'失败',partial:'部分完成',unknown:'结果未知',
    used:'采用',rejected:'未采用',unassessed:'未评估',incorrect:'有误',outdated:'已过时',incomplete:'不完整',missing_anchor:'缺少依据'};
  const lines=rows.map(r=>{
    // Keep the previous character limit and plain grant stable on safe text.
    const reason=Array.from(localText(r.reason,Number.MAX_SAFE_INTEGER)??'未说明原因');
    const fit=new Map([['applies','本次适用'],['excluded','条件不符'],['unknown','条件未明']]).get(r.fit);
    return [...[r.outcome,r.disposition,r.issue].filter(Boolean).map(k=>labels[k]??k),fit].filter(Boolean).join(' · ')+'\n'+
      (r.checkedAction?'核对操作 · '+localText(r.checkedAction,96)+'\n':'')+
      reason.slice(0,360).join('')+(reason.length>360?'…':'');
  });
  const names=new Map([['purpose','目标'],['constraint','约束'],['environment','环境'],['problem','问题']]);
  const context=rows.map(r=>{
    const facts=situationSchema.safeParse(JSON.parse(r.situation??'[]'));
    const brief=facts.success?facts.data.map(f=>(names.get(f.key)??f.key)+' '+f.value).join(' · '):'';
    return [localText(r.context,240),localText(brief,420)].filter(Boolean).join(' / ');
  });
  function excerpts(includeContext:boolean){
    const groups=new Map<string,number[]>();
    for(const [i,line] of lines.entries()){
      const excerpt=includeContext&&context[i]?line+'\n使用情境 · '+context[i]:line;
      groups.set(excerpt,[...groups.get(excerpt)??[],i+1]);
    }
    const distinct=Array.from(groups,([excerpt,positions])=>positions.join('、')+'. '+excerpt);
    if(groups.size<lines.length)distinct.push('部分节选相同，不能据此认定在不同条件下都有效。');
    return distinct;
  }
  const preview=(parts:string[])=>{
    const text='使用说明节选（待核实）\n'+parts.join('\n');
    return {text,fingerprint:digest({space,source:source.fingerprint,text})};
  };
  // An active older grant remains valid only for the same source and
  // precisely the plain text approved before duplicate lines were folded.
  const old=pinned?preview(lines.map((line,i)=>(i+1)+'. '+line)):undefined;
  const plain=old&&old.fingerprint===pinned?old:preview(excerpts(false));
  const withSituation=context.some(Boolean)?preview(excerpts(true)):undefined;
  // Ordinary lists, searches and already matched grants never fetch a pair.
  // Only the manager sees the live links. Do not let the most recent three
  // rejections crowd all adoptions out of the comparison, or vice versa.
  let comparison:ReturnType<typeof compareReports>;
  if(source.signal.used&&source.signal.contrary&&(!pinned||![plain.fingerprint,withSituation?.fingerprint].includes(pinned))){
    const pairs=await db.all(`WITH candidates AS (
      SELECT p.recall_id recallId,p.id report,p.created_at at,i.slot,${taskKey} task,f.disposition,
        c.seq=? focused,x.focus->>'title' taskTitle
      FROM knowledge_use_index i JOIN memory_use_reports p ON p.id=i.report
        JOIN memory_usage_items c ON c.recall_id=p.recall_id ${contextJoin}
        JOIN memory_recalls m ON m.id=p.recall_id AND 'role:'||substr(m.host_id,7)=i.space
        JOIN memory_recall_feedback f ON f.recall_id=m.id AND f.host_id=m.host_id
          AND f.memory_id=substr(i.source,8) AND f.disposition IN ('used','rejected')
          AND f.disposition=json_extract(p.payload,'$.observations['||i.slot||'].disposition')
      WHERE i.space=? AND i.source=? AND i.version=? AND i.hash=? AND x.seq IS NOT NULL
    ), per_task AS (
      SELECT *,row_number() OVER(PARTITION BY task,disposition ORDER BY focused DESC,at DESC,report) choice FROM candidates
    ), recent AS (
      SELECT *,row_number() OVER(PARTITION BY disposition ORDER BY focused DESC,at DESC,report) rank FROM per_task WHERE choice=1
    )
    SELECT r.recallId,r.task,r.taskTitle,r.focused,r.disposition,p.payload->>'outcome' outcome,l.scope->'situation' situation,
      json_extract(p.payload,'$.observations['||r.slot||'].issue') issue,
      json_extract(p.payload,'$.observations['||r.slot||'].fit') fit,
      json_extract(p.payload,'$.observations['||r.slot||'].checkedAction') checkedAction,
      json_extract(p.payload,'$.observations['||r.slot||'].reason') reason,
      json_extract(p.payload,'$.observations['||r.slot||'].context') context
      FROM recent r JOIN memory_use_reports p ON p.id=r.report LEFT JOIN episode_reads l ON l.id=r.recallId
      WHERE r.rank<=12 ORDER BY r.at DESC,r.report`,
      [anchor??null,space,source.id,Number(source.revision),digest(node.content)]);
    comparison=compareReports(space,source.fingerprint,pairs,anchor);
  }
  const ids=[...rows.flatMap(r=>r.recallId?[r.recallId]:[]),...Object.values(comparison?.receipts??{})];
  const outcomes=pinned?undefined:await exampleDeliveries(db,ids,space,source.id.slice('memory:'.length),Number(source.revision));
  const examples=rows.flatMap((r,i)=>r.recallId?[{position:i+1,recallId:r.recallId,
    taskTitle:localText(r.taskTitle,120),delivery:outcomes?.get(r.recallId)}]:[]);
  const deliveries=comparison&&outcomes?{used:outcomes.get(comparison.receipts.used),
    rejected:outcomes.get(comparison.receipts.rejected)}:undefined;
  return {...plain,examples,withSituation,comparison,deliveries};
}
