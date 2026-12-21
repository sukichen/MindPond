import {validateContextBudget} from './context-assembly.js';
import {MindPondError} from './errors.js';
import type {ConversationTopic,ConversationQuote} from './conversation-ranking.js';

export type ConversationDirectoryRow=[
  position:number,
  date:string|null,
  topic:string|null,
  role?:ConversationQuote['role'],
  sample?:string,
  userContext?:string,
];

/** Optional host-side format for a separate ranking call. It never sends a
 * request. The reply can name only positions in this snapshot, not global
 * memory ids, content or arbitrary search instructions. */
export function prepareConversationDirectory(topics:readonly ConversationTopic[],budget=30000){
  validateContextBudget(budget);
  const slots=topics.map(t=>t.index);
  if(slots.length>100||new Set(slots).size!==slots.length||
     Array.from(slots).some(i=>!Number.isInteger(i)||i<0||i>=100))
    throw new MindPondError('invalid_input','Expected unique indices from a conversation review.');
  const rows:ConversationDirectoryRow[]=topics.map((t,i)=>[i,t.date??null,t.topic??null]);
  const bytes=(value:unknown)=>Buffer.byteLength(JSON.stringify(value));
  let used=bytes(rows);
  if(used>budget)
    throw new MindPondError('material_over_budget','Reduce the number of topics or raise the review directory budget.');
  function fit(i:number,row:ConversationDirectoryRow){
    const delta=bytes(row)-bytes(rows[i]);
    if(used+delta>budget)return;
    rows[i]=row;
    used+=delta;
  }
  // Keep all headings. Give each source its cheaper complete quote first.
  // In relevance order upgrade these short rows to include both quotes,
  // restoring the primary match's role and retaining the user's own words.
  const complete=new Map<number,ConversationDirectoryRow>();
  for(const [i,{quote,context}] of topics.entries()){
    const sample=(q:ConversationQuote):ConversationDirectoryRow=>[i,rows[i][1],rows[i][2],q.role,q.text];
    const primary=sample(quote);
    if(context?.role!=='user'){
      fit(i,primary);
      continue;
    }
    const alternate=sample(context);
    fit(i,bytes(primary)<=bytes(alternate)?primary:alternate);
    complete.set(i,[i,rows[i][1],rows[i][2],quote.role,quote.text,context.text]);
  }
  for(const [i,row] of complete)fit(i,row);
  function resolve(positions:readonly number[]){
    if(!Array.isArray(positions)||positions.length>10||new Set(positions).size!==positions.length||
        Array.from(positions).some(i=>!Number.isInteger(i)||i<0||i>=slots.length))
      throw new MindPondError('invalid_input','Expected up to ten distinct directory positions.');
    return positions.map(i=>slots[i]);
  }
  return {rows,resolve,contextBudget:{unit:'utf8_bytes' as const,limit:budget,used}};
}
