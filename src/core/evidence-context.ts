import {z} from 'zod';
import type {AssociationEvidence, MemoryAssociation} from './graph-memory.js';
import {MindPondError} from './errors.js';

export const relationSchema=z.enum(['updates','supersedes','exception','prerequisite','complements','contradicts'])
  .describe('A relative to B. On save A is the new memory. Only label a checked relationship.').optional();
export type Relation=NonNullable<z.infer<typeof relationSchema>>;
export type LinkNote={relation:Relation;direction:'outgoing'|'incoming'|'mutual';context?:string;checkContext?:true};
export const asOfSchema=z.iso.date().optional().describe('Compare explicit source windows on YYYY-MM-DD. Does not filter or reconstruct history.');
export const timeFields=z.object({
  observedAt:z.iso.date().optional(),effectiveFrom:z.iso.date().optional(),
  effectiveUntil:z.iso.date().optional().describe('Exclusive end date (YYYY-MM-DD).'),
  lastVerifiedAt:z.iso.date().optional(),
});
export type SourceDates=z.infer<typeof timeFields>;

export function sourceDates(ref:unknown):SourceDates{
  if(!ref || typeof ref!=='object' || !('observedAt' in ref || 'effectiveFrom' in ref || 'effectiveUntil' in ref || 'lastVerifiedAt' in ref))return {};
  const dates=timeFields.safeParse(ref);
  if(!dates.success)throw new MindPondError('invalid_input','Use YYYY-MM-DD for known source dates. Omit unknown dates.');
  const {effectiveFrom,effectiveUntil}=dates.data;
  if(effectiveFrom&&effectiveUntil&&effectiveFrom>=effectiveUntil)
    throw new MindPondError('invalid_input','effectiveUntil is exclusive and must be later than effectiveFrom.');
  return dates.data;
}

export function sourceWindows(refs:SourceDates[]|undefined,asOf:string){
  const windows=refs?.flatMap(({effectiveFrom,effectiveUntil},index)=>{
    if(!effectiveFrom&&!effectiveUntil)return [];
    const status=effectiveFrom&&asOf<effectiveFrom?'before_start':
      effectiveUntil&&asOf>=effectiveUntil?'elapsed':'within_window';
    return [{index,status}];
  });
  return windows?.length?{asOf,windows}:undefined;
}

export function relativeRelations(edge:MemoryAssociation,id:string){
  if(!edge.relations?.length)return {};
  if(edge.memoryA?.id===id)return {relations:edge.relations};
  return {relations:edge.relations.map((n):LinkNote=>({...n,
    direction:n.direction==='incoming'?'outgoing':n.direction==='outgoing'?'incoming':'mutual'}))};
}

// Never truncate a condition: a lost qualification can reverse its meaning.
function mergeNote(existing:LinkNote,note:LinkNote){
  if(existing.context!==note.context||note.checkContext){
    delete existing.context;
    existing.checkContext=true;
  }
}

// A review certifies the versions, never a reversal of the original statement.
// If consolidation replaced an endpoint, a new typed assertion is needed.
export function linkNotes(evidence:AssociationEvidence[],own:string,other:string,versions:Map<unknown,unknown>){
  const notes=new Map<string,LinkNote>();
  for(const e of evidence){
    if(!e.relation||e.review?.decision==='retire')continue;
    if(!(e.memberAId===own&&e.memberBId===other||e.memberBId===own&&e.memberAId===other))continue;
    const proof=e.review??e;
    if(versions.get(proof.memberAId)!==proof.versionA||versions.get(proof.memberBId)!==proof.versionB)continue;
    const direction=e.relation==='complements'||e.relation==='contradicts'?'mutual':e.memberAId===own?'outgoing':'incoming';
    const note:LinkNote={relation:e.relation,direction,
      ...(e.context&&e.context.length<=120?{context:e.context}:{checkContext:true})};
    const key=e.relation+direction;
    const existing=notes.get(key);
    if(existing)mergeNote(existing,note);
    else notes.set(key,note);
  }
  return [...notes.values()];
}
