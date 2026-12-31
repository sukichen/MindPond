import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import type {Database} from 'sqlite';
import type {GraphMemory} from './graph-memory.js';
import type {TrustedCallContext} from './trust.js';
import {memoryAccess} from './memory-access.js';
import {MindPondError} from './errors.js';
import {localText} from './usage-context.js';
import {digest} from './growth.js';
import {checkTopic,denied,fieldObservation,fieldPin,invalid,policyFor,stale,type FieldDraft} from './knowledge-policy.js';
import {authority,decide,endorse,enqueue,initReview,publicationAuthority,reviewReceipt,reviewState,
  type Authority,type Chat,type Review} from './knowledge-review-store.js';
import {proposeOffice,publishOffice,type Change} from './knowledge-review-office.js';
import {fieldSources,markPractice,practiceInbox,sampleReports} from './knowledge-sources.js';
import {FieldCuration} from './knowledge-field.js';
import {initUseIndex} from './knowledge-use-index.js';
import {inspectProfile,approveProfile} from './role-profile-review.js';

const id=z.string().uuid(),space=z.string().min(1).max(180);
const offset=z.number().int().nonnegative().default(0);
const request=z.discriminatedUnion('action',[
  z.object({action:z.literal('count')}).strict(),
  z.object({action:z.literal('list'),space:space.optional(),history:z.boolean().optional(),priority:z.boolean().optional(),offset}).strict(),
  z.object({action:z.literal('detail'),id}).strict(),
  z.object({action:z.literal('retain'),space,pin:fieldPin}).strict(),
  z.object({action:z.literal('reports'),space,pin:fieldPin,fromRecall:id.optional()}).strict(),
  z.object({action:z.literal('sources'),space,offset,first:fieldPin.shape.id.optional()}).strict(),
  z.object({action:z.literal('assign'),space,pins:z.array(fieldPin).min(1).max(6),revision:z.number().int(),
    target:z.object({binding:id,epoch:z.number().int()}).strict().optional()}).strict(),
  z.object({action:z.literal('cancel'),jobId:id}).strict(),
  z.object({action:z.literal('decide'),id,signature:z.string().length(64),decision:z.enum(['approve','reject']),
    note:z.string().trim().max(800).default(''),reply:z.string().trim().min(1).max(800).optional()}).strict()
]);
type Publication={title:string,key?:string,id?:string,expectedRevision?:number};
type Decision=Extract<z.infer<typeof request>,{action:'decide'}>;

// Presentation only. Lower-priority submissions still require the identical
// operator check. Classify by destination and action, never by keywords.
const priority=`CASE WHEN op IN ('profile','collection') OR (op='publication'
  AND (request->>'$.kind' IN ('rule','skill','knowledge','prompt') OR request->>'$.general'=1))
  THEN 1 ELSE 0 END`;

// A decision covers every draft in a packet. Keep the outline bounded and
// omit the submission, quotes and source IDs from the list response.
function reviewRow({packet,receipt,...row}:Record<string,any>){
  const drafts:FieldDraft[]=packet?JSON.parse(packet):[];
  const outline=drafts.map(d=>({
    kind:d.kind,revision:!!d.targetId,title:localText(d.title,90),
    condition:localText(d.condition,100),limits:localText(d.limits,100),
    missing:(['condition','content','limits','check','benefit'] as const)
      .filter(field=>d[field]&&!d.citations.some(c=>c.supports===field)).length
  }));
  return {...row,state:reviewState({op:row.op,state:row.state,receipt}),title:localText(row.title,160),
    summary:drafts.length>1?undefined:localText(row.summary,150),
    limits:drafts.length>1?undefined:localText(row.limits,120),
    ...(outline.length?{outline}:{})};
}

export class KnowledgeReview{
  private field:FieldCuration;
  constructor(private db:Database,private graph:GraphMemory,private write:<T>(fn:()=>Promise<T>)=>Promise<T>,
    private read:<T>(fn:()=>Promise<T>)=>Promise<T>,private clock=Date.now){
    this.field=new FieldCuration(db,graph,clock);
  }
  async init(){
    await this.write(async()=>{
      await initReview(this.db);
      await initUseIndex(this.db);
    });
  }

