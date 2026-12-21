/** Rank passages within authorized memories. A long transcript gets one
 * vote per channel, irrespective of how many snippets match. */
import {passages,parseConversation} from './conversation-memory.js';
import type {SearchResult} from './graph-memory.js';
import {MindPondError} from './errors.js';
import type {RecallCard} from './local-evidence.js';
import {lexicalScores} from './conversation-lexical.js';
import {topicPassages} from './conversation-topics.js';
import type {ConversationReadRow} from './conversation-inspection.js';

export type ConversationTopic={
  index:number;
  date?:string;
  topic?:string;
  quote:ConversationQuote;
  derived?:boolean;
  /** An additional user excerpt from the same record. */
  context?:ConversationQuote;
};
export type ConversationModels = {
  /** Optional local callbacks supplied by the trusted SDK host.
   * Embeddings must be from a single space. Scores increase with relevance. */
  embed?:(texts:string[])=>Promise<readonly ArrayLike<number>[]>;
  rerank?:(query:string,texts:string[])=>Promise<readonly number[]>;
  /** Return relevant directory indices, most relevant first. A callback
   * can affect rank but cannot supply new text or choose a database ID. */
  review?:(query:string,topics:ConversationTopic[])=>Promise<readonly number[]>;
  /** Optional second look at original passages across the scoped candidates.
   * Return distinct row positions to open, most helpful first. */
  inspect?:(query:string,rows:ConversationReadRow[])=>Promise<readonly number[]>;
};
export type ConversationQuote={turn:number; role:'user'|'assistant'|'note'; text:string};
export type ConversationEvidence={id:string; date?:string; quotes:ConversationQuote[];
  viaProfile?:{membershipId:string;hops:number;freshness:'checked'|'unknown'};
  profile?:{membershipId?:string;revision?:number;freshness:'checked'|'unknown'|'needs_review'}};
export type Passage=ConversationQuote & {source:number; position:number; rawStart?:number};
type Channel='lexical'|'dense'|'crossEncoder'|'topics'|'review'|'inspect';

function cosine(a:ArrayLike<number>,b:ArrayLike<number>){
  if(!Number.isInteger(a.length)||a.length!==b.length||a.length<1||a.length>8192)throw Error('embedding_dimensions');
  let dot=0,aa=0,bb=0;
  for(let i=0;i<a.length;i++){
    const x=a[i],y=b[i];
    if(!Number.isFinite(x)||!Number.isFinite(y))throw Error('invalid_embedding');
    dot+=x*y;aa+=x*x;bb+=y*y;
  }
  const value=dot/Math.sqrt(aa*bb);
  if(!Number.isFinite(value))throw Error('invalid_embedding');
  return value;
}

function descending(scores:number[],floor=-Infinity){
  return scores.map((_,i)=>i).filter(i=>scores[i]>floor).sort((a,b)=>scores[b]-scores[a]||a-b);
}
function chunkSource(hit:SearchResult,source:number){
  const chat=hit.node.profiles?.length?undefined:parseConversation(hit.node.content);
  const turns=chat?.turns??[{role:'note' as const,content:hit.node.content}];
  const parts:Passage[]=[];
  for(const [turn,t] of turns.entries()){
    let cursor=chat?.positions[turn].start??0;
    for(const text of passages(t.content,800)){
      const stored=chat?text.replace(/\n/g,'\n  '):text;
      const rawStart=hit.node.content.indexOf(stored,cursor);
      if(rawStart<0||rawStart+stored.length>(chat?.positions[turn].end??hit.node.content.length))
        throw new MindPondError('stale_version','Conversation passage does not match its source turn.');
      cursor=rawStart+stored.length;
      parts.push({source,turn,role:t.role,text,position:parts.length,rawStart});
    }
  }
  return {date:chat?.date,parts};
}

// Reciprocal rank fusion uses the same constant and one vote per source
// in every channel. Raw scores from different models are not comparable.
const vote=(zeroBasedRank:number)=>1/(60+zeroBasedRank+1);
function fusePassages(order:number[],parts:Passage[],importance:number[],scores:number[]){
  const seen=new Set<number>();
  for(const [rank,i] of order.entries()){
    importance[i]+=vote(rank);
    const {source}=parts[i];
    if(!seen.has(source)){
      scores[source]+=vote(seen.size);
      seen.add(source);
    }
  }
}

// Rerank at most one hundred pairs. Reserve a slot for each candidate's
// best passage before spending the remaining budget on extra passages.
function selectPairs(parts:Passage[],importance:number[]){
  const seen=new Set<number>();
  const first:number[]=[],extra:number[]=[];
  for(const i of descending(importance,0)){
    const {source}=parts[i];
    (seen.has(source)?extra:first).push(i);
    seen.add(source);
  }
  return first.concat(extra).slice(0,100);
}

