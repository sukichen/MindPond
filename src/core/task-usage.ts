/** Usage is evidence about a task, never permission to access it. Callers
 * authorize the source and hold the same transaction as the policy check. */
import type {Database} from 'sqlite';
import {z} from 'zod';
import {MindPondError} from './errors.js';
import {digest,stableJSON} from './growth.js';
import {modelLabel} from './run-environment.js';

const amount=z.number().int().nonnegative().max(1_000_000_000);
const id=z.string().refine(modelLabel);
const counter=z.object({id,generation:id,sequence:amount,fromZero:z.literal(true).optional()}).strict();
export const usageEntry=z.object({
  key:z.string().trim().min(1).max(160),phase:z.enum(['assignment','work','review','memory']),
  model:z.string().trim().min(1).max(128),meter:z.enum(['billable','local','subscription','unknown']),
  attempt:amount.positive().optional(),callId:id.optional(),counter:counter.optional(),
  source:z.enum(['manual','plugin','host','pondbridge','estimate']).optional(),
  responses:amount.optional(),mcpCalls:amount.optional(),failures:amount.optional(),elapsedMs:amount.optional(),
  inputTokens:amount.optional(),cachedInputTokens:amount.optional(),cacheWriteTokens:amount.optional(),
  inputExcludesCache:z.boolean().optional(),outputTokens:amount.optional(),reasoningTokens:amount.optional(),
  outputExcludesReasoning:z.boolean().optional(),totalTokens:amount.optional(),
  costMicrousd:amount.optional(),costKind:z.enum(['reported','estimate']).optional()
}).strict().superRefine((i,ctx)=>{
  const issue=(field:string,message:string)=>ctx.addIssue({code:'custom',path:[field],message});
  if(i.counter){
    if(i.totalTokens===undefined||i.callId||i.counter.fromZero&&i.counter.sequence!==0||
      [i.inputTokens,i.outputTokens,i.costMicrousd,i.responses,i.mcpCalls,i.elapsedMs,i.failures].some(v=>v!==undefined))
      issue('counter','Use cumulative totalTokens only. Set fromZero only on sequence 0 of a confirmed new generation.');
  }
  if(i.callId&&i.responses!==undefined&&i.responses!==1)issue('responses','A call ID represents exactly one response.');
  if((i.costMicrousd!==undefined)!==(i.costKind!==undefined)||i.costMicrousd!==undefined&&i.meter!=='billable')
    issue('costMicrousd','Only billable usage accepts a cost paired with reported or estimate.');
  if(i.source==='estimate'&&i.costKind==='reported')issue('costKind','An estimate cannot be a reported bill.');
  if(!i.callId&&[i.responses,i.mcpCalls,i.inputTokens,i.outputTokens,i.totalTokens,i.elapsedMs,i.failures,i.costMicrousd].every(v=>v===undefined))
    issue('totalTokens','Provide a metric or a call ID for an unmetered call.');
  const cache=(i.cachedInputTokens??0)+(i.cacheWriteTokens??0);
  if((i.cachedInputTokens!=null||i.cacheWriteTokens!=null||i.inputExcludesCache)&&
    (i.inputTokens==null||!i.inputExcludesCache&&cache>i.inputTokens))
    issue('inputTokens','Supply inclusive inputTokens, or explicitly set inputExcludesCache.');
  if((i.reasoningTokens!=null||i.outputExcludesReasoning)&&
    (i.outputTokens==null||!i.outputExcludesReasoning&&(i.reasoningTokens??0)>i.outputTokens))
    issue('outputTokens','Supply inclusive outputTokens, or explicitly set outputExcludesReasoning.');
  const {input,output}=components(i);
  if(i.totalTokens!=null&&((input??0)+(output??0)>i.totalTokens||
    input!=null&&output!=null&&input+output!==i.totalTokens))issue('totalTokens','Total disagrees with the token breakdown. Check cache and reasoning inclusion.');
});
export type Entry=z.infer<typeof usageEntry>;
export const usageFields={recordingRevision:z.number().int().nonnegative().optional(),entry:z.union([usageEntry,z.array(usageEntry).min(1).max(128)]).optional()};
type Row={window:number;uid:string;origin:string;entry:Entry;executor:string|null;previous?:number|null;ambiguous:number};
const conflict=()=>new MindPondError('idempotency_conflict','A usage key, shared call ID or counter position already has a different measurement.');
const invalid=(message:string)=>new MindPondError('invalid_input',message);
function components(e:Entry){
  const input=e.inputTokens==null?null:e.inputTokens+(e.inputExcludesCache?(e.cachedInputTokens??0)+(e.cacheWriteTokens??0):0);
  const output=e.outputTokens==null?null:e.outputTokens+(e.outputExcludesReasoning?e.reasoningTokens??0:0);
  return {input,output};
}

