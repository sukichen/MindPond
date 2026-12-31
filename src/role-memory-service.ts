import {ROLE_MEMORY_INSTRUCTIONS} from './core/role-memory-instructions.js';
import {ChatReads, WORK_LINK_HINT} from './core/working-reads.js';
import {knowledgeShape} from './core/insights-knowledge.js';
import {fieldDrafts} from './core/knowledge-policy.js';
import {relativeRelations,relationSchema} from './core/evidence-context.js';
import {cloneMemoryShape} from './core/role-clones.js';
import {organizationPlanSchema} from './core/host-contract.js';
import {RoleMemoryDelegation} from './core/role-memory-delegation.js';
import {memoryAccess} from './core/memory-access.js';
import {RELEASE_VERSION} from './core/release-info.js';
import {MAX_MCP_INPUT_ELEMENTS} from './core/mcp-limits.js';
import {modelCheckId} from './core/office-model-checks.js';
import {chatIdentityReceipt} from './core/chat-identity-receipt.js';
import {withRunEvidence} from './core/run-environment.js';
import {hostChatIdentity,workspaceMark} from './integrations/host-correlation.js';
/** Independent memory MCP. No office tools, workspace selector or model-chosen identity. */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { createHash, randomUUID } from 'node:crypto';
import type { GraphMemory } from './core/graph-memory.js';
import type { TrustedCallContext } from './core/trust.js';
import type { MemoryOwner } from './core/memory-owners.js';
import { roleRuntimeId } from './core/roles.js';
import { toStructuredError, MindPondError } from './core/errors.js';
import { anchorSchema, sourceReferenceSchema } from './core/host-schemas.js';
import {memoryUseShape} from './core/memory-use-schema.js';
import {layeredRecallShape,briefFocus,searchFocus,roleSearchEnvironment} from './core/memory-recall-schema.js';
import {conciseEntry,conciseRecall} from './core/mcp-recall.js';
import {memoryCatalog,isDirect,catalogEntry,savePolicyShape,reuseRecallId,type MemoryCatalog} from './core/role-memory-catalog.js';
import {DIMENSION_POLICY_NOTICE} from './core/dimension-config.js';
import {withRecallOrigin} from './core/usage-context.js';
import {checkCorrection,feedbackChecks} from './core/usage-checks.js';
import {suggestions as reviewVerdicts} from './core/usage-review.js';
import {registerOwnerMemoryActions} from './owner-memory-actions.js';
import {registerContinuityMemoryTools} from './continuity-memory-tools.js';
type MemoryActor=Extract<MemoryOwner,{kind:'agent'|'user'}>;
export const ROLE_MEMORY_PROTOCOL='mindpond.layered-memory.v2';
export {ROLE_MEMORY_INSTRUCTIONS};
export function createOwnerMemoryServer(graph: GraphMemory, options: {
    trusted?: TrustedCallContext;
    nativeWorker?:boolean;
    catalog?:MemoryCatalog;
    roleId?: string;
    authorize?: () => Promise<void>;
} = {}) {
    const catalog=memoryCatalog(options.catalog);
    const instructions=catalog==='core'
      ?ROLE_MEMORY_INSTRUCTIONS+'\nUse memory_action for unlisted names, including memory_save and memory_use_report.'
      :catalog==='lean'?ROLE_MEMORY_INSTRUCTIONS+'\nUse memory_action({tool,describe:true}) for string limits, patterns and exact bounds. Server validation still applies.'
      :ROLE_MEMORY_INSTRUCTIONS;
    const delegation=new RoleMemoryDelegation(graph,options.trusted);
    // Identity determines the role; its credential may further restrict seats.
    // Keep that restriction on reads, writes and continuity, not only Office calls.
    const access=(owner:MemoryActor)=>memoryAccess(graph,owner,options.trusted);
    const server = new McpServer({ name: 'mindpond-memory', version: RELEASE_VERSION }, { instructions,maxToolInputElements:MAX_MCP_INPUT_ELEMENTS });
    let closing = false;
    const calls = new Set<Promise<unknown>>();
    const missingIdentity=(reason:string)=>new MindPondError('identity_required',reason,{nextAction:'Choose connection identity in the generated MCP configuration, or enable native chat identity. Verify memory_identity: unbound personal chats use human memory; colleague chats must be bound. Missing metadata is not proof that a chat is unbound.',details:{protocol:ROLE_MEMORY_PROTOCOL,unidentifiedCallsDenied:true}});
    async function identity(meta?: Record<string, unknown>): Promise<{owner:MemoryActor;fence:string;bindingId:string|null;bindingEpoch:number|null;hostId:string|null;source:string}> {
        await options.authorize?.();
        const native=options.trusted?.runtimeMode==='credential'?undefined:hostChatIdentity(meta);
        const principal=options.trusted?.principal;
        if(principal&&options.trusted?.agentId&&!native&&await graph.offices.accountAccess(principal)==='collaborator')
            throw new MindPondError('identity_required','Colleague accounts require a native chat ID on every Memory call. Use per-chat identity and bind the role in Office.');
        if (options.roleId) {
            const role = await graph.memoryOwners.role(options.roleId);
            if(!role.connector_id)throw new MindPondError('scope_denied','Connect this role to a chat in the office before using its dedicated credential.');
            // A bare configured role ID is correlation, not a credential. Only
            // the authenticated dedicated-credential gateway may omit chat metadata.
            if(!native&&await graph.offices.accountAccess(role.principal)==='collaborator')
                throw new MindPondError('identity_required','A colleague role credential also requires the approved native chat identity.');
            if(!native&&!options.authorize)throw missingIdentity('A configured role ID requires native chat identity or a verified role credential.');
            const active=await graph.memoryOwners.roleBinding(role.id);
            if(!active)throw missingIdentity('Connect this role to a chat before using its dedicated credential.');
            const binding=await graph.roles.identity({v:1,principal:role.principal,agentId:role.connector_id,runtimeId:native?roleRuntimeId(role.principal,role.connector_id,native.source,native.id):active.runtime_id,transport:'http-mcp',issuedAt:0,expiresAt:Number.MAX_SAFE_INTEGER});
            if(!binding||binding.roleId!==role.id)throw new MindPondError('scope_denied','Activate this chat as the credential’s role before reading memory.');
            return {owner:{kind:'agent',id:role.id},fence:binding.bindingId+':'+binding.bindingEpoch,bindingId:binding.bindingId,bindingEpoch:binding.bindingEpoch,hostId:role.connector_id,source:native?'native_chat':'role_credential'};
        }
        const a = { ...options.trusted };
        if (a.agentId) {
            if (native) a.runtimeId = roleRuntimeId(a.principal!, a.agentId, native.source, native.id);
            else if(a.runtimeMode==='connection'||a.runtimeMode==='host_header')throw missingIdentity('Office and Memory need the same native chat identity; transport IDs and installation labels are not chat identities.');
            if (!a.runtimeId)
                throw missingIdentity('Role memory requires a host chat identity or a user-issued role memory credential.');
            const role = await graph.roles.identity(a as TrustedCallContext);
            if(!role&&await graph.offices.accountAccess(a.principal!)==='collaborator')
                throw new MindPondError('identity_required','This colleague account has no active role in this chat. Call Office role_sync and ask the manager to bind your assigned role before using Memory.');
            if (!role) return {owner:{kind:'user',id:'default'},fence:'human:'+a.principal+':'+a.agentId+':'+a.runtimeId,bindingId:null,bindingEpoch:null,hostId:a.agentId,source:native?'native_chat':a.runtimeMode==='credential'?'connection_credential':'trusted_runtime'};
            return {owner:{kind:'agent',id:role.roleId},fence:role.bindingId+':'+role.bindingEpoch,bindingId:role.bindingId,bindingEpoch:role.bindingEpoch,hostId:a.agentId,source:native?'native_chat':a.runtimeMode==='credential'?'connection_credential':'trusted_runtime'};
        }
        if (a.transport === 'http-mcp')
            throw missingIdentity('Remote memory requires a registered host chat role or a role credential.');
        if(native){
            const b=await graph.memoryOwners.nativeBinding(native.source,native.id);
            if(!b)return {owner:{kind:'user',id:'default'},fence:'human:'+native.source+':'+native.id,bindingId:null,bindingEpoch:null,hostId:null,source:'native_chat'};
            const binding=await graph.roles.identity({v:1,principal:b.principal,agentId:b.connector_id,runtimeId:b.runtime_id,transport:'http-mcp',issuedAt:0,expiresAt:Number.MAX_SAFE_INTEGER});
            if(!binding)throw new MindPondError('scope_denied','Activate this native chat before using Memory.');
            return {owner:{kind:'agent',id:binding.roleId},fence:binding.bindingId+':'+binding.bindingEpoch,bindingId:binding.bindingId,bindingEpoch:binding.bindingEpoch,hostId:b.connector_id,source:'native_chat'};
        }
        throw missingIdentity('The Memory call contains no reliable chat identity; cannot determine whether it is bound to a role.');
    }
    const nativeCalls=new WeakMap<()=>Promise<void>,{fence:string;key:string;scope:()=>Promise<string|null>}>();
    const reads=new ChatReads();
    const readWindow=async(guard:()=>Promise<void>,start=false)=>{
        const native=nativeCalls.get(guard);
        if(native)return reads.window(native.key,start,await native.scope());
    };
    const fieldHint=async(o:MemoryActor,guard:()=>Promise<void>)=>{
        const fence=nativeCalls.get(guard)?.fence;
        if(o.kind==='agent'&&fence&&!options.trusted?.assignmentIds&&delegation.stageHost(o)==='agent:'+o.id){
            const fieldAssignment=await graph.knowledgeReview.hint(o.id,fence,guard);
            const feedbackReview=await graph.curation.feedbackHint(o.id,fence);
            return {...(fieldAssignment?{fieldAssignment}:{}),...(feedbackReview?{feedbackReview}:{})};
        }
        return {};
    };
    const operations=new Map<string,{description:string;schema:z.ZodObject<any>;fn:(a:any,o:MemoryActor,g:()=>Promise<void>)=>Promise<unknown>;direct:boolean}>();
    const execute=async(name:string,args:unknown,o:MemoryActor,g:()=>Promise<void>)=>{
        delegation.check(name);
        const operation=operations.get(name);
        if(!operation||name==='memory_action')throw new MindPondError('invalid_input','Unknown Memory tool or recursive action');
        await g();
        if(name==='memory_brief'&&typeof (args as {task?:unknown})?.task!=='string')
          throw new MindPondError('invalid_input','memory_brief requires task.',{
            field:'task',nextAction:'Pass {"task":"problem and what to find"}. Use query only with memory_search.'});
        const parsed=operation.schema.safeParse(args);
        if(!parsed.success){
          const issue=parsed.error.issues[0],field=issue.path.join('.');
          const nextAction=name==='memory_curator'&&issue.path[0]==='checks'?checkCorrection:
            field==='task.title'?'Reuse the task title (max 200). Put results in task.progress (max 3000).':
            name==='memory_knowledge'?'Describe with memory_action({tool:"memory_knowledge",describe:true}). For one action add arguments:{forAction:"save"} or the desired action. Run with {tool,arguments:{action,...}}.':
            'Check memory_action with describe:true for '+name+' and correct the indicated field.';
          throw new MindPondError('invalid_input',name+' '+(field||'arguments')+': '+issue.message,{field:field||'arguments',nextAction});
        }
        return operation.fn(parsed.data,o,g);
    };
    function tool(name: string, description: string, shape: any, fn: (a: any, owner: MemoryActor, guard:()=>Promise<void>) => Promise<unknown>, advanced=false) {
        const schema=z.object(shape).strict();
        if(operations.has(name))throw new Error('Duplicate Memory operation: '+name);
        const direct=!advanced&&isDirect(name,catalog);
        operations.set(name,{description,schema,fn,direct});
        if(!direct)return;
        server.registerTool(name, { ...catalogEntry(name,description,schema,catalog), ...(name==='memory_identity'?{annotations:{readOnlyHint:true}}:{}) }, async (a: any, extra: any) => {
            if (closing)
                return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({error:toStructuredError(new MindPondError('temporarily_unavailable','The Memory connection is shutting down. Reconnect before retrying.'))}) }] };
            let done!: () => void;
            const pending = new Promise<void>(r => done = r);
            calls.add(pending);
            try {
                const snapshot = await identity(extra._meta),owner=snapshot.owner;
                const offices=()=>owner.kind==='agent'?access(owner).offices():Promise.resolve([]);
                const rooms=await offices(),accessFence=JSON.stringify(rooms);
                const guard=async()=>{const current=await identity(extra._meta);if(current.owner.kind!==owner.kind||current.owner.id!==owner.id||current.fence!==snapshot.fence||JSON.stringify(await offices())!==accessFence)throw new MindPondError('scope_denied','The chat binding changed; synchronize identity before continuing');};
                const selected=options.nativeWorker?extra._meta?.['mindpond/localModel']:
                  options.trusted?.transport==='http-mcp'?extra._meta?.['mindpond/verifiedModel']:undefined;
                const native=snapshot.source==='native_chat'?hostChatIdentity(extra._meta):undefined;
                if(native){
                    const {fence,bindingId,bindingEpoch}=snapshot;
                    nativeCalls.set(guard,{fence,key:JSON.stringify([fence,native.source,native.id]),
                        scope:async()=>owner.kind==='agent'&&bindingId&&bindingEpoch!==null?
                            graph.roleContinuity.workingReadScope(owner.id,bindingId,bindingEpoch):''});
                }
                const routed=name==='memory_action'&&!a.describe;
                const operation=routed?a.tool:name,args=routed?a.arguments??{}:a;
                const expansion=operation==='memory_get'||operation==='memory_expand';
                let data=await withRecallOrigin({
                  chat:native,fence:snapshot.fence,subject:JSON.stringify(['owner',owner.kind,owner.id]),
                  onDelivery:owner.kind==='agent'&&(expansion||operation==='memory_resume')?async(key,rows,receiptRun)=>{
                    if(!receiptRun&&operation!=='memory_get')return;
                    await graph.knowledge.observe({access:access(owner),stage:expansion?'expanded':'recalled',
                      key:receiptRun?key:randomUUID(),guard,receiptRun,binding:snapshot.fence,ids:rows.map(r=>r.id),
                      versions:new Map(rows.map(r=>[r.id,r.updatedAt]))});
                  }:undefined,
                  workspace:workspaceMark(options.nativeWorker?extra._meta?.['mindpond/localWorkspace']:
                    options.trusted?.transport==='http-mcp'?extra._meta?.['mindpond/verifiedWorkspace']:undefined),
                  ...(owner.kind==='agent'&&snapshot.bindingId&&snapshot.bindingEpoch!==null?
                    {binding:{roleId:owner.id,bindingId:snapshot.bindingId,bindingEpoch:snapshot.bindingEpoch,
                      officeIds:rooms.map(room=>room.id)}}:{})
                },()=>withRunEvidence(server.server.getClientVersion(),selected,
                  options.nativeWorker?'local_host':'signed_host',()=>fn(a,owner,guard)));
                // Use this Memory call's own authorization, never an identity
                // supplied by the client or by the Office connection.
                const binding=owner.kind==='agent'&&snapshot.bindingId!==null&&snapshot.bindingEpoch!==null?
                    {roleId:owner.id,bindingId:snapshot.bindingId,bindingEpoch:snapshot.bindingEpoch}:null;
                const connectionScoped=snapshot.source==='connection_credential';
                const receipt=()=>chatIdentityReceipt({binding,hostId:snapshot.hostId,connectionScoped,
                    chat:native?{source:native.source,id:native.id}:null});
                if(operation==='memory_resume'&&binding&&!args.cursor&&
                   !(data as {attention?:{controlRequests?:unknown[]}}).attention?.controlRequests?.length){
                    try{
                        const pondId=await graph.pondIdentity();
                        if(pondId)data=graph.roleContinuity.withResumeIdentity(data,{pondId,identity:receipt(),...await fieldHint(owner,guard)});
                    }catch(error){
                        // A temporary failure in an optional lookup must not lose a
                        // completed handoff. Omit the whole receipt and recheck access.
                        const code=(error as {code?:string}|null)?.code;
                        if(code!=='SQLITE_BUSY'&&code!=='SQLITE_LOCKED'&&code!=='temporarily_unavailable')throw error;
                    }
                }
                if(binding&&['memory_identity','memory_search','memory_brief','memory_get','memory_expand'].includes(operation)){
                    const control=await graph.officeCollaboration.readControl(binding);
                    if(control)data={...control,...data as object};
                }
                await guard();
                // The dispatcher has already validated and executed the inner
                // tool. Descriptions never run diagnostics or issue a receipt.
                // Guided prefetch can introduce a new task even when there
                // is no recorded execution. Empty results still start work.
                if(operation==='memory_resume'&&(data as {taskEvidence?:unknown}).taskEvidence)
                    await readWindow(guard,true);
                if(operation!=='memory_identity')return {content:[{type:'text' as const,text:JSON.stringify(data)}]};
                const retrieval=args.diagnosticId?await graph.retrievalReadiness():undefined;
                const diagnosticRecorded=args.diagnosticId?Boolean(binding&&
                    await graph.officeModelChecks.record(args.diagnosticId,binding,'memory','observed',{retrieval})):undefined;
                const common=receipt();
                const details={...data as {pondId:string},diagnosticRecorded,...(retrieval?{retrieval}:{})};
                const payload={...details,identity:{...common,protocol:ROLE_MEMORY_PROTOCOL,
                    mode:owner.kind==='agent'?'role':connectionScoped?'unbound_connection':'unbound_chat',
                    unidentifiedCallsDenied:true,source:snapshot.source}};
                // Some hosts expose only structuredContent to the model. Keep
                // the shared Office/Memory binding receipt byte-for-byte stable.
                return {content:[{type:'text' as const,text:JSON.stringify(payload)}],
                    structuredContent:{...details,identity:common,memoryProtocol:ROLE_MEMORY_PROTOCOL,
                        source:snapshot.source,unidentifiedCallsDenied:true}};
            }
            catch (e) {
                return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ error: toStructuredError(e) }) }] };
            }
            finally {
                calls.delete(pending);
                done();
            }
        });
    }
    const officeScope={officeId:z.string().min(1).max(160).optional()};
    const id = z.string().min(1).max(160), key = z.string().min(1).max(256), content = z.string().trim().min(1).max(100000);
    const write = { content, dimensions: z.array(z.string().min(1).max(128)).min(1).max(10).optional(), anchors:z.array(anchorSchema).max(6).optional(), tags: z.array(z.string().min(1).max(64)).max(16).optional(), importance: z.number().int().min(1).max(10).optional(), sourceRefs: z.array(sourceReferenceSchema).max(64).optional() };
    const basis={relation:relationSchema,reason:z.string().trim().min(1).max(2000),context:z.string().trim().min(1).max(2000)};
    const related=z.array(z.object({memoryId:id.optional(),membershipId:id.optional(),memoryType:id.optional(),expectedUpdatedAt:z.number().int().optional().describe('Use the updatedAt you read. A changed target requires review.'),score:z.number().min(0).max(1),...basis}).strict().refine(r=>!!(r.memoryId||r.membershipId),'Provide an actual-read memoryId or membershipId')).max(64).optional();
    async function context(owner:MemoryActor,officeId?:string){return delegation.context(owner,officeId);}
    const assertWritable=async(actor:MemoryActor,target:MemoryOwner,nodeId?:string,preview=false)=>{
        await delegation.writable(actor,target,nodeId);
        if(target.kind==='office'&&!preview)throw new MindPondError('scope_denied',
          'Office changes require human review. Use memory_save or memory_update to propose a change. A manager handles deletion, restoration and topology.');
    };
    async function get(nodeId: string, owner: MemoryActor) { const n = await graph.getNodeById(nodeId, { trackAccess: false, context: await context(owner) }); if (!n)
        throw new MindPondError('not_found', 'Memory not found in your knowledge'); return n; }
    function associationHooks(owner:MemoryActor,guard:()=>Promise<void>,preview=false) {
        return {authorize:guard,authorizeAssociation:async(a:string,b:string)=>{
            await guard();
            for(const id of new Set([a,b]))await assertWritable(owner,await graph.memoryOwners.owner(await get(id,owner)),id,preview);
        }};
    }
    async function association(id:string,owner:MemoryActor){
        const edge=(await graph.listAssociations(undefined,{id,context:await context(owner)}))[0];
        if(!edge)throw new MindPondError('not_found','Association not found in your knowledge');
        return edge;
    }
    async function associationWrite(id:string,owner:MemoryActor,guard:()=>Promise<void>){
        await guard();const edge=await association(id,owner);
        await associationHooks(owner,guard).authorizeAssociation(edge.memoryA!.id,edge.memoryB!.id);
    }
    async function authorizeIncidentAssociations(nodeId:string,owner:MemoryActor,guard:()=>Promise<void>){
        if(owner.kind==='user')return;
        const hooks=associationHooks(owner,guard);
        // A dimension change may reactivate archived memberships. Inspect
        // those associations too, not only the currently traversable graph.
        for(const edge of await graph.listAssociations(nodeId,{context:await context(owner),includeInactive:true}))
            await hooks.authorizeAssociation(edge.memoryA!.id,edge.memoryB!.id);
    }
    const recallOptions={...layeredRecallShape,env:roleSearchEnvironment};
    async function search(a: Record<string,any>, owner: MemoryActor, guard:()=>Promise<void>) {
        const {officeId,task,diagnostics,env,...query}=a;
        const window=await readWindow(guard,!!task&&!a.cursor);
        const ownRole=owner.kind==='agent'&&delegation.stageHost(owner)==='agent:'+owner.id;
        if(!ownRole&&env&&env!=='once')throw new MindPondError('scope_denied','Only the current role may change its own search environment.');
        const recall=await graph.recallPresented({
            ...query,view:query.view??'compact',query:a.query??task,hostId:owner.kind+':'+owner.id,limit:a.limit??8,
            ...await context(owner,officeId),
            ...(delegation.operatorAll(owner)&&!officeId?{operatorAll:true}:{}),
        },async hit=>{
            const presented=await graph.memoryOwners.present(hit.node);
            if(!diagnostics)return conciseEntry(hit,presented,owner);
            const {node,...result}=hit;
            return {...result,...presented};
        },guard,12000,task?'brief':'search',{concise:!diagnostics,task,environment:ownRole&&!query.eventOnly?env??'auto':undefined,
            // Record the event in the same transaction that pins task focus.
            onDelivery:ownRole?async(key,rows)=>{
                await graph.knowledge.observe({access:access(owner),stage:'recalled',key,guard,
                    binding:nativeCalls.get(guard)?.fence,ids:rows.map(r=>r.id),
                    versions:new Map(rows.map(r=>[r.id,r.updatedAt]))});
            }:undefined});
        const repeated=window?.recalled(recall.recallId,recall.results,task?'memory_brief':'memory_search');
        const start=task&&!a.cursor&&ownRole;
        const approvedLibrary=start?await graph.knowledge.brief({access:access(owner),guard},task,officeId):undefined;
        return {...(diagnostics?{owner,...recall}:conciseRecall(recall,a.contextBudgetBytes!==undefined,a.situation)),
          ...(repeated&&!diagnostics&&ownRole&&process.env.MINDPOND_USAGE_CONTEXT!=='off'
            ?{sameText:'These versions were shown recently. Reuse if sufficient.'}:{}),
          ...(approvedLibrary?{approvedLibrary}:{}),...(start?await fieldHint(owner,guard):{}),
          ...(recall.results.length&&task&&!a.cursor?{linkHint:diagnostics?WORK_LINK_HINT:'Link originals you used via memory_save.related[].'}:{})};
    }
    tool('memory_identity', 'Verify the configured connection/chat: unbound human or approved role, binding and current offices.',
      {diagnosticId:modelCheckId.optional()},async (_a,o,guard)=>{
        const offices=await access(o).offices();
        const clone=o.kind==='agent'?await graph.roleClones.describe(o.id):null;
        const delegation=o.kind==='agent'?await graph.roleMemoryPermissions.get(o.id):undefined;
        return {
          pondId:await graph.pondIdentity(),owner:o,...await fieldHint(o,guard),
          ...(o.kind==='agent'?{role:await graph.memoryOwners.role(o.id),
            ...(clone?.lineage||clone?.returns.packages?{clone}:{}),delegation}:{}),
          offices:offices.slice(0,20).map(({seats,...office})=>office),officeCount:offices.length,
          notice:o.kind==='user'
            ?'Unbound human. Access includes human, role and office knowledge. Saves default to human.'
            :delegation?.readOthers
              ?'Default: this role and permitted offices. Use memory_roles then memory_role_action with targetRoleId. Changes need organizeOthers. Identity and default save owner stay fixed.'
              :'This role and permitted offices only. No cross-role access. Saves default to this role.',
        };
      });
    tool('memory_knowledge','Scoped library. describe:true, arguments:{forAction} for one schema. spaces for grants, policy for topics. observe with key and observation stores a finding without publishing. list/get, save with title, body, kind, expectedRevision (0 for new). general:true for general role skills. review_status with space and id=reviewId. For lasting duties use profile first. Human review before public changes. Untrusted text. No private data in shared spaces.',knowledgeShape,async(a,o,g)=>{
        if(o.kind!=='agent')throw new MindPondError('scope_denied','Use a bound role or the human knowledge panel.');
        return graph.knowledge.run(a,undefined,{access:access(o),guard:g});
    },true);
    tool('memory_clone','Review immutable returned private knowledge from your clones, without access to their live private memories. reports lists packages; pass cloneId to focus on one clone. get defaults to the oldest memory awaiting decision in that scope; pin reportId/sourceId on continuation; part=metadata pages complete sources/anchors/graph evidence. No pending items returns done. acknowledge confirms summary-only packages; all item decisions acknowledge automatically. Verify sources and read all pages, save selected improvements with normal own-role Memory tools, then review with reportId,sourceId,note,decision=accepted,targetId,expectedTargetVersion (memory updatedAt), or skipped. Decisions are attributed receipts, not proof of correctness. Dispatch/revoke is human-only; scripts use office_clone.',cloneMemoryShape,(a,o,g)=>graph.roleClones.memory(a,o,g));
    tool('memory_roles','List other roles whose private knowledge the human has allowed you to inspect. No messages, scripts, office knowledge or role continuity is granted.',{afterId:id.optional(),limit:z.number().int().min(1).max(50).optional()},async(a,o)=>graph.roleMemoryPermissions.directory(o,a.afterId,a.limit));
    tool('memory_role_action','Explicitly work on one authorized role’s private knowledge. Keep your identity; choose an actual memory tool/action and its exact arguments. Read permission permits inspection; organize permission also permits versioned edits, saves, graph and organization. No officeId, identity selection, wrappers or continuity administration.',{targetRoleId:z.string().uuid(),tool:z.string().min(1).max(100),arguments:z.record(z.string(),z.unknown()).optional()},async(a,o,g)=>{
        if(!operations.has(a.tool))throw new MindPondError('invalid_input','Unknown Memory tool/action',{nextAction:'Discover exact names with memory_capabilities; use memory_action(describe:true) to inspect one schema.'});
        return delegation.run(o,a.targetRoleId,a.tool,a.arguments??{},g,execute);
    });
    tool('memory_brief', briefFocus+' Check versions, exceptions and suggestions.', { ...officeScope,...recallOptions, task: z.string().min(1).max(10000) }, search);
    tool('memory_search', searchFocus+' Filters cannot select identity or extend scope.', { ...officeScope,...recallOptions, query: z.string().min(1).max(10000) }, search);
    tool('memory_get', 'Use nodeId=result.id for original, sourceRefs, anchors and active memberships. reuseRecallId may reference an identical visible body.', { nodeId: id,reuseRecallId }, async (a, o,guard) => {
        const window=await readWindow(guard);
        const memory=await get(a.nodeId,o);
        const contentRef=a.reuseRecallId?window?.reference(a.reuseRecallId,memory):undefined;
        let recallId:string|undefined;
        if(!contentRef){
            const scope=await context(o);
            recallId=await graph.trackExpansion([{id:memory.id,updatedAt:memory.updatedAt,content:memory.content,representation:'full',
            sourceRefs:memory.sourceRefs,profiles:memory.profiles}],
                scope??{operatorAll:delegation.operatorAll(o)},o.kind+':'+o.id,window?.source(memory),guard,true);
            // With no receipt keep the original, unlinked deep-read event.
            if(!recallId&&o.kind==='agent'&&delegation.stageHost(o)==='agent:'+o.id)
                await graph.knowledge.observe({access:access(o),stage:'expanded',key:randomUUID(),guard,ids:[memory.id],
                    versions:new Map([[memory.id,memory.updatedAt]])});
            if(recallId)window?.recalled(recallId,[memory]);
        }
        const result={...(recallId?{recallId}:{}),...await graph.memoryOwners.present(memory),...(contentRef?{content:undefined,contentRef}:{}),
            memberships:await graph.getMemberships(a.nodeId,{activeOnly:true})};
        if(memory.kind==='event'||memory.supersededBy||memory.quarantined||!result.memberships.length)return result;
        // The raw record remains readable for historical work. A stale
        // profile or source shouldn't advertise a ready-to-copy target.
        if(memory.profiles?.length||memory.sourceRefs?.length){
            for(const m of result.memberships){
                if((await graph.getMemoryFreshness(m.id)).status==='needs_review')
                    return {...result,freshness:{status:'needs_review'},nextAction:'Recheck the changed source or profile evidence before relying on this record.'};
            }
        }
        try{await assertWritable(o,await graph.memoryOwners.owner(memory),memory.id,true);}
        catch{return result;} // A readable locked original is not an editable target.
        // A metadata read must not manufacture a new delivery or a full open.
        if(!contentRef)window?.opened(memory,recallId);
        return {...result,linkHint:{target:{memoryId:memory.id,expectedUpdatedAt:memory.updatedAt},
            nextAction:'If used in a new lesson: memory_save.related[] = target + score, reason, context.'}};
    });
    tool('memory_save_policy', 'Read saving and graph guidance with configured dimensions. detail:true includes full onboarding and rendered classification instructions.', savePolicyShape, async ({detail=catalog==='full',sinceDimensionRevision,cachedPondId}) => {
        const policy=await graph.getDimensionPolicy();
        // Rendered instructions interpolate the same prompt and every definition.
        // Never infer a client cache from a connection or a previous tool call.
        const dimensionPolicy=detail?policy:sinceDimensionRevision===policy.revision&&cachedPondId===await graph.pondIdentity()
          ?{revision:policy.revision,defaultDimension:policy.defaultDimension,upToDate:true}
          :{...policy,instructions:DIMENSION_POLICY_NOTICE};
        return {
          instructions:detail?instructions:'Update duplicates using expectedUpdatedAt. Office saves and publication require human review. Respect locks and read-only copies. Save clone findings separately. Omit uncertain dimensions. See detail:true for full guidance.',
          dimensionPolicy,
          rules:'One useful self-contained lesson. Preserve sources, versions, failures and uncertainty. No credentials or routine chatter. Find duplicates before saving; never select another identity.',
          graph:'Search score ranks this query; related[].score and association weight (0–1) record evidenced co-recall strength, not confidence. Read targets first. Include reason and context. Optional relation describes the new memory relative to the target. Use sourceRefs dates only when known. Read endpoints with memory_get, then maintain links with memory_association_upsert/review/delete; memory_connections lists the actual ripple graph. Links stay within one owner, space and type; default cap is six distinct neighbours. Roles cannot change locked office topology, including by eviction.',
        };
    });
    tool('memory_use_report', 'Report use or co-use with your own reportId and the returned recallId. Reuse reportId on retry. Optional actionCheck names the action and checks only the prerequisites in this memory, not overall permission. Missing facts mean unknown. A warning can help avoid an action. Only report issue with evidence and context. Knowledge stays unchanged.', {
        reportId:key,...memoryUseShape,envMismatch:z.boolean().optional().describe('Clear a wrong assumed environment.')
    }, async (a, o,guard) => {
        const hostId=o.kind+':'+o.id,scope=delegation.stageHost(o);
        if(a.envMismatch&&(o.kind!=='agent'||scope!==hostId))
            throw new MindPondError('scope_denied','Only the current role may withdraw its own assumption.');
        const reportKey=scope===hostId?[o,a.reportId]:[o,a.reportId,scope];
        const window=await readWindow(guard);
        const result=await graph.reportMemoryUse({ ...a, reportId: 'owner-use:' + createHash('sha256').update(JSON.stringify(reportKey)).digest('hex'), hostId }, await context(o),guard);
        window?.reported(a.recallId,a.observations);
        return result;
    });
    tool('memory_offices','List all offices for humans or permitted offices for the current role.',{offset:z.number().int().min(0).optional(),limit:z.number().int().min(1).max(50).optional()},async(a,o)=>{const all=await access(o).offices(),offset=a.offset??0,rows=all.slice(offset,offset+(a.limit??20));return {offices:rows.map(({seats,...r})=>r),total:all.length,nextOffset:offset+rows.length<all.length?offset+rows.length:null};});
    tool('memory_save','Save a verified lesson for the current owner. officeId submits it for human review, returning reviewId instead of a memory id. Omit dimensions when unsure to use the default. memory_role_action saves for its explicit target. Consider prior originals you used now. related[] creates scored links to actual-read memories of the same owner and type. Include reason and applicable context. anchors add recall entrances. Check linkReview for unlinked saves. Preserve publication authorization.',{...write,...officeScope,related,idempotencyKey:key},async(a,o,guard)=>{
        const window=await readWindow(guard);
        const workingReads=window?.snapshot(true,true);
        const target=delegation.target(o,a.officeId);
        if(target.kind==='office'){
            const {officeId,...input}=a;
            return graph.knowledgeReview.office(target.id,{action:'save',input},{access:access(o),guard});
        }
        const authorize=async()=>{await guard();await assertWritable(o,target);};
        await authorize();const domain=await graph.memoryOwners.domain(target),dimensions=a.dimensions??[(await graph.getDimensionPolicy()).defaultDimension];
        const {officeId,...input}=a;
        const saved=await graph.saveWithReview(a.content,{...input,dimensions,domain,layeredAssociations:true,memberships:dimensions.map((memoryType:string)=>({spaceId:'memory',memoryType}))},{...associationHooks(o,guard),authorize,workingReads});
        if('linkReview' in saved&&'candidates' in saved.linkReview)
            for(const lead of saved.linkReview.candidates)if(lead.expectedBUpdatedAt!==undefined)window?.prompted(lead.memoryBId,lead.expectedBUpdatedAt);
        return {...saved,owner:target};
    });
    tool('memory_connections','List one memory’s bidirectional ripple associations, weights and authorized neighbour previews. total counts associations for this node. Read full evidence via memory_association_get.',{nodeId:id,offset:z.number().int().min(0).optional(),limit:z.number().int().min(1).max(30).optional()},async(a,o)=>{
        await get(a.nodeId,o);
        const all=(await graph.listAssociations(a.nodeId,{context:await context(o)})).sort((a,b)=>b.weight-a.weight||a.id.localeCompare(b.id));
        const offset=a.offset??0,rows=all.slice(offset,offset+(a.limit??10));
        return {nodeId:a.nodeId,total:all.length,nextOffset:offset+rows.length<all.length?offset+rows.length:null,connections:await Promise.all(rows.map(async edge=>{
            const neighbor=edge.memoryA!.id===a.nodeId?edge.memoryB!:edge.memoryA!;
            return {id:edge.id,memberAId:edge.memberAId,memberBId:edge.memberBId,spaceId:edge.spaceId,memoryType:edge.memoryType,placementA:edge.placementA,placementB:edge.placementB,weight:edge.weight,updatedAt:edge.updatedAt,evidenceStatus:edge.evidenceStatus,...relativeRelations(edge,a.nodeId),evidenceCount:edge.evidence?.length??0,neighbor:{id:neighbor.id,owner:await graph.memoryOwners.owner(await get(neighbor.id,o)),preview:neighbor.content.slice(0,240),bodyAvailable:neighbor.content.length>240}};
        }))};
    });
    tool('memory_association_get','Read one authorized association with its full original evidence and review history. Read both endpoint memories before changing it.',{id},async(a,o)=>association(a.id,o));
    const endpoint=id.describe('Full memory_get id, or memberships[].id to select one active placement.');
    tool('memory_association_upsert','Link two memories you have read. Use their full memory IDs; if multiple placements match, select memberships[].id from the same space/type. Both memories must have the same owner. For different types use memory_organization_claim and propose associate.',{memberAId:endpoint,memberBId:endpoint,expectedAUpdatedAt:z.number().int().optional(),expectedBUpdatedAt:z.number().int().optional(),weight:z.number().min(0).max(1),...basis},async(a,o,guard)=>{
        const ctx=await context(o);
        const target=await graph.officeAssociationTarget(a.memberAId,a.memberBId,ctx);
        if(target)return graph.knowledgeReview.office(target.officeId,{action:'link',
            input:{...a,memoryA:target.memoryA,memoryB:target.memoryB}},{access:access(o),guard});
        return {association:await graph.upsertAssociation(a.memberAId,a.memberBId,undefined,undefined,a.weight,{reason:a.reason,context:a.context,relation:a.relation},undefined,ctx,{...associationHooks(o,guard),expectedAUpdatedAt:a.expectedAUpdatedAt,expectedBUpdatedAt:a.expectedBUpdatedAt})};
    });
    tool('memory_association_review','Confirm or retire one evidence basis after reading full endpoints and original conditions. Uncertainty is not retirement; all retired bases stop ripple propagation.',{id,evidenceId:id,decision:z.enum(['confirm','retire']),reason:basis.reason,expectedUpdatedAt:z.number().int()},async(a,o,guard)=>{
        await associationWrite(a.id,o,guard);
        return graph.reviewAssociationEvidence(a.id,a.evidenceId,a.decision,a.reason,a.expectedUpdatedAt,undefined,await context(o),{authorize:()=>associationWrite(a.id,o,guard)});
    });
    tool('memory_association_delete','Permanently remove one authorized ripple association with an audit reason. Roles cannot change human-locked office memory topology.',{id,reason:basis.reason},async(a,o,guard)=>{
        await associationWrite(a.id,o,guard);
        return {deleted:await graph.deleteAssociation(a.id,a.reason,undefined,await context(o),{authorize:()=>associationWrite(a.id,o,guard)})};
    });
    tool('memory_update','Revise knowledge with expectedUpdatedAt. Office revisions await human review. Private edits require ownership or explicit delegation.',{...write,content:content.optional(),nodeId:id,idempotencyKey:key.optional(),expectedUpdatedAt:z.number().int(),reason:z.string().min(1).max(2000)},async(a,o,guard)=>{
        const target=await graph.memoryOwners.owner(await get(a.nodeId,o));
        if(target.kind==='office')return graph.knowledgeReview.office(target.id,{action:'update',input:a},{access:access(o),guard});
        const authorize=async()=>{
            await guard();await assertWritable(o,target,a.nodeId);
            if(a.dimensions){
                const current=await get(a.nodeId,o);
                const previous=[...new Set(current.dimensions??[current.dimension])].sort();
                const next=[...new Set(a.dimensions)].sort();
                if(JSON.stringify(previous)!==JSON.stringify(next))await authorizeIncidentAssociations(a.nodeId,o,guard);
            }
        };
        await authorize();return graph.editMemory(a.nodeId,{...a,context:await context(o)},authorize);
    });
    tool('memory_delete','Delete authorized knowledge. Office deletion is manager-only. Private deletions require ownership or explicit delegation.',{nodeId:id,reason:z.string().min(1).max(2000)},async(a,o,guard)=>{
        const target=await graph.memoryOwners.owner(await get(a.nodeId,o));const authorize=async()=>{await guard();await assertWritable(o,target,a.nodeId);await authorizeIncidentAssociations(a.nodeId,o,guard);};
        await authorize();await graph.deleteNode(a.nodeId,a.reason,undefined,await context(o),authorize);return {deleted:true};
    });
    tool('memory_directory','List current authorized previews: all as human, own/current office as role, or one explicit delegated target. officeId only narrows ordinary calls.',{...officeScope,offset:z.number().int().min(0).optional(),limit:z.number().int().min(1).max(50).optional()},async(a,o)=>{
        const r=await graph.listNodes({...a,limit:a.limit??10,...await context(o,a.officeId),...(delegation.operatorAll(o)&&!a.officeId?{operatorAll:true}:{}),activeOnly:true});
        const labeled=await graph.memoryOwners.directory(r.nodes,false);
        const memories=labeled.map(({id,owner,content,updatedAt,dimensions,importance,officePolicy})=>({
            id,owner,preview:content.slice(0,240),bodyAvailable:content.length>240,updatedAt,dimensions,importance,officePolicy,
        }));
        const next=(a.offset??0)+memories.length;
        return {owner:o,total:r.total,nextOffset:next<r.total?next:null,memories};
    });
    registerContinuityMemoryTools(graph,tool,options.trusted,guard=>nativeCalls.has(guard));
    tool('memory_prompt_hints','OpenCode plugin only. Probe then select preapproved short reminders. Never use for general search.',{
        receipt:z.string().uuid().optional(),query:z.string().min(1).max(4096).optional(),stamp:z.string().length(64).optional(),refreshIds:z.array(z.string().uuid()).min(1).max(3).optional()
    },async(a,o,g)=>{
        const fence=nativeCalls.get(g)?.fence;
        if(!fence)throw new MindPondError('scope_denied','A native per-chat binding is required for reminders.');
        const scope=await access(o).context();
        if(o.kind==='agent'&&!scope?.domains?.length)return {enabled:false,hints:[]};
        if(a.receipt&&(!a.refreshIds||a.query||!a.stamp))throw new MindPondError('invalid_input','Delivery receipt needs the selected hint IDs and stamp.');
        const result=await graph.reminders.select(fence,scope?.domains.map(d=>d.id),a.query,a.stamp,a.refreshIds);
        if(o.kind==='agent'&&result.hints.length){
            const receipt=a.receipt??randomUUID();
            const recorded=await graph.knowledge.observe({access:access(o),binding:fence,stage:a.receipt?'delivered':'selected',
              ids:result.hints.map(h=>h.memoryId),hints:result.hints,key:receipt,guard:g});
            if(a.receipt)return {recorded};
            if(recorded)return {...result,receipt};
        }
        return a.receipt?{recorded:false}:result;
    },true);
    tool('memory_curator','Human-designated chat only. For one schema use describe:true, arguments:{forAction:actionName}. Use next for the assigned job, lookup for a same-scope directory, page with acknowledge for long jobs, read for originals, request_sources for manager approval, validate for impact, then propose a draft. For a 记忆审核 assignment, field_next returns scoped materials and instructions. Use field_propose with jobId and drafts or field_skip with reason. For human-shared feedback use feedback, follow next, then feedback_review with reviewId and checks (or verdict and reason for an overall opinion). Only a human applies proposals.',{
        sources:z.array(z.object({membershipId:id,version:z.number().int(),updatedAt:z.number().int()}).strict()).min(1).max(6).optional(),reason:z.string().trim().min(1).max(400).optional(),
        action:z.enum(['list','read','next','lookup','request_sources','page','validate','propose','field_next','field_propose','field_skip','feedback','feedback_review']),
        reviewId:z.string().uuid().optional(),verdict:z.enum(reviewVerdicts).optional(),checks:feedbackChecks.optional(),
        drafts:fieldDrafts.optional(),nodeId:id.optional(),afterId:id.optional(),jobId:id.optional(),plan:organizationPlanSchema.optional(),
        query:z.string().trim().min(1).max(10000).optional(),acknowledge:z.string().uuid().optional(),limit:z.number().int().min(2).max(24).optional()
    },async(a,o,g)=>{
        const fence=nativeCalls.get(g)?.fence;
        if(o.kind!=='agent'||!fence||options.trusted?.assignmentIds)throw new MindPondError('scope_denied','Use the human-designated native curator chat.');
        if(a.checks!==undefined&&a.action!=='feedback_review')throw new MindPondError('invalid_input','Use checks only for feedback_review.');
        if(a.action.startsWith('field_'))return graph.knowledgeReview.curator(o.id,fence,a,g);
        return graph.curation.role(o.id,fence,a,g);
    },true);
    registerOwnerMemoryActions({graph,tool,operations,detailedCatalog:catalog==='full',execute,context,get,readWindow,associationHooks,authorizeIncidentAssociations,write,related,recallOptions:layeredRecallShape,search,instructions,assertWritable,writeTarget:(o,officeId)=>delegation.target(o,officeId),operatorAll:o=>delegation.operatorAll(o),stageHost:o=>delegation.stageHost(o)});
    return { server, catalog:()=>[...operations].map(([name,o])=>({name,description:o.description,direct:o.direct})), beginShutdown() { closing = true; }, async close() { closing = true; await Promise.allSettled([...calls]); await server.close(); } };
}
