/** Public graph API after an external write, close/reopen and a scope change. */
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {GraphMemory, type MemoryDomainRef} from '../src/core/graph-memory.js';
import {getEmbeddingService} from '../src/core/embedding.js';

const directory=await mkdtemp(path.join(os.tmpdir(),'mindpond-readers-'));
const dbPath=path.join(directory,'test.db');
const reader=new GraphMemory('.',{dbPath});
const writer=new GraphMemory('.',{dbPath});
const owner:MemoryDomainRef={kind:'personal',id:'reader'};
const other:MemoryDomainRef={kind:'personal',id:'unrelated'};
const scope={domains:[owner]};
const vector=[1,...Array(383).fill(0)];
const embedding=getEmbeddingService(),original=embedding.generateEmbedding;
embedding.generateEmbedding=async()=>vector;
try {
  await reader.init();
  await writer.init();
  const first=await writer.saveMemory('Reader recovery evidence',{domain:owner});
  await writer.saveMemory('Reader recovery private',{domain:other});
  const query={...scope,query:'zxqvproxy',embedding:vector,maxDepth:0};
  assert.deepEqual((await reader.search(query)).map(hit=>hit.node.id),[first.id]);
  const {recallId}=await reader.recall({query:'Reader recovery',...scope});
  const feedback={recallId,decisions:[{memoryId:first.id,disposition:'used' as const}]};
  await reader.close();
  await assert.rejects(reader.search(query),/not initialized/);
  await assert.rejects(reader.getFullGraph(),/not initialized/);
  await assert.rejects(reader.reportRecallFeedback(feedback,scope),/not initialized/);
  await reader.init();
  await assert.rejects(reader.reportRecallFeedback(feedback,{domains:[other]}),(e:any)=>e.code==='scope_denied');
  assert.equal((await reader.reportRecallFeedback(feedback,scope)).recorded,1);
  const second=await writer.saveMemory('Reader recovery second',{domain:owner});
  const expected=new Set([first.id,second.id]);
  assert.deepEqual(new Set((await reader.search(query)).map(hit=>hit.node.id)),expected);
  assert.deepEqual(new Set((await reader.getFullGraph(100,undefined,{context:scope})).nodes.map(n=>n.id)),expected);
  console.log('PASS graph retrieval, scoped feedback and views follow the live connection after reopen');
} finally {
  await Promise.all([reader.close(),writer.close()]);
  embedding.generateEmbedding=original;
  await rm(directory,{recursive:true,force:true});
}
