/** Optional offline CPU adapter for the conversation brief. Model files are
 * installed by the operator. It never downloads or persists user data. */
import {createHash} from 'node:crypto';
import {embeddingProfileSchema,embeddingRuntimeSchema} from './embedding-profiles.js';
import {LocalProfileEncoder,profileArtifactDigest} from './profile-embedding.js';
import {localInferenceStatus} from './local-inference.js';
import {MindPondError} from './errors.js';
import type {ConversationModels} from './conversation-ranking.js';

export type LocalConversationModelOptions = {
  /** Quantized output can depend on other inputs in a batch. Use single
   * for comparisons with different cache states on the same runtime. */
  batching?:'adaptive'|'single';
};

/** Keep one item per model call when the host needs batch-independent
 * scores. This also applies to the cross-encoder's query/passage pairs. */
export function conversationBatchLimit(mode:'adaptive'|'single',kind:'embedding'|'rerank',firstLength:number){
  if(mode==='single')return 1;
  if(kind==='rerank')return 16;
  return Math.max(1,Math.min(48,Math.floor(9700/Math.max(1,firstLength))));
}

export async function createLocalConversationModels(options:LocalConversationModelOptions={}):Promise<Required<Pick<ConversationModels,'embed'|'rerank'>>&{close:()=>Promise<void>}>{
  if(!options||typeof options!=='object'||Array.isArray(options))
    throw new MindPondError('invalid_input','Expected local conversation model options.');
  const {batching='adaptive'}=options;
  if(batching!=='adaptive'&&batching!=='single')
    throw new MindPondError('invalid_input','Expected adaptive or single batching.');
  if(!localInferenceStatus().enabled)
    throw new MindPondError('temporarily_unavailable','Enable the optional local inference runtime for conversation models.');
  const runtime=embeddingRuntimeSchema.parse({device:'cpu'});
  const dense=embeddingProfileSchema.parse({id:'conversation-encoder',label:'MiniLM',model:'Xenova/all-MiniLM-L6-v2',dimensions:384,maxLength:256});
  const cross=embeddingProfileSchema.parse({id:'conversation-cross',label:'MiniLM cross-encoder',model:'Xenova/ms-marco-MiniLM-L-6-v2',dimensions:1,maxLength:384});
  const [denseHash,crossHash]=await Promise.all([profileArtifactDigest(dense),profileArtifactDigest(cross)]);
  const encoder=new LocalProfileEncoder(dense,runtime,'embedding',denseHash);
  const scorer=new LocalProfileEncoder(cross,runtime,'rerank',crossHash);
  // In-memory and instance-local. Closing the adapter drops the cache.
  const cache=new Map<string,Float32Array>();
  let closed=false;
  function available(){
    if(closed||!localInferenceStatus().enabled)throw new Error('conversation_model_unavailable');
  }
  return {
    async embed(texts){
      available();
      const keys=texts.map(text=>createHash('sha256').update(text).digest('hex'));
      const found=keys.map(k=>cache.get(k));
      const pending=texts.map((t,i)=>({t,i})).filter(({i})=>!found[i]).sort((a,b)=>a.t.length-b.t.length);
      for(let start=0;start<pending.length;){
        available();
        const capacity=conversationBatchLimit(batching,'embedding',pending[start].t.length);
        const batch=pending.slice(start,start+capacity);
        const {vectors}=await encoder.passages(batch.map(x=>x.t));
        available();
        batch.forEach(({i},j)=>{
          const v=new Float32Array(vectors[j]);
          if(v.length!==384||!v.every(Number.isFinite)||!v.some(value=>value!==0))throw new Error('invalid_model_vector');
          if(cache.size>=4096)cache.delete(cache.keys().next().value!);
          cache.set(keys[i],v);
          found[i]=v;
        });
        start+=batch.length;
      }
      return found.map(v=>v!.slice());
    },
    async rerank(query,texts){
      available();
      const pending=texts.map((t,i)=>({t,i})).sort((a,b)=>a.t.length-b.t.length);
      const scores:number[]=new Array(texts.length);
      for(let start=0;start<pending.length;){
        available();
        const capacity=conversationBatchLimit(batching,'rerank',pending[start].t.length);
        const batch=pending.slice(start,start+capacity);
        const {vectors}=await scorer.passages(batch.map(x=>x.t),query);
        available();
        batch.forEach(({i},j)=>scores[i]=vectors[j][0]);
        start+=batch.length;
      }
      return scores;
    },
    async close(){
      closed=true;
      cache.clear();
      await Promise.all([encoder.close(),scorer.close()]);
    },
  };
}
