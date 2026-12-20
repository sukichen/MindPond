/** A delivery freezes its definition. Review revisions only append, and never
 * upgrade a self report or operator-supplied reference to verified evidence. */
import {z} from 'zod';
import type {Database} from 'sqlite';
import {MindPondError} from './errors.js';
import {digest,stableJSON} from './growth.js';

const label=z.string().trim().min(1).max(80);
const dimension=z.enum(['quality','robustness','efficiency','documentation']);
const distinct=(items:string[])=>new Set(items).size===items.length;
export const acceptance=z.object({
  mode:z.enum(['self','human','supervisor','automatic','independent','combined']),
  template:label,version:label,
  gates:z.array(label).max(8).refine(distinct,'Duplicate gate').optional(),
  dimensions:z.array(dimension).max(4).refine(distinct,'Duplicate dimension').optional()
}).strict();
export const reviewDetails=z.object({
  gates:z.array(z.object({name:label,result:z.enum(['pass','fail','unknown'])}).strict()).max(8).optional(),
  ratings:z.array(z.object({name:dimension,score:z.number().int().min(1).max(5).nullable()}).strict()).max(4).optional(),
  evidence:z.string().trim().min(1).max(600).optional(),
  checks:z.object({passed:z.number().int().nonnegative(),total:z.number().int().positive()}).strict().optional()
}).strict();
export const decision=z.object({
  uid:z.string().regex(/^task_[a-f0-9]{32}$/),version:z.number().int().positive(),
  expectedSourceRevision:z.number().int().positive(),expectedReviewRevision:z.number().int().nonnegative(),
  key:z.string().trim().min(1).max(160),verdict:z.enum(['accept','revise','reject','unknown']),
  note:z.string().trim().max(900).optional(),details:reviewDetails.optional()
}).strict();

export async function initTaskAcceptance(db:Database){
  await db.exec(`
    CREATE TABLE IF NOT EXISTS task_deliveries(
      uid TEXT NOT NULL REFERENCES task_registry(uid) ON DELETE CASCADE,
      version INTEGER NOT NULL,source_revision INTEGER NOT NULL,definition_revision INTEGER NOT NULL,
      actor TEXT NOT NULL,fingerprint TEXT NOT NULL,created_at INTEGER NOT NULL,
      PRIMARY KEY(uid,version),UNIQUE(uid,source_revision));
    CREATE TABLE IF NOT EXISTS task_assessments(
      uid TEXT NOT NULL,version INTEGER NOT NULL,revision INTEGER NOT NULL,
      actor TEXT NOT NULL,key TEXT NOT NULL,request_hash TEXT NOT NULL,verdict TEXT NOT NULL,
      details TEXT NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(uid,version,revision),
      UNIQUE(uid,actor,key),FOREIGN KEY(uid,version) REFERENCES task_deliveries(uid,version) ON DELETE CASCADE);
    CREATE TRIGGER IF NOT EXISTS delivery_frozen BEFORE UPDATE ON task_deliveries
      BEGIN SELECT RAISE(ABORT,'Delivery snapshots cannot change'); END;
    CREATE TRIGGER IF NOT EXISTS assessment_frozen BEFORE UPDATE ON task_assessments
      BEGIN SELECT RAISE(ABORT,'Append a correction instead'); END;`);
}

export async function captureDelivery(db:Database,uid:string,revision:number,actor:string,content:unknown,at:number){
  await db.run(`INSERT INTO task_deliveries
    SELECT uid,coalesce((SELECT max(version) FROM task_deliveries WHERE uid=t.uid),0)+1,
      source_revision,revision,?,?,? FROM task_current t WHERE uid=? AND source_revision=?`,
    [actor,digest(content),at,uid,revision]).then(r=>{
      if(!r.changes)throw new MindPondError('stale_version','Reload the task before submitting.');
    });
}

type Delivery={version:number;sourceRevision:number;definitionRevision:number;actor:string;fingerprint:string;
  createdAt:number;plan:z.infer<typeof acceptance>|null;reviewRevision:number;verdict:string|null};
