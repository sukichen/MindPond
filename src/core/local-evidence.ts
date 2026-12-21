export type RecallCard={
  summary:string; basis:string;
  details?:{ref:string;topic:string;basis:string;turn?:number;similarity?:number}[];
};

const normalize=(s:string)=>s.normalize('NFKC').toLowerCase();
const filler=/^(the|was|were|what|when|where|which|how|who|many|much|have|has|had|did|does|for|and|that|with|from|this|can|are|you|your|our|my|of|an|is|as|am|in|at|to|it|on|do|me|的|了|是|我|在|有|什么|怎么|多少|哪些)$/u;
const words=/\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{N}])+/gu;
const plural=(s:string)=>/^[a-z]{3,}[a-rt-z]s$/.test(s)?s.slice(0,-1):s;
function terms(text:string){
  const tokens=new Set<string>();
  for(const m of normalize(text).matchAll(words)){
    const word=m[0];
    if(filler.test(word))continue;
    if(/^\p{Script=Han}/u.test(word)){
      const chars=Array.from(word);
      if(chars.length===1)tokens.add(word);
      for(let i=1;i<chars.length&&tokens.size<48;i++){
        const pair=chars[i-1]+chars[i];
        if(!filler.test(pair))tokens.add(pair);
      }
    }else if(word.length>1||/\d/.test(word))tokens.add(plural(word));
    if(tokens.size>=48)break;
  }
  return [...tokens];
}

/** Rank within a single authorized original. A matching topic can locate
 * a differently worded answer. Only verbatim text may become evidence. */
export function localEvidence(content:string,card:RecallCard,query:string){
  const keys=terms(query);
  const frequencies=keys.map(()=>0);
  const matches=(text:string)=>{
    const s=normalize(text);
    const tokens=new Set(Array.from(s.matchAll(words),m=>plural(m[0])));
    const hits:number[]=[];
    for(let i=0;i<keys.length;i++){
      const k=keys[i];
      if(/^\p{Script=Han}/u.test(k)?s.includes(k):tokens.has(k))hits.push(i);
    }
    return hits;
  };
  const candidates=new Map<string,{hits:number[];boost:number;direct:boolean}>();
  let sentences=0;
  // For first-person questions, prefer the author's own statement over a
  // suggestion in an explicitly labelled transcript. Never exclude either.
  const personal=/\b(i|me|my|we|our)\b|我/iu.test(query);
  if(keys.length)for(const line of content.split(/[\r\n]+/u)){
    const direct=personal&&/^\s*(?:user|用户|本人)\s*[:：]/iu.test(line);
    for(const part of line.split(/(?<=[。！？])|(?<=[.!?])\s+/u)){
      const quote=part.trim();
      if(!quote||quote.length>500)continue;
      sentences++;
      const hits=matches(quote);
      for(const i of hits)frequencies[i]++;
      if(hits.length&&!card.summary.includes(quote))
        candidates.set(quote,{hits,boost:0,direct:direct||!!candidates.get(quote)?.direct});
    }
  }
  const weights=frequencies.map(n=>1+Math.log((sentences+1)/(n+1)));
  const score=(hits:number[])=>hits.reduce((s,i)=>s+weights[i],0);
  const topics=[];
  for(const {ref,topic,basis,similarity} of card.details??[]){
    const labels=matches(topic),hits=matches(basis);
    const signal=score(labels)+(similarity??0);
    if(signal)topics.push({ref,topic,signal});
    if((signal||hits.length)&&!card.summary.includes(basis)){
      const existing=candidates.get(basis);
      const boost=Math.max(0.75*score(labels.filter(i=>!hits.includes(i)))+(similarity??0),existing?.boost??0);
      candidates.set(basis,{hits,boost,direct:existing?.direct??false});
    }
  }
  const ranked=Array.from(candidates,([quote,{hits,boost,direct}])=>{
    const detail=/\d|不|未|仅|除非|禁止|例外|\b(?:never|not|only|except|unless|without|instead)\b/iu.test(quote);
    return {quote,rank:(score(hits)+boost)*(direct?1.55:1)+(detail?1.5:0)};
  }).sort((a,b)=>b.rank-a.rank);
  const evidence:string[]=[];
  for(const {quote,rank} of ranked){
    if(rank<ranked[0].rank*0.42)break;
    if(!evidence.some(s=>s.includes(quote)||quote.includes(s)))evidence.push(quote);
    if(evidence.length===2)break;
  }
  const details=topics.sort((a,b)=>b.signal-a.signal).slice(0,1).map(({ref,topic})=>({ref,topic}));
  return {evidence,details};
}

/** Extract exact, bounded passages when a caller explicitly requests them.
 * Keep nearby qualifications and the original attribution on short lines. */
export function originalPassages(content:string,query:string){
  const {evidence}=localEvidence(content,{summary:'',basis:''},query);
  const quotes:string[]=[];
  const heading=content.split(/[\r\n]/,1)[0].trim();
  if(heading.length<=96 && /\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}/u.test(heading))quotes.push(heading);
  for(const sentence of evidence){
    const at=content.indexOf(sentence);
    if(at<0)continue;
    const end=content.indexOf('\n',at+sentence.length);
    const line=content.slice(content.lastIndexOf('\n',at-1)+1,end<0?undefined:end).trim();
    const quote=line.length<=430?line:sentence;
    if(!quotes.some(s=>s.includes(quote)))quotes.push(quote);
  }
  if(!quotes.length&&heading&&heading.length<=240)quotes.push(heading);
  return quotes;
}
