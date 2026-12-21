import {lexicalScores} from './conversation-lexical.js';
import type {ConversationModels,ConversationQuote,rankConversation} from './conversation-ranking.js';

/** Temporary coordinates in one review. No node IDs or generated text. */
export type ConversationReadRow=[
  position:number, record:number, date:string|null, turn:number,
  role:ConversationQuote['role'], text:string,
];

type Ranked=Awaited<ReturnType<typeof rankConversation>>;
type InspectionWindow={shown:number;bytes:number;limit:number;skipped?:'noNewEvidence';viaAssociation?:number};

/** Give the host two ways to discover evidence before the final source limit:
 * the original query and terms in a promising passage. Threads reached by
 * following a clue still have to be selected on their actual text. */
export function prepareInspection(ranked:Ranked,budget:number,peers?:number[][],canAdd?:(index:number)=>boolean) {
  const {parts,dates,importance,order,seeds}=ranked;
  const groups=dates.map(()=>[] as number[]);
  const byScore=parts.map((_,i)=>i).sort((a,b)=>importance[b]-importance[a]||a-b);
  for(const i of byScore)groups[parts[i].source].push(i);
  const primary=groups.map(g=>g.filter(i=>parts[i].role!=='assistant'));
  const leads=seeds.length?seeds:order.slice(0,1);
  const clues=leads.map(s=>parts[groups[s][0]]?.text).filter(Boolean);
  const rows:ConversationReadRow[]=[],indices:number[]=[];
  const shown=new Set<number>(),records=new Map<number,number>();
  let used=2;
  const add=(i:number,cap=budget)=>{
    if(shown.has(i))return;
    const p=parts[i],record=records.get(p.source)??records.size;
    const row:ConversationReadRow=[rows.length,record,dates[p.source]??null,p.turn,p.role,p.text];
    const delta=Buffer.byteLength(JSON.stringify(row))+(rows.length?1:0);
    if(used+delta>cap)return;
    used+=delta;
    shown.add(i);
    records.set(p.source,record);
    rows.push(row);indices.push(i);
  };
  // Do not spend the entire window on the longest seed. Reserve room for
  // independent and linked records. Never truncate a quote to fit.
  for(const s of leads)if(groups[s].length)add(groups[s][0]);
  const roundRobin=leads.flatMap(s=>primary[s].map((i,n)=>({n,i}))).sort((a,b)=>a.n-b.n);
  for(const {i} of roundRobin)add(i,Math.floor(budget/2));
  // A retrieved name or identifier can lead to a record with no words in
  // common with the question. This is a transient local lookup, not an edge.
  const linked:number[]=[];
  if(clues.length){
    const scores=lexicalScores(clues.join('\n'),parts);
    const seen=new Set(leads);
    const related=byScore.filter(i=>scores[i]>0).sort((a,b)=>scores[b]-scores[a]);
    for(const i of related){
      const s=parts[i].source;
      if(!seen.has(s)){linked.push(i);seen.add(s);}
    }
  }
  // Interleave a new passage from each supported neighbor with independent
  // leads. A graph link can put an original in front of the reviewer. It
  // never gets a ranking vote or a place in the answer on its own.
  const candidates:number[]=[];
  if(peers){
    const paired=new Set(leads);
    for(const {s} of leads.flatMap(a=>peers[a].map((s,n)=>({s,n}))).sort((a,b)=>a.n-b.n)){
      if(paired.has(s))continue;
      paired.add(s);
      const i=groups[s].find(j=>!canAdd||canAdd(j));
      if(i!==undefined)candidates.push(i);
    }
  }
  let viaAssociation=0;
  const direct=order.filter(s=>!leads.includes(s)&&groups[s].length);
  for(let n=0;n<Math.max(linked.length,direct.length,candidates.length);n++){
    if(n<direct.length)add(groups[direct[n]][0]);
    if(n<candidates.length){
      const before=rows.length;
      add(candidates[n]);
      if(rows.length>before)viaAssociation++;
    }
    if(n<linked.length)add(linked[n]);
  }
  for(const {i} of roundRobin)add(i);
  for(const i of byScore)if(importance[i]>0)add(i);
  return {rows,indices,used,viaAssociation};
}

export async function inspectPassages(query:string,ranked:Ranked,budget:number,
  inspect:NonNullable<ConversationModels['inspect']>,beforeModel?:()=>Promise<void>,
  canAdd?:(index:number)=>boolean,peers?:number[][]){
  const skipped={window:{shown:0,bytes:0,limit:budget,skipped:'noNewEvidence' as const},picks:[]};
  if(canAdd&&!ranked.parts.some((_,i)=>canAdd(i)))return skipped;
  const {rows,indices,used,viaAssociation}=prepareInspection(ranked,budget,peers,canAdd);
  // Additive inspection never changes a brief without a new, fitting
  // passage. When a selection could help, keep the entire panel intact.
  if(canAdd&&indices.length&&!indices.some(canAdd))return skipped;
  const window:InspectionWindow={shown:indices.length,bytes:used,limit:budget,...(viaAssociation?{viaAssociation}:{})};
  if(!rows.length)return {window,picks:[]};
  // A revoked scope is not a recoverable model failure.
  await beforeModel?.();
  try{
    const positions=await inspect(query,rows);
    if(!Array.isArray(positions)||positions.length>indices.length)throw Error('invalid_positions');
    const selected=Array.from(positions);
    if(new Set(selected).size!==selected.length||
      selected.some(i=>!Number.isInteger(i)||i<0||i>=indices.length))throw Error('invalid_positions');
    ranked.diagnostics.channels.push('inspect');
    return {window,picks:selected.map(i=>indices[i])};
  }catch{
    ranked.diagnostics.failed.push('inspect');
    return {window,picks:[]};
  }
}