export async function rankConversation(query:string,hits:SearchResult[],models:ConversationModels,cards:Map<string,RecallCard>,
  beforeModel?:()=>Promise<void>){
  if(hits.length>100||hits.reduce((n,h)=>n+h.node.content.length,0)>8_000_000)
    throw new MindPondError('material_over_budget','Reduce the conversation candidate limit or narrow the space.');
  const groups=hits.map(chunkSource);
  const parts=groups.flatMap(g=>g.parts);
  if(parts.length>16384)
    throw new MindPondError('material_over_budget','Reduce the conversation candidate limit or narrow the space.');
  const dates=groups.map(g=>g.date);
  const cueCards=hits.map(h=>cards.get(h.node.id));
  const titles=cueCards.map(card=>card?.details?.[0]?.topic);
  const recent=hits.map(h=>!!h.routes?.includes('recentConversation'));
  // A new graph lead can earn relevance on its original words. The link
  // itself supplies no prior vote when an inspector reviews relationships.
  const unranked=hits.map((h,i)=>recent[i]||!!h.routes?.includes('associationLead'));
  const scores=hits.map((_,i)=>unranked[i]?0:vote(i));
  const importance=parts.map(()=>0);
  const channels:Channel[]=['lexical'],failed:Channel[]=[];
  const lexical=lexicalScores(query,parts,unranked.some(Boolean));
  fusePassages(descending(lexical,0),parts,importance,scores);
  let topicOrder:number[]=[];
  if(models.embed&&parts.length){
    // Scope/version errors must propagate instead of becoming model failures.
    await beforeModel?.();
    try{
      const labels=titles.flatMap((title,index)=>title?[{title,index}]:[]);
      const vectors=await models.embed([query,...parts.map(p=>p.text),...labels.map(l=>l.title)]);
      if(vectors.length!==parts.length+labels.length+1)throw Error('embedding_count');
      const dense=parts.map((p,i)=>{
        const score=cosine(vectors[0],vectors[1+i]);
        return unranked[p.source]&&score<=0?-Infinity:score;
      });
      const topics=hits.map(()=>-Infinity);
      for(const [i,{index}] of labels.entries()){
        const score=cosine(vectors[0],vectors[1+parts.length+i]);
        if(!unranked[index]||score>0)topics[index]=score;
      }
      // Commit both channels only after validating every vector.
      topicOrder=descending(topics);
      fusePassages(descending(dense),parts,importance,scores);
      channels.push('dense');
    }catch{failed.push('dense');}
  }
  const ids=models.rerank?selectPairs(parts,importance):[];
  let pairs=0;
  if(models.rerank&&ids.length){
    await beforeModel?.();
    try{
      const values=Array.from(await models.rerank(query,ids.map(i=>parts[i].text)));
      if(values.length!==ids.length||!values.every(Number.isFinite))throw Error('invalid_scores');
      fusePassages(descending(values).map(i=>ids[i]),parts,importance,scores);
      pairs=ids.length;
      channels.push('crossEncoder');
    }catch{failed.push('crossEncoder');}
  }
  if(topicOrder.length){
    for(const [rank,i] of topicOrder.entries())scores[i]+=vote(rank);
    channels.push('topics');
  }
  const local=descending(scores,0);
  // An explicit label can point at a passage with no words in common
  // with the request. Do not give its source a second retrieval vote.
  const named=cards.size?topicPassages(query,groups,cueCards):new Map<number,string>();
  for(const i of named.keys())importance[i]+=vote(0);
  let order=local;
  let seeds:number[]=[];
  if(models.review&&parts.length){
    await beforeModel?.();
    try{
      // Keep original speaker labels. Include even unranked candidates in
      // the scoped review so a reviewer can recognize a paraphrase.
      const ranked=groups.map(()=>[] as number[]);
      for(const i of descending(importance))ranked[parts[i].source].push(i);
      const quote=(i:number):ConversationQuote=>{
        const {turn,role,text}=parts[i];
        return {turn,role,text};
      };
      const records:ConversationTopic[]=[];
      for(const index of descending(scores)){
        const [best,...rest]=ranked[index];
        if(best===undefined)continue;
        const other=rest.find(i=>parts[i].role==='user'&&parts[i].turn!==parts[best].turn);
        records.push({index,date:dates[index],topic:named.get(best)??titles[index],quote:quote(best),
          ...(hits[index].node.profiles?.length?{derived:true}:{}),
          ...(other!==undefined?{context:quote(other)}:{})});
      }
      const valid=new Set(records.map(r=>r.index));
      const votes=await models.review(query,records);
      if(!Array.isArray(votes)||votes.length>10||new Set(votes).size!==votes.length||
          Array.from(votes).some(i=>!Number.isInteger(i)||!valid.has(i)))throw Error('invalid_review');
      // A valid reviewer selects a prefix, with the local ranking filling
      // all unclaimed slots. It cannot add or rewrite an excerpt.
      seeds=Array.from(votes);
      order=[...seeds,...local.filter(i=>!seeds.includes(i))];
      channels.push('review');
    }catch{failed.push('review');}
  }
  return {order,seeds,dates,parts,importance,diagnostics:{channels,failed,passages:parts.length,pairs,
    ...(recent.some(Boolean)?{candidateFallback:'recentConversations' as const}:{})}};
}
