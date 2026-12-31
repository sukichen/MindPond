/** Advanced operations share the exact identity/authorization boundary of the
 * small direct catalog. Schemas are fetched on demand, not repeated in prompts. */
import {describeCuratorStep,describeKnowledgeStep} from './core/role-memory-catalog.js';
import {conciseEntry,duplicatePreview} from './core/mcp-recall.js';
import { expandDescription, expandShape, expandBatch, normalizeExpansion } from './core/memory-expansion.js';
import {z} from 'zod';
import type {GraphMemory,MemoryNode,MemoryWriteHooks} from './core/graph-memory.js';
import type {ReadWindow} from './core/working-reads.js';
import type {MemoryOwner} from './core/memory-owners.js';
import type {DomainReadContext} from './core/domain.js';
import {sameDomain} from './core/domain.js';
import {MindPondError} from './core/errors.js';
import {memoryUseShape} from './core/memory-use-schema.js';
import {sourceReferenceSchema} from './core/host-schemas.js';
import {organizationPlanSchema,organizationPageSchema,pageSizeSchema} from './core/host-contract.js';
import {resolveOrganizationPlan} from './core/organization-references.js';
import {organizationDirectory} from './core/organization-pages.js';
import {organizationTask,ORGANIZATION_POLICY,ORGANIZATION_POLICY_VERSION} from './core/organization-policy.js';
import {fieldObservation} from './core/knowledge-policy.js';
import {retrievalStatus} from './core/retrieval-status.js';
import {MEMORY_CAPABILITY_CONTRACT} from './core/memory-capability-contract.js';
type Actor=Extract<MemoryOwner,{kind:'agent'|'user'}>;
type Guard=()=>Promise<void>;
type Run=(a:any,o:Actor,g:Guard)=>Promise<unknown>;
interface Options {
  detailedCatalog:boolean;
  graph:GraphMemory;tool:(name:string,description:string,shape:any,fn:Run,advanced?:boolean)=>void;
  operations:Map<string,{description:string;schema:z.ZodObject<any>;fn:Run;direct:boolean}>;
  execute:(name:string,args:unknown,o:Actor,g:Guard)=>Promise<unknown>;
  context:(o:Actor,officeId?:string)=>Promise<DomainReadContext|undefined>;
  get:(id:string,o:Actor)=>Promise<MemoryNode>;
  readWindow:(g:Guard)=>Promise<ReadWindow|undefined>;
  associationHooks:(o:Actor,g:Guard,preview?:boolean)=>MemoryWriteHooks;
  authorizeIncidentAssociations:(id:string,o:Actor,g:Guard)=>Promise<void>;
  assertWritable:(actor:Actor,target:MemoryOwner,nodeId?:string,preview?:boolean)=>Promise<void>;
  writeTarget:(o:Actor,officeId?:string)=>MemoryOwner;operatorAll:(o:Actor)=>boolean;stageHost:(o:Actor)=>string;
  write:any;related:z.ZodType;recallOptions:any;search:(a:any,o:Actor,guard:()=>Promise<void>)=>Promise<any>;instructions:string;
}
export function registerOwnerMemoryActions(api:Options){
  const {graph,tool,operations,execute,context,get,associationHooks,authorizeIncidentAssociations}=api;
  const action=(name:string,description:string,shape:any,run:Run)=>tool(name,description,shape,run,true);
  const id=z.string().min(1).max(160),key=z.string().min(1).max(256),reason=z.string().min(1).max(2000);
  const page={offset:z.number().int().min(0).optional(),limit:z.number().int().min(1).max(50).optional()};
  const scope={officeId:id.optional()};
  const nodeContext=async(nodeId:string,o:Actor)=>{
    const node=await get(nodeId,o);
    return {domains:[node.domain],...(node.domain.kind==='session'?{sessionId:node.domain.id}:{})};
  };
  const writable=async(nodeId:string,o:Actor,g:Guard,topology=false)=>{
    await g();await api.assertWritable(o,await graph.memoryOwners.owner(await get(nodeId,o)),nodeId);
    if(topology)await authorizeIncidentAssociations(nodeId,o,g);
  };
  tool('memory_capabilities','List direct and advanced operations. detail:true adds instructions and policies. Get one schema via memory_action(describe:true).',
    {detail:z.boolean().optional()},async({detail=api.detailedCatalog})=>{
    const index={
      protocol:'mindpond.layered-memory.v2',
      directTools:[...operations].filter(([,v])=>v.direct).map(([name])=>name),
      actions:[...operations].filter(([,v])=>!v.direct).map(([name,v])=>detail?{name,description:v.description}:{name}),
      capabilities:MEMORY_CAPABILITY_CONTRACT.map(({family,public:routes,note})=>detail?{family,routes,note}:{family,routes})
    };
    if(!detail)return {...index,instructions:'Use memory_action with tool and describe:true for one schema, arguments to run. Set detail:true here for full guidance.'};
    return {...index,instructions:api.instructions,
      administrativeOnly:['model installation/build/activation','global dimensions and retention settings','account-wide raw transcript capture and extraction queues'],
      removedIdentitySelectors:['workspace','domain','personalId','roleId','sessionId'],
      note:'Advanced actions use the same current chat permissions. No host hooks, model calls, raw capture or background organization are installed automatically.'
    };
  });
  tool('memory_action','Use an advanced Memory action discovered with memory_capabilities. describe:true returns its exact schema. Use memory_task_create(goal,key) for explicit new role work only.',{
    tool:z.string().min(1).max(100),describe:z.boolean().optional(),arguments:z.record(z.string(),z.unknown()).optional()
  },async(a,o,g)=>{
    const entry=operations.get(a.tool);
    if(!entry||a.tool==='memory_action')throw new MindPondError('invalid_input','Unknown Memory tool or recursive action',{
      nextAction:'Use memory_capabilities for names. Describe one via memory_action({tool:"memory_knowledge",describe:true}). Run via {tool,arguments:{...}}.'});
    // Action-based tools also accept an explicit nested describe request.
    // This is a read-only alias: never infer intent from a write's shape,
    // pass through extra fields or fall through to execution on a conflict.
    const steps=a.tool==='memory_knowledge'||a.tool==='memory_curator';
    const args=a.arguments??{};
    const nested=steps&&args.action==='describe';
    if(a.describe||nested){
      if(nested&&a.describe===false)throw new MindPondError('invalid_input','Conflicting describe flags.');
      if(steps&&Object.hasOwn(args,'forAction')){
        const {forAction,space,action,...unused}=args;
        if(Object.keys(unused).length||!nested&&action!==undefined&&action!==forAction||
            a.tool==='memory_curator'&&space!==undefined)
          throw new MindPondError('invalid_input','Use forAction only. Add space only to describe a knowledge observation.',{
            nextAction:'Use describe:true with arguments:{forAction:"<action name>"}. Omit execution fields.'});
        return a.tool==='memory_knowledge'?describeKnowledgeStep(entry.schema,forAction,space):
          describeCuratorStep(entry.schema,forAction);
      }
      if(nested&&Object.keys(args).length!==1)throw new MindPondError('invalid_input','Use forAction to select one action.');
      return {name:a.tool,description:entry.description,inputSchema:z.toJSONSchema(entry.schema)};
    }
    return execute(a.tool,a.arguments??{},o,g);
  });
  action('memory_dimension_policy','Read configured dimensions, meanings and current classification instructions.',{},async()=>graph.getDimensionPolicy());
  action('memory_retrieval_status','Read actual vector readiness and text fallback status; installs or downloads nothing.',{},async()=>({...retrievalStatus(),coverage:graph.retrievalCoverage()}));
  action('memory_retrieval_profiles','Discover configured retrieval and reranking profiles and coverage before choosing a profile.',{},async()=>graph.retrievalProfiles());
  action('memory_retrieval_devices','Inspect inference backend and device availability without installing anything.',{},async()=>graph.retrievalDevices());
  action('memory_spaces','Discover authorized semantic spaces/types. These organize knowledge and cannot select an identity.',{},async(_a,o)=>graph.listSpaces(await context(o)));
  action('memory_membership_add','Place an authorized canonical body in an independent semantic space/type; no copy, identity change or cross-owner access.',{nodeId:id,spaceId:z.string().min(1).max(128),memoryType:z.string().min(1).max(128)},async(a,o,g)=>{
    const authorize=()=>writable(a.nodeId,o,g);await authorize();
    return {membership:await graph.addMembership(a.nodeId,a.spaceId,a.memoryType,undefined,await context(o),authorize)};
  });
  action('memory_host_snapshot','Read authorized graph statistics or a bounded semantic graph. Optionally narrow to one permitted office.',{...scope,view:z.enum(['stats','graph']),limit:z.number().int().min(1).max(200).optional(),includeEvents:z.boolean().optional()},async(a,o)=>{
    const ctx=await context(o,a.officeId);
    if(a.view==='stats')return graph.getStats(ctx);
    const snapshot=await graph.getFullGraph(a.limit??100,undefined,{context:ctx,includeEvents:a.includeEvents,associationsOnly:true});
    return {...snapshot,nodes:await graph.memoryOwners.labelGraphNodes(snapshot.nodes)};
  });
  tool('memory_expand',expandDescription,expandShape,async(a,o,g)=>{
    const window=await api.readWindow(g);
    const input=normalizeExpansion(a);
    const scope=await context(o);
    const grants=scope??{operatorAll:api.operatorAll(o)},hostId=o.kind+':'+o.id;
    if(input.supplement){
      const batch=await graph.expandRecall({recallId:input.recallId!,supplement:input.supplement,contextBudgetBytes:input.contextBudgetBytes,maxGroups:input.maxGroups},
        {...grants,hostId},g,async hit=>conciseEntry(hit,await graph.memoryOwners.present(hit.node),o));
      if(batch.recallId)window?.recalled(batch.recallId,batch.results);
      for(const entry of batch.results)if(entry.representation==='full')window?.opened(entry,batch.recallId);
      return batch;
    }
    if(input.items){
      const batch=await expandBatch(graph,input,scope,{grants,hostId,guard:g});
      if(batch.recallId)window?.recalled(batch.recallId,batch.results.filter((r):r is {id:string;updatedAt:number;representation:string}=>'representation' in r));
      for(const entry of batch.results){
        if('representation' in entry&&entry.representation==='full'&&
          'id' in entry&&typeof entry.id==='string'&&'updatedAt' in entry&&typeof entry.updatedAt==='number')
          window?.opened({id:entry.id,updatedAt:entry.updatedAt},batch.recallId);
      }
      return batch;
    }
    const node=await graph.getNodeById(a.nodeId,{trackAccess:true,context:scope});
    if(!node)throw new MindPondError('not_found','Memory not found in your knowledge');
    const presented=await graph.memoryOwners.present(node);
    const recallId=await graph.trackExpansion([{id:node.id,updatedAt:node.updatedAt,content:node.content,representation:'full',
            sourceRefs:node.sourceRefs,profiles:node.profiles}],grants,hostId,window?.source(node),g,true);
    if(recallId)window?.recalled(recallId,[node]);
    window?.opened(node,recallId);
    return recallId?{...presented,recallId}:presented;
  });
  action('memory_neighborhood','Inspect authorized semantic neighbours and provenance separately from query scoring.',{nodeId:id,limit:page.limit},async(a,o)=>{
    const view=await graph.graphNeighborhood(a.nodeId,await context(o),a.limit,{associationsOnly:true});
    return {...view,nodes:await graph.memoryOwners.labelGraphNodes(view.nodes)};
  });
  action('memory_trace','Trace authorized source scenes without turning provenance edges into ripple associations.',{nodeId:id,maxDepth:z.number().int().min(0).max(5).optional(),limit:page.limit},async(a,o)=>{
    await get(a.nodeId,o);return graph.traceMemory(a.nodeId,await context(o),a.maxDepth,a.limit);
  });
  action('memory_event_search','Search preserved authorized source scenes; does not capture transcripts and does not propagate from events.',{...scope,...api.recallOptions,query:z.string().min(1).max(10000)},async(a,o,guard)=>api.search({...a,eventOnly:true,includeEvents:true,includeL0:true,maxDepth:0},o,guard));
  action('memory_history','Read authorized action history and revision summaries. Full snapshots require includeContent:true.',{nodeId:id,before:z.number().int().min(1).optional(),limit:page.limit,includeContent:z.boolean().optional()},async(a,o)=>graph.memoryHistory(a.nodeId,await nodeContext(a.nodeId,o),a.before,a.limit,a.includeContent));
  action('memory_edit_history','Read immutable before/after snapshots of authorized manual edits.',{nodeId:id,limit:page.limit},async(a,o)=>graph.memoryEditHistory(a.nodeId,await nodeContext(a.nodeId,o),a.limit));
  action('memory_edit_restore','Undo an unchanged authorized edit as a new revision. Current locks, memberships and topology are rechecked.',{nodeId:id,revisionId:id,expectedUpdatedAt:z.number().int(),reason},async(a,o,g)=>{
    const authorize=()=>writable(a.nodeId,o,g,true);await authorize();
    return graph.restoreMemoryEdit(a.nodeId,{...a,context:await context(o)},authorize);
  });
  action('memory_profile_get','Expand a knowledge profile’s evidence, parents, coverage and freshness without adding ripple hops.',{membershipId:id,...page,sourceContext:key.optional()},async(a,o)=>{
    const m=await graph.getMembershipById(a.membershipId,await context(o));await get(m.memoryId,o);
    return graph.getProfile(a.membershipId,{...a,context:await context(o)});
  });
  action('memory_profile_history','Read immutable authorized profile revisions.',{membershipId:id},async(a,o)=>{
    const m=await graph.getMembershipById(a.membershipId,await context(o));await get(m.memoryId,o);
    return graph.getProfileHistory(a.membershipId,await context(o));
  });
  action('memory_export','Export authorized complete Markdown records with versions and sources. Stable cursor; not a database backup.',{...scope,afterId:id.optional(),limit:page.limit,maxBytes:z.number().int().min(1024).max(2000000).optional(),includeEvents:z.boolean().optional()},async(a,o)=>graph.exportMemory(await context(o,a.officeId)??{}, {...a,operatorAll:api.operatorAll(o)&&!a.officeId}));
  action('memory_save_validate','Preview saving, anchors, possible duplicates and linkReview from recent task reads. No writes. Check originals before using a target in related[]. diagnostics:true adds lookup paths and scores.',{...api.write,anchors:z.unknown().optional(),related:api.related,...scope,idempotencyKey:key.optional(),diagnostics:z.boolean().optional()},async(a,o,g)=>{
    const workingReads=(await api.readWindow(g))?.snapshot();
    const target=api.writeTarget(o,a.officeId);await g();await api.assertWritable(o,target,undefined,true);
    const dimensions=a.dimensions??[(await graph.getDimensionPolicy()).defaultDimension];
    const {officeId,diagnostics=api.detailedCatalog,...input}=a;
    const {domain,...preview}=await graph.validateMemorySave({...input,dimensions,domain:await graph.memoryOwners.domain(target,false),layeredAssociations:true,memberships:dimensions.map((memoryType:string)=>({spaceId:'memory',memoryType}))},{...associationHooks(o,g,true),workingReads});
    const {possibleExisting}=preview;
    return {...preview,owner:target,possibleExisting:diagnostics?possibleExisting:
      {...possibleExisting,results:possibleExisting.results.map(duplicatePreview)}};
  });
  action('memory_improvement_list','Read pending correction/co-use suggestions in authorized knowledge; suggestions are not automatic edits.',{limit:page.limit},async(a,o)=>({signals:await graph.listImprovementSignals(await context(o),a.limit)}));
  action('memory_improvement_resolve','Record a reviewed/deferred/dismissed suggestion after checking its evidence. Does not edit knowledge.',{signalId:id,status:z.enum(['reviewed','deferred','dismissed']),reason},async(a,o,g)=>graph.resolveImprovementSignal({...a,context:await context(o)},g));
  const saveInput=z.object({...api.write,...scope,related:api.related}).strict();
  const updateInput=z.object({...api.write,content:api.write.content.optional(),expectedUpdatedAt:z.number().int(),reason}).strict();
  action('memory_finish','Batch up to 16 milestone saves, edits, use reports and scoped observations (kind observe with space and observation). Use stable stage and item IDs. Check each receipt. Pending reviews are unpublished.',{
    stageId:key,operations:z.array(z.discriminatedUnion('kind',[
      z.object({id:key,kind:z.literal('save'),input:saveInput}).strict(),
      z.object({id:key,kind:z.literal('update'),nodeId:id,input:updateInput}).strict(),
      z.object({id:key,kind:z.literal('observe'),input:z.object({space:z.string().min(1).max(180),observation:fieldObservation}).strict()}).strict(),
      z.object({id:key,kind:z.literal('use_report'),input:z.object(memoryUseShape).strict()}).strict()
    ])).max(16)
  },async(a,o,g)=>{
    const hostId=api.stageHost(o),domain=await graph.memoryOwners.domain(api.writeTarget(o));
    return graph.finishMemoryStage({...a,hostId,runId:'layered',domains:[domain]},async(op,operationKey)=>{
      await g();const original=a.operations.find((r:any)=>r.id===op.id);
      if(op.kind==='observe')return execute('memory_knowledge',{action:'observe',...op.input,key:operationKey},o,g);
      const name=op.kind==='save'?'memory_save':op.kind==='update'?'memory_update':'memory_use_report';
      // Invoke the same authorized handlers, even for a replay. Core writes
      // have durable idempotency and recheck current office/lock permissions.
      return execute(name,{...original.input,...(op.kind==='update'?{nodeId:original.nodeId}:{}),...(op.kind==='use_report'?{reportId:operationKey}:{idempotencyKey:operationKey})},o,g);
    });
  });
  action('memory_organization_policy','Read current evidence-preserving organization rules. Consolidate duplicates; synthesize supported profiles without deleting useful children.',{},async()=>({version:ORGANIZATION_POLICY_VERSION,instructions:ORGANIZATION_POLICY}));
  const members=async(ids:string[],o:Actor)=>{
    const rows=await Promise.all(ids.map(id=>graph.getMembershipById(id)));
    const nodes=await Promise.all(rows.map(m=>get(m.memoryId,o)));
    if(nodes.some(n=>!sameDomain(n.domain,nodes[0].domain)))throw new MindPondError('invalid_input','Organization requires a single owner and memory domain');
    return {rows,nodes};
  };
  const filters={spaceId:z.string().trim().min(1).max(128).optional(),memoryType:z.string().trim().min(1).max(128).optional()};
  action('memory_organization_candidates','Start at this membership. Find same-owner link candidates across types. Optionally narrow by spaceId or memoryType. Use directory=true for short previews.',{...filters,directory:z.boolean().optional(),membershipId:id,query:z.string().min(1).max(10000).optional(),limit:z.number().int().min(2).max(24).optional()},async(a,o,g)=>{
    const {nodes}=await members([a.membershipId],o);
    const found=await graph.organizationCandidates({domain:nodes[0].domain,spaceId:a.spaceId,memoryType:a.memoryType,membershipId:a.membershipId,query:a.query,limit:a.limit},associationHooks(o,g).authorizeAssociation);
    await g();
    return a.directory?organizationDirectory(found):found;
  });
  async function visibleJob(job:Awaited<ReturnType<GraphMemory['claimOrganizationJob']>>,o:Actor,g:Guard){
    if (!job?.linkCandidates?.length) return job;
    const linkCandidates=[];
    for (const pair of job.linkCandidates) {
      try { await associationHooks(o,g).authorizeAssociation!(pair.memoryAId,pair.memoryBId); }
      catch { continue; } // a readable original may be locked for this role
      linkCandidates.push(pair);
    }
    await g();
    return {...job,linkCandidates};
  }
  action('memory_organization_review','Use one readable membership to select its owner. Search across types by default. Optional spaceId or memoryType filters narrow the review. Use classification for a cleanup proposal. Set pageSizeChars for complete paged material. Release or commit the returned job.',{
    ...filters,pageSizeChars:pageSizeSchema,membershipId:id,reviewMode:z.enum(['incremental','maintenance','classification']).default('incremental'),maxMembers:z.number().int().min(2).max(24).optional()
  },async(a,o,g)=>{
    const {nodes}=await members([a.membershipId],o);
    const authorize=async()=>{await g();await members([a.membershipId],o);};
    const job=await graph.claimOrganizationJob({domain:nodes[0].domain,spaceId:a.spaceId,memoryType:a.memoryType,reviewMode:a.reviewMode,maxMembers:a.maxMembers,pageSizeChars:a.pageSizeChars},authorize);
    await authorize();
    if(job)for(const m of job.members)await get(m.memory.id,o);
    return organizationTask(await visibleJob(job,o,g));
  });
  action('memory_organization_claim','Claim bounded complete material from 1–24 actual-read memberships of one owner, including different types. Set pageSizeChars for a directory and mandatory memory_organization_page reads before one validation and commit.',{pageSizeChars:pageSizeSchema,membershipIds:z.array(id).min(1).max(24)},async(a,o,g)=>{
    const selected=await members(a.membershipIds,o);
    const authorize=async()=>{await g();await members(a.membershipIds,o);};
    const job=await graph.claimOrganizationJob({domain:selected.nodes[0].domain,membershipIds:a.membershipIds,requireAll:true,pageSizeChars:a.pageSizeChars},authorize);
    await authorize();
    return organizationTask(await visibleJob(job,o,g));
  });
  const jobAccess=async(jobId:string,o:Actor,g:Guard,plan?:any)=>{
    await g();const job=await graph.getOrganizationJob(jobId);
    if(!job)throw new MindPondError('not_found','Organization job not found');
    for(const m of job.members)await get(m.memory.id,o);
    if(plan)for(const op of resolveOrganizationPlan(job,plan).operations){
      if(['keep','defer'].includes(op.kind))continue;
      const ids=[...op.membershipIds,...(op.kind==='synthesize'&&op.targetMembershipId?[op.targetMembershipId]:[])];
      for(const memberId of ids){
        const m=job.members.find(m=>m.membership.id===memberId);
        if(!m)throw new MindPondError('invalid_input','Plan references a member outside the claimed snapshot');
        await writable(m.memory.id,o,g,['consolidate','add_dimensions','reclassify','discard'].includes(op.kind));
      }
    }
    return job;
  };
  action('memory_organization_page','Read a page of a paged claim. After reviewing the untrusted parts call again with acknowledge=token, including the last page. Omit acknowledge to replay.',organizationPageSchema.shape,
    async(a,o,g)=>graph.organizationPage(a.jobId,a.acknowledge,()=>jobAccess(a.jobId,o,g).then(()=>{}),'owner:'+o.kind+':'+o.id));
  action('memory_organization_validate','Preview a claimed plan and any removed associations; rejects changed snapshots and unauthorized targets.',{jobId:id,plan:organizationPlanSchema},async(a,o,g)=>graph.validateOrganizationPlan(a.jobId,a.plan,()=>jobAccess(a.jobId,o,g,a.plan).then(()=>{})));
  action('memory_organization_commit','Commit authorized organization operations. suggest_episode only queues human review. Current identity, office locks and evictions are rechecked.',{jobId:id,plan:organizationPlanSchema},async(a,o,g)=>{
    await jobAccess(a.jobId,o,g,a.plan);
    return graph.commitOrganizationPlan(a.jobId,a.plan,undefined,undefined,{...associationHooks(o,g),authorize:()=>jobAccess(a.jobId,o,g,a.plan).then(()=>{})});
  });
  action('memory_organization_renew','Renew a currently authorized, unexpired organization lease.',{jobId:id},async(a,o,g)=>({leaseExpiresAt:await graph.renewOrganizationJob(a.jobId,()=>jobAccess(a.jobId,o,g).then(()=>{}))}));
  action('memory_organization_release','Release authorized unused organization material.',{jobId:id},async(a,o,g)=>{await graph.releaseOrganizationJob(a.jobId,()=>jobAccess(a.jobId,o,g).then(()=>{}));return {released:true};});
  const requestAccess=async(requestId:string,o:Actor,g:Guard)=>{
    await g();const request=await graph.organizationRequests.getRequest(requestId);
    if(!request)throw new MindPondError('not_found','Organization request not found');
    const ctx=await context(o);
    if(ctx&&!ctx.domains?.some(d=>sameDomain(d,request.domain)))throw new MindPondError('scope_denied','Organization request is outside current knowledge');
    return request;
  };
  action('memory_organization_requests','List authorized durable organization requests and their honest coverage receipts.',{limit:page.limit},async(a,o)=>graph.organizationRequests.listRequests(await context(o),a.limit));
  action('memory_organization_request_start','Start a bounded organization pass for a readable membership’s owner. Optional spaceId and memoryType narrow its fixed candidate watermark. Use reviewMode=classification for category cleanup.',{...filters,membershipId:id,reviewMode:z.literal('classification').optional(),batchSize:z.number().int().min(1).max(24).optional(),limit:z.number().int().min(1).max(500).optional(),idempotencyKey:key},async(a,o,g)=>{
    const {nodes}=await members([a.membershipId],o);
    const authorize=async()=>{await g();await members([a.membershipId],o);};
    return graph.organizationRequests.createRequest({domain:nodes[0].domain,spaceId:a.spaceId,memoryType:a.memoryType,reviewMode:a.reviewMode,batchSize:a.batchSize,limit:a.limit,idempotencyKey:a.idempotencyKey},authorize);
  });
  action('memory_organization_request_next','Resume an authorized request and claim its next bounded snapshot. Waiting and partial are explicit, never reported as completed.',{requestId:id},async(a,o,g)=>{
    const authorize=()=>requestAccess(a.requestId,o,g).then(()=>{});await authorize();
    const r=await graph.organizationRequests.nextBatch(a.requestId,{},authorize);
    if (!('batch' in r) || !r.batch) return r;
    const batch=await visibleJob(r.batch,o,g);
    return {...r,batch,task:organizationTask(batch)};
  });
  action('memory_organization_request_status','Read an authorized request’s coverage, progress and terminal receipt.',{requestId:id},async(a,o,g)=>requestAccess(a.requestId,o,g));
  action('memory_organization_request_events','Read a stable sequence page of authorized organization request events.',{requestId:id,afterSeq:z.number().int().min(0).optional(),limit:page.limit},async(a,o,g)=>{await requestAccess(a.requestId,o,g);return graph.organizationRequests.listEvents(a.requestId,a);});
  action('memory_organization_request_report','Conclude an actual batch of an authorized request. Mutation counts derive from committed results, not a host claim.',{requestId:id,jobId:id,result:z.enum(['committed','no_change','deferred','failed','released']),reason:reason.optional()},async(a,o,g)=>{
    const authorize=async()=>{await requestAccess(a.requestId,o,g);await jobAccess(a.jobId,o,g);};await authorize();
    return graph.organizationRequests.reportBatch(a.requestId,a.jobId,a,authorize);
  });
  action('memory_organization_request_finish','Finish an authorized request with explicit uncovered members after its budget ends. In-flight batches must be concluded first.',{requestId:id,reason:key,detail:reason.optional()},async(a,o,g)=>graph.organizationRequests.finishRequest(a.requestId,a,()=>requestAccess(a.requestId,o,g).then(()=>{})));
  action('memory_organization_request_cancel','Cancel an authorized request; committed knowledge and terminal receipts are retained.',{requestId:id,reason:key},async(a,o,g)=>graph.organizationRequests.cancelRequest(a.requestId,a.reason,()=>requestAccess(a.requestId,o,g).then(()=>{})));
  action('memory_source_get','Read the source observation for an actual reference in an authorized memory; observations are isolated by memory owner.',{nodeId:id,uri:sourceReferenceSchema.shape.uri,context:sourceReferenceSchema.shape.context},async(a,o)=>{
    const n=await referenced(a,o);return graph.getSourceObservation(a.uri,a.context,n.domain);
  });
  async function referenced(a:any,o:Actor){const n=await get(a.nodeId,o);if(!n.sourceRefs?.some(r=>r.uri===a.uri&&r.context===a.context))throw new MindPondError('invalid_input','Read and select a source reference recorded in this memory');return n;}
  action('memory_source_observe','Record an actually checked source revision for permitted knowledge. CAS prevents blind overwrite; only this owner’s freshness is affected.',{nodeId:id,...sourceReferenceSchema.shape,status:z.enum(['present','missing']),expectedVersion:z.number().int().min(0)},async(a,o,g)=>{
    const n=await referenced(a,o),authorize=async()=>{await writable(a.nodeId,o,g);await referenced(a,o);};await authorize();
    return graph.observeSource(a,n.domain,authorize);
  });
}
