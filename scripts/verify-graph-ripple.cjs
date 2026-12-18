const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const window = {};
const rendererSource = fs.readFileSync(path.join(__dirname, '../web/graph-renderer.js'), 'utf8');
vm.runInNewContext(rendererSource, { window });
const ripple = window.MindPondGraphRenderer.computeWeightedRipple;
const adjacency = new Map();
function connect(from, to, weight) {
  const edge = { fromId: from, toId: to, weight };
  for (const [a, b] of [[from, to], [to, from]]) {
    if (!adjacency.has(a)) adjacency.set(a, []);
    adjacency.get(a).push([b, edge]);
  }
}
connect('A', 'B', .9);
connect('B', 'C', .8);
connect('C', 'E', .8);
connect('A', 'C', .35); // The two-hop path via B is stronger.
connect('A', 'D', .4);
connect('D', 'C', .9); // A cycle must not promote an already reached node.
connect('E', 'F', 0);  // Zero-weight edges must not propagate.

const result = ripple(adjacency, 'A');
const byId = new Map(result.nodes.map(node => [node.id, node]));
assert.deepEqual(Array.from(byId.get('C').path), ['A', 'B', 'C']);
assert.equal(byId.get('C').depth, 2);
assert.ok(Math.abs(byId.get('B').score - .9 * .88) < 1e-10);
assert.ok(Math.abs(byId.get('C').score - .9 * .88 * .8 * .88) < 1e-10);
assert.ok(byId.get('E').score < byId.get('C').score);
assert.ok(byId.get('C').score < byId.get('B').score);
assert.equal(byId.has('F'), false);
assert.equal(result.links.some(link => link.from === 'B' && link.to === 'C' && link.depth === 2), true);
assert.equal(result.maxDepth, 3);
assert.equal(ripple(adjacency, 'A', { maxDepth: 1 }).nodes.some(node => node.id === 'E'), false);
assert.equal(ripple(adjacency, 'A', { minScore: .6 }).nodes.some(node => node.id === 'C'), false);
assert.equal(ripple(adjacency, 'A', { maxNodes: 2 }).nodes.length, 2);
const chain = new Map();
for (let i = 0; i < 30; i++) {
  const edge = { weight: 1 };
  for (const [a, b] of [[String(i), String(i + 1)], [String(i + 1), String(i)]]) {
    if (!chain.has(a)) chain.set(a, []);
    chain.get(a).push([b, edge]);
  }
}
const longRipple = ripple(chain, '0');
assert.ok(longRipple.maxDepth > 5, 'Strong associations should continue beyond five hops');
assert.ok(longRipple.maxDepth < 30, 'Score threshold should stop distant nodes');
assert.ok(longRipple.nodes.every(node => node.score >= .055));
console.log('Weighted graph ripple: multi-hop, decay, strongest path, cycles and bounds PASS');

const layout = window.MindPondGraphRenderer.layout;
const nodes = Array.from({length:2000},(_,i)=>({id:String(i),dimensions:i%2?['work','lesson']:['work']}));
const positions = layout(nodes,[],new Map(),new Map());
assert.equal(positions.size,2000,'one cell per memory, including multi-dimension entries');
assert.ok([...positions.values()].every(p=>Number.isFinite(p.x)&&Number.isFinite(p.y)));
assert.deepEqual([...positions], [...layout([...nodes].reverse(),[],new Map(),new Map())], 'stable without input-order jitter');
const more = layout([...nodes,{id:'new'}],[],new Map(),positions);
assert.deepEqual([...more].filter(([id])=>id!=='new'), [...positions], 'live inserts preserve the prior layout');
const e={fromId:'0',toId:'1',weight:.9};
const linked=layout(nodes,[e],new Map([['0',[['1',e]]],['1',[['0',e]]]]),new Map());
const distance=points=>Math.hypot(points.get('0').x-points.get('1').x,points.get('0').y-points.get('1').y);
assert.ok(distance(linked)<distance(positions),'stored associations pull memories together');
console.log('PASS 2k-cell topology, multi-dimension identity, deterministic layout and live stability');

// Isolated memories have ID-based seeds. Adding an unrelated item before
// them in the sort order must not flip their positions on a fresh load.
const isolated=[{id:'0'},{id:'1'}];
const seeds=layout(isolated,[],new Map(),new Map());
const expanded=layout([{id:'-1'},...isolated],[],new Map(),new Map());
for(const {id} of isolated)assert.deepEqual(expanded.get(id),seeds.get(id));
function addNeighbor(weight){
  const edge={fromId:'0',toId:'1',weight};
  const adj=new Map([['0',[['1',edge]]],['1',[['0',edge]]]]);
  return layout(isolated,[edge],adj,new Map([['0',{x:3000,y:-3000}]]));
}
const strong=addNeighbor(1),weak=addNeighbor(.1);
assert.equal(strong.get('0').x,3000);
assert.ok(distance(strong)<distance(weak) && distance(weak)<700,'new linked cells grow from the existing neighbor, weighted by the real edge');
console.log('PASS free layout: independent seeds and weighted live additions');

const similar=new Map([['0',[['1',.93]]],['1',[['0',.93]]]]);
const semantic=layout(isolated,[],new Map(),new Map(),similar);
assert.ok(distance(semantic)<distance(seeds),'semantic neighbors move closer without a real edge');
const directPair=new Map([['0',[['1',e]]],['1',[['0',e]]]]);
assert.deepEqual([...layout(isolated,[e],directPair,new Map(),similar)], [...layout(isolated,[e],directPair,new Map())],
  'explicit associations have placement priority');
assert.deepEqual([...layout(isolated,[],new Map(),new Map(),new Map())],[...seeds],'missing similarities retain free layout');
console.log('PASS semantic proximity without changing real adjacency');
