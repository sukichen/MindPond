import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {CodexEngine} from '../src/engines/codex.mjs';
test('Codex JSON-RPC lifecycle, streaming and confirmed interruption',async t=>{
  const dir=mkdtempSync(path.join(os.tmpdir(),'pondbridge-codex-')),bin=path.join(dir,'codex-fixture');
  writeFileSync(bin,`#!/usr/bin/env node
import('node:readline').then(({createInterface})=>{
let timer;
const send=m=>process.stdout.write(JSON.stringify(m)+'\\n');
createInterface({input:process.stdin}).on('line',l=>{
const q=JSON.parse(l);if(!q.id)return;
let result={};
if(q.method==='model/list')result={data:[{model:'fixture-model'}]};
if(q.method==='thread/start')result={thread:{id:'thr-fixture'}};
if(q.method==='turn/start'){
result={turn:{id:'turn-fixture'}};
if(q.params.input[0].text!=='slow'&&!q.params.input[0].text.includes('source-memory-123')){send({id:q.id,error:{message:'memory evidence missing'}});return;}
if(q.params.input[0].text!=='slow')timer=setTimeout(()=>{
send({method:'item/agentMessage/delta',params:{threadId:'thr-fixture',delta:'真实协议'}});
send({method:'turn/completed',params:{threadId:'thr-fixture',turn:{status:'completed'}}});
},10);
}
send({id:q.id,result});
if(q.method==='turn/interrupt'){clearTimeout(timer);send({method:'turn/completed',params:{threadId:'thr-fixture',turn:{status:'interrupted'}}});}
});
});`,{mode:0o700});
  const old=process.env.CODEX_BIN;process.env.CODEX_BIN=bin;
  const engine=new CodexEngine({directory:dir,home:dir});
  t.after(()=>{engine.close();if(old===undefined)delete process.env.CODEX_BIN;else process.env.CODEX_BIN=old;rmSync(dir,{recursive:true,force:true});});
  assert.deepEqual(await engine.models(),['fixture-model']);assert.equal(await engine.create(),'thr-fixture');
  let text='';assert.equal(await engine.run({session:'thr-fixture',text:'hi',memoryContext:'source-memory-123',signal:new AbortController().signal,onDelta:d=>text+=d}),'真实协议');assert.equal(text,'真实协议');
  const controller=new AbortController(),pending=engine.run({session:'thr-fixture',text:'slow',signal:controller.signal,onDelta:()=>{}});setTimeout(()=>controller.abort(),30);
  await assert.rejects(pending,e=>e.confirmed===true);
});


test('Codex reloads a reused thread before verifying its role tools and preserves the binding if discovery fails',async()=>{
  const engine=new CodexEngine({directory:'/tmp',home:'/tmp'});
  engine.ready=async()=>{};
  let current,discover=true;
  const calls=[];
  engine.rpc=async(method,params)=>{
    calls.push(method);
    if(method==='thread/resume'){
      current??={tools:params.config?.mcp_servers.pond_files.enabled_tools||[]};
      return {thread:{id:'same'}};
    }
    if(method==='thread/unsubscribe'){current=null;return {status:'unsubscribed'};}
    if(method==='thread/loaded/list')return {data:current?['same']:[]};
    if(method==='mcpServerStatus/list')return {data:[{name:'pond_files',tools:Object.fromEntries((discover?current.tools:[]).map(name=>[name,{}]))}]};
    assert.fail('Unexpected RPC '+method);
  };
  await engine.loadThread('same');
  const tools={mcpURL:'http://127.0.0.1:3217/mcp/mock',searchEnabled:true};
  assert.equal(await engine.prepareRoleSwitch({session:'same',tools}),'same');
  assert.deepEqual(calls,['thread/resume','thread/unsubscribe','thread/loaded/list','thread/resume','mcpServerStatus/list']);
  assert.deepEqual(current.tools,['pond_file','pond_search']);
  await engine.loadThread('same',tools);
  assert.equal(calls.length,5);
  discover=false;
  await assert.rejects(engine.run({session:'same',text:'test',tools:{...tools,searchEnabled:false},signal:AbortSignal.timeout(5000),onDelta(){}}),e=>/角色工具未加载完整/.test(e.message)&&!e.unsafeSession);
  assert.equal(calls.includes('turn/start'),false);
  discover=true;
  await engine.loadThread('same',{...tools,searchEnabled:false});
  assert.deepEqual(current.tools,['pond_file']);
});
