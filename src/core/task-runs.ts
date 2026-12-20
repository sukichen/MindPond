/** Bounded projections of actual work boundaries. All changes share the caller's
 * authorized source transaction. A task status is not a running timer. */
import {captureEnvironment,hasModelReport,initRunEnvironment,modelBoundary} from './run-environment.js';
import {randomUUID} from 'node:crypto';
import type {Database} from 'sqlite';
import {z} from 'zod';
import {MindPondError} from './errors.js';

export const runChange=z.object({
  action:z.enum(['pause','disconnect','resume','retry']),
  expectedRunRevision:z.number().int().nonnegative(),
  parallel:z.literal(true).optional()
}).strict();
type Change=z.infer<typeof runChange>;
export type RunState={attempt:number;revision:number;state:'active'|'paused'|'closed';segment:number;parallel:number};
type Run=RunState & {id:string;uid:string;role_id:string;binding_id:string;binding_epoch:number};
type Target={guidedId:string}|{roleId:string;taskId:string};
const now="CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)";

export async function initTaskRuns(db:Database){
  // Closing events must also cover old clients, reorganization and revocations
  // committed by other processes, without polling or trusting a host clock.
  await db.exec(`
    CREATE TABLE IF NOT EXISTS task_runs(
      id TEXT PRIMARY KEY NOT NULL,uid TEXT NOT NULL REFERENCES task_registry(uid) ON DELETE CASCADE,
      role_id TEXT NOT NULL,binding_id TEXT NOT NULL,binding_epoch INTEGER NOT NULL,
      policy_revision INTEGER NOT NULL,attempt INTEGER NOT NULL,revision INTEGER NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('active','paused','closed')),
      parallel INTEGER NOT NULL DEFAULT 0,segment INTEGER NOT NULL,event TEXT NOT NULL,at INTEGER NOT NULL,
      UNIQUE(uid,policy_revision,attempt)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS task_one_attempt ON task_runs(uid) WHERE state<>'closed';
    CREATE UNIQUE INDEX IF NOT EXISTS task_one_focus ON task_runs(binding_id,binding_epoch)
      WHERE state='active' AND parallel=0;
    CREATE INDEX IF NOT EXISTS task_running_role ON task_runs(role_id) WHERE state<>'closed';
    CREATE TABLE IF NOT EXISTS task_run_events(
      run_id TEXT NOT NULL REFERENCES task_runs(id) ON DELETE CASCADE,revision INTEGER NOT NULL,
      event TEXT NOT NULL,at INTEGER NOT NULL,segment INTEGER NOT NULL,state TEXT NOT NULL,parallel INTEGER NOT NULL,
      PRIMARY KEY(run_id,revision)
    );
    CREATE TRIGGER IF NOT EXISTS task_run_start AFTER INSERT ON task_runs BEGIN
      INSERT INTO task_run_events VALUES(NEW.id,NEW.revision,NEW.event,NEW.at,NEW.segment,NEW.state,NEW.parallel);
    END;
    CREATE TRIGGER IF NOT EXISTS task_run_transition AFTER UPDATE OF revision ON task_runs BEGIN
      INSERT INTO task_run_events VALUES(NEW.id,NEW.revision,NEW.event,NEW.at,NEW.segment,NEW.state,NEW.parallel);
    END;
    CREATE TRIGGER IF NOT EXISTS task_window_end BEFORE UPDATE OF revision ON task_recording_policy
    WHEN OLD.revision<>NEW.revision BEGIN
      UPDATE task_runs SET state='closed',event='window_end',at=${now},revision=revision+1 WHERE state<>'closed';
    END;
    CREATE TRIGGER IF NOT EXISTS task_binding_end AFTER UPDATE OF state,epoch,role_id ON role_bindings
    WHEN NEW.state<>'active' OR OLD.epoch<>NEW.epoch OR OLD.role_id<>NEW.role_id BEGIN
      UPDATE task_runs SET state='closed',event='unbind',at=${now},revision=revision+1
        WHERE role_id=OLD.role_id AND binding_id=OLD.id AND binding_epoch=OLD.epoch AND state<>'closed';
    END;
    CREATE TRIGGER IF NOT EXISTS task_binding_delete BEFORE DELETE ON role_bindings BEGIN
      UPDATE task_runs SET state='closed',event='unbind',at=${now},revision=revision+1
        WHERE role_id=OLD.role_id AND binding_id=OLD.id AND state<>'closed';
    END;
    CREATE TRIGGER IF NOT EXISTS task_control_pause AFTER INSERT ON office_control_requests
    WHEN NEW.state='requested' BEGIN
      UPDATE task_runs SET state='paused',event='control',at=NEW.requested_at,revision=revision+1
        WHERE role_id=NEW.role_id AND state='active';
    END;
    CREATE TRIGGER IF NOT EXISTS task_office_pause AFTER UPDATE OF state ON offices
    WHEN NEW.state<>'active' AND NEW.state<>OLD.state BEGIN
      UPDATE task_runs SET state='paused',event='office_pause',at=${now},revision=revision+1
        WHERE state='active' AND uid IN (SELECT uid FROM task_current WHERE office_id=NEW.id);
    END;
    CREATE TRIGGER IF NOT EXISTS task_role_transfer AFTER UPDATE OF role_id ON task_registry
    WHEN OLD.role_id IS NOT NEW.role_id BEGIN
      UPDATE task_runs SET state='closed',event='reassign',at=${now},revision=revision+1
        WHERE uid=OLD.uid AND state<>'closed';
    END;
    CREATE TRIGGER IF NOT EXISTS task_guided_transfer AFTER UPDATE OF owner_id ON office_guided_tasks
    WHEN OLD.owner_id<>NEW.owner_id BEGIN
      UPDATE task_runs SET state='closed',event='reassign',at=${now},revision=revision+1
        WHERE uid=(SELECT uid FROM task_registry WHERE guided_id=NEW.id) AND state<>'closed';
    END;
    CREATE TRIGGER IF NOT EXISTS task_role_finish AFTER UPDATE OF status ON role_continuity_tasks
    WHEN NEW.status<>OLD.status AND NEW.status<>'doing' BEGIN
      UPDATE task_runs SET state=CASE WHEN NEW.status IN ('done','cancelled') THEN 'closed' ELSE 'paused' END,
        event=CASE NEW.status WHEN 'done' THEN 'submit' WHEN 'todo' THEN 'pause' ELSE NEW.status END,
        at=NEW.updated_at,revision=revision+1
        WHERE uid=(SELECT uid FROM task_registry WHERE role_id=NEW.role_id AND task_id=NEW.id)
          AND state<>'closed';
    END;
    CREATE TRIGGER IF NOT EXISTS task_guided_finish AFTER UPDATE OF status ON office_guided_tasks
    WHEN NEW.status<>OLD.status AND NEW.status IN ('review','done','cancelled','blocked') BEGIN
      UPDATE task_runs SET state=CASE WHEN NEW.status='blocked' THEN 'paused' ELSE 'closed' END,
        event=CASE WHEN NEW.status='review' THEN 'submit' ELSE NEW.status END,at=${now},revision=revision+1
        WHERE uid=(SELECT uid FROM task_registry WHERE guided_id=NEW.id) AND state<>'closed';
    END;
  `);
  await initRunEnvironment(db);
}

