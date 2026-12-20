/** Classification is independent of ownership and project/session boundaries. */
export type KnowledgeDimension = string;
import { validDimensionId } from './dimension-config.js';
export function normalizeDimensions(input: unknown, legacy: string): KnowledgeDimension[] {
  if(input===undefined)return legacy==='event'?[]:[legacy];
  if(!Array.isArray(input)||!input.length||input.some(d=>!validDimensionId(d))||new Set(input).size!==input.length)
    throw new Error('dimensions requires distinct configured knowledge identities; event is reserved evidence');
  if(legacy==='event')throw new Error('event is evidence, not a knowledge dimension');
  return [...input].sort();
}
/** Keep the historical SQLite scalar CHECK compatible; dimensions is authoritative. */
export const legacyDimension = (dimension:string) => ['fact','event','decision','lesson'].includes(dimension)?dimension:'fact';
// A custom placement in another space is preserved unless explicitly reclassified.
export function dimensionPlacements(
  placements: Array<{spaceId:string;memoryType?:string;id?:string}>,
  dimensions: KnowledgeDimension[], fallback: string,
  replacedDimensions?: KnowledgeDimension[], replaceIds?: string[],
) {
  const unique=new Map<string,{spaceId:string;memoryType:string}>();
  for(const {spaceId,memoryType:input,id} of placements) {
    const memoryType=input??fallback;
    const expand = (id && replaceIds?.includes(id)) || replacedDimensions?.includes(memoryType)
      || (dimensions.length>1 && dimensions.includes(memoryType));
    for(const type of expand?dimensions:[memoryType])
      unique.set(JSON.stringify([spaceId,type]),{spaceId,memoryType:type});
  }
  return [...unique.values()];
}
