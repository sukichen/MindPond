import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {Bridge} from '../src/bridge.mjs';
import {Store} from '../src/store.mjs';
import {QQ,parseQQ} from '../src/qq.mjs';
import {helpGuide} from '../src/help.mjs';

test('all help pages survive QQ reply limits and never invoke inference, model listing or memory retrieval',async t=>{
  const dir=mkdtempSync('/tmp/pondbridge-help-'),store=new Store(dir);
  const forbidden=()=>{throw Error('help must not call inference or remote tools');};
  const bridge=new Bridge({store,engines:{opencode:{model:'volcengine-agent-plan/deepseek-v4.1-flash',create:forbidden,run:forbidden,models:forbidden}},memory:{status:()=> '已接入',prepare:forbidden,call:forbidden}});
  const qq=new QQ({bridge,store,env:{}});let sent;
  qq.send=async(_m,content)=>{sent=content;};
  t.after(async()=>{await bridge.close();store.close();rmSync(dir,{recursive:true,force:true});});
  for(const topic of ['','1','2','3','4','5','6','7','files','附件','roles','角色','memory','engine','tasks','limits','记忆']){
    const m=parseQQ({t:'C2C_MESSAGE_CREATE',d:{id:crypto.randomUUID(),author:{user_openid:'owner'},content:'/help'+(topic?' '+topic:'')}});
    await qq.receive(m);
    assert.ok(Array.from(sent).length<1800,topic+' exceeds QQ limit');
    assert.match(sent,/更多帮助：/);assert.equal(sent,store.delivery(m.id).content);assert.doesNotMatch(sent,/…完整结果|请缩小查询范围/);
  }
  assert.equal(store.latest('qq:c2c:owner'),undefined);
  assert.match(helpGuide('',{engine:'opencode',model:'custom-model'}),/custom-model/);
  assert.match(helpGuide('2'),/建议确认前不会写入长期记忆/);
  assert.match(helpGuide('5'),/角色管理中可开启豆包搜索/);
});
test('help stays usable during an active answer, and unknown topics give navigation',async t=>{
  const dir=mkdtempSync('/tmp/pondbridge-help-busy-'),store=new Store(dir),bridge=new Bridge({store,engines:{opencode:{}}});
  bridge.active.set('qq:c2c:owner',{id:'Tbusy',controller:new AbortController()});
  t.after(async()=>{await bridge.close();store.close();rmSync(dir,{recursive:true,force:true});});
  const events=[];await bridge.handle({conversation:'qq:c2c:owner',text:'/help memory',emit:e=>events.push(e)});
  assert.equal(events.at(-1).type,'reply');assert.match(events.at(-1).text,/记忆怎么用/);assert.equal(bridge.active.has('qq:c2c:owner'),true);
  assert.match(helpGuide('nonsense'),/没有这个帮助主题/);
});
