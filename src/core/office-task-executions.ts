import { randomUUID } from 'node:crypto';
import type { Database } from 'sqlite';
import { z } from 'zod';
import { MindPondError } from './errors.js';
import { digest } from './growth.js';
import { handoffOutcome } from './office-guidance-tasks.js';
import type { GraphMemory } from './graph-memory.js';
import type { TrustedCallContext } from './trust.js';

const id=z.string().regex(/^[A-Za-z0-9_.:-]{1,160}$/);
const executionId=z.string().uuid();
const report=z.string().trim().min(1).max(24000);
export const taskExecutionSchema=z.object({
  action:z.enum(['next','claim','status','started','failed','stopped','submit','report_handoff']),
  officeId:id,executionId:executionId.optional(),runKey:executionId.optional(),report:report.optional(),
  taskId:id.optional(),expectedRevision:z.number().int().positive().optional(),outcome:handoffOutcome.optional(),
  failure:z.enum(['engine_failed','scope_changed','source_unavailable','timed_out','interrupted','stop_unconfirmed','writer_busy']).optional()
}).strict();
const manageSchema=z.object({
  action:z.enum(['schedule','stop']),officeId:id,taskId:id,expectedRevision:z.number().int().min(1),materialId:id.optional()
}).strict();
type Row = Record<string,any>;
const fail=(code:'invalid_input'|'scope_denied'|'not_found'|'stale_version',message:string):never=>{
  throw new MindPondError(code,message);
};

export const REVIEW_SNAPSHOT_MAX_BYTES=48000;

