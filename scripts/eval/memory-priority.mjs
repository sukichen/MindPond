/** Test ordering only. The service, query and model must never receive
 * outcome histories, stage names, dataset keys or selection reasons. */
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

function requireInput(test,message){
  if(!test)throw new TypeError(message);
}
function checkObject(value,allowed){
  requireInput(value&&typeof value==='object'&&!Array.isArray(value)&&
    Object.keys(value).every(k=>allowed.includes(k)),'Unexpected history structure');
}
function catalog(ids){
  requireInput(Array.isArray(ids)&&ids.length&&ids.every(id=>typeof id==='string'&&id.trim()===id&&id),
    'Provide a non-empty catalog of string IDs');
  const all=new Set(ids);
  requireInput(all.size===ids.length,'Duplicate test ID');
  return all;
}

/** One outcome per comparable run per check, oldest first. Use a separate
 * track for each criterion. Omit non-applicable tracks. A missing evaluation
 * or a single success is insufficient to classify a case as stable. */
export function planCases(input){
  checkObject(input,['ids','history']);
  const ids=catalog(input.ids),history=new Map();
  requireInput(Array.isArray(input.history),'Expected a list of test histories');
  for(const row of input.history){
    checkObject(row,['id','checks','fragile']);
    requireInput(ids.has(row.id)&&!history.has(row.id),'Unknown or repeated history ID');
    requireInput(row.fragile===undefined||typeof row.fragile==='boolean','Invalid regression flag');
    requireInput(row.checks&&typeof row.checks==='object'&&!Array.isArray(row.checks),'Expected named checks');
    const tracks=Object.values(row.checks);
    for(const values of tracks){
      requireInput(Array.isArray(values)&&values.every(v=>typeof v==='boolean'||v===null),
        'Outcomes must be booleans or null for missing checks');
    }
    const failing=tracks.some(values=>values.at(-1)===false);
    const risky=row.fragile||!tracks.length||tracks.some(values=>values.length<2||values.some(v=>v!==true));
    history.set(row.id,failing?'weak':risky?'risk':'stable');
  }
  const plan={weak:[],risk:[],stable:[]};
  for(const id of ids)plan[history.get(id)??'risk'].push(id);
  return plan;
}

/** Validate independently against the roster before indexing real cases.
 * 'finish' is only the remaining stable cases; a fresh build uses 'full'. */
export function selectCases(plan,ids,phase){
  checkObject(plan,['weak','risk','stable']);
  const expected=catalog(ids);
  for(const k of ['weak','risk','stable'])requireInput(Array.isArray(plan[k]),'Missing stage');
  const quick=plan.weak.concat(plan.risk),full=quick.concat(plan.stable);
  requireInput(catalog(full).size===expected.size&&full.every(id=>expected.has(id)),'Plan does not cover the catalog');
  const groups={weak:plan.weak,risk:plan.risk,quick,finish:plan.stable,full};
  requireInput(Object.hasOwn(groups,phase),'Choose weak, risk, quick, finish or full');
  return [...groups[phase]];
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  if(process.argv.length!==3)throw new Error('Usage: node scripts/eval/memory-priority.mjs history.json');
  const plan=planCases(JSON.parse(readFileSync(process.argv[2],'utf8')));
  process.stdout.write(JSON.stringify(plan,null,2)+'\n');
}
