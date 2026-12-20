/** Task identity is business data, independent of the optional observation window.
 * Only the source stores own titles, permissions and workflow state. */
import {acceptance,assessmentView,decision,initTaskAcceptance,recordVerdict,replayAssessment} from './task-acceptance.js';
import type {GraphMemory} from './graph-memory.js';
import type {Database} from 'sqlite';
import {z} from 'zod';
import {MindPondError} from './errors.js';
import {stableJSON} from './growth.js';
import type {TrustedCallContext} from './trust.js';

const uid=z.string().regex(/^task_[a-f0-9]{32}$/);
const localId=z.string().min(1).max(160);
const source=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('role'),roleId:z.string().uuid(),officeId:localId.nullable(),taskId:localId}).strict(),
  z.object({kind:z.literal('guided'),officeId:localId,taskId:z.string().uuid()}).strict()
]);
const revision=z.number().int().nonnegative();
const label=z.string().trim().min(1).max(80);
const classification=z.object({
  specialty:label.optional(),workType:label.optional(),risk:label.optional(),
  difficulty:label.optional(),workload:label.optional(),verifiability:label.optional()
}).strict();
const evaluation=z.object({source,decision:decision.optional()}).strict();
const candidates=z.object({source,query:z.string().trim().max(160).default('')}).strict();
const lookup=z.object({source,version:revision.optional()}).strict();
const update=z.object({
  source,uid,expectedRevision:revision,expectedSourceRevision:revision,
  parentUid:uid.nullable(),classification,acceptance:acceptance.nullable()
}).strict();

type Row={
  uid:string;role_id:string;office_id:string|null;source_revision:number;
  creator:string|null;title:string;status:string;archived_at:number|null;
  revision:number;parent_uid:string|null;classification:string;acceptance:string|null
};
const missing=()=>new MindPondError('not_found','Task is unavailable in this source and scope.');
const stale=()=>new MindPondError('stale_version','Task identity, workflow or definition changed. Reload the task before editing.');

export async function initTaskRegistry(db:Database){
  // Called inside BEGIN IMMEDIATE. Install before backfill. Existing clients may
  // keep writing through their open SQLite connections after an upgrade.
  await db.exec(`
    CREATE TABLE IF NOT EXISTS task_registry(
      uid TEXT PRIMARY KEY NOT NULL DEFAULT ('task_' || lower(hex(randomblob(16)))),
      guided_id TEXT UNIQUE REFERENCES office_guided_tasks(id) ON DELETE CASCADE,
      role_id TEXT,task_id TEXT,creator TEXT,
      revision INTEGER NOT NULL DEFAULT 0,
      UNIQUE(role_id,task_id),
      FOREIGN KEY(role_id,task_id) REFERENCES role_continuity_tasks(role_id,id) ON UPDATE CASCADE ON DELETE CASCADE,
      CHECK((guided_id IS NOT NULL AND role_id IS NULL AND task_id IS NULL) OR
            (guided_id IS NULL AND role_id IS NOT NULL AND task_id IS NOT NULL))
    );
    CREATE TABLE IF NOT EXISTS role_task_intake(
      uid TEXT PRIMARY KEY NOT NULL REFERENCES task_registry(uid) ON DELETE CASCADE,
      origin TEXT NOT NULL CHECK(origin IN ('manager','role')),goal TEXT NOT NULL,claimed_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS task_definitions(
      uid TEXT NOT NULL REFERENCES task_registry(uid) ON DELETE CASCADE,
      revision INTEGER NOT NULL,source_revision INTEGER NOT NULL,
      parent_uid TEXT,classification TEXT NOT NULL,acceptance TEXT,
      changed_at INTEGER NOT NULL,PRIMARY KEY(uid,revision)
    );
    CREATE INDEX IF NOT EXISTS task_definition_parent ON task_definitions(parent_uid) WHERE parent_uid IS NOT NULL;
    CREATE TRIGGER IF NOT EXISTS register_role_task AFTER INSERT ON role_continuity_tasks BEGIN
      INSERT INTO task_registry(role_id,task_id) VALUES(NEW.role_id,NEW.id);
    END;
    CREATE TRIGGER IF NOT EXISTS register_guided_task AFTER INSERT ON office_guided_tasks BEGIN
      INSERT INTO task_registry(guided_id,creator) VALUES(NEW.id,NEW.author);
    END;
    CREATE TRIGGER IF NOT EXISTS role_task_creator AFTER INSERT ON role_continuity_history
    WHEN NEW.kind='task' AND NEW.revision=1 BEGIN
      UPDATE task_registry SET creator=CASE WHEN NEW.binding_id IS NULL THEN 'human' ELSE NEW.role_id END
      WHERE role_id=NEW.role_id AND task_id=NEW.entity_id AND creator IS NULL
        AND EXISTS(SELECT 1 FROM role_continuity_tasks WHERE role_id=NEW.role_id AND id=NEW.entity_id AND revision=1);
    END;
    CREATE TRIGGER IF NOT EXISTS detach_deleted_task BEFORE DELETE ON task_registry BEGIN
      INSERT INTO task_definitions(uid,revision,source_revision,parent_uid,classification,acceptance,changed_at)
        SELECT d.uid,d.revision+1,c.source_revision,NULL,d.classification,d.acceptance,
          CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)
        FROM task_definitions d JOIN task_current c ON c.uid=d.uid AND c.revision=d.revision
        WHERE d.parent_uid=OLD.uid AND c.source_revision IS NOT NULL;
      UPDATE task_registry SET revision=revision+1
        WHERE uid IN (SELECT uid FROM task_definitions WHERE parent_uid=OLD.uid)
          AND EXISTS(SELECT 1 FROM task_definitions d WHERE d.uid=task_registry.uid AND d.revision=task_registry.revision+1);
    END;
    CREATE VIEW IF NOT EXISTS task_current AS
      SELECT r.uid,r.creator,r.revision,r.guided_id,r.task_id,
        coalesce(r.role_id,g.owner_id) role_id,coalesce(nullif(t.scope,''),g.office_id) office_id,
        coalesce(t.status,g.status) status,t.archived_at,coalesce(t.revision,g.revision) source_revision,
        coalesce(json_extract(t.payload,'$.title'),g.title) title,
        d.parent_uid,coalesce(d.classification,'{}') classification,d.acceptance
      FROM task_registry r
      LEFT JOIN role_continuity_tasks t ON t.role_id=r.role_id AND t.id=r.task_id
      LEFT JOIN office_guided_tasks g ON g.id=r.guided_id
      LEFT JOIN task_definitions d ON d.uid=r.uid AND d.revision=r.revision;
  `);
  await initTaskAcceptance(db);
  if(!await db.get("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='task_uid_immutable'")){
    await db.exec(`
      INSERT INTO task_registry(role_id,task_id)
        SELECT role_id,id FROM role_continuity_tasks WHERE true ON CONFLICT(role_id,task_id) DO NOTHING;
      INSERT INTO task_registry(guided_id,creator)
        SELECT id,author FROM office_guided_tasks WHERE true ON CONFLICT(guided_id) DO NOTHING;
      CREATE TRIGGER task_uid_immutable BEFORE UPDATE OF uid ON task_registry
        WHEN NEW.uid<>OLD.uid BEGIN SELECT RAISE(ABORT,'Task identity is immutable'); END;
    `);
  }
}

