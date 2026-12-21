/** Optional model inference is isolated from HTTP/MCP's event loop. No remote downloads. */
import {loadLocalTransformers,loadOnnxRuntime} from './local-inference.js';
import { parentPort,workerData } from 'node:worker_threads';
import type { EmbeddingProfile,EmbeddingRuntime } from './embedding-profiles.js';
import {profileArtifactDigest} from './profile-embedding.js';
const {profile,runtime,modelsDir,task}=workerData as {profile:EmbeddingProfile;runtime:EmbeddingRuntime;modelsDir:string;task?:'embedding'|'rerank'};
let pipe:any,actualDevice:string|undefined;
const attempts:Array<{device:string;code:string}>=[];
async function load(batched=false){
  if(pipe)return pipe;
  if(workerData.expectedArtifactDigest&&await profileArtifactDigest(profile)!==workerData.expectedArtifactDigest)throw new Error('model_artifact_changed');
  const {pipeline,env}=await loadLocalTransformers();
  env.localModelPath=modelsDir;env.allowLocalModels=true;env.allowRemoteModels=false;
  const ort=await loadOnnxRuntime();
  const bundled=ort.listSupportedBackends().filter((b:any)=>b.bundled).map((b:any)=>b.name);
  const devices=runtime.device==='auto'?['cuda','webgpu','cpu'].filter(d=>bundled.includes(d)):[runtime.device];
  if(runtime.fallbackToCpu&&!devices.includes('cpu'))devices.push('cpu');
  for(const device of devices){
    try{
      // The conversation encoder and scorer can be alive at the same time.
      // Bound their CPU pools even when a container reports the host's CPUs.
      const options=batched&&device==='cpu'
        ?{session_options:{intraOpNumThreads:2,interOpNumThreads:1,executionMode:'sequential'}}:{};
      pipe=await pipeline(task==='rerank'?'text-classification':'feature-extraction',profile.model,
        {dtype:profile.dtype,device:device as any,local_files_only:true,...options});
      if(task==='rerank')await pipe.model(pipe.tokenizer('warmup',{text_pair:'warmup',truncation:true,max_length:profile.maxLength}));
      else await pipe('warmup',{pooling:profile.pooling,normalize:true,max_length:profile.maxLength,truncation:true});
      actualDevice=device;return pipe;
    }catch{
      attempts.push({device,code:'device_or_model_unavailable'});
      if(pipe)await pipe.dispose().catch(()=>{});pipe=undefined;
    }
  }
  throw new Error('model_unavailable');
}
async function encode(text:string,role:'query'|'document'|'anchor'){
  const model=await load();
  const prefix=role==='query'||role==='anchor'&&profile.anchorInput==='query'?profile.queryPrefix:profile.documentPrefix;
  const tokens=Array.from(model.tokenizer(text,{truncation:false,add_special_tokens:false}).input_ids.data,(x:any)=>Number(x));
  const prefixTokens=model.tokenizer(prefix,{add_special_tokens:false}).input_ids.data.length;
  const window=profile.maxLength-prefixTokens-4;
  if(window<=profile.chunkOverlap)throw new Error('prefix_exceeds_token_budget');
  const texts:string[]=[];
  if(role==='query'){
    if(tokens.length>window)throw new Error('query_exceeds_token_budget');
    texts.push(prefix+text);
  }else if(tokens.length<=window){texts.push(prefix+text);}else{
    for(let start=0;start<tokens.length||start===0;start+=window-profile.chunkOverlap){
      if(texts.length>=profile.maxChunks)throw new Error('document_exceeds_chunk_budget');
      texts.push(prefix+model.tokenizer.decode(tokens.slice(start,start+window),{skip_special_tokens:false}));
      if(start+window>=tokens.length)break;
    }
  }
  const vectors:number[][]=[];
  for(const input of texts){
    const output=await model(input,{pooling:profile.pooling,normalize:true,max_length:profile.maxLength,truncation:true});
    const vector=Array.from(output.data as Float32Array);
    if(vector.length!==profile.dimensions || vector.some(v=>!Number.isFinite(v))||!vector.some(v=>v!==0))throw new Error('invalid_model_vector');
    vectors.push(vector);
  }
  return {vectors,device:actualDevice,attempts};
}
async function rerank(query:string,documents:string[]){
  const model=await load();const vectors:number[][]=[];
  for(const document of documents){
    const inputs=model.tokenizer(query,{text_pair:document,truncation:true,max_length:profile.maxLength});
    const output=await model.model(inputs);const logits=Array.from(output.logits.data as Float32Array);
    const score=logits.length===1?logits[0]:logits.length===2?logits[1]-logits[0]:NaN;
    if(!Number.isFinite(score))throw new Error('invalid_reranker_score');vectors.push([score]);
  }
  return {vectors,device:actualDevice,attempts};
}
let tail=Promise.resolve();
// Query-local snippets only. Durable embeddings still use encode(), which
// requires complete token coverage and enforces the model's chunk budget.
async function passages(query:string,documents:string[]){
  if(!documents.length||documents.length>48||documents.some(d=>d.length>1000)||query.length>1000)
    throw new Error('invalid_passage_batch');
  const model=await load(true);
  const opts={padding:true,truncation:true,max_length:profile.maxLength};
  const vectors:number[][]=[];
  if(task==='rerank'){
    const inputs=model.tokenizer(documents.map(()=>query),{...opts,text_pair:documents});
    const {logits}=await model.model(inputs);
    if(logits.data.length!==documents.length)throw new Error('invalid_reranker_score');
    for(const value of logits.data)vectors.push([Number(value)]);
  }else{
    const result=await model(documents,{...opts,pooling:profile.pooling,normalize:true});
    if(result.dims[0]!==documents.length||result.dims[1]!==profile.dimensions)throw new Error('invalid_model_vector');
    for(let i=0;i<documents.length;i++)
      vectors.push(Array.from(result.data.subarray(i*profile.dimensions,(i+1)*profile.dimensions)));
  }
  if(vectors.some(v=>!v.every(Number.isFinite)))throw new Error('invalid_passage_score');
  return {vectors,device:actualDevice,attempts};
}
parentPort!.on('message',(message:{id:number;text:string;role:'query'|'document'|'anchor'|'rerank'|'passages';documents?:string[]})=>{
  tail=tail.then(async()=>{
    try{
      const result=message.role==='passages'?await passages(message.text,message.documents??[]):
        message.role==='rerank'?await rerank(message.text,message.documents??[]):await encode(message.text,message.role);
      parentPort!.postMessage({id:message.id,result});
    }
    catch(error){parentPort!.postMessage({id:message.id,error:error instanceof Error?error.message:'embedding_failed',attempts});}
  });
});
