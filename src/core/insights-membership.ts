import {z} from 'zod';
import type {Database} from 'sqlite';
import type {GraphMemory} from './graph-memory.js';
import type {TrustedCallContext} from './trust.js';
import {digest} from './growth.js';
import {MindPondError} from './errors.js';
import {messageStateSql} from './office-message-state.js';

const target={roleId:z.string().uuid(),keep:z.string().min(1).max(160).nullable()};
const schema=z.discriminatedUnion('action',[
  z.object({action:z.literal('list')}).strict(),
  z.object({action:z.literal('preview'),...target}).strict(),
  z.object({action:z.literal('leave'),...target,fingerprint:z.string().length(64),
    reason:z.string().trim().min(1).max(500),disconnect:z.boolean()}).strict()
]);
type Seat={id:string;officeId:string;title:string;state:string;roleId:string;revision:number;seatRevision:number};
const seats=`SELECT rs.role_id roleId,s.id,s.office_id officeId,o.title,o.state,o.revision,s.revision seatRevision
  FROM role_seats rs JOIN office_seats s ON s.id=rs.seat_id JOIN offices o ON s.office_id=o.id
  WHERE s.enabled=1 AND o.state NOT IN ('completed','cancelled')`;

/** A preview is not a grant. Re-evaluate assignments, role, binding and pending work in the write transaction. */
export class MembershipInsights{
 constructor(private db:Database,private graph:GraphMemory,private write:<T>(work:()=>Promise<T>)=>Promise<T>,private clock:()=>number){}
 private async preview(roleId:string,keep:string|null){
  const role=await this.db.get(`SELECT r.id,r.name,r.revision,b.id bindingId,b.epoch FROM character_roles r
    LEFT JOIN role_bindings b ON b.role_id=r.id AND b.state='active' WHERE r.id=? AND r.state<>'merged'`,[roleId]);
  const current=await this.db.all<Seat[]>(seats+' AND rs.role_id=? ORDER BY s.id',[roleId]);
  if(!role||!current.length||keep&&!current.some(s=>s.officeId===keep))throw new MindPondError('stale_version','岗位已变动，请重新预览。');
  const leaving=current.filter(s=>s.officeId!==keep);
  if(!leaving.length)throw new MindPondError('invalid_input','请至少选择一个要离开的办公室。');
  const impact=[];
  for(const s of leaving){
    const counts=await this.db.get(`SELECT
      (SELECT count(*) FROM office_guided_tasks WHERE office_id=$office AND owner_id=$role AND status NOT IN ('done','cancelled')) tasks,
      (SELECT count(*) FROM office_guided_settings WHERE office_id=$office AND supervisor_id=$role) supervises,
      (SELECT count(*) FROM office_items WHERE office_id=$office AND (owner=$seat OR reviewer=$seat) AND status NOT IN ('completed','cancelled')) items,
      (SELECT count(*) FROM office_discussion_members m JOIN office_discussions d ON m.room_id=d.id
        WHERE m.role_id=$role AND d.office_id=$office AND m.state='joined' AND (d.locked=1 OR d.expires_at>$now)) meetings,
      (SELECT count(*) FROM role_messages m LEFT JOIN role_message_states s ON s.message_id=m.id
        WHERE m.office_id=$office AND m.recipient=$role AND ${messageStateSql()}<>'archived') messages,
      (SELECT count(*) FROM role_continuity_tasks WHERE role_id=$role AND scope=$office AND status NOT IN ('done','cancelled')) commitments`,
      {$office:s.officeId,$role:roleId,$seat:s.id,$now:this.clock()});
    impact.push({...s,...counts});
  }
  return {impact,connected:Boolean(role.bindingId),blocked:impact.some(x=>x.tasks||x.supervises||x.items||x.meetings||x.messages||x.commitments),
    fingerprint:digest({role,current,keep,impact})};
 }
 async run(input:unknown,ctx:TrustedCallContext){
  const i=schema.parse(input);
  return this.write(async()=>{
   if(!ctx?.operator||ctx.expiresAt<=this.clock())throw new MindPondError('scope_denied','需要当前管理会话。');
   if(i.action==='list'){
    const rows=await this.db.all<Seat[]>(seats+' ORDER BY o.title,o.id');
    const roles=await this.db.all(`SELECT r.id,r.name,r.state,c.parent_id parentId,p.role_id IS NOT NULL nested
      FROM character_roles r LEFT JOIN role_clones c ON c.role_id=r.id
      LEFT JOIN role_clone_returns f ON f.role_id=c.role_id LEFT JOIN role_clones p ON p.role_id=c.parent_id
      WHERE r.state<>'merged' AND coalesce(c.state,'')<>'purged' AND f.archived_at IS NULL ORDER BY r.name,r.id`);
    const groups=new Map<string,Seat[]>();
    for(const s of rows){const group=groups.get(s.roleId)??[];group.push(s);groups.set(s.roleId,group);}
    return {roles:roles.map(r=>({...r,seats:groups.get(r.id)??[]}))};
   }
   const preview=await this.preview(i.roleId,i.keep);
   if(i.action==='preview')return preview;
   if(i.fingerprint!==preview.fingerprint)throw new MindPondError('stale_version','岗位或未结工作已变动，请重新预览。');
   if(preview.blocked)throw new MindPondError('invalid_input','请先完成交接、退出会议并处理待办消息。');
   if(i.disconnect&&preview.connected){
    const b=await this.db.get("SELECT r.revision,b.id FROM character_roles r JOIN role_bindings b ON b.role_id=r.id WHERE r.id=? AND b.state='active'",[i.roleId]);
    await this.graph.roles.disconnect({roleId:i.roleId,expectedRevision:b.revision,bindingId:b.id},ctx);
   }
   for(const s of preview.impact){
    await this.db.run('UPDATE office_seats SET enabled=0,revision=revision+1 WHERE id=?',[s.id]);
    await this.db.run("UPDATE office_sessions SET state='closed' WHERE seat_id=?",[s.id]);
    await this.db.run('UPDATE offices SET revision=revision+1 WHERE id=?',[s.officeId]);
    await this.db.run(`UPDATE task_runs SET state='closed',event='leave',at=?,revision=revision+1 WHERE role_id=?
      AND state<>'closed' AND uid IN(SELECT uid FROM task_current WHERE office_id=?)`,[this.clock(),i.roleId,s.officeId]);
    await this.graph.officeCollaboration.layout(s.officeId,ctx);
   }
   await this.db.run(`UPDATE character_roles SET revision=revision+1,primary_seat=(SELECT rs.seat_id FROM role_seats rs
     JOIN office_seats s ON rs.seat_id=s.id WHERE rs.role_id=? AND s.office_id=? AND s.enabled=1 LIMIT 1) WHERE id=?`,[i.roleId,i.keep,i.roleId]);
   await this.db.run('DELETE FROM office_response_pages');
   await this.db.run('INSERT INTO role_events(role_id,kind,body,ts) VALUES(?,?,?,?)',[i.roleId,'office_transfer',
    JSON.stringify({operator:ctx.principal,reason:i.reason,keep:i.keep,offices:preview.impact.map(s=>s.officeId),disconnected:i.disconnect&&preview.connected}),this.clock()]);
   return {removed:preview.impact.length,keep:i.keep};
  });
 }
}
