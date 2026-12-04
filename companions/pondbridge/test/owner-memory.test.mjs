import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,statSync} from 'node:fs';
import {OwnerMemoryConnection} from '../src/owner-memory.mjs';
function fixture(t){
 const runtime=mkdtempSync('/tmp/pond-owner-http-'),dir=runtime+'/office-credentials';mkdirSync(dir);writeFileSync(dir+'/owner-memory.json',JSON.stringify({agentId:'pondbridge-human-owner',token:'private-fixture-token'}),{mode:0o600});t.after(()=>rmSync(runtime,{recursive:true,force:true}));
 let bound=false,lost=false,expired=false,initializations=0;const calls=[];
 const office={mcpURL:'http://127.0.0.1:1',admin:async()=>({agents:[{id:'pondbridge-human-owner',principal:'pondbridge-owner',host:'pondbridge',state:'active'}]}),rpc:async(url,token,body,session,headers)=>{
  assert.equal(token,'private-fixture-token');assert.equal(headers['X-MindPond-Identity'],'connection');assert.equal(body.params?._meta,undefined);
  if(body.method==='initialize'){initializations++;return{session:'session-'+initializations};}if(body.method==='notifications/initialized')return{};
  const name=body.params.name;calls.push(name);if(expired){expired=false;throw Object.assign(Error('session not found'),{status:404});}
  if(name==='memory_identity')return{data:{content:[{type:'text',text:JSON.stringify({owner:bound?{kind:'agent',id:'worker'}:{kind:'user',id:'default'},identity:{mode:bound?'role':'unbound_connection',hostId:'pondbridge-human-owner',bindingId:bound?'role-binding':null}})}]}};
  if(lost)throw Object.assign(Error('server response lost'),{status:500});return{data:{content:[{type:'text',text:JSON.stringify({id:'record'})}]}};
 }};
 const connection=new OwnerMemoryConnection({office,runtime});t.after(()=>connection.close());return{connection,calls,bound(){bound=true;},lost(){lost=true;},expire(){expired=true;},initializations:()=>initializations,tokenMode:()=>statSync(dir+'/owner-memory.json').mode&0o777};
}
test('owner memory uses an independent explicit connection, checks identity, and refuses role rebinding before reading',async t=>{
 const f=fixture(t);assert.equal((await f.connection.call('memory_get',{nodeId:'original'})).id,'record');assert.equal(f.tokenMode(),0o600);f.bound();const before=f.calls.filter(n=>n==='memory_get').length;await assert.rejects(()=>f.connection.call('memory_get',{nodeId:'original'}),/绑定角色|身份不匹配/);assert.equal(f.calls.filter(n=>n==='memory_get').length,before);
});
test('owner memory recovers an explicit expired transport session but never repeats an uncertain write',async t=>{
 const f=fixture(t);await f.connection.call('memory_identity');f.expire();await f.connection.call('memory_get',{nodeId:'original'});assert.equal(f.initializations(),2);f.lost();await assert.rejects(()=>f.connection.call('memory_save',{content:'test',idempotencyKey:'once'}),/response lost/);assert.equal(f.calls.filter(n=>n==='memory_save').length,1);
});