  // Called inside KnowledgeInsights.run's scoped transaction only.
  async propose<T extends Publication>(space:string,i:T,chat:Chat,currentRevision:number){
    await chat.guard();
    const auth=await publicationAuthority(this.db,this.graph,space,chat.access);
    return enqueue(this.db,this.clock(),space,chat.access.owner.id,'publication',i.title,i,auth,i.key,async()=>{
      if(i.expectedRevision!==currentRevision)stale();
    });
  }
  async observe(space:string,o:z.infer<typeof fieldObservation>,key:string,chat:Chat){
    await chat.guard();
    await authority(this.db,this.graph,space,chat.access);
    checkTopic(space,o.topic);
    const author=chat.access.owner.id,token=digest({space,author,key});
    const detail=[o.topic,o.title,'适用条件 · '+o.condition,o.detail,o.outcome&&'结果 · '+o.outcome,
      o.limitation&&'限制 · '+o.limitation].filter(Boolean).join('\n');
    const prior=await this.db.get('SELECT id,detail FROM knowledge_observations WHERE token=?',[token]);
    if(prior&&prior.detail!==detail)throw new MindPondError('idempotency_conflict','Use a new key for a different observation.');
    const id=prior?.id??randomUUID();
    if(!prior)await this.db.run('INSERT INTO knowledge_observations VALUES(?,?,?,?,?,?,?)',
      [id,space,author,token,o.title,detail,this.clock()]);
    return {observationId:id,space,recorded:true,published:false};
  }
  async status(space:string,id:string,chat:Chat){
    const author=chat.access.owner;
    const row=await this.db.get<Review>('SELECT * FROM knowledge_reviews WHERE space=? AND author=? AND id=?',[space,author.id,id]);
    if(!row||row.op==='profile'&&(author.kind!=='agent'||chat.access.assignmentIds()!==undefined))denied();
    return reviewReceipt(row);
  }
  async office(officeId:string,change:Change,chat:Chat){
    return proposeOffice(this.db,this.graph,this.write,this.clock,{kind:'office',id:officeId},change,chat);
  }
  async hint(roleId:string,fence:string,guard:()=>Promise<void>){
    return this.read(async()=>{
      if(!await this.db.get(`SELECT 1 FROM knowledge_field_jobs WHERE role_id=? AND binding||':'||epoch=?
        AND state='assigned' AND grant_until>?`,[roleId,fence,this.clock()]))return;
      await guard();
      const {choices}=await this.graph.curation.status();
      if(choices.some(c=>c.roleId===roleId&&c.binding+':'+c.epoch===fence))
        return 'A human assigned a scoped source packet. Use memory_action → memory_curator with action field_next. Propose only.';
    });
  }
  async curator(...args:Parameters<FieldCuration['call']>){
    return this.write(()=>this.field.call(...args));
  }

