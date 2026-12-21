import type {Database} from 'sqlite';
import type {GraphMemory} from './graph-memory.js';
import type {MemoryEditPatch,SaveOptions,AssociationBasis} from './graph-types.js';
import type {MemoryOwner} from './memory-owners.js';
import {MindPondError} from './errors.js';
import {authority,decide,enqueue,type Access,type Chat,type Review} from './knowledge-review-store.js';
import {denied,invalid,stale} from './knowledge-policy.js';

type Office=Extract<MemoryOwner,{kind:'office'}>;
type Save=Pick<SaveOptions,'tags'|'dimensions'|'importance'|'sourceRefs'|'anchors'|'related'|'idempotencyKey'>&{content:string};
type Edit=Pick<MemoryEditPatch,'content'|'tags'|'dimensions'|'importance'|'sourceRefs'|'anchors'|'idempotencyKey'|'reason'>
  &{nodeId:string,expectedUpdatedAt:number};
type Link=AssociationBasis & {memberAId:string,memberBId:string,memoryA:string,memoryB:string,weight:number,
  expectedAUpdatedAt?:number,expectedBUpdatedAt?:number};
export type Change={action:'save',input:Save}|{action:'update',input:Edit}|{action:'link',input:Link};

function officeGraph(graph:GraphMemory,owner:Office,access:Access){
  const context=()=>graph.memoryOwners.ownerContext(owner);
  const node=async(id:string)=>{
    const n=await graph.getNodeById(id,{context:await context(),trackAccess:false});
    if(!n)denied();
    await access.assertWritable(owner,id);
    return n;
  };
  const authorizeAssociation=async(a:string,b:string)=>{
    // Includes displaced neighbours, even when neither was named in the draft.
    for(const id of new Set([a,b]))await node(id);
  };
  const checkUpdate=async(input:Edit)=>{
    const n=await node(input.nodeId);
    if(n.updatedAt!==input.expectedUpdatedAt)stale();
    if(input.dimensions){
      const current=[...new Set(n.dimensions??[n.dimension])].sort();
      if(JSON.stringify(current)!==JSON.stringify([...new Set(input.dimensions)].sort())){
        for(const edge of await graph.listAssociations(n.id,{context:await context(),includeInactive:true}))
          await authorizeAssociation(edge.memoryA!.id,edge.memoryB!.id);
      }
    }
  };
  const checkLink=async(i:Link)=>{
    const endpoints=await graph.officeAssociationTarget(i.memberAId,i.memberBId,await context());
    if(!endpoints||endpoints.memoryA!==i.memoryA||endpoints.memoryB!==i.memoryB)stale();
    if(i.memoryA===i.memoryB)invalid('Choose two distinct endpoints.');
    const a=await node(i.memoryA),b=await node(i.memoryB);
    i.expectedAUpdatedAt??=a.updatedAt;
    i.expectedBUpdatedAt??=b.updatedAt;
    if(a.updatedAt!==i.expectedAUpdatedAt||b.updatedAt!==i.expectedBUpdatedAt)stale();
  };
  return {context,node,authorizeAssociation,checkUpdate,checkLink};
}

async function options(graph:GraphMemory,owner:Office,input:Save){
  const dimensions=input.dimensions??[(await graph.getDimensionPolicy()).defaultDimension];
  return {...input,dimensions,domain:await graph.memoryOwners.domain(owner,false),layeredAssociations:true,
    memberships:dimensions.map(memoryType=>({spaceId:'memory',memoryType}))};
}

export async function proposeOffice(db:Database,graph:GraphMemory,write:<T>(fn:()=>Promise<T>)=>Promise<T>,
  clock:()=>number,owner:Office,change:Change,chat:Chat){
  const {access,guard}=chat;
  const space='office:'+owner.id,scope=officeGraph(graph,owner,access);
  await guard();
  await access.assertWritable(owner);
  const initial=await write(()=>authority(db,graph,space,access));
  if(change.action==='save'){
    const input=await options(graph,owner,change.input);
    const check=await graph.validateMemorySave(input,{authorize:guard,authorizeAssociation:scope.authorizeAssociation});
    if(!check.valid){
      const issue=check.related.issues[0]??check.anchors.issues[0];
      throw new MindPondError(issue?.code??'invalid_input',issue?.constraint??'Check anchors and links with memory_save_validate.');
    }
    change.input.dimensions=input.dimensions;
    for(const link of change.input.related??[]){
      const id=link.memoryId??(await graph.getMembershipById(link.membershipId!,await scope.context())).memoryId;
      link.expectedUpdatedAt??=(await scope.node(id)).updatedAt;
    }
  }
  return write(async()=>{
    await guard();
    const auth=await authority(db,graph,space,access);
    if(initial.stamp!==auth.stamp)stale();
    if(change.action==='update')await scope.node(change.input.nodeId);
    if(change.action==='link')await scope.checkLink(change.input);
    const heading=change.action==='save'?change.input.content:change.input.reason;
    if(!heading)invalid('Give the reviewer a reason for this change.');
    const result=await enqueue(db,clock(),space,access.owner.kind==='user'?'human':access.owner.id,
      change.action==='save'?'office_save':change.action==='link'?'office_link':'office_update',heading,change,auth,
      change.action==='link'?undefined:change.input.idempotencyKey,
      change.action==='update'?()=>scope.checkUpdate(change.input):undefined);
    return {...result,owner};
  });
}

// Native writes own their transaction and can spend time preparing embeddings.
// Perform the final check AND consume the review in that same transaction.
// A failure (including a lock, eviction or CAS race) rolls back both changes.
export async function publishOffice(db:Database,graph:GraphMemory,row:Review,access:Access,clock:()=>number,
  note:string,recheck:()=>Promise<void>){
  const owner:Office={kind:'office',id:row.space.slice('office:'.length)};
  const scope=officeGraph(graph,owner,access),change:Change=JSON.parse(row.request);
  const idempotencyKey='knowledge-review:'+row.id;
  const commit=(id:string)=>decide(db,row,clock(),note,{id});
  if(change.action==='save'){
    const input=await options(graph,owner,change.input);
    const saved=await graph.saveMemory(change.input.content,{...input,idempotencyKey},{
      authorize:async()=>{
        await recheck();
        await access.assertWritable(owner);
        const domain=await graph.memoryOwners.domain(owner);
        if(domain.id!==input.domain.id)stale();
      },
      authorizeAssociation:scope.authorizeAssociation,saved:async id=>{await commit(id);}
    });
    return {reviewId:row.id,state:'approved',id:saved.id,edgesEvicted:saved.edgesEvicted};
  }
  if(change.action==='link'){
    const i=change.input;
    const association=await graph.upsertAssociation(i.memberAId,i.memberBId,undefined,undefined,i.weight,
      {reason:i.reason,context:i.context,relation:i.relation},undefined,await scope.context(),{
        expectedAUpdatedAt:i.expectedAUpdatedAt,expectedBUpdatedAt:i.expectedBUpdatedAt,
        authorize:async()=>{
          await recheck();
          await scope.checkLink(i);
          await decide(db,row,clock(),note,{memoryA:i.memoryA,memoryB:i.memoryB});
        },authorizeAssociation:scope.authorizeAssociation
      });
    return {reviewId:row.id,state:'approved',association};
  }
  const edit=change.input;
  await graph.editMemory(edit.nodeId,{...edit,idempotencyKey,context:await scope.context()},async()=>{
    await recheck();
    await scope.checkUpdate(edit);
  },async()=>{await commit(edit.nodeId);});
  return {reviewId:row.id,state:'approved',id:edit.nodeId};
}
