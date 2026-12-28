import {randomUUID} from 'node:crypto';
import type {Database} from 'sqlite';
import type {GraphMemory} from './graph-memory.js';
import type {TrustedCallContext} from './trust.js';
import {stableJSON} from './growth.js';
import {fieldSources,markPractice} from './knowledge-sources.js';
import {authority,endorse,enqueue,type Review} from './knowledge-review-store.js';
import {citationOrigin,denied,fieldDrafts,invalid,policyFor,renderDraft,stale,validateDrafts,type FieldDraft,type FieldPin} from './knowledge-policy.js';

type Job={id:string,role_id:string,space:string,pins:string,binding:string,epoch:number,grant_until:number};
type Call={action:string,jobId?:string,drafts?:FieldDraft[],reason?:string};
type Bundle={jobId:string,pins:FieldPin[],drafts:FieldDraft[]};

/** A manager dispatches only the sources they inspected, in one space. This
 * path never grants the curator a new role, directory or publication rights. */
export class FieldCuration{
  constructor(private db:Database,private graph:GraphMemory,private clock:()=>number){}

  async assign(space:string,pins:FieldPin[],revision:number,target?:{binding:string,epoch:number}){
    await authority(this.db,this.graph,space);
    const grant=await this.graph.curation.status();
    if(grant.revision!==revision)stale();
    // Explicit dispatch can designate a chat for just this packet. This does
    // not call curation.configure or enable list/read on the private graph.
    const chat=target?grant.choices.find(c=>c.binding===target.binding&&c.epoch===target.epoch):grant.selected;
    if(!chat)denied();
    const g={...chat,expires:grant.selected?.binding===chat.binding?grant.expires!:this.clock()+3600000};
    if(new Set(pins.map(p=>p.id)).size!==pins.length)invalid('Choose distinct sources.');
    await fieldSources(this.db,space,0,pins);
    await this.db.run(`UPDATE knowledge_field_jobs SET state='cancelled',reason='整理授权已到期'
      WHERE state='assigned' AND grant_until<=?`,[this.clock()]);
    if(await this.db.get("SELECT 1 FROM knowledge_field_jobs WHERE state='assigned'"))
      invalid('还有一份待整理材料，请先完成或撤回。');
    const id=randomUUID();
    await this.db.run(`INSERT INTO knowledge_field_jobs(id,space,pins,role_id,binding,epoch,grant_until,created,state)
      VALUES(?,?,?,?,?,?,?,?,'assigned')`,[id,space,stableJSON(pins),g.roleId,g.binding,g.epoch,g.expires,this.clock()]);
    return {jobId:id,space,count:pins.length,expires:g.expires};
  }
  async cancel(id:string){
    if((await this.db.run(`UPDATE knowledge_field_jobs SET state='cancelled',reason='人工撤回'
      WHERE id=? AND state='assigned'`,[id])).changes!==1)stale();
    return {cancelled:true};
  }
  async call(roleId:string,fence:string,i:Call,guard:()=>Promise<void>){
    const check=async()=>{
      await guard();
      const status=await this.graph.curation.status();
      const g=status.choices.find(c=>c.roleId===roleId&&fence===c.binding+':'+c.epoch);
      if(!g)denied();
      const job=await this.db.get<Job>(`SELECT * FROM knowledge_field_jobs WHERE state='assigned'
        AND role_id=? AND binding=? AND epoch=? AND grant_until>?`,[roleId,g.binding,g.epoch,this.clock()]);
      if(!job&&status.selected?.binding!==g.binding)denied();
      return job;
    };
    const job=await check();
    if(!job){
      if(i.action==='field_next'&&!i.jobId)return {done:true};
      stale();
    }
    const verify=async()=>{if((await check())?.id!==job.id)stale();};
    if((i.action!=='field_next'||i.jobId)&&job.id!==i.jobId)stale();
    if(i.action==='field_skip'){
      if(!i.reason)invalid('Explain what information is missing or unreliable.');
      await verify();
      await this.db.run("UPDATE knowledge_field_jobs SET state='skipped',reason=? WHERE id=?",[i.reason,job.id]);
      return {skipped:true};
    }
    const {space}=job,pins:FieldPin[]=JSON.parse(job.pins);
    const auth=await authority(this.db,this.graph,space);
    const {sources}=await fieldSources(this.db,space,0,pins);
    if(i.action==='field_next'){
      await verify();
      return {jobId:job.id,space,sources,policy:policyFor(space)};
    }
    if(i.action!=='field_propose'||!i.drafts)invalid('Supply drafts for field_propose.');
    const drafts=fieldDrafts.parse(i.drafts);
    validateDrafts(space,sources,drafts);
    for(const d of drafts)if(d.targetId&&!await this.db.get(`SELECT 1 FROM knowledge_assets
      WHERE id=? AND space=? AND active=1 AND kind=?`,[d.targetId,space,d.kind]))invalid('Update an assigned publication of the same kind.');
    await verify();
    const review=await enqueue(this.db,this.clock(),space,roleId,'collection',
      drafts.map(d=>d.title).join(' / '),{jobId:job.id,pins,drafts},auth,job.id);
    await this.db.run("UPDATE knowledge_field_jobs SET state='proposed',review_id=? WHERE id=?",[review.reviewId,job.id]);
    return review;
  }

  async inspect(row:Review){
    const {pins,drafts}:Bundle=JSON.parse(row.request);
    const {sources}=await fieldSources(this.db,row.space,0,pins);
    validateDrafts(row.space,sources,drafts);
    const documents=drafts.map(d=>({
      ...d,citationOrigins:d.citations.map(c=>citationOrigin(sources.find(s=>s.id===c.id)!,c.quote)),
      body:renderDraft(d),expectedRevision:d.targetId?Number(sources.find(s=>s.id==='asset:'+d.targetId)!.revision):0
    }));
    return {sources,documents};
  }
  async publish(row:Review,ctx:TrustedCallContext){
    const {documents,sources}=await this.inspect(row);
    const assets:{id:string,version:number,topic:string}[]=[];
    for(const d of documents){
      const {id,version}=await this.graph.knowledge.run({action:'save',space:row.space,kind:d.kind,
        id:d.targetId,expectedRevision:d.expectedRevision,title:d.title,body:d.body},ctx);
      await endorse(this.db,id,version,this.clock(),row.id);
      for(const prior of assets)if(prior.topic===d.topic)
        await this.graph.knowledge.run({action:'link',space:row.space,id,otherId:prior.id,expectedRevision:version},ctx);
      assets.push({id,version,topic:d.topic});
    }
    for(const source of sources)if(documents.some(d=>d.citations.some(c=>c.id===source.id)))
      await markPractice(this.db,row.space,source,this.clock(),row.id);
    return {assets};
  }
}