  private assertHuman(ctx?:TrustedCallContext):asserts ctx is TrustedCallContext{
    if(!ctx?.operator||!(ctx.expiresAt>this.clock()))denied();
  }
  private async get(id:string){
    const row=await this.db.get<Review>('SELECT * FROM knowledge_reviews WHERE id=?',[id]);
    if(!row)stale();
    return row;
  }
  private async pending(i:Decision,ctx:TrustedCallContext){
    this.assertHuman(ctx);
    const row=await this.get(i.id);
    if(row.state!=='pending'||row.signature!==i.signature)stale();
    return row;
  }
  private async applicant(row:Review){
    const fence:Authority=JSON.parse(row.fence);
    const actor=row.author==='human'?{kind:'user' as const,id:'default' as const}:{kind:'agent' as const,id:row.author};
    const access=memoryAccess(this.graph,actor,{assignmentIds:fence.assignments});
    const auth=row.op==='publication'?await publicationAuthority(this.db,this.graph,row.space,access)
      :await authority(this.db,this.graph,row.space,row.op==='collection'?undefined:access);
    if(auth.stamp!==fence.stamp)stale();
    return access;
  }
  private async detail(row:Review){
    const {request,fence,receipt,...info}=row;
    const body=JSON.parse(request);
    const detail={...info,state:reviewState(row),request:body,receipt:receipt?JSON.parse(receipt):null};
    if(row.op==='profile'&&detail.receipt)delete detail.receipt.withdrawBase;
    if(row.state!=='pending')return detail;
    try{
      if(row.op==='profile'){
        await inspectProfile(this.db,this.graph,row);
        // Operator-only context for a resubmission. Ignore automatic closures,
        // superseded public revisions and former bindings. The applicant's
        // receipt and the public introduction never carry private notes.
        const prior=await this.db.get<{at:number;profile:string;reply:string|null;note:string|null}>(`
          SELECT decided AS "at",request->'$.profile' profile,receipt->>'$.reply' reply,decision note
          FROM knowledge_reviews
          WHERE space=? AND author=? AND fence=? AND op='profile' AND state='rejected'
            AND receipt->>'$.closedAs' IS NULL AND rowid<(SELECT rowid FROM knowledge_reviews WHERE id=?)
          ORDER BY rowid DESC LIMIT 1`,[row.space,row.author,row.fence,row.id]);
        return prior?{...detail,priorReturn:{...prior,profile:JSON.parse(prior.profile)}}:detail;
      }
      const access=await this.applicant(row);
      if(row.op==='collection')return {...detail,...await this.field.inspect(row)};
      if(row.op==='publication'&&body.id){
        const before=await this.db.get(`SELECT v.title,v.revision,v.body,e.at reviewedAt FROM knowledge_assets a JOIN knowledge_versions v
          ON v.asset=a.id AND a.revision=v.revision LEFT JOIN knowledge_endorsements e ON e.asset=a.id AND e.revision=a.revision WHERE a.active=1 AND a.space=? AND a.id=?`,[row.space,body.id]);
        if(!before||before.revision!==body.expectedRevision)stale();
        return {...detail,before};
      }
      if(row.op==='office_link'||row.op==='office_save'&&body.input.related?.length){
        const target={kind:'office' as const,id:row.space.slice('office:'.length)};
        const context=await this.graph.memoryOwners.ownerContext(target);
        const endpoints=[];
        const items=row.op==='office_link'?[{memoryId:body.input.memoryA,expectedUpdatedAt:body.input.expectedAUpdatedAt},
          {memoryId:body.input.memoryB,expectedUpdatedAt:body.input.expectedBUpdatedAt}]:body.input.related;
        for(const item of items){
          const id=item.memoryId??(await this.graph.getMembershipById(item.membershipId,context)).memoryId;
          const node=await this.graph.getNodeById(id,{trackAccess:false,context});
          if(!node||node.updatedAt!==item.expectedUpdatedAt)stale();
          await access.assertWritable(target,id);
          endpoints.push({id,content:node.content,updatedAt:node.updatedAt});
        }
        return {...detail,endpoints};
      }
      if(row.op==='office_update'){
        const target={kind:'office' as const,id:row.space.slice('office:'.length)};
        const node=await this.graph.getNodeById(body.input.nodeId,{trackAccess:false,context:await this.graph.memoryOwners.ownerContext(target)});
        if(!node||node.updatedAt!==body.input.expectedUpdatedAt)stale();
        await access.assertWritable(target,node.id);
        return {...detail,before:await this.graph.memoryOwners.present(node)};
      }
      return detail;
    }catch(e){
      if(!(e instanceof MindPondError))throw e;
      return {...detail,blocked:true,reason:e.message};
    }
  }

  private async resolve(i:Decision,ctx:TrustedCallContext){
    const selected=await this.write(async()=>{
      const row=await this.pending(i,ctx);
      if(i.reply&&row.op!=='profile')invalid('只有身份职责提议支持给角色留言。');
      if(i.reply&&localText(i.reply,800)!==i.reply)invalid('给角色的回复可能含有凭据，请先移除。');
      if(i.decision==='reject'){
        if(!i.note&&!i.reply)invalid('请说明退回原因。');
        return {result:await decide(this.db,row,this.clock(),i.note,undefined,i.reply)};
      }
      if(row.op==='profile'){
        const result=await approveProfile(this.db,this.graph,row,this.clock(),ctx,i.note,i.reply);
        this.assertHuman(ctx);
        return {result};
      }
      const access=await this.applicant(row);
      if(row.op==='office_save'||row.op==='office_update'||row.op==='office_link')return {row,access};
      if(row.op==='collection'){
        const receipt=await this.field.publish(row,ctx);
        this.assertHuman(ctx);
        return {result:await decide(this.db,row,this.clock(),i.note,receipt)};
      }
      const receipt=await this.graph.knowledge.run(JSON.parse(row.request),ctx,{access,guard:async()=>this.assertHuman(ctx)});
      await endorse(this.db,receipt.id,receipt.version,this.clock(),row.id);
      return {result:await decide(this.db,row,this.clock(),i.note,receipt)};
    });
    if(selected.result)return selected.result;
    // Keep embedding work out of the database transaction.
    return publishOffice(this.db,this.graph,selected.row!,selected.access!,this.clock,i.note,async()=>{
      await this.write(async()=>{await this.applicant(await this.pending(i,ctx));});
    });
  }

