/** A09. This projection is for the manager only. Task identity, acceptances
 * and measurements still belong to their original stores. */
import {z} from 'zod';
import type {Database} from 'sqlite';
import type {GraphMemory} from './graph-memory.js';
import type {TrustedCallContext} from './trust.js';
import {localText} from './usage-context.js';
import {MindPondError} from './errors.js';

const uid=z.string().regex(/^task_[a-f0-9]{32}$/),roleId=z.string().uuid();
const id=z.string().min(1).max(160);
const page={expectedUid:uid.optional(),before:z.number().int().positive().optional()};
const catalog=z.object({roleId,after:z.object({uid,at:z.number().int().nonnegative()}).strict().optional()}).strict();
const request=z.union([
  catalog,
  z.object({kind:z.literal('titles'),refs:z.array(z.object({uid,sourceRevision:z.number().int()}).strict()).min(1).max(500)}).strict(),
  z.object({kind:z.literal('guided'),taskId:roleId,officeId:id,roleId:roleId.optional(),...page}).strict(),
  z.object({kind:z.literal('role'),taskId:id,officeId:id.nullable(),roleId,...page}).strict()
]);
const missing=()=>new MindPondError('not_found','该范围内找不到任务或负责人，可能已经转交或删除。');
type Item={uid:string;guided:string|null;taskId:string|null;title:string;officeId:string|null;
  office:string|null;status:string;at:number;archived:number|null};

export class TaskInsights {
  constructor(private db:Database,private graph:GraphMemory,private read:<T>(fn:()=>Promise<T>)=>Promise<T>,
    private clock:()=>number){}

  private async catalog({roleId,after}:z.infer<typeof catalog>){
    const role=await this.db.get<{name:string}>('SELECT name FROM character_roles WHERE id=?',[roleId]);
    if(!role)throw missing();
    // Start at the two indexed owners. A role's office membership alone is
    // never a reason to include other members' tasks in this list.
    const rows=await this.db.all<Item[]>(`
      WITH owned AS (
        SELECT r.uid,t.id taskId,NULL guided,json_extract(t.payload,'$.title') title,
          nullif(t.scope,'') officeId,t.status,t.updated_at at,t.archived_at archived
        FROM role_continuity_tasks t JOIN task_registry r ON r.role_id=t.role_id AND r.task_id=t.id
        WHERE t.role_id=?
        UNION ALL
        SELECT r.uid,NULL,t.id,t.title,t.office_id,t.status,t.updated_at,NULL
        FROM office_guided_tasks t JOIN task_registry r ON r.guided_id=t.id WHERE t.owner_id=?
      )
      SELECT t.*,o.title office FROM owned t LEFT JOIN offices o ON o.id=t.officeId
      WHERE (t.at,t.uid)<(?,?) ORDER BY t.at DESC,t.uid DESC LIMIT 41`,
      [roleId,roleId,after?.at??Number.MAX_SAFE_INTEGER,after?.uid??'']);
    const items=rows.slice(0,40).map(t=>({
      uid:t.uid,title:t.title,office:t.office,archived:t.archived!=null,status:t.status,at:t.at,
      source:{kind:t.guided?'guided':'role',roleId,taskId:t.guided??t.taskId,officeId:t.officeId,expectedUid:t.uid}
    }));
    const last=items.at(-1);
    return {role:role.name,items,next:rows.length>40&&last?{uid:last.uid,at:last.at}:null};
  }

