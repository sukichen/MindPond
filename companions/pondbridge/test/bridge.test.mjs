import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../src/store.mjs';
import {Bridge} from '../src/bridge.mjs';
import {parseQQ,QQ} from '../src/qq.mjs';
function fixture(t,engine={async create(){return 's1';},async run({onDelta}){onDelta('你好');return '你好';},async models(){return ['provider/model'];}}){
  const dir=mkdtempSync(path.join(os.tmpdir(),'pondbridge-test-')),store=new Store(dir),bridge=new Bridge({store,engines:{opencode:engine,codex:engine}});
  t.after(async()=>{await bridge.close();store.close();rmSync(dir,{recursive:true,force:true});});
  const handle=async(text,conversation='web:a',inputId=crypto.randomUUID())=>{const events=[];await bridge.handle({conversation,text,inputId,emit:e=>events.push(e)});return events;};
  return {store,bridge,handle};
}
test('ordinary chat calls only create/run; persistent session reused; exact input replay never generates twice',async t=>{
  let creates=0,runs=0;const f=fixture(t,{async create(){creates++;return 's';},async run({onDelta}){runs++;onDelta('正文');return '正文';}});
  const events=await f.handle('解释缓存','web:a','input-1');assert.equal(events.at(-1).type,'done');assert.ok(events.at(-1).firstMs>=0);
  await f.handle('解释缓存','web:a','input-1');await f.handle('再举个例子');assert.equal(creates,1);assert.equal(runs,2);
});
test('status/result cannot read another conversation; result pages preserve Unicode',async t=>{
  const f=fixture(t,{async create(){return 's';},async run({onDelta}){const text='🐟'.repeat(2500);onDelta(text);return text;}});
  const id=(await f.handle('长回答')).at(-1).id;
  assert.match((await f.handle('/result '+id,'web:b')).at(-1).text,/未找到/);
  const a=(await f.handle('/result '+id+' 1')).at(-1).text,b=(await f.handle('/result '+id+' 3')).at(-1).text;
  assert.equal((a.match(/🐟/gu)||[]).length,1200);assert.equal((b.match(/🐟/gu)||[]).length,100);
});
test('slash command replay is idempotent; unknown command is never forwarded',async t=>{
  const f=fixture(t);await f.handle('/use codex','web:a','same');await f.handle('/use opencode');
  await f.handle('/use codex','web:a','same');assert.equal(f.bridge.state('web:a').engine,'opencode');
  assert.match((await f.handle('/rm everything')).at(-1).text,/未知命令/);assert.equal(f.store.latest('web:a'),undefined);
});
test('busy conversation still answers status and stop; lock held until confirmed',async t=>{
  let entered;const ready=new Promise(r=>entered=r);
  const f=fixture(t,{async create(){return 's';},run({signal}){entered();return new Promise((_,reject)=>signal.addEventListener('abort',()=>setTimeout(()=>reject(Object.assign(new Error('stopped'),{confirmed:true})),20),{once:true}));}});
  const work=f.handle('你好');await ready;
  assert.match((await f.handle('另一条')).at(-1).text,/尚未结束/);
  assert.match((await f.handle('/status')).at(-1).text,/running/);
  assert.match((await f.handle('/stop')).at(-1).text,/等待引擎确认/);
  assert.equal(f.bridge.active.has('web:a'),true);await work;assert.equal(f.store.latest('web:a').status,'interrupted');
});
test('conversations execute independently; uncertain stop detaches unsafe session',async t=>{
  let entered;const ready=new Promise(r=>entered=r);
  const f=fixture(t,{async create(){return crypto.randomUUID();},run({text,signal,onDelta}){if(text==='slow'){entered();return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(new Error('unconfirmed')),{once:true}));}onDelta('快');return Promise.resolve('快');}});
  const work=f.handle('slow');await ready;
  assert.equal((await f.handle('fast','web:b')).at(-1).type,'done');await f.handle('/stop');await work;
  assert.equal(f.store.latest('web:a').status,'stop_unconfirmed');assert.equal(f.store.binding('web:a','opencode').session,null);
});
test('restart fences unfinished runs and unknown delivery without inference replay',t=>{
  const dir=mkdtempSync(path.join(os.tmpdir(),'pondbridge-restart-'));let store=new Store(dir);
  store.start({id:'T1',conversation:'a',input_id:'i',engine:'opencode',prompt:'x',started:1});
  store.putDelivery({input_id:'i',conversation:'a',target:'target',kind:'c2c',content:'x',status:'sending'});store.close();store=new Store(dir);
  assert.equal(store.latest('a').status,'interrupted');assert.equal(store.delivery('i').status,'unknown');assert.equal(store.sequence('i'),1);assert.equal(store.sequence('i'),2);
  store.close();rmSync(dir,{recursive:true,force:true});
});
test('QQ parser separates each member and does not mistake channel DMs for C2C',()=>{
  const event={t:'GROUP_AT_MESSAGE_CREATE',d:{id:'1',group_openid:'g',author:{member_openid:'u'},content:'<@!123> 你好'}};
  const a=parseQQ(event);assert.equal(a.conversation,'qq:group:g:u');assert.equal(a.text,'你好');
  event.d.author.member_openid='v';assert.notEqual(parseQQ(event).conversation,a.conversation);
  assert.equal(parseQQ({t:'DIRECT_MESSAGE_CREATE',d:event.d}),null);
});
test('QQ deduplicates in-flight redelivery before inference resolves',async t=>{
  const f=fixture(t);let resolve,calls=0;
  const bridge={handle:async({emit})=>{calls++;await new Promise(r=>resolve=r);emit({type:'done',text:'done'});}};
  const qq=new QQ({bridge,store:f.store,env:{}});qq.send=async()=>{};
  const m={id:'qq1',conversation:'qq:c2c:u',target:'u',sender:'u',kind:'c2c',text:'hi',attachments:[],at:Date.now()};
  const first=qq.receive(m);await qq.receive(m);assert.equal(calls,1);resolve();await first;assert.equal(f.store.delivery('qq1').content,'done');
});
test('unbound QQ contact cannot access personal memory',async t=>{
  const f=fixture(t);assert.match((await f.handle('/memory identity','qq:c2c:u')).at(-1).text,/未授权/);
});
