import {conversationKey,topicMentions} from './conversation-memory.js';
import type {RecallCard} from './local-evidence.js';
import type {Passage} from './conversation-ranking.js';

// Match whole names rather than prefixes of other identifiers. A topic is
// only an index entry. Even an exact match must lead to one original passage.
export function topicPassages(query:string,groups:readonly {parts:Passage[];date?:string}[],
  cards:readonly (RecallCard|undefined)[]){
  const mentions=topicMentions(conversationKey(query));
  const labels=new Map<number,string>();
  let offset=0;
  for(const [source,{parts,date}] of groups.entries()){
    const unique=new Map<string,{index:number;topic:string}|null>();
    for(const {topic,basis,turn} of cards[source]?.details??[]){
      const key=conversationKey(topic);
      if(!mentions(key)||unique.get(key)===null)continue;
      // Transcript continuation lines are indented in storage. Require
      // original spelling and a single containing passage, not fuzzy text.
      const excerpt=date?basis.replace(/\n  /g,'\n'):basis;
      const matches=(p:Passage)=>(turn===undefined||!!date&&p.turn===turn)&&p.text.includes(excerpt);
      const index=excerpt?parts.findIndex(matches):-1;
      const prior=unique.get(key);
      if(index<0||parts.some((p,i)=>i!==index&&matches(p))||
        (prior&&prior.index!==index)){
        unique.set(key,null);
      }else unique.set(key,{index,topic});
    }
    for(const match of unique.values()){
      if(!match)continue;
      const index=offset+match.index;
      // Multiple labels for the same passage cast a single vote.
      if(!labels.has(index))labels.set(index,match.topic);
    }
    offset+=parts.length;
  }
  return labels;
}