export async function currentDelivery(db:Database,uid:string):Promise<Delivery|null>{
  const row=await db.get<Omit<Delivery,'plan'>&{plan:string|null}>(`
    SELECT d.version,d.source_revision sourceRevision,d.definition_revision definitionRevision,
      d.actor,d.fingerprint,d.created_at createdAt,t.acceptance plan,
      coalesce(a.revision,0) reviewRevision,a.verdict
    FROM task_deliveries d LEFT JOIN task_definitions t ON t.uid=d.uid AND t.revision=d.definition_revision
      LEFT JOIN task_assessments a ON a.uid=d.uid AND a.version=d.version
    WHERE d.uid=? ORDER BY d.version DESC,a.revision DESC LIMIT 1`,[uid]);
  return row?{...row,plan:row.plan?JSON.parse(row.plan):null}:null;
}

export async function assessmentView(db:Database,uid:string,status:string,sourceRevision:number){
  const current=await currentDelivery(db,uid);
  const first=await db.get<{verdict:string}>('SELECT verdict FROM task_assessments WHERE uid=? AND version=1 AND revision=1',[uid]);
  const history=await db.all<{details:string}[]>(`SELECT a.version,a.revision,a.actor,a.created_at at,a.verdict,a.details,
    d.source_revision sourceRevision,d.definition_revision definitionRevision,d.fingerprint
    FROM task_assessments a JOIN task_deliveries d USING(uid,version)
    WHERE a.uid=? ORDER BY a.version DESC,a.revision DESC LIMIT 50`,[uid]);
  const passed=(v?:string|null)=>v==='accept'?true:v==='reject'||v==='revise'?false:null;
  return {uid,sourceRevision,status,current,firstPassed:passed(first?.verdict),
    finalPassed:status==='done'?passed(current?.verdict):null,
    history:history.map(h=>({...h,details:JSON.parse(h.details)}))};
}

type Input=z.infer<typeof decision>;
const bad=(message:string):never=>{throw new MindPondError('invalid_input',message)};
export async function replayAssessment(db:Database,input:Input,actor:string){
  const prior=await db.get<{request_hash:string}>(
    'SELECT request_hash FROM task_assessments WHERE uid=? AND actor=? AND key=?',[input.uid,actor,input.key]);
  if(prior&&prior.request_hash!==digest(input))
    throw new MindPondError('idempotency_conflict','Use a new review key for a changed decision.');
  return !!prior;
}

export async function recordVerdict(db:Database,input:Input,actor:string,at:number,
  provenance:{auditOverride?:boolean;packetId?:string}={}){
  const current=await currentDelivery(db,input.uid);
  if(!current||current.version!==input.version||current.reviewRevision!==input.expectedReviewRevision)
    throw new MindPondError('stale_version','Delivery or review changed. Reload before deciding.');
  if(actor!=='human'&&actor===current.actor)
    throw new MindPondError('scope_denied','The submitter cannot review their own delivery. Ask another supervisor or the user.');
  const {verdict,note,details={}}=input;
  const {gates=[],ratings=[],checks,evidence}=details;
  const {mode,gates:required=[],dimensions=[]}=current.plan??{};
  if((current.reviewRevision||verdict!=='accept')&&!note)bad('Explain the correction, missing evidence or rework required.');
  if(!distinct(gates.map(g=>g.name))||gates.some(g=>!required.includes(g.name))||
     !distinct(ratings.map(r=>r.name))||ratings.some(r=>!dimensions.includes(r.name)))
    bad('Use only the gates and dimensions frozen on this delivery, once each.');
  if(checks&&(!evidence||checks.passed>checks.total))bad('Provide a test reference and valid pass count.');
  if(verdict==='accept'){
    if(required.some(name=>!gates.some(g=>g.name===name&&g.result==='pass')))
      bad('Every required gate must pass. Supply assessment.gates or request rework.');
    if(actor!=='human'&&['human','combined','automatic'].includes(mode??''))
      throw new MindPondError('scope_denied','This template requires the human manager to confirm the result.');
    if(mode==='automatic'&&!checks)bad('Record the test result, pass count and evidence reference.');
    if(checks&&checks.passed!==checks.total)bad('Not all checks passed. Request rework or reject.');
    if((mode==='independent'||mode==='combined')&&!provenance.packetId&&!(actor==='human'&&evidence))
      bad('Supply a completed independent review packet or have a manager reference an external review.');
  }
  const record={...details,note:note||null,...provenance,
    source:actor==='human'?'manager':'supervisor',externalReference:evidence?'reported':null};
  await db.run('INSERT INTO task_assessments VALUES(?,?,?,?,?,?,?,?,?)',
    [input.uid,current.version,current.reviewRevision+1,actor,input.key,digest(input),verdict,stableJSON(record),at]);
}
