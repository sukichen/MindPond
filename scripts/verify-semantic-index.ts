import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {GraphMemory} from '../src/core/graph-memory.js';
import {SemanticIndex} from '../src/core/semantic-index.js';
import {documentWindows,packVector,projection,similarity,unpackVector,vectorKey} from '../src/core/semantic-factors.js';

const dir=await fs.mkdtemp(path.join(os.tmpdir(),'mindpond-semantic-regression-'));
process.env.MINDPOND_EMBEDDING_MODE='text';
const graph=new GraphMemory('.',{dbPath:path.join(dir,'fixture.db')});
try{
  const text='😀数据库 checkpoint and progress report. '.repeat(90)+'磁盘已满';
  const tokenizer=Object.assign((s:string)=>({input_ids:{data:{length:Array.from(s).length+2}}}),{model_max_length:96});
  const slices=documentWindows(text,tokenizer);
  let offset=0;
  for(const s of slices){
    assert(tokenizer(s).input_ids.data.length<=96);
    const start=text.lastIndexOf(s,offset);
    assert(start>=0&&start+s.length>offset);
    offset=start+s.length;
  }
  assert.equal(offset,text.length);
  const q=[.6,.8,0];
  const packed=unpackVector(packVector(q,3));
  assert(similarity(q,packed)>.999);
  assert(Math.abs(projection(q,[new Float32Array([1,0,0]),new Float32Array([1,1,0])])-1)<1e-6);

  await graph.init();
  const db=(graph as any).db;
  const scope={where:"n.domain_id='default'",params:[]};
  const calls:string[]=[];
  const service={
    windows:async (s:string)=>documentWindows(s,tokenizer),
    generateEmbedding:async (s:string)=>{
      calls.push(s);
      return /磁盘已满|storage exhausted/.test(s)?[1,0,0]:s==='sharedfactor'?[0,1,0]:[0,0,1];
    },
  };
  const index=new SemanticIndex(db,fn=>(graph as any).growthWrite(fn),[{space:'test',chinese:false,dimensions:3,service}]);
  const a=await graph.saveMemory(text,{tags:['sharedfactor']});
  const b=await graph.saveMemory('other material',{tags:['sharedfactor']});
  const hidden=await graph.saveMemory(text,{tags:['sharedfactor'],domain:{kind:'personal',id:'private'}});
  assert.deepEqual(await index.build(10),{completed:3,failed:0});
  assert.equal(calls.filter(s=>s==='sharedfactor').length,1);
  const tail=await index.search('storage exhausted',scope,10);
  assert.deepEqual(tail.windows.map(h=>h.id),[a.id]);
  const shared=await index.search('sharedfactor',scope,10);
  assert(shared.factors.every(hit=>hit.exactFactor));
  const soft=await index.search('alternative wording',scope,10);
  assert(soft.factors.length>0&&soft.factors.every(hit=>!hit.exactFactor));
  assert.deepEqual(new Set(shared.factors.map(h=>h.id)),new Set([a.id,b.id]));
  const before=await graph.getNodeById(a.id,{trackAccess:false});
  await graph.editMemory(a.id,{expectedUpdatedAt:before!.updatedAt,reason:'revision',content:'replacement',tags:[]});
  assert.equal((await index.search('storage exhausted',scope,10)).windows.length,0);
  assert.deepEqual((await index.search('sharedfactor',scope,10)).factors.map(h=>h.id),[b.id]);
  await graph.deleteNode(b.id,'test');
  const count=async()=>Number((await db.get('SELECT COUNT(*) n FROM semantic_vectors WHERE key=?',[vectorKey('factor','sharedfactor')])).n);
  assert.equal(await count(),1);
  await graph.deleteNode(hidden.id,'test',undefined,{domains:[{kind:'personal',id:'private'}]});
  assert.equal(await count(),0);
  assert.equal((await index.coverage())[0].remaining,1,'edited record must be rebuilt');
  assert.deepEqual(await index.build(10),{completed:1,failed:0});
  assert.equal((await index.coverage())[0].remaining,0);
  const good=await graph.saveMemory('still searchable');
  await graph.saveMemory('throw here');
  const broken=new SemanticIndex(db,fn=>(graph as any).growthWrite(fn),[{space:'test',chinese:false,dimensions:3,service:{
    ...service,windows:async s=>{if(s==='throw here')throw Error('temporary_failure');return [s];},
  }}]);
  assert.deepEqual(await broken.build(10),{completed:1,failed:1});
  assert.equal((await broken.coverage())[0].remaining,1);
  assert(await db.get('SELECT 1 FROM semantic_documents WHERE memory_id=?',[good.id]));
  assert.deepEqual(await index.build(10),{completed:1,failed:0});
  assert.deepEqual(await db.all('PRAGMA foreign_key_check'),[]);
  console.log('PASS Unicode windows, late semantic hit, scope before ranking, reuse, edit invalidation, deletion and compressed vectors');
} finally {await graph.close();await fs.rm(dir,{recursive:true,force:true});}
