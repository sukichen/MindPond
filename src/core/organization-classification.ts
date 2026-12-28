import type {Database} from 'sqlite';
import {associationPlacement} from './association-placement.js';
import type {MemoryMembership,OrganizationJob,OrganizationPlan,StoredAnchor} from './graph-types.js';
import {anchorTriggerKey} from './anchors.js';
import {MindPondError} from './errors.js';
import {digest,stableJSON,textField} from './growth.js';
import {dimensionPlacements,legacyDimension,normalizeDimensions} from './knowledge.js';
import {organizationScopeSql,type OrganizationScope} from './organization-scope.js';

type Placement=Pick<MemoryMembership,'spaceId'|'memoryType'>;
type Change={
  membershipId:string;memoryId:string;from:Placement;links:number;anchors:number;
} & ({kind:'discard'}|{
  kind:'reclassify';to:Placement;mergeInto?:string;duplicateAnchorIds?:string[];dimensions:string[];primary:string;
});
type Crossing={memberAId:string;memberBId:string;from:string;to:string;existing:boolean};

function invalid(message:string):never{throw new MindPondError('invalid_input',message);}

async function countsByPlacement(db:Database,domain:OrganizationJob['domain'],scope:OrganizationScope={}){
  const filter=organizationScopeSql(scope);
  return db.all<(Placement&{n:number})[]>(`SELECT m.space_id spaceId,m.memory_type memoryType,COUNT(*) n
    FROM memory_memberships m JOIN nodes n ON n.id=m.memory_id WHERE n.domain_kind=? AND n.domain_id=?
    AND m.active=1 AND n.superseded_by IS NULL AND n.layer!='L0' AND n.dimension!='event' AND ${filter.sql}
    GROUP BY m.space_id,m.memory_type`,[domain.kind,domain.id,...filter.params]);
}

/** A small batch of old labels rarely contains all the established alternatives.
 * Suggest names inside the selected scope without disclosing unrelated bodies. */
export async function classificationContext(db:Database,job:OrganizationJob){
  const rows=await countsByPlacement(db,job.domain,job);
  const limit=12;
  function ranked(field:keyof Placement){
    const totals=new Map<string,number>();
    for(const row of rows)totals.set(row[field],(totals.get(row[field])??0)+row.n);
    return [...totals].sort(([a,x],[b,y])=>y-x||a.localeCompare(b));
  }
  const spaces=ranked('spaceId'),types=ranked('memoryType');
  return {
    spaces:spaces.slice(0,limit).map(([spaceId,active])=>({spaceId,active})),
    types:types.slice(0,limit).map(([memoryType,active])=>({memoryType,active})),
    moreSpaces:spaces.length>limit,moreTypes:types.length>limit
  };
}

async function dependent(db:Database,id:string){
  return db.get(`SELECT 1 FROM profile_records WHERE membership_id=?
    UNION ALL SELECT 1 FROM profile_supports WHERE source_id=?
    UNION ALL SELECT 1 FROM memory_team_references WHERE source_member_id=? OR target_member_id=? LIMIT 1`,[id,id,id,id]);
}

/** Identical entrances can coalesce. The same trigger may also have distinct
 * evidence or reminders, in which case a human must reconcile them first. */
async function duplicateAnchors(db:Database,anchors:StoredAnchor[],from:Placement,to:Placement){
  const at=(p:Placement)=>anchors.filter(a=>a.spaceId===p.spaceId&&a.memoryType===p.memoryType);
  const destinations=new Map(at(to).map(a=>[anchorTriggerKey(a.text),a]));
  const data=({id,spaceId,memoryType,...rest}:StoredAnchor)=>stableJSON(rest);
  const duplicates:string[]=[];
  for(const source of at(from)){
    const target=destinations.get(anchorTriggerKey(source.text));
    if(!target)continue;
    const identical=data(source)===data(target)&&await db.get(
      'SELECT 1 FROM memory_anchors a JOIN memory_anchors b ON b.memory_id=a.memory_id '+
      'LEFT JOIN memory_anchor_hints x ON x.anchor_id=a.id LEFT JOIN memory_anchor_hints y ON y.anchor_id=b.id '+
      'WHERE a.id=? AND b.id=? AND a.content_hash=b.content_hash AND x.approved IS y.approved',[source.id,target.id]);
    if(!identical)invalid('目标分类有同名检索锚点，但内容、依据或审核状态不同。请先核对并调整锚点，再归并分类。');
    duplicates.push(source.id);
  }
  return duplicates;
}

