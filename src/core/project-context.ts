/** Only indexed, readable publications. No inferred project, user text,
 * host path or external I/O. A snapshot is a hint and never a read grant. */
import type {Database} from 'sqlite';
import {digest} from './growth.js';

type Link={officeId:string;space:string;title:string;level:string;catalog:string|null};
// One row per office. All callers supply the binding's authorized offices,
// never an office ID or a project name from a search request.
const visible=`SELECT l.office_id officeId,a.space,p.title,a.level,c.edition catalog
  FROM office_project_links l JOIN offices o ON o.id=l.office_id AND o.state IN ('active','paused')
  JOIN office_projects p ON p.id=l.project_id AND p.enabled=1
  JOIN knowledge_acl a ON a.space='project:'||p.id AND a.role_id=? AND a.level<>'none'
  LEFT JOIN knowledge_project_catalog c ON c.project=p.id
  WHERE l.office_id IN (SELECT value FROM json_each(?))`;

export async function visibleProjects(db:Database,roleId:string,offices:string[]):Promise<Link[]>{
  if(!offices.length)return [];
  return db.all<Link[]>(visible+' ORDER BY l.office_id',[roleId,JSON.stringify(offices)]);
}

const stamp=(rows:Link[])=>digest(rows.map(p=>[p.officeId,p.space,p.catalog]));
export async function projectStamp(db:Database,roleId:string,offices:string[]){
  return stamp(await visibleProjects(db,roleId,offices));
}

export const projectNotice={
  projectChanged:true,
  projectCheck:'Project link or catalog changed. If relevant, memory_action → memory_knowledge spaces/list/get.'
} as const;
export type ProjectNote=Partial<typeof projectNotice>&{
  projectUpdates?:{entries:{title:string;openedVersion:number;get:{action:'get';space:string;id:string;version:number}}[];more?:true};
};
type Handoff={projects?:string;task:{uid:string}|null;binding:string;epoch:number;recordedAt:number};
type Update={space:string;id:string;title:string;version:number;openedVersion:number};

/** A changed catalog is weak evidence. Where deep recording already
 * identifies a read on the same attempt, point to its new edition. Check
 * current grants in the SELECT returning titles too, as a different
 * connection can withdraw access after the change check. */
export async function projectNote(db:Database,role:string,offices:string[],saved:Handoff):Promise<ProjectNote>{
  if(!saved.projects)return {};
  const projects=await visibleProjects(db,role,offices);
  if(saved.projects===stamp(projects))return {};
  if(!saved.task||!projects.length||process.env.MINDPOND_USAGE_CONTEXT==='off')return projectNotice;
  const rows=await db.all<Update[]>(`WITH current_projects AS (${visible})
    SELECT a.space,a.id,v.title,a.revision version,max(e.revision) openedVersion
    FROM task_runs r JOIN task_recording_policy p ON p.id=1 AND p.mode='deep' AND p.revision=r.policy_revision
    JOIN knowledge_events e ON e.run_id=r.id AND e.source='library' AND e.stage='expanded'
    JOIN knowledge_assets a ON a.id=e.asset AND a.space=e.space AND a.active=1 AND a.kind=e.kind
    JOIN knowledge_versions v ON v.asset=a.id AND v.revision=a.revision
    WHERE r.id=(SELECT id FROM task_runs WHERE uid=? ORDER BY attempt DESC LIMIT 1)
      AND r.role_id=? AND r.binding_id=? AND r.binding_epoch=? AND e.created_at<=?
      AND a.space IN (SELECT space FROM current_projects)
    GROUP BY a.id HAVING a.revision>max(e.revision)
    ORDER BY v.created_at DESC,a.id LIMIT 5`,
    [role,JSON.stringify(offices),saved.task.uid,role,saved.binding,saved.epoch,saved.recordedAt]);
  if(!rows.length)return projectNotice;
  const entries=rows.slice(0,4).map(({title,openedVersion,space,id,version})=>({
    title,openedVersion,get:{action:'get' as const,space,id,version}}));
  return {...projectNotice,projectUpdates:{entries,...(rows.length>entries.length?{more:true}:{})}};
}