export class TaskRegistry {
  constructor(private db:Database,private write:<T>(fn:()=>Promise<T>)=>Promise<T>,
    private read:<T>(fn:()=>Promise<T>)=>Promise<T>,private clock:()=>number,private graph:GraphMemory){}

  private async resolve(ref:z.infer<typeof source>,ctx:TrustedCallContext){
    if(!ctx?.operator || !(ctx.expiresAt>this.clock()))
      throw new MindPondError('scope_denied','Task definitions require a current management session.');
    const row=ref.kind==='role'
      ?await this.db.get<Row>('SELECT * FROM task_current WHERE task_id=? AND role_id=? AND office_id IS ?',
        [ref.taskId,ref.roleId,ref.officeId])
      :await this.db.get<Row>('SELECT * FROM task_current WHERE guided_id=? AND office_id=?',[ref.taskId,ref.officeId]);
    if(!row||!row.source_revision)throw missing();
    return row;
  }

  async assess(value:unknown,ctx:TrustedCallContext){
    const {source:ref,decision:d}=evaluation.parse(value);
    return (d?this.write:this.read)(async()=>{
      const row=await this.resolve(ref,ctx);
      const view=async()=>{
        const state=await this.resolve(ref,ctx);
        return {...await assessmentView(this.db,state.uid,state.status,state.source_revision),
          archived:state.archived_at!==null};
      };
      if(!d)return view();
      if(row.uid!==d.uid)throw stale();
      if(await replayAssessment(this.db,d,'human'))return {...await view(),replayed:true};
      if(row.archived_at!==null||row.status!=='done'||row.source_revision!==d.expectedSourceRevision)throw stale();
      if(ref.kind==='guided'&&(!d.expectedReviewRevision||d.verdict==='revise'))
        throw new MindPondError('invalid_input','Use office review for open work. Correct closed reviews with a reason and create a follow-up for rework.');
      await recordVerdict(this.db,d,'human',this.clock());
      if(ref.kind==='role'&&d.verdict==='revise'){
        const task=await this.db.get<{payload:string}>(
          'SELECT payload FROM role_continuity_tasks WHERE role_id=? AND id=?',[ref.roleId,ref.taskId]);
        if(!task)throw missing();
        await this.graph.roleContinuity.updateTask({roleId:ref.roleId,human:true},{
          key:'acceptance-'+row.uid+'-'+d.version,reason:'用户要求返工',officeId:ref.officeId??undefined,
          task:{...JSON.parse(task.payload),expectedRevision:row.source_revision,status:'todo',
            progress:'返工要求 · '+d.note,nextSteps:[],blockers:[]}});
        await this.db.run('UPDATE role_task_intake SET claimed_at=NULL WHERE uid=?',[row.uid]);
      }
      return view();
    });
  }

