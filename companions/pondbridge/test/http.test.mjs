import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../src/store.mjs';
import {Bridge} from '../src/bridge.mjs';
import {MockEngine} from '../src/engines/mock.mjs';
import {createServer} from '../src/server.mjs';
import {root} from '../src/config.mjs';
test('real HTTP streaming, browser identity, cross-origin protection and refresh history',async t=>{
  const dir=mkdtempSync(path.join(os.tmpdir(),'pondbridge-http-')),store=new Store(dir),bridge=new Bridge({store,engines:{mock:new MockEngine()},defaultEngine:'mock'}),server=createServer({bridge,store,root});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${server.address().port}`;
  t.after(async()=>{await bridge.close();await new Promise(r=>server.close(r));store.close();rmSync(dir,{recursive:true,force:true});});
  const landing=await fetch(base);assert.equal(landing.status,200);assert.match(await landing.text(),/Pondbridge/);assert.match(landing.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  const cookie=landing.headers.get('set-cookie').split(';')[0];
  const denied=await fetch(base+'/api/chat',{method:'POST',headers:{Origin:'https://evil.test','Content-Type':'application/json'},body:'{}'});assert.equal(denied.status,403);
  const r=await fetch(base+'/api/chat',{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify({text:'你好',inputId:'http1'})});
  const events=(await r.text()).trim().split('\n').map(x=>JSON.parse(x));assert.equal(events[0].type,'start');assert.ok(events.some(x=>x.type==='delta'));assert.equal(events.at(-1).type,'done');
  const state=await (await fetch(base+'/api/state',{headers:{Cookie:cookie}})).json();assert.equal(state.history.length,1);assert.match(state.history[0].text,/模拟模式/);
  const brief=await(await fetch(base+'/api/state?history=0',{headers:{Cookie:cookie}})).json();assert.equal(brief.engine,'mock');assert.equal(brief.busy,false);for(const key of ['history','outputs','latest'])assert.equal(key in brief,false);
  const other=await (await fetch(base+'/api/state')).json();assert.equal(other.history.length,0);
});

test('a quiet long-running turn sends proxy heartbeats without changing its answer',async t=>{
 const dir=mkdtempSync(path.join(os.tmpdir(),'pondbridge-heartbeat-')),store=new Store(dir);
 let release,started;const gate=new Promise(r=>release=r),ready=new Promise(r=>started=r);
 const engine={model:'fixture',create:async()=> 'session',async run(){started();await gate;return '任务完成';}};
 const bridge=new Bridge({store,engines:{mock:engine},defaultEngine:'mock'}),server=createServer({bridge,store,root,heartbeatMs:20});await new Promise(r=>server.listen(0,'127.0.0.1',r));
 t.after(async()=>{release();await bridge.close();await new Promise(r=>server.close(r));store.close();rmSync(dir,{recursive:true,force:true});});
 const response=await fetch(`http://127.0.0.1:${server.address().port}/api/chat`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({text:'制作文件',inputId:'heartbeat'})});await ready;
 const reader=response.body.getReader(),decoder=new TextDecoder();let body='';
 while(!body.includes('heartbeat')){const chunk=await reader.read();assert.equal(chunk.done,false);body+=decoder.decode(chunk.value,{stream:true});}
 release();while(true){const chunk=await reader.read();if(chunk.done)break;body+=decoder.decode(chunk.value,{stream:true});}
 const events=body.trim().split('\n').map(JSON.parse);assert.ok(events.some(e=>e.type==='heartbeat'));assert.equal(events.at(-1).type,'done');assert.equal(events.at(-1).text,'任务完成');
});
