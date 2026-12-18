import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {GraphMemory} from '../src/core/graph-memory.js';
import {recallWindow} from '../src/core/recall-strategy.js';

const dir=await fs.mkdtemp(path.join(os.tmpdir(),'mindpond-evidence-'));
process.env.MINDPOND_EMBEDDING_MODE='text';
const graph=new GraphMemory('.',{dbPath:path.join(dir,'fixture.db')});
try {
  await graph.init();
  const key='EQUEUE731',query=key+' 任务队列超时 检查服务进程状态';
  const long=await graph.saveMemory('检查环境依赖与作业日志。'.repeat(430)+'ELONG732 修改配置后恢复。');
  const result=await graph.taskBrief('ELONG732');
  assert.equal(result.results[0].content,(await graph.getNodeById(long.id,{trackAccess:false}))!.content);
  assert.equal(result.contextBudget!.used,Buffer.byteLength(JSON.stringify({results:result.results})));
  const hard=await graph.taskBrief('ELONG732',{contextBudgetBytes:12000});
  assert.equal(hard.results.length,0);
  assert.equal(hard.contextBudget!.omitted[0].read?.arguments.nodeId,long.id);
  for(let i=0;i<5;i++)await graph.saveMemory('PAGETEST65 '+i+' 故障排查'.repeat(130));
  const first=await graph.taskBrief('PAGETEST65',{limit:2,contextBudgetBytes:3800});
  assert(first.nextCursor);
  const all=[...first.results];
  let next=first.nextCursor;
  while(next){
    const page=await graph.taskBrief('PAGETEST65',{limit:2,contextBudgetBytes:3800,cursor:next});
    assert(page.results.length>0);
    all.push(...page.results);next=page.nextCursor!;
  }
  assert.equal(all.length,5);assert.equal(new Set(all.map(t=>t.id)).size,5);
  assert(all.every(t=>t.content.endsWith(' 故障排查'.repeat(130))));
  await assert.rejects(graph.taskBrief('ELONG732',{limit:2,cursor:first.nextCursor}),/scope changed/);
  await graph.saveMemory('PAGETEST65 新记录');
  await assert.rejects(graph.taskBrief('PAGETEST65',{limit:2,cursor:first.nextCursor}),/scope changed/);
  for(let i=1;i<=10;i++)await graph.saveMemory(key+' 任务队列超时，检查服务进程状态。第'+i+'次，重试没有恢复。');
  const solution=await graph.saveMemory(key+' 故障根因是调度器参数，切换执行队列后恢复。');
  const found=await graph.taskBrief(query);
  assert(found.results.some(r=>r.id===solution.id));
  assert(found.suggestions?.some(n=>n.kind==='consolidate'));
  const ref={uri:'repo:fixture',context:'test',revision:'v1'};
  await graph.saveMemory('EREVIEW982 检查服务进程状态。重试后服务已经恢复正常。',{sourceRefs:[ref]});
  await graph.saveMemory('EREVIEW982 检查服务进程状态。重试后服务没有恢复正常。',{sourceRefs:[{...ref,revision:'v2'}]});
  const conflict=await graph.taskBrief('EREVIEW982');
  assert.equal(conflict.results.length,2);
  for(const kind of ['possible_conflict','compare_versions'])assert(conflict.suggestions?.some(n=>n.kind===kind),kind);
  const chosen=await graph.saveMemory('DATEPROBE 材料检查');
  const db=(graph as any).db;
  const stamp=new Date(2020,1,3,12).getTime();
  await db.run('UPDATE nodes SET created_at=? WHERE id=?',[stamp,chosen.id]);
  const foreign=await graph.saveMemory('DATEPROBE FOREIGN_PRIVATE',{domain:{kind:'personal',id:'foreign'}});
  await db.run('UPDATE nodes SET created_at=? WHERE id=?',[stamp,foreign.id]);
  const time=await graph.taskBrief('2020-02-03');
  assert.deepEqual(time.results.map(h=>h.id),[chosen.id]);
  assert(time.results[0].routes?.includes('time'));
  assert.equal(recallWindow({query:'昨天更新的记录'},stamp)?.field,'updatedAt');
  await assert.rejects(graph.taskBrief('probe',{preferTime:{from:10,until:5}}),/preferTime/);
  for(const label of ['archive','backup','check','report'])
    await graph.saveMemory('sample-agent '+label+' unrelated operation');
  const important=await graph.saveMemory('sample-agent verified recovery procedure restart');
  const ordered=await graph.taskBrief('sample-agent verified recovery procedure restart');
  assert.equal(ordered.results[0].id,important.id);
  const rare=await graph.saveMemory('ERARE631 切换执行队列。');
  for(let i=0;i<43;i++)await graph.saveMemory('COMMON_COMP 任务队列超时 检查服务进程状态 '+i);
  const fts=db&& (graph as any).textIndexReady;
  for(const enabled of [fts,false]){
    (graph as any).textIndexReady=enabled;
    const r=await graph.taskBrief('COMMON_COMP 任务队列超时 检查服务进程状态 ERARE631',{limit:5});
    assert(r.results.some(h=>h.id===rare.id&&h.routes?.includes('literal')));
  }
  console.log('PASS long hit, repeated attempts, conflicting conclusions, versions, scoped time and literal fallback');
}finally{await graph.close();await fs.rm(dir,{recursive:true,force:true});}
