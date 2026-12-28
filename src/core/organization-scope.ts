import {textField} from './growth.js';
import type {MemoryAssociation} from './graph-types.js';

/** Filters narrow one authorized domain. Missing filters never stand for
 * placements on a memory. Empty strings are reserved for legacy NOT NULL
 * job/request columns, and are never accepted as user-supplied filters. */
export type OrganizationScope={spaceId?:string;memoryType?:string};

export function organizationScopeSql({spaceId,memoryType}:OrganizationScope){
  const clauses:string[]=[],params:string[]=[];
  if(spaceId!==undefined){
    clauses.push('m.space_id=?');
    // Validate nonblank names but match the stored identifier exactly,
    // including surrounding whitespace on historical import labels.
    textField(spaceId,'spaceId',128);
    params.push(spaceId);
  }
  if(memoryType!==undefined){
    clauses.push('m.memory_type=?');
    textField(memoryType,'memoryType',128);
    params.push(memoryType);
  }
  return {sql:clauses.join(' AND ')||'1',params};
}

export function inOrganizationScope(m:{spaceId:string;memoryType:string},scope:OrganizationScope){
  return (scope.spaceId===undefined||scope.spaceId===m.spaceId) &&
    (scope.memoryType===undefined||scope.memoryType===m.memoryType);
}

/** The edge ID and revision are needed to detect concurrent changes. Do
 * not include content or joint evidence of an excluded endpoint in a model
 * payload when the user explicitly narrowed the batch. */
export function organizationEdges(edges:MemoryAssociation[],scope:OrganizationScope){
  if(!scope.spaceId&&!scope.memoryType)return edges;
  return edges.map(edge=>{
    if(!edge.placementA||!edge.placementB)return edge;
    const a=inOrganizationScope(edge.placementA,scope),b=inOrganizationScope(edge.placementB,scope);
    if(a&&b)return edge;
    return {...edge,memoryA:a?edge.memoryA:undefined,memoryB:b?edge.memoryB:undefined,
      evidence:undefined,relations:undefined,outsideFilters:true};
  });
}

// A body may have many entrances. Issue it once in an unfiltered batch.
// A specific filter or an explicitly chosen membership still takes precedence.
export const placementRank=`ROW_NUMBER() OVER (PARTITION BY m.memory_id ORDER BY
  (m.memory_type=COALESCE(n.primary_dimension,n.dimension)) DESC,
  (m.space_id='memory') DESC, COALESCE(m.last_reviewed_at,0), m.updated_at, m.id)`;

// Inspect a neglected secondary entrance even if the primary was just read.
// Small groups only affect the order of review, never the proposed outcome.
export const classificationRank=`ROW_NUMBER() OVER (PARTITION BY m.memory_id ORDER BY
  COALESCE(m.last_reviewed_at,0), (m.space_id='memory'), m.updated_at, m.id)`;

// Prevent a second reviewer from editing a different placement of a leased body.
export const availableBody=(alias:'m'|'b')=>`NOT EXISTS (
  SELECT 1 FROM memory_memberships peer
  JOIN organization_job_members jm ON jm.membership_id=peer.id
  JOIN organization_jobs j ON j.id=jm.job_id
  WHERE peer.memory_id=${alias}.memory_id AND j.status='leased' AND j.cancelled_at IS NULL AND j.lease_expires_at>=?)`;
export const availableForOrganization=availableBody('m');