export async function initTaskUsage(db:Database){
  await db.exec(`
    CREATE TABLE IF NOT EXISTS task_usage_receipts(
      uid TEXT NOT NULL REFERENCES task_registry(uid) ON DELETE CASCADE,
      origin TEXT NOT NULL, event TEXT NOT NULL, shared TEXT, stream TEXT, seq INTEGER,
      executor TEXT, ambiguous INTEGER NOT NULL, payload TEXT NOT NULL, policy_revision INTEGER NOT NULL,
      PRIMARY KEY(uid,origin,event), UNIQUE(stream,seq)
    );
    CREATE INDEX IF NOT EXISTS task_usage_shared ON task_usage_receipts(shared) WHERE shared IS NOT NULL;
  `);
}

// Preserve existing manager imports. Older versions only wrote guided usage.
// Read these in place to avoid copying entries or changing their provenance.
export async function recordUsage(db:Database,uid:string,entry:Entry,channel?:{binding:string;executor:string;ambiguous:boolean}){
  const window=(await db.get('SELECT revision FROM task_recording_policy WHERE id=1')).revision;
  const origin=channel?'signed':'manual';
  const event=digest([channel?.binding,entry.source??'manual',entry.key]);
  const shared=entry.callId?digest([channel?.binding,entry.callId]):null;
  const stream=entry.counter?digest([channel?.binding,entry.source??'manual',entry.counter.id,entry.counter.generation]):null;
  const seq=entry.counter?.sequence??null;
  const payload=stableJSON(entry);
  const prior=await db.get(`SELECT payload FROM task_usage_receipts WHERE uid=? AND origin=? AND event=?`,[uid,origin,event]);
  if(prior){
    if(prior.payload!==payload)throw conflict();
    return;
  }
  if(!channel&&(!entry.source||entry.source==='manual')){
    const old=await db.get('SELECT entry FROM office_guided_usage g JOIN task_registry r ON g.task_id=r.guided_id WHERE r.uid=? AND g.key=?',[uid,entry.key]);
    if(old){
      if(stableJSON(JSON.parse(old.entry))!==payload)throw conflict();
      return;
    }
  }
  let executor=channel?.executor??null;
  if(entry.attempt!=null){
    const run=await db.get(`SELECT r.role_id FROM task_runs r JOIN task_recording_policy p ON p.id=1
      WHERE r.uid=? AND r.policy_revision=p.revision AND r.attempt=?`,[uid,entry.attempt]);
    if(!run)throw invalid('Attempt not found in this task and recording window.');
    if(entry.phase==='work')executor=run.role_id;
  }
  if(shared){
    const seen=await db.get('SELECT uid,payload FROM task_usage_receipts WHERE shared=?',[shared]);
    if(seen&&(seen.uid!==uid||measurement(JSON.parse(seen.payload))!==measurement(entry)))throw conflict();
  }
  if(stream&&await db.get('SELECT 1 FROM task_usage_receipts WHERE stream=? AND seq=?',[stream,seq]))throw conflict();
  if((await db.get('SELECT COUNT(*) n FROM task_usage_receipts WHERE uid=?',[uid])).n>=10000)
    throw invalid('The receipt limit for this task is 10000. Start a separate task for further work.');
  await db.run('INSERT INTO task_usage_receipts VALUES(?,?,?,?,?,?,?,?,?,?)',
    [uid,origin,event,shared,stream,seq,executor,Number(channel?.ambiguous??false),payload,window]);
}
function measurement({key,source,...rest}:Entry){return stableJSON(rest);}

function totals(){
  return {knownTokens:0,known:0,records:0,completeTokens:null as number|null,
    reportedMicrousd:null as number|null,estimatedMicrousd:null as number|null,missingCostEntries:0};
}
type Totals=ReturnType<typeof totals>;
function add(sum:Totals,e:Entry,tokens:number|null){
  sum.records++;
  if(tokens!=null){sum.known++;sum.knownTokens+=tokens;}
  if(e.meter==='billable'){
    if(e.costMicrousd==null)sum.missingCostEntries++;
    else if(e.costKind==='reported')sum.reportedMicrousd=(sum.reportedMicrousd??0)+e.costMicrousd;
    else sum.estimatedMicrousd=(sum.estimatedMicrousd??0)+e.costMicrousd;
  }
  sum.completeTokens=sum.known===sum.records?sum.knownTokens:null;
}