/** Analyze only issued memberships. There is no global rename: a range stops
 * appearing once its last active knowledge placement leaves it. */
export async function classificationImpact(db:Database,job:OrganizationJob,plan:OrganizationPlan){
  const issued=new Map(job.members.map(item=>[item.membership.id,item]));
  const changes:Change[]=[],crossings:Crossing[]=[];
  for(const op of plan.operations){
    if(op.kind!=='reclassify'&&op.kind!=='discard')continue;
    textField(op.reason,'reason',2000);
    for(const membershipId of op.membershipIds){
      const {memory,membership}=issued.get(membershipId)!;
      const memoryId=memory.id,from={spaceId:membership.spaceId,memoryType:membership.memoryType};
      const peers=await db.all<Array<Placement&{id:string;active:number}>>(
        'SELECT id,space_id spaceId,memory_type memoryType,active FROM memory_memberships WHERE memory_id=? AND id<>?',[memoryId,membershipId]);
      const links=(job.associations??[]).filter(a=>a.memberAId===membershipId||a.memberBId===membershipId).length;
      const anchors=memory.anchors?.filter(a=>a.spaceId===from.spaceId&&a.memoryType===from.memoryType).length??0;
      const common={membershipId,memoryId,from,links,anchors};
      if(memory.layer==='L0'||memory.kind==='event'||memory.quarantined)invalid('原始记录、事件和隔离记录不能通过整理清理。');
      if(op.kind==='discard'){
        // A cleanup of one placement cannot delete a shared body or orphan
        // supporting material. Explicit library deletion is a separate action.
        // An experience may be the only connection to a source. Discard
        // cannot silently remove that evidence, even with recall switched off.
        if(await db.get(`SELECT 1 FROM episode_members m JOIN memory_episodes e ON e.id=m.episode
          WHERE m.placement=? AND e.state IN ('active','pending') LIMIT 1`,[membershipId]))
          invalid('这条记忆仍有已启用或待复核的经历引用。请先在「经历与联想」核对，确认不再需要后停用相关经历。');
        if(peers.length||links||await dependent(db,membershipId)||
          await db.get(`SELECT 1 FROM edges WHERE from_id=? OR to_id=?
            UNION ALL SELECT 1 FROM nodes WHERE superseded_by=?
            UNION ALL SELECT 1 FROM memory_associations WHERE member_a_id=? OR member_b_id=? LIMIT 1`,
          [memoryId,memoryId,memoryId,membershipId,membershipId]))
          invalid('这条记忆还有其他分类、关联或依赖，不能在整理中删除。请保留原文并复核其用途。');
        changes.push({...common,kind:'discard'});
        continue;
      }
      const to={
        spaceId:op.targetSpaceId===undefined?from.spaceId:textField(op.targetSpaceId,'targetSpaceId',128),
        memoryType:op.targetMemoryType===undefined?from.memoryType:textField(op.targetMemoryType,'targetMemoryType',128),
      };
      const typeChanged=from.memoryType!==to.memoryType;
      if(!typeChanged&&from.spaceId===to.spaceId)invalid('目标分类与当前分类相同，请只选需要迁移的来源。');
      if(typeChanged&&!job.dimensionPolicy?.definitions.some(d=>d.enabled&&d.id===to.memoryType))
        invalid('目标类型必须是当前启用的记忆维度。');
      if(to.spaceId!==from.spaceId&&to.spaceId!=='memory'&&!await db.get(`SELECT 1 FROM memory_memberships m JOIN nodes n ON n.id=m.memory_id
        WHERE n.domain_kind=? AND n.domain_id=? AND m.space_id=? AND m.active=1 AND n.superseded_by IS NULL
        AND n.layer!='L0' AND n.dimension!='event' LIMIT 1`,[job.domain.kind,job.domain.id,to.spaceId]))
        invalid('请选择此归属下已有的分类范围，或迁入通用范围 memory。');
      const target=peers.find(m=>m.spaceId===to.spaceId&&m.memoryType===to.memoryType);
      if(target&&!target.active)invalid('目标是已停用的历史分类，不能通过整理重新激活。');
      if(await dependent(db,membershipId))invalid('该分类涉及画像支撑或团队引用，请先复核依赖，不能直接迁移。');
      let dimensions=memory.dimensions??[memory.dimension];
      if(typeChanged){
        // A configured type may be retained in another placement. Never
        // change other memberships or invent a new global dimension.
        const retained=peers.some(m=>m.active&&m.memoryType===from.memoryType);
        const types=new Set(dimensions);
        if(!retained)types.delete(from.memoryType);
        types.add(to.memoryType);
        if(types.size>10)invalid('调整后超过 10 个维度，请先核对其他分类。');
        dimensions=normalizeDimensions([...types],memory.dimension);
      }
      const primary=dimensions.includes(memory.dimension)?memory.dimension:to.memoryType;
      const duplicates=await duplicateAnchors(db,memory.anchors??[],from,to);
      changes.push({...common,kind:'reclassify',to,dimensions,primary,...(target?{mergeInto:target.id}:{}),
        ...(duplicates.length?{duplicateAnchorIds:duplicates}:{})});
    }
  }
  // Evaluate the final destinations, including previously local links that
  // would become cross-space when just one endpoint moves.
  const moved=new Map(changes.flatMap(c=>c.kind==='reclassify'&&c.from.spaceId!==c.to.spaceId?[[c.membershipId,c.to.spaceId] as const]:[]));
  const seen=new Set<string>();
  function consider(memberAId:string,memberBId:string,a:string,b:string,existing:boolean){
    const from=moved.get(memberAId)??a,to=moved.get(memberBId)??b;
    const key=JSON.stringify([memberAId,memberBId].sort());
    if(from===to||seen.has(key))return;
    seen.add(key);
    crossings.push({memberAId,memberBId,from,to,existing});
  }
  for(const op of plan.operations)if(op.kind==='associate'){
    const [a,b]=op.membershipIds;
    consider(a,b,issued.get(a)!.membership.spaceId,issued.get(b)!.membership.spaceId,false);
  }
  for(const e of job.associations??[])if(moved.has(e.memberAId)||moved.has(e.memberBId))
    consider(e.memberAId,e.memberBId,e.placementA?.spaceId??e.spaceId,e.placementB?.spaceId??e.spaceId,true);
  if(!changes.length&&!crossings.length)return;

  const empty={spaces:[] as string[],types:[] as string[]};
  const counts={spaces:new Map<string,number>(),types:new Map<string,number>()};
  const adjust=({spaceId,memoryType}:Placement,n:number)=>{
    counts.spaces.set(spaceId,(counts.spaces.get(spaceId)??0)+n);
    counts.types.set(memoryType,(counts.types.get(memoryType)??0)+n);
  };
  if(changes.length){
    const rows=await countsByPlacement(db,job.domain);
    for(const row of rows)adjust(row,row.n);
  }
  const before={spaces:counts.spaces.size,types:counts.types.size};
  for(const change of changes){
    adjust(change.from,-1);
    if(change.kind==='reclassify'&&!change.mergeInto)adjust(change.to,1);
  }
  // Other operations may supply an entrance under a label being retired.
  if(changes.length)for(const op of plan.operations){
    const {membership,memory}=issued.get(op.membershipIds[0])!;
    if(op.kind==='add_dimensions')for(const memoryType of op.dimensions)adjust({...membership,memoryType},1);
    if(op.kind==='consolidate'||(op.kind==='synthesize'&&!op.targetMembershipId)){
      const dimensions=op.dimensions??memory.dimensions??[memory.dimension];
      for(const p of dimensionPlacements([membership],dimensions,membership.memoryType))adjust(p,1);
    }
  }
  for(const field of ['spaces','types'] as const)
    for(const [value,n] of counts[field])if(!n)empty[field].push(value);
  const after={spaces:counts.spaces.size-empty.spaces.length,types:counts.types.size-empty.types.length};
  const impact={changes,crossings,empty,...(changes.length?{before,after}:{})};
  return {...impact,reviewId:digest([job.id,plan,impact])};
}

