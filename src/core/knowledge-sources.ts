import type {Database} from 'sqlite';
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

// Count at most one positive per task, tied to the delivered content.
// Rejects, reported issues and failed attempts remain visible even on retry.
// A human's non-positive verdict covers an entire recall. Withhold credit,
// without concluding that any particular returned document was wrong.
const roleSignals=`
  reports AS (
    SELECT i.space,i.source,i.version,i.hash,p.recall_id recall,${taskLabel} task,
      i.used,i.positive AND (u.value IS NULL OR u.value IN ('helpful','helped')) positive,i.contrary
    FROM knowledge_use_index i JOIN memory_use_reports p ON p.id=i.report
      LEFT JOIN memory_usage_events u ON u.item_id=p.recall_id
    WHERE $space IS NULL OR i.space=$space
  ),
  formal_reports AS (
    SELECT e.space,e.asset,e.revision,r.uid,e.stage,t.status,a.verdict,f.acceptance,
      d.version=(SELECT max(last.version) FROM task_deliveries last WHERE last.uid=t.uid) current_delivery
    FROM knowledge_events e JOIN knowledge_assets k ON k.id=e.asset AND k.active=1
      AND k.space=e.space AND k.revision=e.revision AND k.kind=e.kind
      JOIN task_runs r ON r.id=e.run_id JOIN task_current t ON t.uid=r.uid AND t.role_id=r.role_id
      LEFT JOIN knowledge_run_delivery pin ON pin.run_id=r.id
      -- A legacy report with no pin is attributable only on an unambiguous single submission.
      LEFT JOIN task_deliveries d ON d.uid=t.uid AND d.version=coalesce(pin.version,1)
        AND (pin.version IS NOT NULL OR (r.event='submit' AND NOT EXISTS(
          SELECT 1 FROM task_deliveries newer WHERE newer.uid=t.uid AND newer.version>1)))
      LEFT JOIN task_definitions f ON f.uid=d.uid AND f.revision=d.definition_revision
      LEFT JOIN task_assessments a ON a.uid=d.uid AND a.version=d.version AND a.revision=(
        SELECT max(latest.revision) FROM task_assessments latest WHERE latest.uid=d.uid AND latest.version=d.version)
    WHERE ($space IS NULL OR e.space=$space) AND e.space='role:'||r.role_id AND e.stage IN ('used','rejected') AND e.source='role_report'
  ),
  signals AS (
    SELECT space,source,version,hash,
      count(DISTINCT task) FILTER(WHERE used) used,
      count(DISTINCT task) FILTER(WHERE positive) positive,
      count(DISTINCT recall) FILTER(WHERE contrary) contrary
    FROM reports GROUP BY space,source,version,hash
    UNION ALL
    SELECT space,'asset:'||asset,revision,NULL,
      count(DISTINCT uid) FILTER(WHERE stage='used'),
      count(DISTINCT uid) FILTER(WHERE stage='used' AND status='done' AND current_delivery
        AND (verdict='accept' OR (verdict IS NULL AND acceptance IS NULL))),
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
  return db.all<{space:string,count:number}[]>(`WITH ${roleSignals}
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

type Row={source:string,type:string,assetKind?:string,title:string,text:string,revision:string|number,hash?:string,used?:number,positive?:number,contrary?:number,due?:number};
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

export async function fieldSources(db:Database,space:string,offset=0,pins?:FieldPin[]){
  const kind=scopeOf(space),role=kind==='role';
  const rows=await db.all<Row[]>(`WITH `+(role?roleSignals:'')+`items AS (`+inventory(kind)+`)
    SELECT i.*,CASE WHEN i.type='publication' THEN (
      SELECT kind FROM knowledge_assets WHERE id=substr(i.source,7) AND space=$space
    ) END assetKind`+(role?',s.hash,s.used,s.positive,s.contrary,s.due':'')+
    ' FROM items i '+(role?'LEFT JOIN attention s ON s.source=i.source AND s.version=i.revision ':'')+
    (pins?'WHERE i.source IN (SELECT value FROM json_each($ids)) ':
      'ORDER BY '+(role?'coalesce(s.due,0) DESC,coalesce(s.used,0) DESC,coalesce(s.contrary,0) DESC,':'')+
      "i.type='observation' DESC, i.at DESC,i.source LIMIT 21 OFFSET $offset"),
    {$space:space,$owner:space.slice(kind.length+1),...(pins?{$ids:JSON.stringify(pins.map(p=>p.id))}:{$offset:offset})});
  const sources=rows.map(r=>present(space,r));
  if(pins){
    const selected=[];
    for(const pin of pins){
      const found=sources.find(s=>s.id===pin.id&&s.fingerprint===pin.fingerprint);
      if(!found)stale();
      if(pin.includeReports){
        const reports=await sampleReports(db,space,found);
        if(reports.fingerprint!==pin.includeReports)stale();
        selected.push({...found,text:found.text+'\n\n'+reports.text});
      }else selected.push(found);
    }
    return {sources:selected,nextOffset:null};
  }
  return {sources:sources.slice(0,20),nextOffset:rows.length>20?offset+20:null};
}

// Only the manager can request a preview and select it for this batch. No
// task text, report identifiers, raw session, context or source URIs are sent.
export async function sampleReports(db:Database,space:string,source:FieldSource){
  if(scopeOf(space)!=='role'||source.type!=='memory'||!source.signal)stale();
  const node=await db.get(`SELECT n.content FROM nodes n JOIN memory_role_namespaces ns ON n.domain_id=ns.domain_id
    WHERE 'role:'||ns.role_id=? AND n.domain_kind='personal' AND n.id=? AND n.updated_at=? AND n.superseded_by IS NULL`,
    [space,source.id.slice('memory:'.length),source.revision]);
  if(!node)stale();
  const rows=await db.all(`WITH samples AS (
    SELECT i.report,i.slot,i.contrary,p.created_at at,row_number() OVER(PARTITION BY ${taskLabel}
      ORDER BY i.contrary DESC,p.created_at DESC,p.id) choice
    FROM knowledge_use_index i JOIN memory_use_reports p ON p.id=i.report
    WHERE i.space=? AND i.source=? AND i.version=? AND i.hash=? AND (i.used OR i.contrary)
  ), selected AS (
    SELECT * FROM samples WHERE choice=1 ORDER BY contrary DESC,at DESC,report LIMIT 3
  )
  SELECT p.payload->>'outcome' outcome,json_extract(p.payload,'$.observations['||s.slot||'].disposition') disposition,
    json_extract(p.payload,'$.observations['||s.slot||'].issue') issue,
    json_extract(p.payload,'$.observations['||s.slot||'].reason') reason
    FROM selected s JOIN memory_use_reports p ON p.id=s.report ORDER BY s.contrary DESC,s.at DESC,s.report`,
    [space,source.id,Number(source.revision),digest(node.content)]);
  if(!rows.length)stale();
  const labels:Record<string,string>={completed:'完成',failed:'失败',partial:'部分完成',unknown:'结果未知',
    used:'采用',rejected:'未采用',unassessed:'未评估',incorrect:'有误',outdated:'已过时',incomplete:'不完整',missing_anchor:'缺少依据'};
  const text='使用说明节选（待核实）\n'+rows.map((r,i)=>{
    const reason=Array.from(String(r.reason));
    return (i+1)+'. '+[r.outcome,r.disposition,r.issue].filter(Boolean).map(k=>labels[k]??k).join(' · ')+'\n'+
      reason.slice(0,360).join('')+(reason.length>360?'…':'');
  }).join('\n');
  return {text,fingerprint:digest({space,source:source.fingerprint,text})};
}
