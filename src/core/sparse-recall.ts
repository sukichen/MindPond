/** Query-local statistics only. The caller feeds rows AFTER its visibility filters.
 * A parent contributes once to document frequency, irrespective of window count. */
import type { MemoryNode } from './graph-memory.js';

export function* words(text: string) {
  for (const [span] of text.toLowerCase().matchAll(/[a-z0-9_]{2,}|[\u3400-\u9fff\uf900-\ufaff]{2,}/g)) {
    if (span.charCodeAt(0) < 128) yield span;
    else for (let i = 0; i + 1 < span.length; i++) {
      yield span.slice(i, i + 2);
      if (i + 2 < span.length) yield span.slice(i, i + 3);
    }
  }
}

type Hit = {node:MemoryNode; score:number};
type Summary = {id:string; counts:Uint32Array; length:number};
const WIDTH = 160, STEP = 120;

export class SparseRecall {
  private readonly terms = new Map<string,number>();
  private readonly df: Uint32Array;
  private readonly docs: Summary[] = [];
  private size = 0;
  constructor(tokens: string[]) {
    for (const token of new Set(tokens)) this.terms.set(token,this.terms.size);
    this.df = new Uint32Array(this.terms.size);
  }

  add(id: string, text: string, accepted: boolean) {
    const counts = new Uint32Array(this.terms.size);
    let length = 0, unique = 0;
    for (const word of words(text)) {
      length++;
      const i = this.terms.get(word);
      if (i !== undefined && counts[i]++ === 0) unique++;
    }
    if (!unique || (!accepted && unique < 2)) return;
    this.size += length;
    for (let i = 0; i < counts.length; i++) if (counts[i]) this.df[i]++;
    this.docs.push({id,counts,length});
  }

  async rank(legacy: Hit[], limit: number, fetch: (ids:string[])=>Promise<MemoryNode[]>): Promise<Hit[]> {
    if (this.docs.length < 2) return legacy.slice(0,limit);
    const mean = this.size / this.docs.length;
    const idf = Array.from(this.df, n => Math.log((this.docs.length + 1) / (n + .5)));
    function bm(counts:Uint32Array, length:number, avg:number) {
      const norm = 1.2 * (.25 + .75 * length / avg);
      let sum = 0;
      for (let i=0;i<counts.length;i++) if (counts[i]) sum += idf[i]*2.2*counts[i]/(counts[i]+norm);
      return sum;
    }
    // The BM25 shortlist is independent of the old coverage threshold. Only
    // compact counts survive paging. Re-read missing finalists in scope.
    const whole = this.docs.map(d=>({id:d.id, score:bm(d.counts,d.length,mean)}))
      .sort((a,b)=>b.score-a.score || a.id.localeCompare(b.id)).slice(0,Math.max(40,limit));
    const nodes = new Map(legacy.map(h=>[h.node.id,h.node]));
    const missing = whole.map(h=>h.id).filter(id=>!nodes.has(id));
    if (missing.length) for (const node of await fetch(missing)) nodes.set(node.id,node);
    const local = [];
    for (const node of nodes.values()) {
      const tokens = Array.from(words(node.content+' '+node.tags.join(' ')),w=>this.terms.get(w));
      const counts = new Uint32Array(this.terms.size);
      let score = 0;
      for (let start=0;start<tokens.length;start+=STEP) {
        counts.fill(0);
        const end = Math.min(start+WIDTH,tokens.length);
        for (let i=start;i<end;i++) {
          const t=tokens[i];
          if (t!==undefined) counts[t]++;
        }
        score = Math.max(score,bm(counts,end-start,WIDTH));
        if (end===tokens.length) break;
      }
      if (score) local.push({id:node.id,score});
    }
    const combined = new Map<string,number>();
    for (const list of [whole,local.sort((a,b)=>b.score-a.score || a.id.localeCompare(b.id))]) {
      let rank = 1;
      list.forEach(({id,score},i)=>{
        if (i && score !== list[i-1].score) rank=i+1;
        combined.set(id,(combined.get(id)??0)+1/(10+rank));
      });
    }
    // Keep fallback spellings, substring matches and importance as tie-breakers.
    const prior = new Map(legacy.map(h=>[h.node.id,h.score]));
    return [...nodes.values()].map(node=>({node,score:(combined.get(node.id)??0)*5.5,
      prior:prior.get(node.id)??0})).sort((a,b)=>b.score-a.score || b.prior-a.prior ||
        a.node.id.localeCompare(b.node.id)).slice(0,limit).map(({node,score})=>({node,score}));
  }
}