/** Within the organization transaction, retain the endpoint ID where
 * possible. Fold an already-present entrance instead of cloning the body. */
export async function movePlacement(db:Database,change:Extract<Change,{kind:'reclassify'}>,now:number){
  const {membershipId:id,memoryId,from,to,mergeInto,dimensions,primary}=change;
  await db.run('UPDATE nodes SET dimension=?,primary_dimension=?,dimensions=?,updated_at=MAX(updated_at+1,?) WHERE id=?',
    [legacyDimension(primary),primary,JSON.stringify(dimensions),now,memoryId]);
  for(const anchorId of change.duplicateAnchorIds??[])
    await db.run('DELETE FROM memory_anchors WHERE id=? AND memory_id=? AND space_id=? AND memory_type=?',
      [anchorId,memoryId,from.spaceId,from.memoryType]);
  await db.run('UPDATE memory_anchors SET space_id=?,memory_type=? WHERE memory_id=? AND space_id=? AND memory_type=?',
    [to.spaceId,to.memoryType,memoryId,from.spaceId,from.memoryType]);
  if(mergeInto){
    await db.run('UPDATE memory_memberships SET active=0,version=version+1,updated_at=? WHERE id=?',[now,id]);
  }else{
    await db.run('UPDATE memory_memberships SET space_id=?,memory_type=?,version=version+1,updated_at=? WHERE id=?',
      [to.spaceId,to.memoryType,now,id]);
  }
  // Preserve evidence exactly as written, including old endpoint versions.
  // Changed placements therefore require review before being marked supported.
  const edges=await db.all<Array<{id:string;peer:string;spaceId:string;memoryType:string;weight:number}>>(
    `SELECT a.id,m.id peer,m.space_id spaceId,m.memory_type memoryType,a.weight
     FROM memory_associations a JOIN memory_memberships m ON m.id=CASE WHEN a.member_a_id=? THEN a.member_b_id ELSE a.member_a_id END
     WHERE (a.member_a_id=? OR a.member_b_id=?)`,[id,id,id]);
  for(const edge of edges){
    const [a,b]=[mergeInto??id,edge.peer].sort();
    if(a===b)invalid('目标分类与来源之间存在无效的自身关联，请先检查。');
    const placement=associationPlacement(to,edge);
    const existing=mergeInto?await db.get<{id:string}>('SELECT id FROM memory_associations WHERE member_a_id=? AND member_b_id=?',[a,b]):undefined;
    if(existing){
      await db.run('UPDATE memory_associations SET weight=MAX(weight,?),updated_at=MAX(updated_at+1,?) WHERE id=?',[edge.weight,now,existing.id]);
      await db.run('INSERT OR IGNORE INTO association_evidence(association_id,id,payload) SELECT ?,id,payload FROM association_evidence WHERE association_id=?',[existing.id,edge.id]);
      await db.run('DELETE FROM memory_associations WHERE id=?',[edge.id]);
    }else{
      await db.run(`UPDATE memory_associations SET member_a_id=?,member_b_id=?,space_id=?,memory_type=?,updated_at=MAX(updated_at+1,?) WHERE id=?`,
        [a,b,placement.spaceId,placement.memoryType,now,edge.id]);
    }
  }
}