export function reconcileUsage(uid:string,rows:Row[]){
  const groups=new Map<string,Totals & {
    model:string;meter:string;phase:string;attempt:number|null;executor:string|null;
    source:string;child:boolean;window:number;taskUid:string
  }>();
  const work=totals(),direct=totals(),inclusive=totals(),unassigned=totals();
  const warnings=new Set<string>(),seen=new Map<string,Entry>();
  const entries:Entry[]=[];
  // No shared identity: prefer one feed for an overlapping task/model/phase.
  // Never estimate overlap from matching timestamps or similar token counts.
  const feeds=new Map<string,{rank:number;source:string;allIdentified:boolean}>();
  const bucket=(r:Row)=>JSON.stringify([r.uid,r.window,r.entry.model,r.entry.phase]);
  const feed=(r:Row)=>r.origin==='signed'?'signed':r.entry.source??'manual';
  const priorities=['signed','host','plugin','pondbridge','manual','estimate'];
  for(const r of rows){
    const k=bucket(r),source=feed(r),rank=priorities.indexOf(source),prev=feeds.get(k);
    feeds.set(k,{rank:Math.min(prev?.rank??rank,rank),source:prev&&prev.rank<rank?prev.source:source,
      allIdentified:!!r.entry.callId&&(prev?.allIdentified??true)});
  }
  let duplicates=0,excluded=0;
  for(const r of rows.sort((a,b)=>priorities.indexOf(feed(a))-priorities.indexOf(feed(b)))){
    const e=r.entry,source=feed(r),preferred=feeds.get(bucket(r))!;
    if(!preferred.allIdentified&&source!==preferred.source){
      warnings.add('source_overlap');excluded++;continue;
    }
    if(e.callId){
      const key=JSON.stringify([r.uid,e.callId]);
      const first=seen.get(key);
      if(first){
        if(first.totalTokens!==e.totalTokens||first.model!==e.model||first.phase!==e.phase){
          warnings.add('source_conflict');excluded++;
        }else duplicates++;
        continue;
      }
      seen.set(key,e);
    }
    const {input,output}=components(e);
    let tokens=e.totalTokens??(input==null||output==null?null:input+output);
    if(e.counter){
      const base=e.counter.fromZero?0:r.previous;
      if(base==null){warnings.add('counter_gap');tokens=null;}
      else if(base>e.totalTokens!){warnings.add('counter_reset');tokens=null;}
      else tokens=e.totalTokens!-base;
    }
    if(r.ambiguous){warnings.add('unassigned');add(unassigned,e,tokens);continue;}
    if(r.uid===uid){
      add(direct,e,tokens);
      if(e.phase==='work')add(work,e,tokens);
      entries.push(e);
    }
    add(inclusive,e,tokens);
    const fields={window:r.window,taskUid:r.uid,model:e.model,meter:e.meter,phase:e.phase,attempt:e.attempt??null,executor:r.executor,source,child:r.uid!==uid};
    const key=JSON.stringify(fields);
    if(!groups.has(key))groups.set(key,{...fields,...totals()});
    add(groups.get(key)!,e,tokens);
  }
  if(excluded||unassigned.records)work.completeTokens=direct.completeTokens=inclusive.completeTokens=null;
  return {work,direct,inclusive,unassigned,duplicates,excluded,warnings:[...warnings],
    groupCount:groups.size,groups:[...groups.values()].slice(0,200),entries};
}

// A single-task receipt covers all windows. Performance samples must stay
// inside the requested recording window, including child tasks and counters.
export async function taskUsageRows(db: Database, rootsJson: string, window?: number) {
  type Receipt = Omit<Row, 'entry'> & {root: string; payload: string};
  const params = window === undefined ? [rootsJson, 0] : [rootsJson, window, window];
  const rows = await db.all<Receipt[]>(`WITH RECURSIVE tree(root,uid) AS (
    SELECT value,value FROM json_each(?) UNION SELECT t.root,d.uid FROM tree t
      JOIN task_definitions d ON d.parent_uid=t.uid JOIN task_registry r ON r.uid=d.uid AND d.revision=r.revision)
    SELECT t.root,a.uid,a.origin,a.payload,a.executor,a.ambiguous,a.policy_revision AS window,
      CASE WHEN p.policy_revision=a.policy_revision AND p.uid=a.uid AND p.executor IS a.executor AND p.ambiguous=0
        AND json_extract(p.payload,'$.attempt') IS json_extract(a.payload,'$.attempt')
        AND json_extract(p.payload,'$.model')=json_extract(a.payload,'$.model')
        AND json_extract(p.payload,'$.phase')=json_extract(a.payload,'$.phase')
        AND json_extract(p.payload,'$.meter')=json_extract(a.payload,'$.meter')
      THEN json_extract(p.payload,'$.totalTokens') END previous
    FROM tree t JOIN task_usage_receipts a ON a.uid=t.uid ${window===undefined?'':'AND a.policy_revision=?'}
    LEFT JOIN task_usage_receipts p ON p.stream=a.stream AND p.seq=a.seq-1
    UNION ALL SELECT t.root,t.uid,'manual',g.entry,NULL,0,0,NULL FROM tree t
      JOIN task_registry r ON r.uid=t.uid JOIN office_guided_usage g ON g.task_id=r.guided_id
      WHERE ?=0
    LIMIT 20001`, params);
  if (rows.length > 20000) return null;
  return rows.map(({payload, ...row}) => ({...row, entry: JSON.parse(payload) as Entry}));
}

