import type { Database } from 'sqlite';
import type { MemoryNode, MemoryMembership } from './graph-memory.js';
import { degreeNeighbours } from './association-degree.js';
import { semanticKeys } from './semantic-factors.js';

type Text = Pick<MemoryNode,'content'|'tags'>;
export type ReviewMember = {membership:MemoryMembership;memory:MemoryNode};
export type LinkCheck = (a:string,b:string)=>Promise<void>;
export interface LinkCandidate {
  memoryAId:string; memoryBId:string; memberAId:string; memberBId:string; shared:string[];
}

const technical = (s:string) => /[a-z]/.test(s) && /[\d_./-]/.test(s) && s.length>=4;
const generic = new Set(['memory','mindpond','project','should','using','used','only','after','before','then','must','need','also','that','可以','需要','使用','记忆','问题','处理','当前','我们']);
function keys(text:Text) {
  const terms = new Set(semanticKeys(text.content,[],24));
  // Chinese prose need not contain spaces or the same sentence boundaries.
  for (const [run] of text.content.matchAll(/[\u3400-\u9fff]{3,}/g)) {
    for (let i=0;i+3<=run.length && terms.size<64;i++) terms.add(run.slice(i,i+3));
    if (terms.size>=64) break;
  }
  return [...terms].filter(t=>!generic.has(t) && t.length<=48);
}

export function reviewQuery(text:Text) {
  return [...keys(text).slice(0,12),...text.tags.slice(0,3)].join(' ');
}

const priority=(shared:string[])=>shared.length+(shared.some(technical)?3:0);

function overlap(a:string[],b:string[]) {
  const other = new Set(b);
  const matches:string[]=[];
  for (const word of a.filter(t=>other.has(t)).sort((x,y)=>Number(technical(y))-Number(technical(x)) || y.length-x.length)) {
    if (matches.some(t=>t.includes(word))) continue;
    matches.push(word);
    if (matches.length===3) break;
  }
  // Labels alone are not a basis for a link. These are inspection leads only.
  return matches.length>=2 || matches.some(technical) ? matches : [];
}

/** Look ahead inside the already eligible queue, never outside its watermark.
 * Keep the oldest due member first, then bring likely partners into this batch. */
export function reviewBatch<T extends {candidate_content:string}>(rows:T[],size:number) {
  if (rows.length<=size || size<=1) return rows.slice(0,size);
  const terms=(row:T)=>keys({content:row.candidate_content,tags:[]});
  const seed=terms(rows[0]);
  const others=rows.slice(1).map(row=>{
    const shared=overlap(seed,terms(row));
    return {row,score:priority(shared)};
  });
  return [rows[0],...others.sort((a,b)=>b.score-a.score).slice(0,size-1).map(item=>item.row)];
}

/** Advisory pairs only. Count all placements on both endpoints and reserve
 * slots within this suggestion list. A subsequent write repeats all checks. */
export async function linkCandidates(db:Database, cap:number, members:ReviewMember[],
    check?:LinkCheck, focusId?:string):Promise<LinkCandidate[]> {
  const entries=members.filter(m=>m.membership.active && !m.memory.supersededBy &&
    !m.memory.quarantined && m.memory.layer!=='L0' && m.memory.kind!=='event');
  const terms=new Map<string,string[]>();
  for (const {memory} of entries) if (!terms.has(memory.id)) terms.set(memory.id,keys(memory));
  const pairs:LinkCandidate[]=[];
  for (const [i,a] of entries.entries()) {
    if (focusId && a.memory.id!==focusId) continue;
    for (const b of entries.slice(i+1)) {
      if (a.memory.id===b.memory.id || a.memory.domain.kind!==b.memory.domain.kind ||
          a.memory.domain.id!==b.memory.domain.id || a.membership.spaceId!==b.membership.spaceId ||
          a.membership.memoryType!==b.membership.memoryType) continue;
      const shared=overlap(terms.get(a.memory.id)!,terms.get(b.memory.id)!);
      if (shared.length) pairs.push({memoryAId:a.memory.id,memoryBId:b.memory.id,
        memberAId:a.membership.id,memberBId:b.membership.id,shared});
    }
  }
  const neighbors=new Map<string,Set<string>>();
  async function slots(id:string) {
    if (!neighbors.has(id)) neighbors.set(id,new Set((await degreeNeighbours(db,id)).map(n=>n.neighbour)));
    return neighbors.get(id)!;
  }
  const result:LinkCandidate[]=[];
  for (const pair of pairs.sort((a,b)=>priority(b.shared)-priority(a.shared))) {
    const {memoryAId:a,memoryBId:b}=pair;
    const left=await slots(a);
    if (left.size>=cap || left.has(b)) continue;
    const right=await slots(b);
    if (right.size>=cap || right.has(a)) continue;
    try { await check?.(a,b); } catch { continue; }
    left.add(b); right.add(a);
    result.push(pair);
    if (result.length===3) break;
  }
  return result;
}
