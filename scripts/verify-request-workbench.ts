/** Real HTTP request recovery and context-budget parity; --preview leaves a temporary UI running. */
import { testWeb } from './helpers/web-fixture.js';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { GraphMemory } from '../src/core/graph-memory.js';
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'mindpond-request-ui-'));
const dbPath = path.join(temp,'memory.db');
const g = new GraphMemory('.', {dbPath});
try {
  process.env.EMBEDDING_ZH_ENABLED='false';await g.init();
  for(const content of ['Local proxy is bound to loopback. Production is unverified.','Changing the local proxy port requires updating the launcher.','Proxy deployment documentation covers development only.'])
    await g.createNode({dimension:'fact',layer:'L1',content,memberships:[{spaceId:'demo/project',memoryType:'fact'}],embedding:[1,...Array(383).fill(0)]});
  await g.close();
  await using original = await testWeb(dbPath);
  let base = original.base;
  const api=async(route:string,body?:unknown)=>{const r=await fetch(base+route,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});const json=await r.json() as any;assert(r.ok,JSON.stringify(json));return json;};
  const scope={spaceId:'demo/project',memoryType:'fact',domain:{kind:'personal',id:'default'}};
  const paged=await api('/api/organization/claim',{...scope,pageSizeChars:1000});
  assert.equal(paged.job.pageSizeChars,1000);
  assert(!JSON.stringify(paged).includes('Local proxy is bound'));
  const address={jobId:paged.job.id};
  let segment=await api('/api/organization/page',address);
  assert(segment.token&&segment.parts.length);
  assert.deepEqual(await api('/api/organization/page',address),segment);
  for(let i=0;i<20&&!segment.complete;i++){
    assert(JSON.stringify(segment.parts).length<=1000);
    segment=await api('/api/organization/page',{...address,acknowledge:segment.token});
  }
  assert(segment.complete);
  assert.equal((await api('/api/organization/validate',{...address,plan:{operations:[]}})).outcomes.length,paged.job.members.length);
  await api('/api/organization/release',address);
  const created=await api('/api/host/organization/request/start',{...scope,batchSize:2,idempotencyKey:'ui-request'});
  assert.equal((await api('/api/host/organization/request/start',{...scope,batchSize:2,idempotencyKey:'ui-request'})).requestId,created.requestId);
  const listed=await api('/api/host/organization/requests',{domains:[scope.domain]});assert(listed.requests.some((r:any)=>r.requestId===created.requestId));
  const first=await api('/api/host/organization/request/next',{requestId:created.requestId});assert(first.job);
  await api('/api/host/organization/request/report',{requestId:created.requestId,jobId:first.job.id,result:'released',reason:'manual release'});
  const next=await api('/api/host/organization/request/next',{requestId:created.requestId});assert.notEqual(next.job.id,first.job.id);
  await api('/api/organization/validate',{jobId:next.job.id,plan:{operations:[]}});
  await api('/api/organization/commit',{jobId:next.job.id,plan:{operations:[]}});
  // No report: server restart must recover commit and the request from durable state.
  await original.stop();
  await using restarted = await testWeb(dbPath);
  base = restarted.base;
  const recovered=await api('/api/host/organization/request/next',{requestId:created.requestId});
  assert.equal(recovered.progress.concluded.no_change,2);
  if(recovered.job)await api('/api/host/organization/request/report',{requestId:created.requestId,jobId:recovered.job.id,result:'released',reason:'leave for UI'});
  const page=await api('/api/organization/request/'+created.requestId+'/events?afterSeq=0&limit=2');
  const later=await api('/api/organization/request/'+created.requestId+'/events?afterSeq='+page.events.at(-1).seq+'&limit=100');assert(later.events.every((e:any)=>e.seq>page.events.at(-1).seq));
  await api('/api/host/organization/request/cancel',{requestId:created.requestId,reason:'cancel unsubmitted only'});
  const final=await api('/api/organization/request/'+created.requestId);assert.equal(final.status,'cancelled');assert.equal(final.concluded.no_change,2);
  const hits=await api('/api/memory/search',{query:'proxy',contextBudgetBytes:2000,minScore:0});
  assert.equal(Buffer.byteLength(JSON.stringify({results:hits.results})),hits.contextBudget.used);assert(hits.contextBudget.used<=2000);
  const html=await (await fetch(base)).text();assert(html.includes('requestProgress'));assert(html.includes('operatorKey'));
  assert(html.includes('pagedReview')&&html.includes('readOrgPage'));
  console.log('PASS HTTP workbench request index/start/release/reclaim/restart receipt recovery/cancel/events and exact context wire budget');
  if(process.argv.includes('--preview')){
    console.log('PREVIEW_URL='+base);
    await new Promise<void>(resolve=>{process.once('SIGTERM',()=>resolve());process.once('SIGINT',()=>resolve());});
  }
} finally {await g.close();await fs.rm(temp,{recursive:true,force:true});}
