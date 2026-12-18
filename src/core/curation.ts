/** A grant is pinned to one real chat binding. No delegation, office rights,
 * raw transcripts or write capability are implied by this read/propose path. */
import type {Database} from 'sqlite';
import type {GraphMemory,OrganizationPlan} from './graph-memory.js';
import {MindPondError} from './errors.js';
import {organizationTask} from './organization-policy.js';

type Grant = {revision:number;binding:string|null;epoch:number|null;expires:number;job:string|null;draft:string|null};
type Option = {roleId:string;name:string;binding:string;epoch:number;host:string;chat:string};
const eligible = `SELECT r.id roleId,r.name,b.id binding,b.epoch,a.host,c.native_chat_id chat
  FROM character_roles r JOIN role_bindings b ON b.role_id=r.id AND b.state='active' AND b.principal=r.principal
  JOIN office_agents a ON a.id=b.connector_id AND a.state='active' AND a.principal=b.principal
  JOIN role_chat_sessions c ON c.runtime_id=b.runtime_id AND c.connector_id=b.connector_id AND c.principal=b.principal
  WHERE r.state='active' AND NOT EXISTS(SELECT 1 FROM role_clones WHERE role_id=r.id)
  AND NOT EXISTS(SELECT 1 FROM office_account_access WHERE principal=b.principal AND access='collaborator')`;
const knowledge = `FROM nodes n WHERE n.domain_kind='personal' AND n.superseded_by IS NULL AND n.layer!='L0'
  AND n.dimension!='event' AND EXISTS(SELECT 1 FROM memory_memberships m WHERE m.memory_id=n.id AND m.active=1)`;
