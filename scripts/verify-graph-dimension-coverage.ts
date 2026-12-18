import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { GraphMemory } from '../src/core/graph-memory.js';
import { getEmbeddingService } from '../src/core/embedding.js';

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mindpond-graph-dimensions-'));
process.env.MEMORY_DB_PATH = path.join(dir, 'pond.db');
process.env.EMBEDDING_ZH_ENABLED = 'false';
getEmbeddingService().generateEmbedding = async () => [];
const graph = new GraphMemory();
try {
  await graph.init();
  const bridge = await graph.saveMemory('Recovery lesson and reproducible procedure.', {
    dimensions: ['lesson', 'skill'], sessionId: 'coverage',
    memberships: [{ spaceId: 'project:coverage', memoryType: 'lesson' }],
  });
  const decision = await graph.saveMemory('Use the validated recovery path.', {
    dimensions: ['decision'], sessionId: 'coverage',
    memberships: [{ spaceId: 'project:coverage', memoryType: 'decision' }],
  });
  await (graph as any).db.run('UPDATE nodes SET created_at=? WHERE id IN (?,?)',
    [Date.now() - 60_000, bridge.id, decision.id]);
  for (let i = 0; i < 10; i++) await graph.saveMemory(`Recent fact ${i}.`, {
    dimensions: ['fact'], sessionId: 'coverage',
    memberships: [{ spaceId: 'project:coverage', memoryType: 'fact' }],
  });
  await graph.saveMemory('Unrelated space fact.', {
    dimensions: ['fact'], sessionId: 'coverage',
    memberships: [{ spaceId: 'project:fact-only', memoryType: 'fact' }],
  });
  const view = await graph.getFullGraph(4, undefined, { spaceId: 'project:coverage' });
  assert.equal(view.nodes.length, 4);
  const identities = new Set(view.nodes.flatMap(node => node.dimensions ?? [node.dimension]));
  assert.deepEqual([...identities].sort(), ['decision', 'fact', 'lesson', 'skill']);
  assert(view.nodes.some(node => node.id === bridge.id && node.dimension === 'lesson'));
  const skillView = await graph.getFullGraph(4, undefined, { spaceId: 'project:coverage', memoryType: 'skill' });
  assert.deepEqual(skillView.nodes.map(node => node.id), [bridge.id]);
  const otherSpace = await graph.getFullGraph(4, undefined, { spaceId: 'project:fact-only' });
  assert(otherSpace.nodes.every(node => !node.dimensions?.includes('skill')));
  const scope={spaceId:'project:coverage',memoryType:'lesson'};
  const detail=await graph.saveMemory('Restore gateway: office-wait and ER42. 中文环境。',{dimensions:['lesson'],sessionId:'coverage',memberships:[scope]});
  const neighbor=await graph.saveMemory('One historical dependency',{dimensions:['lesson'],sessionId:'coverage',memberships:[scope]});
  await graph.upsertAssociation(detail.memberships[0].id,neighbor.memberships[0].id,scope.spaceId,scope.memoryType,.85);
  const browse=await graph.getFullGraph(10,undefined,{...scope,keyword:'ER42 环境',associationsOnly:true});
  assert.deepEqual(browse.matchIds,[detail.id]);
  assert.deepEqual(browse.nodes.map(n=>n.id),[detail.id,neighbor.id]);
  assert.equal(browse.edges.length,1);
  assert.equal((await graph.getFullGraph(1,undefined,{...scope,keyword:'er42'})).nodes.length,1);
  assert.equal((await graph.getFullGraph(10,undefined,{...scope,keyword:'ER%'})).nodes.length,0);
  assert.equal((await graph.getFullGraph(10,undefined,{...scope,keyword:'ER42',spaceId:'project:fact-only'})).nodes.length,0);
  const noVectors=await graph.getFullGraph(10,undefined,{...scope,keyword:'ER42',associationsOnly:true,semanticLayout:true});
  assert.deepEqual(noVectors.similarity?.pairs,[]);
  assert.deepEqual(noVectors.edges,browse.edges);
  const fts=(graph as any).textIndexReady;
  for(const enabled of [fts,false]){
    (graph as any).textIndexReady=enabled;
    const question='investigate diagnostics possible reasons unexpected behavior during recovery ER42';
    const search=(query:string,minScore?:number)=>graph.search({...scope,sessionId:'coverage',query,minScore,useAnchors:false,maxDepth:0});
    assert.equal((await search(question))[0]?.node.id,detail.id);
    assert.equal((await search(question,.7)).length,0);
    assert.equal((await search('office_wait'))[0]?.node.id,detail.id);
    assert.equal((await search('之前好像碰到过类似的问题能否重新调查一下中文环境'))[0]?.node.id,detail.id);
    assert.equal((await search('之前好像碰到过类似的问题能否重新调查一下中文环境',.8)).length,0);
  }
  console.log('PASS literal browsing, scoped one-hop context, bounded results, verbose code and identifier recall');
  console.log('Graph dimension coverage: rare bridge identity, strict limit and space filter PASS');
} finally {
  await graph.close();
  await fs.rm(dir, { recursive: true, force: true });
}
