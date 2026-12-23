/** Optional, bounded observations. Business state and receipts remain authoritative.
 * Observe inside the source mutation, after its authorization and replay checks. */
import {hostUsage,initTaskUsage,managerUsage,usageFields} from './task-usage.js';
import type {Database} from 'sqlite';
import {runTarget,runTimeline} from './task-runs.js';
import {z} from 'zod';
import {MindPondError} from './errors.js';
import {digest} from './growth.js';
import type {TrustedCallContext} from './trust.js';

const mode=z.enum(['off','basic','deep']);
const change=z.object({mode,expectedRevision:z.number().int().nonnegative()}).strict();
const roleTarget=z.object({
  ...usageFields,
  before:z.number().int().positive().optional(),roleId:z.string().uuid(), taskId:z.string().regex(/^[A-Za-z0-9_.:-]{1,160}$/),
  officeId:z.string().min(1).max(160).nullable()
}).strict();
type Policy={mode:z.infer<typeof mode>;revision:number};
type Target={guidedId:string}|{roleId:string;taskId:string};
type Summary={updates:number;lastAt:number;status:string;sourceRevision:number|null;evidenceRevision:number|null;evidenceSha256:string|null};

export async function initRecording(db:Database){
  await initTaskUsage(db);
  await db.exec(`
    CREATE TABLE IF NOT EXISTS task_recording_policy(
      id INTEGER PRIMARY KEY CHECK(id=1), mode TEXT NOT NULL CHECK(mode IN ('off','basic','deep')),
      revision INTEGER NOT NULL
    );
    INSERT OR IGNORE INTO task_recording_policy VALUES(1,'basic',0);
    CREATE TRIGGER IF NOT EXISTS forget_usage_focus AFTER UPDATE OF revision ON task_recording_policy
    BEGIN
      UPDATE memory_usage_context SET focus=NULL WHERE focus IS NOT NULL;
    END;
    CREATE TABLE IF NOT EXISTS task_observations(
      guided_id TEXT UNIQUE REFERENCES office_guided_tasks(id) ON DELETE CASCADE,
      role_id TEXT, task_id TEXT,
      policy_revision INTEGER NOT NULL, updates INTEGER NOT NULL, last_at INTEGER NOT NULL,
      status TEXT NOT NULL, source_revision INTEGER, evidence_revision INTEGER, evidence_sha256 TEXT,
      UNIQUE(role_id,task_id),
      FOREIGN KEY(role_id,task_id) REFERENCES role_continuity_tasks(role_id,id) ON UPDATE CASCADE ON DELETE CASCADE,
      CHECK((guided_id IS NOT NULL AND role_id IS NULL AND task_id IS NULL) OR
            (guided_id IS NULL AND role_id IS NOT NULL AND task_id IS NOT NULL))
    );
    -- Long-running stdio clients may predate observeTask. Source revision changes
    -- and their history events share a transaction. Only count missing receipts.
    CREATE TRIGGER IF NOT EXISTS observe_role_history AFTER INSERT ON role_continuity_history
    WHEN NEW.kind='task' BEGIN
      INSERT INTO task_observations(role_id,task_id,policy_revision,updates,last_at,status,source_revision)
        SELECT t.role_id,t.id,p.revision,1,t.updated_at,t.status,CASE WHEN p.mode='deep' THEN t.revision END
        FROM role_continuity_tasks t JOIN task_recording_policy p ON p.id=1
        WHERE t.role_id=NEW.role_id AND t.id=NEW.entity_id AND t.revision=NEW.revision AND p.mode<>'off'
      ON CONFLICT(role_id,task_id) DO UPDATE SET
        updates=CASE WHEN policy_revision=excluded.policy_revision THEN updates+1 ELSE 1 END,
        last_at=excluded.last_at,status=excluded.status,source_revision=excluded.source_revision,
        evidence_revision=NULL,evidence_sha256=NULL,policy_revision=excluded.policy_revision
      WHERE policy_revision<>excluded.policy_revision OR last_at<>excluded.last_at OR status<>excluded.status
        OR source_revision IS NOT excluded.source_revision;
    END;
  `);
}

export async function recordingPolicy(db:Database):Promise<Policy>{
  const policy=await db.get<Policy>('SELECT mode,revision FROM task_recording_policy WHERE id=1');
  if(!policy || !mode.safeParse(policy.mode).success) throw new MindPondError('temporarily_unavailable','Task recording settings are unavailable.');
  return policy;
}