  private async present(ref:z.infer<typeof source>,row:Row,version=row.revision){
    const snapshot=version===0?null:await this.db.get<{
      parent_uid:string|null;classification:string;acceptance:string|null;source_revision:number;changed_at:number
    }>('SELECT * FROM task_definitions WHERE uid=? AND revision=?',[row.uid,version]);
    if(version!==0&&!snapshot)throw missing();
    return {uid:row.uid,source:ref,createdBy:row.creator===null?{kind:'unknown'}:
      row.creator==='human'?{kind:'human'}:{kind:'role',roleId:row.creator},
      current:{title:row.title,roleId:row.role_id,status:row.status,archivedAt:row.archived_at,
        sourceRevision:row.source_revision,revision:row.revision},
      definition:{revision:version,sourceRevision:snapshot?.source_revision??null,changedAt:snapshot?.changed_at??null,
        parentUid:snapshot?.parent_uid??null,classification:JSON.parse(snapshot?.classification??'{}'),
        acceptance:snapshot?.acceptance?JSON.parse(snapshot.acceptance):null}};
  }

  get(value:unknown,ctx:TrustedCallContext){
    const {source,version}=lookup.parse(value);
    return this.read(async()=>this.present(source,await this.resolve(source,ctx),version));
  }

  parents(value:unknown,ctx:TrustedCallContext){
    const i=candidates.parse(value);
    return this.read(async()=>{
      const row=await this.resolve(i.source,ctx);
      const role=i.source.kind==='role';
      const options=await this.db.all<{uid:string;title:string}[]>(`
        SELECT uid,title FROM task_current WHERE uid<>? AND office_id IS ?
          AND ${role?'task_id IS NOT NULL AND role_id=?':'guided_id IS NOT NULL'}
          AND (uid IS ? OR instr(lower(title),lower(?)) OR uid=?)
        ORDER BY uid IS ? DESC,archived_at IS NULL DESC,title,uid LIMIT 31`,
        [row.uid,row.office_id,...(role?[row.role_id]:[]),row.parent_uid,i.query,i.query,row.parent_uid]);
      return {uid:row.uid,revision:row.revision,options:options.slice(0,30),hasMore:options.length>30};
    });
  }

  configure(value:unknown,ctx:TrustedCallContext){
    const i=update.parse(value);
    return this.write(async()=>{
      const row=await this.resolve(i.source,ctx);
      if(row.uid!==i.uid||row.revision!==i.expectedRevision||row.source_revision!==i.expectedSourceRevision)throw stale();
      if(i.parentUid){
        const parent=await this.db.get<Row & {guided_id:string|null}>('SELECT * FROM task_current WHERE uid=?',[i.parentUid]);
        // Private work stays within one role and scope. A guided tree is managed
        // within one office; no role gains the right to read another assignment.
        if(!parent||parent.office_id!==row.office_id||
          (i.source.kind==='role'?(parent.guided_id!==null||parent.role_id!==row.role_id):parent.guided_id===null))throw missing();
        const cycle=await this.db.get(`WITH RECURSIVE ancestors(uid) AS (
          SELECT ? UNION SELECT d.parent_uid FROM ancestors a JOIN task_registry r ON r.uid=a.uid
            JOIN task_definitions d ON d.uid=r.uid AND d.revision=r.revision WHERE d.parent_uid IS NOT NULL
          ) SELECT 1 FROM ancestors WHERE uid=?`,[i.parentUid,row.uid]);
        if(cycle)throw new MindPondError('invalid_input','A task cannot be its own ancestor. Choose another parent.');
      }
      const labels=stableJSON(i.classification),policy=i.acceptance?stableJSON(i.acceptance):null;
      if(row.parent_uid===i.parentUid&&row.classification===labels&&row.acceptance===policy)
        return this.present(i.source,row);
      await this.db.run(`INSERT INTO task_definitions(uid,revision,source_revision,parent_uid,classification,acceptance,changed_at)
        VALUES(?,?,?,?,?,?,?)`,[row.uid,row.revision+1,row.source_revision,i.parentUid,labels,policy,this.clock()]);
      await this.db.run('UPDATE task_registry SET revision=revision+1 WHERE uid=?',[row.uid]);
      return this.present(i.source,await this.resolve(i.source,ctx));
    });
  }
}
