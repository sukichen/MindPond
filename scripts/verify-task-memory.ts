/** Real DB check for the task brief → feedback → review loop, including scope. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { MemoryUseReportInput } from '../src/core/graph-types.js';
import { GraphMemory } from '../src/core/graph-memory.js';
import { getEmbeddingService } from '../src/core/embedding.js';
import { libraryMcp } from './helpers/scoped-library-mcp.js';

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mindpond-task-memory-'));
const oldDb = process.env.MEMORY_DB_PATH;
process.env.MEMORY_DB_PATH = path.join(dir, 'graph.db');
const embedding = getEmbeddingService();
const oldGenerate = embedding.generateEmbedding;
embedding.generateEmbedding = async () => [1, ...Array(383).fill(0)];
const graph = new GraphMemory();
try {
  await graph.init();
  const placement = [{spaceId:'project',memoryType:'fact'}];
  const a = await graph.saveMemory('Proxy listens on localhost for the development setup.', {memberships:placement});
  const b = await graph.saveMemory('Deployment settings are unknown until the deployment manifest is checked.', {memberships:placement});
  await graph.saveMemory('Another session secret.', {memberships:placement,sessionId:'other'});
  await using host = await libraryMcp(graph, 'test-host', 'test-run', 'default');
  const run = host.call;
  const brief = await run('memory_brief',{task:'Review the proxy deployment',domains:[{kind:'personal',id:'default'}],spaceId:'project',hostId:'test-host',runId:'test-run',limit:8,contextBudgetBytes:12000});
  assert.ok(brief.recallId);
  const ids = new Set(brief.results.map((r:any)=>r.id));
  assert.ok(ids.has(a.id) && ids.has(b.id), 'both relevant memories must be delivered');
  assert.equal(brief.results.some((r:any)=>r.content.includes('secret')),false,'brief must preserve domain boundary');
  assert.ok(brief.contextBudget.used <= 12000);
  const input = {reportId:'report-1',recallId:brief.recallId,runId:'test-run',hostId:'test-host',task:'Review proxy deployment',outcome:'completed',
    observations:[{memoryId:a.id,disposition:'used',reason:'Explained the local bind',issue:'incomplete',context:'Production deployment remains unknown'},
      {memoryId:b.id,disposition:'used',reason:'Prevented a production claim'}],
    coUses:[{memoryIds:[a.id,b.id],spaceId:'project',memoryType:'fact',reason:'Needed together to distinguish development from deployment',context:'Proxy deployment review'}]} satisfies MemoryUseReportInput;
  // Fail on the second signal, after feedback and the first signal were written.
  const db=graph['db']!;
  await db.exec(`CREATE TEMP TRIGGER fail_signal BEFORE INSERT ON memory_improvement_signals
    WHEN NEW.kind='review_association' BEGIN SELECT RAISE(ABORT,'fixture failure'); END`);
  await host.denied('memory_use_report',input);
  await db.exec('DROP TRIGGER fail_signal');
  for(const table of ['memory_recall_feedback','memory_use_reports','memory_improvement_signals'])
    assert.equal((await db.get(`SELECT COUNT(*) n FROM ${table}`)).n,0,table+' must roll back');
  const receipt = await run('memory_use_report',input);
  assert.equal(receipt.feedback.recorded,2);
  assert.equal(receipt.signals.length,2);
  assert.deepEqual(await run('memory_use_report',input),receipt,'same report must replay exactly');
  const usage=await graph.manageUsage({action:'overview'},{v:1,operator:true,principal:'human',issuedAt:0,expiresAt:Number.MAX_SAFE_INTEGER});
  assert('report' in usage);
  assert.deepEqual(usage.report.current.host,{nonempty:1,assessed:1,withUse:1});
  assert.deepEqual([usage.report.current.channels.brief,usage.report.current.signals.incomplete,usage.report.current.signals.association],[1,1,1]);
  await assert.rejects(run('memory_use_report',{...input,task:'Changed task'}),/idempotency_conflict/);
  await assert.rejects(run('memory_use_report',{...input,reportId:'bad-id',observations:[{memoryId:'not-returned',disposition:'used',reason:'fake'}],coUses:[]}),/returned memories/);
  const neighborhood=()=>graph.graphNeighborhood(a.id,{domains:[{kind:'personal',id:'default'}]});
  assert.deepEqual((await neighborhood()).edges,[],'reported co-use must not create edges');
  const signals=(await run('memory_improvement_list',{domains:[{kind:'personal',id:'default'}]})).signals;
  assert.equal(signals.length,2);
  await using other = await libraryMcp(graph, 'other-host', 'other');
  assert.equal((await other.denied('memory_use_report',input)).error.code,'scope_denied','replays recheck the entire recall');
  assert.equal((await other.call('memory_improvement_list',{sessionId:'other',domains:[{kind:'session',id:'other'}]})).signals.length,0);
  const resolved=await run('memory_improvement_resolve',{signalId:signals[0].id,status:'deferred',reason:'Await manifest',domains:[{kind:'personal',id:'default'}]});
  assert.equal(resolved.status,'deferred');
  assert.equal((await run('memory_improvement_list',{domains:[{kind:'personal',id:'default'}]})).signals.length,1);
  const {error}=await host.denied('memory_use_report',{...input,reportId:'wrong-space',coUses:[{...input.coUses[0],spaceId:'another-project'}]});
  assert.equal(error.code,'invalid_input');assert.equal(error.field,'coUses');
  assert.match(error.message,/one active domain\/space\/type/);assert.match(error.nextAction,/same domain/);
  assert.equal((await run('memory_improvement_list',{domains:[{kind:'personal',id:'default'}]})).signals.length,1,'failed report must leave no signal');
  const link=await graph.upsertAssociation(a.memberships[0].id,b.memberships[0].id,'project','fact',0.7,input.coUses[0]);
  assert.deepEqual((await neighborhood()).edges.map(edge=>edge.id),[link.id],'explicit review creates the requested edge');
  const reopened = new GraphMemory();
  try {
    await reopened.init();
    assert.equal((await reopened.listImprovementSignals({domains:[{kind:'personal',id:'default'}]})).length,1,'pending suggestion must survive restart');
    assert.deepEqual(await reopened.reportMemoryUse(input),receipt,'report receipt must survive restart');
  } finally { await reopened.close(); }
  console.log('PASS task memory: brief budget/scope, actual feedback, idempotent review signals, no auto edge');
} finally {
  await graph.close();
  embedding.generateEmbedding=oldGenerate;
  if(oldDb===undefined)delete process.env.MEMORY_DB_PATH;else process.env.MEMORY_DB_PATH=oldDb;
  await fs.rm(dir,{recursive:true,force:true});
}