export async function readUsage(db:Database,uid:string){
  const data = await taskUsageRows(db, JSON.stringify([uid]));
  if (!data) {
    const bounded=reconcileUsage(uid,[]);
    bounded.warnings.push('over_budget');
    return bounded;
  }
  return reconcileUsage(uid, data);
}

export async function managerUsage(db:Database,uid:string,policy:{mode:string;revision:number},observed:boolean,
  input:{entry?:Entry|Entry[];recordingRevision?:number}){
  const canImport=policy.mode!=='off'&&(policy.revision===0||observed);
  if(input.entry){
    if(policy.mode==='off')throw new MindPondError('scope_denied','Task recording is off. No usage was imported.');
    if((input.recordingRevision??0)!==policy.revision)throw new MindPondError('stale_version','Recording mode changed. Reopen the task.');
    if(!canImport)throw invalid('No task observations in this recording window. Do not backfill earlier usage.');
    for(const e of Array.isArray(input.entry)?input.entry:[input.entry])await recordUsage(db,uid,e);
  }
  const {entries,...usage}=policy.mode==='off'?reconcileUsage(uid,[]):await readUsage(db,uid);
  const {reportedMicrousd,estimatedMicrousd,missingCostEntries}=usage.direct;
  return {canImport,usage,entries:entries.slice(-100),entryCount:entries.length,billable:{reportedMicrousd,estimatedMicrousd,missingCostEntries}};
}

const hostReport=z.discriminatedUnion('action',[
  z.object({action:z.literal('focus')}).strict(),
  z.object({action:z.literal('report'),run:z.string().uuid(),revision:amount.positive(),callId:id,
    model:id,totalTokens:amount.optional()}).strict()
]);
type Binding={roleId:string;bindingId:string;bindingEpoch:number};

// A host may report one measurement against a previously observed focus.
// It never gets the manager projection, task contents or an arbitrary selector.
export async function hostUsage(db:Database,raw:unknown,binding:Binding){
  const parsed=hostReport.safeParse(raw);
  if(!parsed.success)throw invalid('Expected focus or report with run, revision, callId, model and optional totalTokens.');
  const input=parsed.data;
  const rows=await db.all(`SELECT r.id,r.uid,r.attempt,r.state,r.event,r.revision,
      json_extract(e.snapshot,'$.model.id') model
    FROM task_runs r JOIN role_bindings b ON b.id=r.binding_id AND b.epoch=r.binding_epoch
    JOIN task_recording_policy p ON p.id=1 AND p.mode<>'off' AND p.revision=r.policy_revision
    LEFT JOIN task_run_environments e ON e.run_id=r.id
    WHERE b.state='active' AND b.id=? AND b.epoch=? AND b.role_id=? AND r.role_id=b.role_id
      AND (r.state='active' OR r.id=?) LIMIT 3`,
    [binding.bindingId,binding.bindingEpoch,binding.roleId,input.action==='report'?input.run:null]);
  if(input.action==='focus')return rows.length===1?{run:rows[0].id,revision:rows[0].revision}:{run:null};
  const run=rows.find(r=>r.id===input.run);
  if(!run)throw new MindPondError('scope_denied','The bound task or recording window is no longer available.');
  // The tool in this very response can submit the work before OpenCode
  // publishes its final usage. No intervening pause, retry or switch is safe.
  const unchanged=run.state==='active'&&run.revision===input.revision;
  const submitted=run.state==='closed'&&run.event==='submit'&&run.revision===input.revision+1;
  const ambiguous=rows.length!==1||!(unchanged||submitted)||!!run.model&&run.model!==input.model;
  const entry=usageEntry.parse({key:input.callId,callId:input.callId,model:input.model,meter:'unknown',
    phase:'work',attempt:run.attempt,totalTokens:input.totalTokens});
  await recordUsage(db,run.uid,entry,{binding:binding.bindingId,executor:binding.roleId,ambiguous});
  return {received:true};
}
