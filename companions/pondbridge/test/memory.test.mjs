import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {PersonalMemory,memoryEvidence,recallQuery} from '../src/personal-memory.mjs';
import {Store} from '../src/store.mjs';
import {Bridge} from '../src/bridge.mjs';

const env={MINDPOND_STDIO_SCRIPT:'fixture',MINDPOND_DB_PATH:'fixture',PONDBRIDGE_OWNER_QQ:'owner',PONDBRIDGE_MEMORY_MODEL_CONTEXT:'1'};
function fixture(t,extra={}){
  const dir=mkdtempSync(path.join(os.tmpdir(),'pondbridge-memory-'));
  const seeds=path.join(dir,'seeds.json');writeFileSync(seeds,JSON.stringify({seeds:[{id:'profile-1'}]}));
  const calls=[];
  const transport={async call(name,args){calls.push({name,args});if(extra.call)return extra.call(name,args);
    if(name==='memory_identity')return {owner:{kind:'user',id:'default'}};
    if(name==='memory_directory')return {total:42};
    if(name==='memory_get')return {id:args.nodeId,content:'测试家庭约定：只在周末一起出游。',sourceRefs:[{uri:'original:source',revision:'v1',context:'测试来源'}]};
    if(name==='memory_brief')return {results:[{id:'recall-2',content:'测试项目先离线备份；只有备份校验通过后才允许整理。',score:1}]};
    if(name==='memory_save')return {id:'saved-3'};
  },close(){}};
  const memory=new PersonalMemory({...env,MINDPOND_PROFILE_SEEDS:seeds,...extra.env},transport);
  t.after(()=>{memory.close();rmSync(dir,{recursive:true,force:true});});
  return {dir,memory,calls};
}
test('only verified owner private chat accesses native memory; others never contact transport',async t=>{
  const {memory,calls}=fixture(t);
  for(const conversation of ['qq:c2c:stranger','qq:group:g:owner','web:any']){
    assert.equal((await memory.prepare(conversation,'你记得我是谁吗')).context,'');
    await assert.rejects(memory.call('memory_identity',{},conversation),/未授权/);
    await assert.rejects(memory.remember(conversation,'秘密','i'),/未授权/);
    assert.doesNotMatch(memory.status(conversation),/42/);
  }
  assert.equal(calls.length,0);
  await memory.warmup();
  assert.match(memory.status('qq:c2c:owner'),/42 条记录/);
});
test('identity mismatch fails closed without reading records',async t=>{
  const {memory,calls}=fixture(t,{call:async()=>({owner:{kind:'agent',id:'some-role'}})});
  const r=await memory.prepare('qq:c2c:owner','我的约定是什么');
  assert.equal(r.status,'not_authorized');assert.equal(JSON.parse(r.context).records.length,0);
  assert.deepEqual(calls.map(c=>c.name),['memory_identity']);
});
test('model context opt-in does not block owner direct lookup and never sends cached evidence',async t=>{
  const {memory,calls}=fixture(t,{env:{PONDBRIDGE_MEMORY_MODEL_CONTEXT:'0'}});await memory.warmup();
  const before=calls.length,r=await memory.prepare('qq:c2c:owner','我的家庭资料');
  assert.equal(r.status,'model_context_disabled');assert.equal(r.context,'');assert.equal(calls.length,before);
  assert.equal((await memory.call('memory_get',{nodeId:'profile-1'},'qq:c2c:owner')).id,'profile-1');
});
test('recall preserves full bodies, provenance and original IDs; warm greetings avoid search',async t=>{
  const {memory,calls}=fixture(t);await memory.warmup();const before=calls.length;
  const hello=await memory.prepare('qq:c2c:owner','你好');assert.equal(calls.length,before);assert.deepEqual(hello.ids,['profile-1']);
  const r=await memory.prepare('qq:c2c:owner','我的项目约定是什么');
  const evidence=JSON.parse(r.context);assert.deepEqual(r.ids,['profile-1','recall-2']);
  assert.match(evidence.records[1].content,/只有备份校验通过后才允许整理/);
  assert.equal(evidence.records[0].sourceRefs[0].uri,'original:source');
  const searches=calls.filter(c=>c.name==='memory_brief').length;
  await memory.prepare('qq:c2c:owner','我的项目约定是什么');
  assert.equal(calls.filter(c=>c.name==='memory_brief').length,searches);
  assert.equal(recallQuery('我儿子叫什么？'),'儿子');
  assert.equal(memoryEvidence({results:[{id:'a',content:'完整条件'}]},{results:[{id:'a',content:'完整条件'}]},'ok').ids.length,1);
});
test('slow recall uses explicit cached fallback within budget and does not save',async t=>{
  const {memory,calls}=fixture(t,{env:{MEMORY_RECALL_BUDGET_MS:'15'}});await memory.warmup();
  const old=memory.transport.call.bind(memory.transport);let release;
  memory.transport.call=(name,args)=>name==='memory_brief'?new Promise(r=>release=r):old(name,args);
  const r=await memory.prepare('qq:c2c:owner','解释缓存');
  assert.equal(r.status,'cached');assert.deepEqual(r.ids,['profile-1']);assert.match(r.context,/检索暂不可用/);
  assert.equal(calls.some(c=>c.name==='memory_save'),false);release({results:[]});
});
test('new engine sessions inherit memory, across engines, with per-run source receipts',async t=>{
  const {dir,memory}=fixture(t),store=new Store(dir),seen=[];let next=0;
  const engine={async create(){return 'session-'+(++next);},async run(args){seen.push(args);args.onDelta('回答');return '回答';}};
  const bridge=new Bridge({store,engines:{opencode:engine,codex:engine},memory});
  t.after(async()=>{await bridge.close();store.close();});
  async function send(text,conversation='qq:c2c:owner',inputId=crypto.randomUUID()){const events=[];await bridge.handle({conversation,text,inputId,emit:e=>events.push(e)});return events.at(-1);}
  const a=await send('我之前的约定');await send('/new');const b=await send('我之前的约定');await send('/use codex');await send('我之前的约定');
  assert.equal(seen.length,3);assert.notEqual(seen[0].session,seen[1].session);
  for(const args of seen)assert.match(args.memoryContext,/profile-1/);
  for(const id of [a.id,b.id])assert.deepEqual(JSON.parse(store.memoryReceipt(id).ids),['profile-1','recall-2']);
  await send('我之前的约定','qq:c2c:stranger');assert.equal(seen.at(-1).memoryContext,'');
  assert.match((await send('/remember 新约定')).text,/saved-3/);
});
test('explicit saves have stable idempotency and source receipts; failure never acknowledges success',async t=>{
  const {memory,calls}=fixture(t);await memory.warmup();
  await memory.remember('qq:c2c:owner','只在校验成功后继续','input-1');
  await memory.remember('qq:c2c:owner','只在校验成功后继续','input-1');
  const saves=calls.filter(c=>c.name==='memory_save');assert.equal(saves[0].args.idempotencyKey,saves[1].args.idempotencyKey);
  assert.equal(saves[0].args.sourceRefs[0].revision,'input-1');assert.equal(saves[0].args.content,'只在校验成功后继续');
  memory.transport.call=async()=>{throw new Error('write failed');};
  await assert.rejects(memory.remember('qq:c2c:owner','另一个约定','input-2'),/write failed/);
});
test('stop during memory lookup prevents engine dispatch',async t=>{
  const {dir}=fixture(t),store=new Store(dir);let enter,runs=0;
  const entered=new Promise(r=>enter=r);
  const memory={prepare(_c,_t,{signal}){enter();return new Promise(resolve=>signal.addEventListener('abort',()=>resolve({context:'',status:'unavailable',ids:[],ms:1}),{once:true}));}};
  const bridge=new Bridge({store,memory,engines:{opencode:{async create(){return 's';},async run(){runs++;return 'unexpected';}}}});
  t.after(async()=>{await bridge.close();store.close();});
  const work=bridge.handle({conversation:'web:test',text:'记忆问题',inputId:'x'});await entered;
  await bridge.handle({conversation:'web:test',text:'/stop',inputId:'stop'});await work;
  assert.equal(runs,0);assert.equal(store.latest('web:test').status,'interrupted');
});
test('deleting a configured profile seed does not disable all other inherited memory',async t=>{
  const {memory}=fixture(t);await memory.warmup();const call=memory.transport.call.bind(memory.transport);
  memory.transport.call=(name,args)=>{if(name==='memory_get')throw Object.assign(Error('not found'),{code:'not_found'});return call(name,args);};memory.invalidate();
  const result=await memory.prepare('qq:c2c:owner','我之前的项目约定是什么');assert.equal(result.status,'recalled');assert.deepEqual(result.ids,['recall-2']);assert.doesNotMatch(result.context,/profile-1/);
});
test('permission or identity failure clears cached personal evidence instead of injecting it again',async t=>{
  const {memory}=fixture(t);await memory.warmup();const call=memory.transport.call.bind(memory.transport);
  memory.transport.call=(name,args)=>{if(name==='memory_brief')throw Object.assign(Error('scope denied'),{code:'scope_denied'});return call(name,args);};
  const result=await memory.prepare('qq:c2c:owner','我之前的项目约定是什么');assert.equal(result.status,'not_authorized');assert.equal(JSON.parse(result.context).records.length,0);assert.equal(memory.profile,null);
});

test('a memory excerpt stays explicitly partial when included in agent evidence',()=>{
  const e=memoryEvidence(null,{results:[{id:'a',partial:true,excerpt:'EQUEUE731',basis:'literal',read:{tool:'memory_get',arguments:{nodeId:'a'}}}]},'recalled');
  const [record]=JSON.parse(e.context).records;
  assert.equal(record.partial,true);assert.equal(record.content,undefined);
  assert.equal(record.excerpt,'EQUEUE731');assert.equal(record.read.arguments.nodeId,'a');
});
