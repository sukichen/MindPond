import assert from 'node:assert/strict';
import {planCases,selectCases} from './eval/memory-priority.mjs';

const ids=['stable','new','earlier','flipped','weak','risk','untested','recent','partial','mixed'];
const history=[
  {id:'weak',checks:{answer:[false,false]}},
  {id:'flipped',checks:{answer:[true,false]}},
  {id:'earlier',checks:{answer:[false,true,true]}},
  {id:'recent',checks:{evidence:[true]}},
  {id:'untested',checks:{}},
  {id:'partial',checks:{evidence:[true,null,true]}},
  {id:'mixed',checks:{answer:[true,true],evidence:[true,false]}},
  {id:'risk',checks:{answer:[true,true]},fragile:true},
  {id:'stable',checks:{answer:[true,true],evidence:[true,true,true]}},
];
const input={ids,history},plan=planCases(input);
assert.deepEqual(plan,{weak:['flipped','weak','mixed'],risk:['new','earlier','risk','untested','recent','partial'],stable:['stable']});
assert.deepEqual(planCases({ids,history:[...history].reverse()}),plan);
const pick=stage=>selectCases(plan,ids,stage);
assert.deepEqual(pick('weak').concat(pick('risk')),pick('quick'));
assert.deepEqual(pick('quick').concat(pick('finish')),pick('full'));
assert.deepEqual(pick('full').sort(),[...ids].sort());
assert.throws(()=>pick('all'));
assert.throws(()=>selectCases({...plan,stable:[]},ids,'quick'));
assert.throws(()=>selectCases({...plan,risk:plan.risk.concat('stable')},ids,'quick'));
assert.throws(()=>planCases({ids:ids.concat('weak'),history}));
assert.throws(()=>planCases({ids,history:history.concat(history[1])}));
assert.throws(()=>planCases({ids,history:[{id:'absent',checks:{}}]}));
assert.throws(()=>planCases({ids,history:[{id:'stable',checks:{answer:[true,'false']}}]}));
assert.throws(()=>planCases({ids,history:[{id:'stable',checks:{},query:'not a test ID'}]}));
assert.deepEqual(planCases({ids:['x'],history:[]}).risk,['x']);
console.log('PASS memory test order — failures, regressions and new cases before consistently passing cases');