  run(value:unknown,ctx:TrustedCallContext){
    return this.read(async()=>{
      if(!ctx?.operator||!(ctx.expiresAt>this.clock()))
        throw new MindPondError('scope_denied','查看统一任务详情需要有效的管理会话。');
      const i=request.parse(value);
      if(!('kind' in i))return this.catalog(i);
      if(i.kind==='titles'){
        // Resolve a live name only for a matching delivery selector.
        // Keep this read separate from pinned comparison reports.
        const rows=await this.db.all(`SELECT t.uid,t.title,t.task_id taskId,t.guided_id guided,t.office_id officeId,t.role_id roleId
          FROM json_each(?) j JOIN task_current t ON t.uid=j.value->>'uid' AND t.source_revision=j.value->>'sourceRevision'
          JOIN character_roles c ON c.id=t.role_id AND c.state='active' WHERE t.title IS NOT NULL`,[JSON.stringify(i.refs)]);
        return {items:rows.map(t=>({uid:t.uid,title:localText(t.title,200),
          source:{kind:t.guided?'guided':'role',roleId:t.roleId,taskId:t.guided??t.taskId,officeId:t.officeId,expectedUid:t.uid}}))};
      }
      const {officeId,taskId,before}=i;
      const source=i.kind==='role'?{kind:i.kind,roleId:i.roleId,officeId,taskId}:{kind:i.kind,officeId,taskId};
      const registry=await this.graph.taskRegistry.get({source},ctx);
      if(i.roleId&&i.roleId!==registry.current.roleId)throw missing();
      if(i.expectedUid&&registry.uid!==i.expectedUid)
        throw new MindPondError('stale_version','任务编号已重新使用，请从列表重新打开。');
      const labels=await this.db.get<{name:string;office:string|null}>(`SELECT c.name,o.title office
        FROM character_roles c LEFT JOIN offices o ON o.id=? WHERE c.id=?`,[officeId,registry.current.roleId]);
      if(!labels)throw missing();
      // Rebuild inputs from the read schema. Never pass entry, decision or any
      // other write parameters through to a source that supports mutations.
      const data=i.kind==='role'
        ?await this.graph.taskRecording.roleSummary({roleId:i.roleId,taskId,officeId,before},ctx)
        :await this.graph.guidedTasks.usage({officeId,taskId,before},ctx);
      const review=await this.graph.taskRegistry.assess({source},ctx);
      const {current}=review;
      const {policy,summary,timeline,usage}=data;
      const reasons=new Set<string>();
      if(policy.mode==='off')reasons.add('disabled');
      else{
        if(!summary)reasons.add('no_observations');
        if(!timeline?.events.length&&!before)reasons.add('no_timeline');
        if(!usage.inclusive.records)reasons.add('no_receipts');
        if(usage.inclusive.missingCostEntries)reasons.add('missing_price');
        if(usage.inclusive.known<usage.inclusive.records)reasons.add('missing_tokens');
        if(usage.groups.some(g=>g.meter!=='billable'))reasons.add('other_meter');
        if(usage.groups.length<usage.groupCount)reasons.add('group_limit');
        for(const code of usage.warnings)reasons.add(code);
      }
      const environments=Object.fromEntries(Object.entries(timeline?.environments??{}).map(([attempt,f])=>{
        const {roleName,roleRevision,host,model,client,source}=f as Record<string,unknown>;
        return [attempt,{roleName,roleRevision,host,model,client,source}];
      }));
      return {uid:registry.uid,title:registry.current.title,source:registry.source,role:labels.name,
        office:labels.office,status:registry.current.status,archived:registry.current.archivedAt!=null,
        revision:registry.current.sourceRevision,creator:registry.createdBy.kind,
        classification:registry.definition.classification,parentUid:registry.definition.parentUid,
        acceptance:{firstPassed:review.firstPassed,finalPassed:review.finalPassed,
          version:current?.version,verdict:current?.verdict,reviewRevision:current?.reviewRevision,
          template:current?.plan?.template,templateVersion:current?.plan?.version},
        policy,reasons:[...reasons],
        ...(timeline?{timeline:{events:timeline.events,environments,nextBefore:timeline.nextBefore}}:{}),
        ...(policy.mode==='off'?{}:{usage:{direct:usage.direct,inclusive:usage.inclusive,
          excluded:usage.excluded,duplicates:usage.duplicates,groupCount:usage.groupCount,
          groups:usage.groups.map(({taskUid:_uid,executor:_executor,...group})=>group)}})};
    });
  }
}
