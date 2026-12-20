import assert from 'node:assert/strict';
import {VectorIndex,cosineSimilarity} from '../src/core/vector-index.js';
assert.equal(cosineSimilarity([1,0],[1,0,100]),0,'Different-width vectors cannot be compared by a coincidentally matching prefix');
assert.equal(cosineSimilarity([0,0],[0,0]),0);
assert.equal(cosineSimilarity([1,0],[1,0]),1);
assert.equal(cosineSimilarity([1,0],[-1,0]),-1);
for(const order of [[undefined,0],[0,undefined]]){
 const index=new VectorIndex();index.add({id:'opposite',vector:[-1,0]});
 for(const minScore of order){const hits=index.search([1,0],{topK:10,minScore});assert.equal(hits.length,minScore===undefined?1:0,'Unbounded and nonnegative-score queries need distinct cached results');}
}
const mixed=new VectorIndex();mixed.addBatch([{id:'other-space',vector:[1,0,100]},{id:'same-space',vector:[1,0]}]);
assert.deepEqual(mixed.search([1,0],{topK:10,minScore:.5}).map(r=>r.id),['same-space']);
const filtered=new VectorIndex();
filtered.addBatch([{id:'visible',vector:[1,0]},{id:'hidden',vector:[1,0]}]);
assert.equal(filtered.search([1,0],{topK:2}).length,2);
assert.deepEqual(filtered.search([1,0],{topK:2,filterKey:'',filter:item=>item.id==='visible'}).map(r=>r.id),['visible']);
const matches=()=>filtered.search([1,0],{topK:2,minScore:0.5}).map(hit=>hit.id);
assert.deepEqual(matches(),['visible','hidden']);
filtered.add({id:'visible',vector:[-1,0]});
assert.deepEqual(matches(),['hidden'],'Overwriting an existing id must evict its cached score');
filtered.remove('hidden');
assert.deepEqual(matches(),[],'Cached hits must not expose removed memories');
filtered.addBatch([{id:'new',vector:[1,0]}]);
assert.deepEqual(matches(),['new']);
filtered.clear();
assert.deepEqual(matches(),[]);
console.log('PASS vector index: dimensions, score thresholds, visibility and cache invalidation');
