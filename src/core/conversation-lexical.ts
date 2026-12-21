type Document={source:number;text:string};

// Punctuation splits tokens. Retain overlapping Han bigrams without assuming
// that whitespace delimits words. The same tokenizer runs on both sides.
function terms(text:string){
  const tokens:string[]=[];
  for(const [word] of text.normalize('NFKC').toLowerCase()
    .matchAll(/\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{M}\p{N}])+/gu)){
    if(/^\p{Script=Han}/u.test(word)){
      const chars=Array.from(word);
      if(chars.length===1)tokens.push(word);
      for(let i=1;i<chars.length;i++)tokens.push(chars[i-1]+chars[i]);
    }else tokens.push(word);
  }
  return tokens;
}

function trigrams(word:string){
  const grams=new Set<string>();
  // Only fuzzy-match words. Identifiers, amounts and dates need exact digits.
  if(word.length>=4&&word.length<=64&&/^[\p{L}\p{M}]+$/u.test(word)){
    const chars=Array.from(word);
    for(let i=2;i<chars.length;i++)grams.add(chars[i-2]+chars[i-1]+chars[i]);
  }
  return grams;
}

// Map a token to at most one query term. A partial match must share a
// majority of character trigrams (Dice coefficient). Cache within a query.
function matcher(keys:Set<string>){
  const index=new Map<string,string[]>(),sizes=new Map<string,number>();
  for(const key of keys){
    const grams=trigrams(key);
    sizes.set(key,grams.size);
    for(const gram of grams){
      const posting=index.get(gram)??[];
      posting.push(key);
      index.set(gram,posting);
    }
  }
  type Match={key:string;similarity:number};
  const cache=new Map<string,Match|undefined>();
  return (word:string)=>{
    if(keys.has(word))return {key:word,similarity:1};
    if(!index.size||cache.has(word))return cache.get(word);
    const grams=trigrams(word);
    const overlaps=new Map<string,number>();
    for(const gram of grams){
      for(const key of index.get(gram)??[])overlaps.set(key,(overlaps.get(key)??0)+1);
    }
    let best:Match|undefined;
    for(const [key,count] of overlaps){
      const similarity=2*count/(grams.size+sizes.get(key)!);
      if(similarity>(best?.similarity??.5))best={key,similarity};
    }
    if(cache.size<65536)cache.set(word,best);
    return best;
  };
}

/** BM25 with document frequency counted once per source, so a long reply
 * split into many chunks cannot swamp the corpus statistics. No external
 * stop lists or vocabulary. Score a typo in proportion to the match. */
export function lexicalScores(query:string,parts:readonly Document[],unranked=false){
  const keys=new Set(terms(query));
  // A lone letter shared with a multi-word query is insufficient to admit
  // a record on the fallback path after an empty first-stage search.
  if(unranked&&keys.size>1){
    for(const key of keys)if(/^\p{L}$/u.test(key)&&!/^\p{Script=Han}$/u.test(key))keys.delete(key);
  }
  const match=matcher(keys);
  const sources=new Set<number>(),df=new Map<string,Set<number>>();
  let size=0;
  const docs=parts.map(({text,source})=>{
    sources.add(source);
    const tokens=terms(text);
    size+=tokens.length;
    const hits=new Map<string,{count:number;similarity:number}>();
    for(const token of tokens){
      const term=match(token);
      if(!term)continue;
      const {key,similarity}=term;
      const prev=hits.get(key);
      if(prev) {
        prev.count++;
        prev.similarity=Math.max(prev.similarity,similarity);
      }else{
        hits.set(key,{count:1,similarity});
        const ids=df.get(key)??new Set<number>();
        ids.add(source);
        df.set(key,ids);
      }
    }
    return {length:tokens.length,hits};
  });
  const mean=size/Math.max(1,docs.length)||1;
  const k1=1.2,b=.75;
  return docs.map(doc=>{
    let score=0;
    const norm=k1*(1-b+b*doc.length/mean);
    for(const [term,{count,similarity}] of doc.hits){
      const idf=Math.log((sources.size+1)/(df.get(term)!.size+.5));
      score+=idf*similarity*(k1+1)*count/(count+norm);
    }
    return score;
  });
}