export async function runTarget(db:Database,target:Target){
  return 'guidedId' in target
    ?db.get<{uid:string}>('SELECT uid FROM task_registry WHERE guided_id=?',[target.guidedId])
    :db.get<{uid:string}>('SELECT uid FROM task_registry WHERE role_id=? AND task_id=?',[target.roleId,target.taskId]);
}
const currentWindow='(SELECT revision FROM task_recording_policy WHERE id=1 AND mode<>\'off\')';
async function lastRun(db:Database,uid:string){
  return db.get<Run>(`SELECT * FROM task_runs WHERE uid=? AND policy_revision=${currentWindow} ORDER BY attempt DESC LIMIT 1`,[uid]);
}
export function runView(run:RunState){
  return {attempt:run.attempt,revision:run.revision,state:run.state,segment:run.segment,
    ...(run.parallel?{parallel:true}:{})};
}
export async function runSnapshot(db:Database,uid:string,roleId:string){
  const run=await lastRun(db,uid);
  return run?.role_id===roleId?runView(run):undefined;
}
const stale=()=>new MindPondError('stale_version','Execution changed. Read the task and check its current run before retrying.');

// An implicit start is allowed only after a successful owner claim or an
// explicit transition to doing. Never infer a start from a read or edit.
export async function advanceRun(db:Database,uid:string,roleId:string,at:number,change?:Change){
  const binding=await db.get<{id:string;epoch:number;window:number}>(`SELECT b.id,b.epoch,p.revision AS window
    FROM role_bindings b JOIN task_recording_policy p ON p.id=1
    WHERE b.role_id=? AND b.state='active' AND p.mode<>'off'`,[roleId]);
  if(!binding){
    if(change)throw new MindPondError('scope_denied','Execution recording needs an active binding and enabled recording.');
    return;
  }
  const prev=await lastRun(db,uid);
  if(change&&(prev?.role_id===roleId&&prev.state!=='closed'?prev.revision:0)!==change.expectedRunRevision)
    throw new MindPondError('stale_version','Run changed. Use run.revision for change.expectedRunRevision and task revision for expectedRevision. Read current state first.');
  const open=prev&&prev.state!=='closed'?prev:null;
  if(open&&(open.role_id!==roleId||open.binding_id!==binding.id||open.binding_epoch!==binding.epoch))throw stale();
  if(change?.action==='pause'||change?.action==='disconnect'){
    if(!open||open.state!=='active'||change.parallel)throw stale();
    await db.run("UPDATE task_runs SET state='paused',event=?,at=?,revision=revision+1 WHERE id=?",[change.action,at,open.id]);
    return;
  }
  if(await db.get("SELECT 1 FROM office_control_requests WHERE role_id=? AND state='requested'",[roleId])){
    if(change)throw new MindPondError('scope_denied','Handle pending control requests before resuming work.');
    return;
  }
  const boundary=open&&change?.action!=='retry'&&await modelBoundary(db,open.id);
  if(open?.state==='active'&&!boundary&&change?.action!=='retry'){
    if(change)throw stale();
    return;
  }
  if(change?.action==='retry'&&!open)throw stale();
  const parallel=change?.parallel||(!change&&open?.state==='active'&&open.parallel)?1:0;
  if(!parallel)await db.run(`UPDATE task_runs SET state='paused',event='switch',at=?,revision=revision+1
    WHERE binding_id=? AND binding_epoch=? AND state='active' AND parallel=0 AND uid<>?`,[at,binding.id,binding.epoch,uid]);
  if(open&&!boundary&&change?.action!=='retry'){
    await db.run(`UPDATE task_runs SET state='active',parallel=?,event='resume',at=?,segment=segment+1,
      revision=revision+1 WHERE id=?`,[parallel,at,open.id]);
    return;
  }
  if(open)await db.run("UPDATE task_runs SET state='closed',event=?,at=?,revision=revision+1 WHERE id=?",
    [boundary==='identified'?'model_unknown_end':boundary?'model_change':'retry',at,open.id]);
  const runId=randomUUID();
  await db.run(`INSERT INTO task_runs(id,uid,role_id,binding_id,binding_epoch,policy_revision,attempt,revision,state,parallel,segment,event,at)
    VALUES(?,?,?,?,?,?,?,?,'active',?,1,?,?)`,[runId,uid,roleId,binding.id,binding.epoch,binding.window,
    (prev?.attempt??0)+1,(prev?.revision??0)+(open?2:1),parallel,
    boundary==='identified'?'model_identified':boundary?'model_start':change?.action??'claim',at]);
  await captureEnvironment(db,runId);
}

