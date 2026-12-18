import { randomUUID } from 'node:crypto';
import type { Database } from 'sqlite';
import { z } from 'zod';
import { MindPondError } from './errors.js';
import type { GraphMemory } from './graph-memory.js';
import type { TrustedCallContext } from './trust.js';

export const modelCheckId=z.string().uuid();
const stages=z.enum(['office','memory','tasks','task_updates']);
export const modelCheckFailureSchema=z.object({
  diagnosticId:modelCheckId,stage:stages,outcome:z.enum(['approval_blocked','tool_missing','call_failed'])
}).strict();
const startSchema=z.object({roleId:z.string().uuid(),officeId:z.string().regex(/^[A-Za-z0-9_.:-]{1,160}$/).optional()}).strict();
type Stage=z.infer<typeof stages>;
type Binding={roleId:string;bindingId:string;bindingEpoch:number};
type Retrieval=Awaited<ReturnType<GraphMemory['retrievalReadiness']>>;
type Observation={outcome:'observed'|z.infer<typeof modelCheckFailureSchema>['outcome'];taskStatus?:string;queuedCount?:number;retrieval?:Retrieval;at:number};
type Row={id:string;role_id:string;binding_id:string;binding_epoch:number;office_id:string|null;checks:string;expires_at:number};

export class OfficeModelChecks {
  constructor(private db:Database,private write:<T>(work:()=>Promise<T>)=>Promise<T>,private clock:()=>number){}
  async init(){
    await this.db.exec(`CREATE TABLE IF NOT EXISTS office_model_checks(
      id TEXT PRIMARY KEY,role_id TEXT NOT NULL UNIQUE REFERENCES character_roles(id) ON DELETE CASCADE,
      binding_id TEXT NOT NULL,binding_epoch INTEGER NOT NULL,office_id TEXT,checks TEXT NOT NULL,expires_at INTEGER NOT NULL
    );`);
  }
  private operator(context:TrustedCallContext){
    if(!context.operator||context.expiresAt<=this.clock())throw new MindPondError('scope_denied','Human diagnostics management required.');
  }
  private view(row:Row){
    return {diagnosticId:row.id,roleId:row.role_id,bindingId:row.binding_id,
      officeId:row.office_id,checks:JSON.parse(row.checks) as Partial<Record<Stage,Observation>>,
      expiresAt:row.expires_at,expired:row.expires_at<=this.clock()};
  }
  async start(value:unknown,context:TrustedCallContext){
    this.operator(context);
    const i=startSchema.parse(value);
    return this.write(async()=>{
      const binding=await this.db.get<{id:string;epoch:number}>(`SELECT b.id,b.epoch FROM role_bindings b JOIN character_roles r ON r.id=b.role_id
        WHERE b.role_id=? AND b.state='active' AND r.state='active'`,[i.roleId]);
      if(!binding)throw new MindPondError('not_found','Connect this role to a chat before starting a model check.');
      const office=await this.db.get<{office_id:string}>(`SELECT s.office_id FROM role_seats r JOIN office_seats s ON s.id=r.seat_id
        WHERE r.role_id=? AND s.enabled=1 AND (? IS NULL OR s.office_id=?) ORDER BY s.office_id LIMIT 1`,[i.roleId,i.officeId??null,i.officeId??null]);
      if(i.officeId&&!office)throw new MindPondError('not_found','The role has no active seat in this office.');
      const row:Row={id:randomUUID(),role_id:i.roleId,binding_id:binding.id,binding_epoch:binding.epoch,
        office_id:office?.office_id??null,checks:'{}',expires_at:this.clock()+15*60*1000};
      await this.db.run('INSERT OR REPLACE INTO office_model_checks VALUES(?,?,?,?,?,?,?)',
        [row.id,row.role_id,row.binding_id,row.binding_epoch,row.office_id,row.checks,row.expires_at]);
      return this.view(row);
    });
  }
  async record(diagnosticId:string,binding:Binding,stage:Stage,outcome:Observation['outcome'],details:{officeId?:string;taskStatus?:string;queuedCount?:number;retrieval?:Retrieval}={}){
    return this.write(async()=>{
      const row=await this.db.get<Row>(`SELECT d.* FROM office_model_checks d JOIN role_bindings b ON b.id=d.binding_id
        JOIN character_roles r ON r.id=d.role_id
        WHERE d.id=? AND d.role_id=? AND d.binding_id=? AND d.binding_epoch=? AND d.expires_at>?
        AND b.epoch=d.binding_epoch AND b.state='active' AND r.state='active'`,
        [diagnosticId,binding.roleId,binding.bindingId,binding.bindingEpoch,this.clock()]);
      if(!row)return false;
      if((stage==='tasks'||stage==='task_updates')&&(!row.office_id||outcome==='observed'&&row.office_id!==details.officeId))return false;
      const checks=JSON.parse(row.checks) as Partial<Record<Stage,Observation>>;
      if(checks[stage]?.outcome==='observed')return true;
      const {officeId:_,...observed}=details;
      checks[stage]={outcome,...observed,at:this.clock()};
      await this.db.run('UPDATE office_model_checks SET checks=? WHERE id=?',[JSON.stringify(checks),diagnosticId]);
      return true;
    });
  }
  async observations(roleId:string,bindingId:string,bindingEpoch:number){
    const row=await this.db.get<Row>('SELECT * FROM office_model_checks WHERE role_id=? AND binding_id=? AND binding_epoch=?',
      [roleId,bindingId,bindingEpoch]);
    return row?this.view(row):null;
  }
  async list(connectorIds:string[],context:TrustedCallContext){
    this.operator(context);
    const rows=await this.db.all<Row[]>(`SELECT d.* FROM office_model_checks d JOIN role_bindings b ON b.id=d.binding_id
      JOIN character_roles r ON r.id=d.role_id
      WHERE b.state='active' AND b.epoch=d.binding_epoch AND r.state='active'
      AND b.connector_id IN (SELECT value FROM json_each(?)) ORDER BY d.expires_at DESC LIMIT 100`,[JSON.stringify(connectorIds)]);
    return rows.map(row=>this.view(row));
  }
}