const denied=()=>new MindPondError('scope_denied','Only the active human-designated curator chat may read the library or propose a plan. Check the grant in 整理记忆.');
export class Curation {
  constructor(private db:Database,private graph:GraphMemory,private write:<T>(f:()=>Promise<T>)=>Promise<T>,private now:()=>number){}
  async init(){
    await this.db.exec(`CREATE TABLE IF NOT EXISTS memory_curator(
      id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL DEFAULT 0,binding TEXT,epoch INTEGER,expires INTEGER NOT NULL DEFAULT 0,job TEXT,draft TEXT);
      INSERT OR IGNORE INTO memory_curator(id) VALUES(1);
      CREATE TRIGGER IF NOT EXISTS clear_curator_draft AFTER UPDATE OF status,lease_expires_at,cancelled_at ON organization_jobs
        WHEN NEW.status!='leased' OR NEW.lease_expires_at=0 OR NEW.cancelled_at IS NOT NULL
        BEGIN UPDATE memory_curator SET job=NULL,draft=NULL,revision=revision+1 WHERE job=NEW.id; END;
      CREATE TRIGGER IF NOT EXISTS revoke_curator_binding AFTER UPDATE OF state,epoch,role_id ON role_bindings
        WHEN NEW.state!='active' OR NEW.epoch!=OLD.epoch OR NEW.role_id!=OLD.role_id
        BEGIN UPDATE memory_curator SET binding=NULL,epoch=NULL,expires=0,job=NULL,draft=NULL,revision=revision+1 WHERE binding=OLD.id; END;`);
  }
  private async current(){return (await this.db.get<Grant>('SELECT * FROM memory_curator WHERE id=1'))!;}
  async status(){
    const g=await this.current();
    const choices=await this.db.all<Option[]>(eligible+' ORDER BY r.name,r.id');
    const selected=g.expires>this.now()?choices.find(o=>o.binding===g.binding&&o.epoch===g.epoch):undefined;
    const pending=selected && g.job && await this.db.get("SELECT 1 FROM organization_jobs WHERE id=? AND status='leased' AND cancelled_at IS NULL AND lease_expires_at>?",[g.job,this.now()]);
    return {revision:g.revision,choices,selected:selected??null,expires:selected?g.expires:null,jobId:pending?g.job:null,hasPlan:!!pending&&!!g.draft};
  }
  async configure(revision:number,grant:{binding:string;epoch:number}|null){
    return this.write(async()=>{
      if (grant && !await this.db.get(eligible+' AND b.id=? AND b.epoch=?',[grant.binding,grant.epoch])) throw denied();
      const expires=grant?this.now()+3600000:0;
      const r=await this.db.run('UPDATE memory_curator SET binding=?,epoch=?,expires=?,job=NULL,draft=NULL,revision=revision+1 WHERE revision=?',
        [grant?.binding,grant?.epoch,expires,revision]);
      if (!r.changes) throw new MindPondError('stale_version','整理授权已变化，请刷新。');
      await this.db.run("INSERT INTO memory_action_log(ts,action,reason) VALUES(?,'curator_access',?)",[this.now(),JSON.stringify({binding:grant?.binding,expires})]);
      return this.status();
    });
  }
  async assign(revision:number,jobId:string){
    await this.graph.validateOrganizationPlan(jobId,{operations:[]});
    const job=await this.graph.getOrganizationJob(jobId);
    if(job?.domain.kind!=='personal')throw denied();
    return this.write(async()=>{
      const state=await this.status();
      if(!state.selected)throw denied();
      if(state.revision!==revision || (state.jobId && state.jobId!==jobId))throw new MindPondError('stale_version','整理角色已有任务或授权已变化，请先刷新。');
      if (!state.jobId) await this.db.run('UPDATE memory_curator SET job=?,draft=NULL,revision=revision+1',[jobId]);
      return this.status();
    });
  }
  async result(jobId:string){
    const g=await this.current();
    if(!g.draft || g.job!==jobId || (await this.status()).jobId!==jobId)throw new MindPondError('not_found','当前批次还没有可用的角色方案，请检查任务租约和角色授权。');
    const plan=JSON.parse(g.draft);
    await this.graph.validateOrganizationPlan(jobId,plan);
    const status=await this.status();
    if(status.revision!==g.revision || status.jobId!==jobId)throw denied();
    return {plan};
  }
  private async requireGrant(roleId:string,revision?:number){
    const g=await this.current();
    if(g.expires<=this.now() || (revision!==undefined&&revision!==g.revision) ||
      !await this.db.get(eligible+' AND r.id=? AND b.id=? AND b.epoch=?',[roleId,g.binding,g.epoch]))throw denied();
    return g;
  }
  async role(roleId:string,fence:string,args:{action:'list'|'read'|'next'|'propose';afterId?:string;nodeId?:string;jobId?:string;plan?:OrganizationPlan},guard:()=>Promise<void>){
    await guard();
    const g=await this.requireGrant(roleId);
    if(fence!==g.binding+':'+g.epoch)throw denied();
    let result:unknown;
    if(args.action==='list'){
      const rows=await this.db.all<Array<{id:string;domain_id:string;tags:string;updatedAt:number}>>(
        'SELECT n.id,n.domain_id,n.tags,n.updated_at updatedAt '+knowledge+' AND n.id>? ORDER BY n.id LIMIT 31',[args.afterId??'']);
      const items=await Promise.all(rows.slice(0,30).map(async r=>({id:r.id,tags:JSON.parse(r.tags||'[]'),updatedAt:r.updatedAt,
        owner:await this.graph.memoryOwners.owner({domain:{kind:'personal',id:r.domain_id}})})));
      result={items,nextAfterId:rows.length>30?items.at(-1)?.id:null};
    }else if(args.action==='read'){
      if(!args.nodeId || !await this.db.get('SELECT n.id '+knowledge+' AND n.id=?',[args.nodeId])) throw new MindPondError('not_found','Provide an active knowledge nodeId from list.');
      const node=await this.graph.getNodeById(args.nodeId,{trackAccess:false});
      if(!node || node.domain.kind!=='personal' || node.supersededBy || node.quarantined)throw denied();
      result={id:node.id,owner:await this.graph.memoryOwners.owner(node),content:node.content,tags:node.tags,updatedAt:node.updatedAt};
    }else if(!g.job && args.action==='next'){
      result={jobId:null,next:'Ask the human to assign a batch in 整理记忆. Do not poll.'};
    }else{
      if(!g.job || (args.action==='propose' && (!args.plan || args.jobId!==g.job)))throw new MindPondError('invalid_input','Use next, then send its jobId and a complete plan.');
      await this.graph.validateOrganizationPlan(g.job,args.action==='propose'?args.plan!:{operations:[]});
      if(args.action==='next'){
        const job=await this.graph.getOrganizationJob(g.job);
        if(!job || job.domain.kind!=='personal')throw denied();
        result={jobId:g.job,submitted:!!g.draft,prompt:organizationTask(job,'curator').prompt};
      }else{
        const plan=JSON.stringify(args.plan);
        if(Buffer.byteLength(plan)>200000)throw new MindPondError('invalid_input','Plan exceeds 200000 bytes. Reduce the batch.');
        return this.write(async()=>{
          await guard();await this.requireGrant(roleId,g.revision);
          if(g.draft && g.draft!==plan)throw new MindPondError('stale_version','Plan already submitted. Ask the human to review it.');
          await this.db.run('UPDATE memory_curator SET draft=? WHERE id=1',[plan]);
          return {submitted:true,committed:false,next:'Await human review. Do not repeat the proposal.'};
        });
      }
    }
    await guard();await this.requireGrant(roleId,g.revision);
    return result;
  }
}