// Reported work can reveal a model switch even without a new claim. Never
// steal focus for a paused task or attribute a supervisor edit to the owner.
export async function observeExecutor(db:Database,target:Target,roleId:string,at:number){
  if(!hasModelReport())return;
  const ref=await runTarget(db,target);
  if(!ref)return;
  const run=await lastRun(db,ref.uid);
  if(run?.state==='active'&&run.role_id===roleId)await advanceRun(db,ref.uid,roleId,at);
}

// Manager-only timeline. Each active event opens a work segment. Its end is
// the next event of the same run. A missing end is never a measured duration.
export async function runTimeline(db:Database,uid:string,before?:number){
  const rows=await db.all<{attempt:number;revision:number;event:string;at:number;segment:number;state:string;parallel:number}[]>(`
    SELECT r.attempt,e.revision,e.event,e.at,e.segment,e.state,e.parallel
    FROM task_runs r JOIN task_run_events e ON e.run_id=r.id
    WHERE r.uid=? AND r.policy_revision=${currentWindow} AND e.revision<?
    ORDER BY r.attempt DESC,e.revision DESC LIMIT 31`,[uid,before??Number.MAX_SAFE_INTEGER]);
  const events=rows.slice(0,30);
  const attempts=Array.from(new Set(events.map(e=>e.attempt)));
  const facts=attempts.length?await db.all<{attempt:number;snapshot:string}[]>(`
    SELECT r.attempt,s.snapshot FROM task_runs r JOIN task_run_environments s ON s.run_id=r.id
    WHERE r.uid=? AND r.policy_revision=${currentWindow} AND r.attempt IN (SELECT value FROM json_each(?))`,
    [uid,JSON.stringify(attempts)]):[];
  return {events,environments:Object.fromEntries(facts.map(f=>[f.attempt,JSON.parse(f.snapshot)])),
    nextBefore:rows.length>30?rows[29].revision:null};
}
