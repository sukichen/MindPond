import test from 'node:test';
import assert from 'node:assert/strict';
import {Office} from '../src/office.mjs';

test('MindPond transport reports the unavailable dependency without replaying a request',async t=>{
  const refused=new TypeError('fetch failed',{cause:{code:'ECONNREFUSED'}});
  const fetch=t.mock.method(globalThis,'fetch',async()=>{throw refused;});
  t.mock.method(console,'error',()=>{});
  const office=new Office({runtime:'/unused'});
  await assert.rejects(office.admin('/api/office-admin/state'),error=>error.cause===refused&&error.message.includes('MindPond 管理接口暂时无法连接'));
  await assert.rejects(office.rpc('http://127.0.0.1:7904/mcp','test',{id:1,method:'tools/call'}),error=>error.cause===refused&&error.message.includes('MindPond 角色与记忆接口暂时无法连接'));
  assert.equal(fetch.mock.callCount(),2);
});
test('new Codex roles bootstrap a persisted thread before MindPond binds its identity',async()=>{
 const office=new Office({runtime:'/unused'}),stages=[];let persisted=false;
 const role={id:'new-role',engine:'codex',model:'test-model',name:'助手',engineAdapter:{create(){throw Error('must initialize before binding');},async prepareRoleSwitch({model}){assert.equal(model,'test-model');persisted=true;return 'persisted-thread';}}};
 office.call=async(_role,name)=>{assert.equal(persisted,true);if(name==='role_application')return {applicationId:'application'};if(name==='role_sync')return {identity:{roleId:'mindpond-role'}};if(name==='memory_identity')return {owner:{kind:'agent',id:'mindpond-role'}};throw Error(name);};
 await office.provision(role,()=>stages.push(role.provisionStage));assert.equal(role.session,'persisted-thread');assert.equal(role.mindpondId,'mindpond-role');assert.ok(stages.includes('mindpond_application'));assert.equal(stages.at(-1),'ready');
});
