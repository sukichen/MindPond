import type {MemoryMembership} from './graph-types.js';

type Placement=Pick<MemoryMembership,'spaceId'|'memoryType'>;

/** The indexed columns describe only what both endpoints share. Empty
 * denotes an explicit mixed edge, never a wildcard for an ordinary edge.
 * Real memberships always have two nonempty names. */
export function associationPlacement(a:Placement,b:Placement){
  return {
    spaceId:a.spaceId===b.spaceId?a.spaceId:'',
    memoryType:a.memoryType===b.memoryType?a.memoryType:'',
  };
}

export function mixedPlacements(a:Placement,b:Placement){
  if(a.spaceId===b.spaceId&&a.memoryType===b.memoryType)return {};
  return {placementA:{spaceId:a.spaceId,memoryType:a.memoryType},placementB:{spaceId:b.spaceId,memoryType:b.memoryType}};
}

export const endpointColumns='x.space_id space_a,x.memory_type type_a,y.space_id space_b,y.memory_type type_b';

export function edgePlacements(row:{space_a:string;space_b:string;type_a:string;type_b:string}){
  return mixedPlacements({spaceId:row.space_a,memoryType:row.type_a},{spaceId:row.space_b,memoryType:row.type_b});
}