export class OfficeTaskExecutions {
  constructor(private db:Database,private graph:GraphMemory,private write:<T>(fn:()=>Promise<T>)=>Promise<T>,private clock:()=>number){}
  async init(){
    await this.db.exec(`CREATE TABLE IF NOT EXISTS office_task_executions(
      id TEXT PRIMARY KEY,task_id TEXT NOT NULL UNIQUE REFERENCES office_guided_tasks(id) ON DELETE CASCADE,
      owner_id TEXT NOT NULL REFERENCES character_roles(id) ON DELETE CASCADE,binding_id TEXT NOT NULL,binding_epoch INTEGER NOT NULL,
      revision INTEGER NOT NULL,material_id TEXT NOT NULL,material_sha256 TEXT NOT NULL,state TEXT NOT NULL,
      created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,deadline INTEGER,run_key TEXT,failure TEXT,result_material_id TEXT,report_digest TEXT
    ); CREATE INDEX IF NOT EXISTS office_execution_owner ON office_task_executions(owner_id,binding_id,state,created_at);
      CREATE TRIGGER IF NOT EXISTS task_host_exit AFTER UPDATE OF state ON office_task_executions
      WHEN NEW.state IN ('failed','stopped') AND OLD.state IN ('claimed','started','stop_requested') BEGIN
        UPDATE task_runs SET state='closed',event=NEW.state,at=NEW.updated_at,revision=revision+1
          WHERE uid=(SELECT uid FROM task_registry WHERE guided_id=NEW.task_id)
            AND binding_id=NEW.binding_id AND binding_epoch=NEW.binding_epoch AND state<>'closed';
      END;`);
  }
  private async find(officeId:string,query:string,values:unknown[]){
    return this.db.get<Row>(`SELECT e.*,t.office_id,t.revision current_revision,t.owner_id current_owner,t.title task_title,t.status task_status,
      t.risk_spec,t.pinned_input,source.id IS NOT NULL source_live,source.version source_version,source.label source_title,
      result.sha256 result_sha256,
      EXISTS(SELECT 1 FROM role_bindings b JOIN character_roles r ON r.id=b.role_id
        WHERE b.id=e.binding_id AND b.role_id=e.owner_id AND b.epoch=e.binding_epoch AND b.state='active' AND r.state='active') binding_live
      FROM office_task_executions e JOIN office_guided_tasks t ON t.id=e.task_id
      LEFT JOIN office_materials source ON source.id=e.material_id AND source.office_id=t.office_id
        AND source.sha256=e.material_sha256 AND source.state='published'
      LEFT JOIN office_materials result ON result.id=e.result_material_id AND result.office_id=t.office_id AND result.state='published'
      WHERE t.office_id=? AND ${query}`,[officeId,...values]);
  }
  private view(row:Row){
    const stale=!row.binding_live||!row.source_live||row.owner_id!==row.current_owner||row.revision!==row.current_revision;
    const state=['queued','claimed','started','stop_requested'].includes(row.state)
      ?stale?'superseded':row.deadline!==null&&row.deadline<=this.clock()?(row.state==='queued'?'expired':'interrupted'):row.state
      :row.state;
    return {id:row.id,taskId:row.task_id,officeId:row.office_id,roleId:row.owner_id,bindingId:row.binding_id,bindingEpoch:row.binding_epoch,
      taskRevision:row.revision,taskStatus:row.task_status,
      state,createdAt:row.created_at,updatedAt:row.updated_at,deadline:row.deadline,failure:row.failure,
      source:{materialId:row.material_id,sha256:row.material_sha256,title:row.source_title,version:row.source_version},
      resultMaterialId:row.result_material_id,resultSha256:row.result_sha256};
  }
  async receipt(officeId:string,taskId:string){
    const row=await this.find(officeId,'e.task_id=?',[taskId]);
    return row?this.view(row):null;
  }
  async manage(value:unknown,context:TrustedCallContext){
    const i=manageSchema.parse(value);
    if(!context.operator||context.expiresAt<=this.clock())return fail('scope_denied','Human task execution authorization required.');
    return this.write(async()=>{
      const task=await this.db.get<Row>(`SELECT t.*,o.state office_state,o.deadline office_deadline FROM office_guided_tasks t
        JOIN offices o ON o.id=t.office_id WHERE t.id=? AND t.office_id=?`,[i.taskId,i.officeId]);
      if(!task)return fail('not_found','Task unavailable in this office.');
      if(task.revision!==i.expectedRevision)return fail('stale_version','Reload the task before changing execution authorization.');
      const old=await this.find(i.officeId,'e.task_id=?',[i.taskId]);
      const now=this.clock();
      if(i.action==='stop'){
        if(!old)return fail('not_found','No authorized host execution.');
        const state=this.view(old).state;
        if(state==='queued'||state==='claimed'||state==='started')
          await this.db.run('UPDATE office_task_executions SET state=?,updated_at=? WHERE id=?',[state==='queued'?'stopped':'stop_requested',now,old.id]);
        return this.receipt(i.officeId,i.taskId);
      }
      if(task.office_state!=='active'||task.office_deadline&&task.office_deadline<=now)
        return fail('invalid_input','Open the office before scheduling a review.');
      if(old&&['queued','claimed','started','stop_requested'].includes(this.view(old).state))
        return fail('invalid_input','This task already has an authorized execution.');
      if(task.status!=='queued'&&!(old&&old.owner_id===task.owner_id&&task.status==='working'))
        return fail('invalid_input','Schedule a queued task, or retry its interrupted review after checking the prior attempt.');
      const binding=await this.db.get<Row>(`SELECT b.id,b.epoch FROM role_bindings b JOIN character_roles r ON r.id=b.role_id
        WHERE b.role_id=? AND b.state='active' AND r.state='active'`,[task.owner_id]);
      if(!binding)return fail('invalid_input','Bind the task owner to an active host chat first.');
      const seated=await this.db.get(`SELECT 1 FROM role_seats rs JOIN office_seats s ON s.id=rs.seat_id
        WHERE rs.role_id=? AND s.office_id=? AND s.enabled=1 LIMIT 1`,[task.owner_id,i.officeId]);
      if(!seated)return fail('invalid_input','The assigned role needs an enabled seat in this office.');
      const material=await this.db.get<Row>(`SELECT id,sha256,bytes FROM office_materials
        WHERE id=? AND office_id=? AND state='published'`,[i.materialId??task.brief_material_id,i.officeId]);
      if(!material||material.bytes>REVIEW_SNAPSHOT_MAX_BYTES)
        return fail('invalid_input','Choose a published office text snapshot no larger than 48000 bytes.');
      if(task.pinned_input){
        const input=JSON.parse(task.pinned_input);
        if(input.artifactId||!task.brief_material_id||task.brief_material_id!==material.id||input.sha256!==material.sha256)
          return fail('invalid_input','This runner requires the exact pinned text snapshot. Use a manual host for an artifact or external input.');
      }
      await this.db.run(`INSERT OR REPLACE INTO office_task_executions
        (id,task_id,owner_id,binding_id,binding_epoch,revision,material_id,material_sha256,state,created_at,updated_at,deadline)
        VALUES(?,?,?,?,?,?,?,?,'queued',?,?,?)`,
        [randomUUID(),i.taskId,task.owner_id,binding.id,binding.epoch,task.revision,material.id,material.sha256,now,now,now+24*60*60*1000]);
      return this.receipt(i.officeId,i.taskId);
    });
  }
  async run(value:unknown,context?:TrustedCallContext){
    const i=taskExecutionSchema.parse(value);
    return this.write(async()=>{
      const binding=await this.graph.roles.binding(context);
      if(!binding||!context)return fail('scope_denied','An active task owner binding is required.');
      const actor={...context,roleId:binding.role_id,roleBindingId:binding.id,roleBindingEpoch:binding.epoch};
      if(!(await this.graph.offices.authorizedSeats(actor)).some(seat=>seat.office_id===i.officeId))
        return fail('scope_denied','This role cannot access the requested office.');
      if(i.action==='report_handoff'){
        if(!i.taskId||!i.expectedRevision||!i.outcome)return fail('invalid_input','Supply taskId, expectedRevision and handoff outcome.');
        return this.graph.guidedTasks.reportHandoff({...i,taskId:i.taskId,expectedRevision:i.expectedRevision,outcome:i.outcome},actor);
      }
      const office=await this.db.get<Row>('SELECT state,deadline FROM offices WHERE id=?',[i.officeId]);
      const now=this.clock(),open=office?.state==='active'&&(!office.deadline||office.deadline>now);
      const stop=await this.db.get(`SELECT 1 FROM office_control_requests WHERE role_id=? AND state='requested' AND action IN ('stop','pause')`,[binding.role_id]);
      const focus=await this.graph.discussions.attention(actor);
      const paused=Boolean(stop||focus.active||focus.activeUnavailable||!open);
      if(i.action==='next'){
        if(paused)return {execution:null};
        const row=await this.find(i.officeId,`e.owner_id=? AND e.binding_id=? AND e.binding_epoch=? AND e.state='queued'
          AND e.deadline>? AND t.owner_id=e.owner_id AND t.revision=e.revision AND t.status IN ('queued','working')
          AND EXISTS(SELECT 1 FROM office_materials m WHERE m.id=e.material_id AND m.office_id=t.office_id
            AND m.sha256=e.material_sha256 AND m.state='published') ORDER BY e.created_at,e.id LIMIT 1`,
          [binding.role_id,binding.id,binding.epoch,now]);
        return {execution:row?this.view(row):null};
      }
      if(!i.executionId)return fail('invalid_input','Supply the authorized execution ID.');
      const row=await this.find(i.officeId,'e.id=? AND e.owner_id=? AND e.binding_id=? AND e.binding_epoch=?',
        [i.executionId,binding.role_id,binding.id,binding.epoch]);
      if(!row||row.current_owner!==binding.role_id)return fail('not_found','Execution unavailable for this binding.');
      const state=this.view(row).state;
      if(i.action!=='claim'&&(!i.runKey||i.runKey!==row.run_key))
        return fail('scope_denied','This runner does not own the execution claim.');
      if(i.action==='status')return {execution:this.view(row),shouldStop:paused||!['claimed','started'].includes(state)};
      if(i.action==='submit'&&state==='submitted'){
        if(!i.report||digest(i.report)!==row.report_digest)return fail('stale_version','The submitted report differs from the recorded receipt.');
        return {execution:this.view(row),replayed:true};
      }
      if(i.action==='claim'){
        if(!i.runKey)return fail('invalid_input','Supply a unique runner key for the claim.');
        if(!paused&&state==='claimed'&&row.run_key===i.runKey){
          const {task}=await this.graph.guidedTasks.run({action:'get',officeId:i.officeId,taskId:row.task_id},actor);
          return {execution:this.view(row),task,replayed:true};
        }
        if(paused||state!=='queued')return fail('stale_version','Execution is no longer queued or the role must attend to a control or meeting.');
        const {task}=await this.graph.guidedTasks.run({action:'claim',officeId:i.officeId,taskId:row.task_id,
          expectedRevision:row.revision,key:'host-claim:'+row.id},actor);
        await this.db.run(`UPDATE office_task_executions SET state='claimed',revision=?,deadline=?,updated_at=?,run_key=? WHERE id=?`,
          [task.revision,now+31*60*1000,now,i.runKey,row.id]);
        return {execution:await this.receipt(i.officeId,row.task_id),task};
      }
      if(i.action==='failed'||i.action==='stopped'){
        if(!['claimed','started','stop_requested'].includes(state))return fail('stale_version','This attempt can no longer report an exit.');
        await this.db.run('UPDATE office_task_executions SET state=?,failure=?,updated_at=? WHERE id=?',
          [i.action,i.failure??null,now,row.id]);
        return {execution:await this.receipt(i.officeId,row.task_id)};
      }
      if(paused||!['claimed','started'].includes(state))
        return fail('stale_version','Review stopped, expired, or the task changed. Consult the current task.');
      if(i.action==='started'){
        if(state==='claimed')await this.db.run("UPDATE office_task_executions SET state='started',updated_at=? WHERE id=?",[now,row.id]);
        return {execution:await this.receipt(i.officeId,row.task_id)};
      }
      if(!i.report)return fail('invalid_input','Supply the complete review report.');
      const targetVersion=row.risk_spec?JSON.parse(row.risk_spec).targetVersion:undefined;
      const inputVersion=targetVersion===row.material_sha256||row.source_version==='unversioned'
        ?row.material_sha256:row.source_version;
      const published=await this.graph.building.material({action:'publish',officeId:i.officeId,
        title:'审查报告 · '+row.task_title.slice(0,180),key:'host-report:'+row.id,version:inputVersion,content:i.report},actor);
      const {task}=await this.graph.guidedTasks.run({action:'submit',officeId:i.officeId,taskId:row.task_id,
        key:'host-submit:'+row.id,expectedRevision:row.revision,
        note:`宿主已提交审查报告 ${published.materialId}。冻结快照 ${row.material_id}（SHA-256 ${row.material_sha256}）。等待人工验收。`,
        delivery:{summary:'审查报告已关联，结论待验收。',...(row.pinned_input?{inputSha256:row.material_sha256}:{}),
          checks:[{criterion:'对照冻结快照核验审查报告',status:'not_verified',
            activity:'inspection',conclusion:'unknown',materialId:published.materialId,evidenceVersion:inputVersion}]}},actor,
        {materialId:row.material_id,sha256:row.material_sha256,title:row.source_title,version:row.source_version});
      await this.db.run(`UPDATE office_task_executions SET state='submitted',revision=?,result_material_id=?,report_digest=?,updated_at=? WHERE id=?`,
        [task.revision,published.materialId,digest(i.report),now,row.id]);
      return {execution:await this.receipt(i.officeId,row.task_id)};
    });
  }
}
