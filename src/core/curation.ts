/** A grant is pinned to one real chat binding. No delegation, office rights,
 * raw transcripts or write capability are implied by this read/propose path. */
import type {Database} from 'sqlite';
import {randomUUID} from 'node:crypto';
import type {GraphMemory,OrganizationJob,OrganizationPlan} from './graph-memory.js';
import {MindPondError} from './errors.js';
import {organizationDirectory} from './organization-pages.js';
import {organizationTask} from './organization-policy.js';
import {matchingReview,reviewFeedback,usageReviewSchema,type FeedbackAction,type FeedbackChat} from './usage-review.js';

type Grant = {revision:number;binding:string|null;epoch:number|null;expires:number;job:string|null;draft:string|null};
type SourceVersion={membershipId:string;version:number;updatedAt:number};
type SourceRequest={id:string;job:string;reason:string;sources:string};
const changed=()=>new MindPondError('stale_version','补充申请、材料或任务已变化，请刷新并重新核对。');
type Option=FeedbackChat;
const eligible = `SELECT r.id roleId,r.name,b.id binding,b.epoch,a.host,c.native_chat_id chat
  FROM character_roles r JOIN role_bindings b ON b.role_id=r.id AND b.state='active' AND b.principal=r.principal
  JOIN office_agents a ON a.id=b.connector_id AND a.state='active' AND a.principal=b.principal
  JOIN role_chat_sessions c ON c.runtime_id=b.runtime_id AND c.connector_id=b.connector_id AND c.principal=b.principal
  WHERE r.state='active' AND c.source IN ('opencode','codex')
  AND NOT EXISTS(SELECT 1 FROM role_clones WHERE role_id=r.id)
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
      ${usageReviewSchema}
      CREATE TABLE IF NOT EXISTS memory_curator_sources (
        id TEXT PRIMARY KEY, job TEXT UNIQUE NOT NULL REFERENCES organization_jobs(id) ON DELETE CASCADE,
        reason TEXT NOT NULL, sources TEXT NOT NULL);
      CREATE TRIGGER IF NOT EXISTS clear_curator_sources AFTER UPDATE OF revision ON memory_curator
        BEGIN DELETE FROM memory_curator_sources; END;
      CREATE TRIGGER IF NOT EXISTS discard_curator_progress AFTER UPDATE OF revision ON memory_curator
        WHEN OLD.job IS NOT NULL AND NEW.revision!=OLD.revision
        BEGIN DELETE FROM organization_page_reads WHERE job_id=OLD.job AND reader='curator:'||OLD.revision; END;
      CREATE TRIGGER IF NOT EXISTS clear_curator_draft AFTER UPDATE OF status,lease_expires_at,cancelled_at ON organization_jobs
        WHEN NEW.status!='leased' OR NEW.lease_expires_at=0 OR NEW.cancelled_at IS NOT NULL
        BEGIN UPDATE memory_curator SET job=NULL,draft=NULL,revision=revision+1 WHERE job=NEW.id; END;
      CREATE TRIGGER IF NOT EXISTS revoke_curator_binding AFTER UPDATE OF state,epoch,role_id ON role_bindings
        WHEN NEW.state!='active' OR NEW.epoch!=OLD.epoch OR NEW.role_id!=OLD.role_id
        BEGIN UPDATE memory_curator SET binding=NULL,epoch=NULL,expires=0,job=NULL,draft=NULL,revision=revision+1 WHERE binding=OLD.id; END;`);
    // Earlier builds could target one chat but did not persist the subset
    // of earlier lookups. Never infer consent from the current timeline.
    const hasSelection=()=>this.db.get("SELECT 1 FROM pragma_table_info('memory_usage_review_targets') WHERE name='prior_ids'");
    if(!await hasSelection())await this.write(async()=>{
      if(await hasSelection())return;
      await this.db.exec(`ALTER TABLE memory_usage_review_targets ADD COLUMN prior_ids TEXT NOT NULL DEFAULT '[]';
        UPDATE memory_usage_reviews SET invalidated=1 WHERE verdict IS NULL AND
          id IN (SELECT review_id FROM memory_usage_review_targets);`);
    });
  }
  private async current(){return (await this.db.get<Grant>('SELECT * FROM memory_curator WHERE id=1'))!;}
  private request(jobId:string){
    return this.db.get<SourceRequest>('SELECT * FROM memory_curator_sources WHERE job=?',[jobId]);
  }
  /** Read only the exact placements and versions named by the requester.
   * Keep no source text in the request itself. These are not yet leased. */
  private async sources(jobId:string,targets:SourceVersion[]){
    const rows=await this.db.all<Array<SourceVersion&{preview:string;memoryId:string}>>(
      `SELECT m.id membershipId,m.version,n.id memoryId,n.updated_at updatedAt,substr(n.content,1,220) preview
       FROM organization_jobs j JOIN memory_memberships m ON (j.space_id='' OR m.space_id=j.space_id)
         AND (j.memory_type='' OR m.memory_type=j.memory_type)
       JOIN nodes n ON m.memory_id=n.id AND n.domain_kind='personal' AND n.domain_id=j.domain_id
       WHERE j.id=? AND j.domain_kind='personal' AND j.status='leased' AND j.cancelled_at IS NULL AND j.lease_expires_at>?
       AND m.id IN (SELECT value FROM json_each(?)) AND m.active=1 AND n.superseded_by IS NULL
       AND n.dimension!='event' AND n.layer!='L0'
       AND NOT EXISTS(SELECT 1 FROM organization_job_members r JOIN memory_memberships peer ON peer.id=r.membership_id
         WHERE r.job_id=j.id AND peer.memory_id=m.memory_id)`,
      [jobId,this.now(),JSON.stringify(targets.map(t=>t.membershipId))]);
    if(new Set(rows.map(r=>r.memoryId)).size!==targets.length||!targets.every(t=>rows.some(r=>r.membershipId===t.membershipId&&
      r.version===t.version&&r.updatedAt===t.updatedAt)))return null;
    return rows;
  }
  async status(){
    const g=await this.current();
    const choices=await this.db.all<Option[]>(eligible+' ORDER BY r.name,r.id');
    const selected=g.expires>this.now()?choices.find(o=>o.binding===g.binding&&o.epoch===g.epoch):undefined;
    const pending=selected && g.job && await this.db.get("SELECT 1 FROM organization_jobs WHERE id=? AND status='leased' AND cancelled_at IS NULL AND lease_expires_at>?",[g.job,this.now()]);
    const ask=pending&&g.job?await this.request(g.job):undefined;
    const sourceRequest=ask?{id:ask.id,reason:ask.reason,sources:await this.sources(ask.job,JSON.parse(ask.sources))}:null;
    return {revision:g.revision,choices,selected:selected??null,expires:selected?g.expires:null,jobId:pending?g.job:null,hasPlan:!!pending&&!!g.draft,sourceRequest};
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
    return this.write(async()=>{
      const job=await this.graph.inspectOrganizationJob(jobId);
      if(job.domain.kind!=='personal'||job.members.some(m=>m.memory.dimension==='event'||m.memory.quarantined))throw denied();
      const state=await this.status();
      if(!state.selected)throw denied();
      if(state.revision!==revision || (state.jobId && state.jobId!==jobId))throw new MindPondError('stale_version','整理角色已有任务或授权已变化，请先刷新。');
      if (!state.jobId){
        await this.db.run('UPDATE memory_curator SET job=?,draft=NULL,revision=revision+1',[jobId]);
        // A replacement curator must receive the whole snapshot in this grant.
        if(job.pageSizeChars)await this.db.run(
          'INSERT OR REPLACE INTO organization_page_reads(job_id,reader,cursor) VALUES(?,?,?)',
          [jobId,'curator:'+(revision+1),JSON.stringify({part:0,offset:0})]);
      }
      return this.status();
    });
  }
  private async canExtend(job:OrganizationJob){
    if(job.domain.kind!=='personal'||await this.db.get(
      'SELECT 1 FROM organization_request_members WHERE job_id=? LIMIT 1',[job.id]))
      throw new MindPondError('scope_denied','A fixed organization request cannot be expanded. Defer missing sources.');
  }
  /** Only the manager can accept or decline this exact request. Release,
   * replacement, renewed attribution and a fresh read cursor are atomic. */
  async reviewSources(revision:number,jobId:string,requestId:string,accept:boolean){
    return this.write(async()=>{
      const state=await this.status();
      const ask=state.sourceRequest;
      if(!state.selected||state.revision!==revision||state.jobId!==jobId||state.hasPlan||ask?.id!==requestId)throw changed();
      if(!accept){
        await this.db.run('DELETE FROM memory_curator_sources WHERE id=?',[requestId]);
        return {accepted:false,job:null};
      }
      if(!ask.sources)throw changed();
      const old=await this.graph.inspectOrganizationJob(jobId);
      await this.canExtend(old);
      const membershipIds=[...old.members.map(m=>m.membership.id),...ask.sources.map(s=>s.membershipId)];
      await this.graph.releaseOrganizationJob(jobId);
      const job=await this.graph.claimOrganizationJob({domain:old.domain,spaceId:old.spaceId,memoryType:old.memoryType,
        ...(old.classificationReview?{reviewMode:'classification'}:{}),
        membershipIds,pageSizeChars:old.pageSizeChars??48000},undefined,old.focus);
      if(!job||job.members.length!==membershipIds.length)throw changed();
      // The replacement inherits only the observations pinned by the original
      // lease, even if additional reports arrived during source review.
      if(old.focus?.reason==='feedback')await this.db.run(
        'UPDATE organization_feedback_progress SET job_id=? WHERE job_id=? AND checked_at IS NULL',[job.id,old.id]);
      const transferred=await this.assign((await this.current()).revision,job.id);
      if(transferred.selected?.binding!==state.selected.binding||transferred.jobId!==job.id)throw changed();
      await this.db.run("INSERT INTO memory_action_log(ts,action,reason) VALUES(?,'curator_sources_approved',?)",
        [this.now(),JSON.stringify({requestId,previous:jobId,jobId:job.id,binding:state.selected.binding})]);
      return {accepted:true,...organizationTask(job)};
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
  private async feedbackAccess(roleId:string,fence:string){
    const chat=await this.db.get<Option>(eligible+" AND r.id=? AND b.id||':'||b.epoch=?",[roleId,fence]);
    if(!chat)return;
    const g=await this.current();
    return {chat,revision:g.revision,libraryUntil:g.binding===chat.binding&&g.epoch===chat.epoch?g.expires:0};
  }
  async feedbackHint(roleId:string,fence:string){
    if(!await this.db.get('SELECT 1 FROM memory_usage_reviews WHERE verdict IS NULL AND invalidated=0 LIMIT 1'))return;
    const access=await this.feedbackAccess(roleId,fence);
    const row=access&&await matchingReview(this.db,access,this.now());
    return row?'A human shared recall evidence. Use memory_action → memory_curator, action feedback. Advisory only.':undefined;
  }
  async role(roleId:string,fence:string,args:FeedbackAction&{action:'list'|'read'|'next'|'lookup'|'request_sources'|'page'|'validate'|'propose'|'feedback'|'feedback_review';sources?:SourceVersion[];afterId?:string;nodeId?:string;jobId?:string;plan?:OrganizationPlan;query?:string;limit?:number;acknowledge?:string},guard:()=>Promise<void>){
    await guard();
    if(args.action==='feedback'||args.action==='feedback_review'){
      return this.write(async()=>{
        await guard();
        const access=await this.feedbackAccess(roleId,fence);
        if(!access)throw denied();
        const packet=await reviewFeedback(this.db,access,args.action==='feedback_review',args,this.now);
        await guard();
        const current=await this.feedbackAccess(roleId,fence);
        if(!current||current.revision!==access.revision)throw denied();
        const issued='packet' in packet?packet.reviewId:args.reviewId;
        if(issued&&!await matchingReview(this.db,current,this.now(),issued))throw denied();
        return packet;
      });
    }
    // A feedback assignment confers no library, organization or batch rights.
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
      if(!g.job || (args.action!=='next'&&args.jobId!==g.job))
        throw new MindPondError('invalid_input','Use next and supply the currently assigned jobId.');
      const check=async()=>{await guard();await this.requireGrant(roleId,g.revision);};
      if(args.action==='request_sources'){
        const reason=args.reason?.trim();
        const targets=args.sources?.map(({membershipId,version,updatedAt})=>({membershipId,version,updatedAt}));
        if(!reason||reason.length>400||!targets?.length||targets.length>6||new Set(targets.map(t=>t.membershipId)).size!==targets.length)
          throw new MindPondError('invalid_input','Select 1–6 distinct additional sources from lookup and explain the missing evidence.');
        return this.write(async()=>{
          await check();
          const job=await this.graph.inspectOrganizationJob(g.job!);
          await this.canExtend(job);
          if(job.members.length+targets.length>24)throw new MindPondError('invalid_input','At most 24 total members. Request fewer sources.');
          if(!await this.sources(job.id,targets))throw changed();
          const sources=JSON.stringify(targets);
          const prior=await this.request(job.id);
          if((await this.current()).draft||prior&&(prior.reason!==reason||prior.sources!==sources))throw changed();
          if(!prior)await this.db.run('INSERT INTO memory_curator_sources VALUES(?,?,?,?)',[randomUUID(),job.id,reason,sources]);
          await check();
          return {pending:true,issued:false,next:'Wait for the manager. Use next after review. A new job needs a complete fresh read.'};
        });
      }else if(args.action==='page'){
        result=await this.graph.organizationPage(g.job,args.acknowledge,check,'curator:'+g.revision);
      }else if(args.action==='next'||args.action==='lookup'){
        const job=await this.graph.inspectOrganizationJob(g.job);
        if(job.domain.kind!=='personal')throw denied();
        if(args.action==='next'){
          const pendingSources=!!await this.request(job.id);
          result={jobId:g.job,submitted:!!g.draft,pendingSources,prompt:organizationTask(job,'curator').prompt,
            ...(pendingSources?{next:'Wait for the manager. Do not poll or propose a plan while this request is pending.'}:{})};
        }else{
          if(!args.query?.trim())throw new MindPondError('invalid_input','Supply a query about a missing condition or source.');
          const found=await this.graph.organizationCandidates({domain:job.domain,spaceId:job.spaceId,memoryType:job.memoryType,
            query:args.query,limit:args.limit,membershipId:job.focus?.membershipId??job.members[0].membership.id});
          found.candidates=found.candidates.filter(c=>c.memory.dimension!=='event'&&!c.memory.quarantined);
          result=organizationDirectory(found);
        }
      }else{
        if(!args.plan)throw new MindPondError('invalid_input','Supply a complete plan.');
        if(args.action==='validate'){
          const preview=await this.graph.validateOrganizationPlan(g.job,args.plan,check);
          await check();
          return preview;
        }
        const plan=JSON.stringify(args.plan);
        if(Buffer.byteLength(plan)>200000)throw new MindPondError('invalid_input','Plan exceeds 200000 bytes. Reduce the batch.');
        return this.write(async()=>{
          await check();
          const current=await this.current();
          if(await this.request(g.job!))throw new MindPondError('invalid_input','Wait for the manager to review the pending source request.');
          // Store the exact validated operations under canonical IDs. Approval
          // and retries can then use either full IDs or this job's short refs.
          const {operations}=await this.graph.validateOrganizationPlan(g.job!,JSON.parse(plan));
          const canonical=JSON.stringify({operations});
          if(Buffer.byteLength(canonical)>200000)throw new MindPondError('invalid_input','Expanded plan exceeds 200000 bytes. Reduce the batch.');
          if(current.draft && current.draft!==canonical)throw new MindPondError('stale_version','Plan already submitted. Ask the human to review it.');
          await check();
          await this.db.run('UPDATE memory_curator SET draft=? WHERE id=1',[canonical]);
          return {submitted:true,committed:false,next:'Await human review. Do not repeat the proposal.'};
        });
      }
    }
    await guard();await this.requireGrant(roleId,g.revision);
    return result;
  }
}