export async function observeTask(db:Database,target:Target,status:string,revision:number,at:number,evidence?:unknown){
  const policy=await recordingPolicy(db);
  if(policy.mode==='off')return;
  const ids='guidedId' in target?[target.guidedId,null,null]:[null,target.roleId,target.taskId];
  const deep=policy.mode==='deep';
  // Undefined = no change to guided evidence (e.g. acceptance), null = explicitly clear.
  const keep=deep&&evidence===undefined;
  await db.run(`INSERT INTO task_observations
    (guided_id,role_id,task_id,policy_revision,updates,last_at,status,source_revision,evidence_revision,evidence_sha256)
    VALUES(?,?,?,?,1,?,?,?,?,?) ON CONFLICT DO UPDATE SET
    updates=CASE WHEN policy_revision=excluded.policy_revision THEN updates+1 ELSE 1 END,
    last_at=excluded.last_at, status=excluded.status, source_revision=excluded.source_revision,
    evidence_revision=CASE WHEN ? AND policy_revision=excluded.policy_revision THEN evidence_revision ELSE excluded.evidence_revision END,
    evidence_sha256=CASE WHEN ? AND policy_revision=excluded.policy_revision THEN evidence_sha256 ELSE excluded.evidence_sha256 END,
    policy_revision=excluded.policy_revision`,
    [...ids,policy.revision,at,status,deep?revision:null,deep&&evidence!=null?revision:null,
      deep&&evidence!=null?digest(evidence):null,keep,keep]);
}

// Only call after the manager and source task have been checked in this transaction.
export async function observedSummary(db:Database,target:Target,policy:Policy){
  if(policy.mode==='off')return null;
  const guided='guidedId' in target;
  const row=await db.get<Summary>(`SELECT updates,last_at lastAt,status,source_revision sourceRevision,
    evidence_revision evidenceRevision,evidence_sha256 evidenceSha256 FROM task_observations WHERE policy_revision=? AND
    ${guided?'guided_id=?':'role_id=? AND task_id=?'}`,
    [policy.revision,...(guided?[target.guidedId]:[target.roleId,target.taskId])]);
  if(!row)return null;
  const {updates,lastAt,status}=row;
  return policy.mode==='deep'?row:{updates,lastAt,status};
}

export class TaskRecording {
  constructor(private db:Database,private write:<T>(fn:()=>Promise<T>)=>Promise<T>,
    private read:<T>(fn:()=>Promise<T>)=>Promise<T>,private clock:()=>number){}
  private admin(ctx:TrustedCallContext){
    if(!ctx?.operator || !(ctx.expiresAt>this.clock()))throw new MindPondError('scope_denied','Task recording requires a current management session.');
  }
  get(ctx:TrustedCallContext){
    this.admin(ctx);
    return recordingPolicy(this.db);
  }
  configure(value:unknown,ctx:TrustedCallContext){
    const input=change.parse(value);
    return this.write(async()=>{
      const current=await this.get(ctx);
      if(current.revision!==input.expectedRevision)
        throw new MindPondError('stale_version','Recording mode changed. Reload before choosing a mode.');
      if(current.mode===input.mode)return current;
      await this.db.run('UPDATE task_recording_policy SET mode=?,revision=revision+1 WHERE id=1',[input.mode]);
      return recordingPolicy(this.db);
    });
  }
  hostReceipt(value:unknown,binding:Parameters<typeof hostUsage>[2]){
    const focus=(value as {action?:unknown})?.action==='focus';
    return (focus?this.read:this.write)(()=>hostUsage(this.db,value,binding));
  }
  roleSummary(value:unknown,ctx:TrustedCallContext){
    const target=roleTarget.parse(value);
    return (target.entry?this.write:this.read)(async()=>{
      const policy=await this.get(ctx);
      const task=await this.db.get('SELECT 1 FROM role_continuity_tasks WHERE role_id=? AND id=? AND scope=?',
        [target.roleId,target.taskId,target.officeId??'']);
      if(!task)throw new MindPondError('not_found','Task unavailable in this role and office.');
      const ref=await runTarget(this.db,target);
      if(!ref)throw new MindPondError('not_found','Task registration unavailable.');
      const summary=await observedSummary(this.db,target,policy);
      return {policy,summary,...await managerUsage(this.db,ref.uid,policy,!!summary,target),
        ...(ref&&policy.mode!=='off'?{timeline:await runTimeline(this.db,ref.uid,target.before)}:{})};
    });
  }
}
