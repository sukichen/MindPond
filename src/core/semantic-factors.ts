import {createHash} from 'node:crypto';

/** Index original text, without a lossy token decode/encode round trip. */
export function documentWindows(text:string, tokenizer:any):string[] {
  const chars=Array.from(text);
  const cap=Math.min(512,Number(tokenizer.model_max_length)||512);
  const fits=(a:number,b:number)=>tokenizer(chars.slice(a,b).join(''),{truncation:false}).input_ids.data.length<=cap;
  if(chars.length<=cap-2 && fits(0,chars.length))return [text];
  const windows:string[]=[];
  let start=0;
  while(start<chars.length){
    let end=Math.min(chars.length,start+Math.max(1,cap*3));
    while(!fits(start,end)){
      if(end-start<=1)throw Error('embedding_window_too_small');
      end=start+Math.floor((end-start)*.65);
    }
    if(end<chars.length){
      const boundary=chars.slice(start,end).join('').match(/[\n。！？.!?]\s*[^。！？.!?\n]{0,72}$/u);
      if(boundary){
        const cut=end-Array.from(boundary[0]).length+1;
        if(cut-start>(end-start)*.7 && fits(start,cut))end=cut;
      }
    }
    windows.push(chars.slice(start,end).join(''));
    if(end===chars.length)break;
    start=end-Math.min(48,Math.floor((end-start)/5));
  }
  return windows;
}

const stop=new Set('with that from this they into then will your what when which have about been were there their where would could how the and for you are can not was'.split(' '));
export function semanticKeys(text:string,tags:string[]=[],limit=4){
  const scores=new Map<string,number>();
  const add=(key:string,bonus:number)=>{
    const k=key.trim().toLowerCase();
    if(k.length<2||k.length>64||stop.has(k)||/^\d+$/.test(k))return;
    scores.set(k,Math.max(bonus,Math.min(bonus+2,(scores.get(k)??0)+.35)));
  };
  for(const tag of tags.slice(0,2))add(tag,5);
  for(const match of text.matchAll(/[a-zA-Z][\w./+-]{1,63}|[\u3400-\u9fff]{2,}/gu)){
    const word=match[0].replace(/[./-]+$/,'');
    if(/^[\u3400-\u9fff]/u.test(word)){
      if(word.length<=10)add(word,2.8);
      else for(let i=0;i+4<=word.length;i+=2)add(word.slice(i,i+4),1);
    }else{
      if(word.length>=4||/[A-Z\d]/.test(word))add(word,/[0-9_./-]|[A-Z].*[A-Z]/.test(word)?4:1.4);
    }
  }
  for(const m of text.matchAll(/["“「'‘]([^"”」'’\n]{3,48})["”」'’]|\b([A-Z][a-zA-Z0-9_-]+ [A-Z][a-zA-Z0-9_-]+)\b/g))add(m[1]??m[2],3.6);
  return [...scores].sort((a,b)=>b[1]-a[1]).slice(0,limit).map(([k])=>k);
}

export const vectorKey=(kind:string,text:string)=>createHash('sha256').update(kind+'\0'+text).digest('hex');
export function packVector(v:number[],dimensions:number){
  if(v.length!==dimensions||v.some(x=>!Number.isFinite(x)))throw Error('incomplete_semantic_vector');
  const peak=v.reduce((p,x)=>Math.max(p,Math.abs(x)),0);
  if(!peak)throw Error('empty_semantic_vector');
  return Buffer.from(Int8Array.from(v,x=>Math.round(127*x/peak)).buffer);
}
export function unpackVector(v:Buffer){
  const values=new Int8Array(v.buffer,v.byteOffset,v.byteLength);
  let sum=0;
  for(const x of values)sum+=x*x;
  const norm=Math.sqrt(sum)||1;
  return Float32Array.from(values,x=>x/norm);
}
export function similarity(q:ArrayLike<number>,v:Float32Array){
  let s=0;
  for(let i=0;i<v.length;i++)s+=v[i]*q[i];
  return s;
}

/** Experimental soft membership, bounded to a handful of keyword directions. */
export function projection(q:number[],vectors:Float32Array[]){
  const basis:Float32Array[]=[];
  let score=0;
  for(const vector of vectors){
    const residual=vector.slice();
    for(const b of basis){
      const w=similarity(b,residual);
      for(let i=0;i<b.length;i++)residual[i]-=w*b[i];
    }
    const norm=Math.sqrt(similarity(residual,residual));
    if(norm<.01)continue;
    for(let i=0;i<residual.length;i++)residual[i]/=norm;
    basis.push(residual);
    score+=similarity(q,residual)**2;
  }
  return Math.min(1,Math.sqrt(score));
}
