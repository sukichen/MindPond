import test from 'node:test';
import assert from 'node:assert/strict';
import {RoleMemory} from '../src/roles.mjs';
function fixture({index=true,wrongOwner=false}={}){
 const calls=[],role={status:'active',mindpondId:'homework-role',memoryInheritance:index?{indexId:'private-index'}:undefined};
 const roles={get:id=>id==='homework-local'?role:null,office:{call:async(r,name,args,kind)=>{assert.equal(r,role);assert.equal(kind,'memory');calls.push({name,args});if(name==='memory_get')return {id:'private-index',owner:{kind:'agent',id:wrongOwner?'other-role':'homework-role'},content:'用户儿子嘟嘟，2026年秋读四年级；继承旧作业要求。',sourceRefs:[{uri:'mindpond:memory/original'}]};return {results:args.task==='数学'?[{id:'fraction-copy',content:'分数采用上下分式，乘法用×。'}]:[]};}}};
 const personal={prepare:async()=>assert.fail('role memory must not fall back to human memory')};return {memory:new RoleMemory(personal,roles),calls,role};
}
test('inherited orientation survives a natural-language recall miss and keyword fallback retrieves the original task preference',async()=>{const f=fixture(),result=await f.memory.prepare('role:homework-local','还记得数学分数的排版要求吗？');assert.deepEqual(f.calls.filter(c=>c.name==='memory_brief').map(c=>c.args.task),['还记得数学分数的排版要求吗？','数学']);const context=JSON.parse(result.context);assert.ok(context.records.some(n=>n.id==='private-index'&&n.content.includes('嘟嘟')));assert.ok(context.records.some(n=>n.id==='fraction-copy'&&n.content.includes('上下分式')));assert.deepEqual(result.ids,['private-index','fraction-copy']);});
test('a role cannot read another role orientation, and roles without a human-authorized manifest do not acquire any profile',async()=>{const denied=fixture({wrongOwner:true});await assert.rejects(()=>denied.memory.prepare('role:homework-local','我是谁'),/归属不匹配/);const ordinary=fixture({index:false});const r=await ordinary.memory.prepare('role:homework-local','hello');assert.equal(ordinary.calls.some(c=>c.name==='memory_get'),false);assert.equal(JSON.parse(r.context).records.length,0);});
test('stopping during concurrent recall prevents retries and further reads',async()=>{const f=fixture(),controller=new AbortController();const call=f.memory.roles.office.call;f.memory.roles.office.call=async(...args)=>{const r=await call(...args);controller.abort();return r;};await assert.rejects(()=>f.memory.prepare('role:homework-local','还记得数学分数的排版要求吗？',{signal:controller.signal}),e=>e.confirmed===true);assert.deepEqual(f.calls.map(c=>c.name),['memory_brief','memory_get']);const before=f.calls.length;await assert.rejects(()=>f.memory.prepare('role:homework-local','数学',{signal:controller.signal}),e=>e.confirmed===true);assert.equal(f.calls.length,before);});
test('an explicitly deleted orientation index does not suppress the remaining role knowledge',async()=>{const f=fixture(),call=f.memory.roles.office.call;f.memory.roles.office.call=async(...args)=>{if(args[1]==='memory_get')throw Object.assign(Error('deleted'),{code:'not_found'});return call(...args);};const r=await f.memory.prepare('role:homework-local','数学');assert.deepEqual(r.ids,['fraction-copy']);assert.equal(r.status,'recalled');});
test('QQ role recall stops waiting for a hung search and keeps only orientation verified in this turn',async()=>{
 const f=fixture(),call=f.memory.roles.office.call;let searchSignal;
 f.memory.roles.office.call=async(...args)=>{if(args[1]==='memory_brief'){searchSignal=args[5].signal;return new Promise(()=>{});}return call(...args);};
 const r=await f.memory.prepare('role:homework-local','把这段话改短一点',{source:'qq'});
 assert.equal(r.status,'timed_out');assert.equal(searchSignal.aborted,true);assert.deepEqual(r.ids,['private-index']);assert.match(JSON.parse(r.context).status,/超时/);
});
test('a hanging QQ semantic search uses freshly read matching own memories without exposing other roles',async()=>{
 const f=fixture(),call=f.memory.roles.office.call;const own={kind:'agent',id:'homework-role'},other={kind:'agent',id:'other'};
 f.memory.roles.office.call=async(r,name,args,kind,_,options)=>{
  if(name==='memory_brief')return new Promise(()=>{});
  if(name==='memory_directory')return {owner:own,memories:[{id:'example',owner:own,preview:'语文默写单使用 A4 横版。'},{id:'private-other',owner:other,preview:'语文默写单不该泄露。'}],nextOffset:null};
  if(name==='memory_get'&&args.nodeId==='example')return {id:'example',owner:own,content:'语文默写单使用 A4 横版。'};
  assert.notEqual(args.nodeId,'private-other');return call(r,name,args,kind);
 };
 const r=await f.memory.prepare('role:homework-local','默写单怎么排版？',{source:'qq'});
 assert.equal(r.status,'lexical_fallback');assert.equal(r.errorKind,'timeout');assert.deepEqual(r.ids,['private-index','example']);assert.match(r.context,/A4 横版/);assert.doesNotMatch(r.context,/不该泄露/);
});