  /** Dedicated management transport only. MCP never receives this method. */
  async manage(value:unknown,ctx?:TrustedCallContext){
    this.assertHuman(ctx);
    const i=request.parse(value);
    if(i.action==='decide')return this.resolve(i,ctx);
    const run=['assign','cancel','retain'].includes(i.action)?this.write:this.read;
    return run(async()=>{
      this.assertHuman(ctx);
      if(i.action==='count')return this.db.get("SELECT count(*) count FROM knowledge_reviews WHERE state='pending'");
      if(i.action==='detail')return this.detail(await this.get(i.id));
      if(i.action==='assign')return this.field.assign(i.space,i.pins,i.revision,i.target);
      if(i.action==='cancel')return this.field.cancel(i.jobId);
      if(i.action==='retain'||i.action==='reports'){
        await authority(this.db,this.graph,i.space);
        const {sources:[s]}=await fieldSources(this.db,i.space,0,[i.pin]);
        if(i.action==='reports'){
          // An unavailable request can never silently select a different pair.
          const anchor=i.fromRecall?(await this.db.get('SELECT seq FROM memory_usage_items WHERE recall_id=?',[i.fromRecall]))?.seq??-1:undefined;
          return sampleReports(this.db,i.space,s,undefined,anchor);
        }
        if(!s.reviewDue)stale();
        await markPractice(this.db,i.space,s,this.clock());
        return {retained:true};
      }
      if(i.action==='sources'){
        await authority(this.db,this.graph,i.space);
        return {space:i.space,policy:policyFor(i.space),...await fieldSources(this.db,i.space,i.offset,undefined,i.first)};
      }
      const {revision,selected,expires,choices}=await this.graph.curation.status();
      const jobs=await this.db.all(`SELECT id,space,binding,epoch,created,grant_until expires,reason,
        CASE WHEN state='assigned' AND grant_until<=? THEN 'expired' ELSE state END state
        FROM knowledge_field_jobs ORDER BY created DESC,rowid DESC LIMIT 10`,[this.clock()]);
      const rows=await this.db.all(`SELECT id,space,op,title,state,author,created,decided,decision,
        ${priority} priority,CASE WHEN op='profile' THEN receipt END receipt,
        coalesce(request->>'$.introduction',request->>'$.drafts[0].condition',request->>'$.input.reason',request->>'$.input.content',request->>'$.body') summary,
        request->>'$.drafts[0].limits' limits,json_array_length(request,'$.drafts') drafts,
        json_array_length(request,'$.pins') sources,request->>'$.kind' kind,request->'$.drafts' packet
        FROM knowledge_reviews
        WHERE (? IS NULL OR space=?) AND (state='pending')=? ${i.priority?'AND ('+priority+')=1':''}
        ORDER BY ${i.history?'':'priority DESC,'} coalesce(decided,created) DESC,rowid DESC LIMIT 21 OFFSET ?`,
        [i.space??null,i.space??null,i.history?0:1,i.offset]);
      const counts=await this.db.all(`SELECT space,count(*) count,sum(${priority}) priority
        FROM knowledge_reviews WHERE state='pending' GROUP BY space`);
      const {spaces}=await this.graph.knowledge.run({action:'spaces'},ctx);
      const practices=!i.history&&!i.offset&&(!i.space||i.space.startsWith('role:'))?await practiceInbox(this.db,i.space):[];
      return {spaces,counts,practices,
        curator:{revision,selected,expires,choices},jobs,reviews:rows.slice(0,20).map(reviewRow),
        nextOffset:rows.length>20?i.offset+20:null};
    });
  }
}
