import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,statSync,readdirSync} from 'node:fs';
import {parseEnv} from 'node:util';
import {Store} from '../src/store.mjs';
import {Bridge} from '../src/bridge.mjs';
import {AppSettings} from '../src/app-settings.mjs';
import {createServer} from '../src/server.mjs';
import {root} from '../src/config.mjs';
async function fixture(t){
 const runtime=mkdtempSync('/tmp/pond-default-key-'),store=new Store(runtime),calls={restart:0,model:0},envFile=runtime+'/.env',configFile=runtime+'/opencode.json';
 writeFileSync(envFile,'# owner config\nPONDBRIDGE_ARK_API_KEY="dummy-old-key"\nQQ_CLIENT_SECRET="unrelated-secret"\nOPENCODE_MODEL=ark/test\n',{mode:0o600});
 writeFileSync(configFile,JSON.stringify({model:'ark/test',provider:{ark:{npm:'@ai-sdk/openai-compatible',options:{baseURL:'https://models.example.test/v1',apiKey:'{env:PONDBRIDGE_ARK_API_KEY}'},models:{test:{modalities:{input:['text','image']},limit:{context:128000,output:8192}}}}}}));
 const bridge=new Bridge({store,engines:{opencode:{model:'ark/test',async create(){return 'session';},async run(){calls.model++;return 'answer';}}},memory:{status:()=> 'fixture',close(){}}});
 bridge.roles={require(c){if(!c.startsWith('web:'))throw Error('仅主人可以设置');},authorized:c=>c.startsWith('web:'),selected:()=>null,list:()=>[],locks:new Set(),provisioning:new Set(),transfers:new Map()};
 const options={bridge,runtime,envFile,configFile,restart:async()=>{calls.restart++;},restartDelay:5},settings=bridge.settings=new AppSettings(options),server=createServer({bridge,store,root});await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port,response=await fetch(base+'/api/state?history=0'),cookie=response.headers.get('set-cookie').split(';')[0];
 const request=(body,headers={})=>fetch(base+'/api/settings/default-provider',body===undefined?{headers:{Cookie:cookie,...headers}}:{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
 t.after(async()=>{await bridge.close();server.closeAllConnections();await new Promise(r=>server.close(r));store.close();rmSync(runtime,{recursive:true,force:true});});return{runtime,store,calls,bridge,settings,options,envFile,request};
}
test('default API Key has an owner-only API, persists privately, preserves unrelated settings and schedules one restart without inference',async t=>{
 const f=await fixture(t),response=await f.request(),publicData=await response.json();assert.equal(response.status,200);assert.equal(publicData.keyConfigured,true);assert.equal(publicData.provider,'ark');assert.doesNotMatch(JSON.stringify(publicData),/dummy-old-key|unrelated-secret|apiKey/);
 const saved=await f.request({apiKey:'dummy-new-key',expectedRevision:0});assert.equal(saved.status,200);const result=await saved.json();assert.equal(result.changed,true);assert.equal(result.restarting,true);assert.equal(result.revision,1);assert.doesNotMatch(JSON.stringify(result),/dummy-new-key|apiKey/);
 const env=parseEnv(readFileSync(f.envFile,'utf8'));assert.equal(env.PONDBRIDGE_ARK_API_KEY,'dummy-new-key');assert.equal(env.QQ_CLIENT_SECRET,'unrelated-secret');assert.equal(statSync(f.envFile).mode&0o777,0o600);
 const backup=f.runtime+'/settings-backups/'+readdirSync(f.runtime+'/settings-backups')[0];assert.equal(statSync(backup).mode&0o777,0o600);assert.match(readFileSync(backup,'utf8'),/dummy-old-key/);
 await new Promise(r=>setTimeout(r,20));assert.equal(f.calls.restart,1);assert.equal(f.calls.model,0);
 const events=[];await f.bridge.handle({conversation:'web:owner',text:'不要在重启时开始推理',emit:e=>events.push(e)});assert.match(events[0].text,/正在重新连接/);assert.equal(f.calls.model,0);
 f.settings.close();const reopened=new AppSettings(f.options);f.bridge.settings=reopened;assert.equal(reopened.get().revision,1);assert.equal(reopened.get().keyConfigured,true);assert.equal(reopened.get().restarting,false);
});
test('default Key updates reject stale forms, active jobs, invalid keys, hostile origins and non-owner callers without changing credentials',async t=>{
 const f=await fixture(t),initial=readFileSync(f.envFile,'utf8');
 assert.throws(()=>f.settings.save('qq:stranger',{apiKey:'dummy-new-key',expectedRevision:0}),/主人/);
 assert.equal((await f.request({apiKey:'dummy-new-key',expectedRevision:0},{Origin:'https://evil.test'})).status,403);
 for(const apiKey of ['','short','new\nkey-value','{env:PRIVATE}','valid-but-#broken'])assert.throws(()=>f.settings.save('web:owner',{apiKey,expectedRevision:0}));
 assert.throws(()=>f.settings.save('web:owner',{apiKey:'dummy-new-key',expectedRevision:5}),/已更新/);
 f.bridge.active.set('other',{controller:new AbortController()});assert.throws(()=>f.settings.save('web:owner',{apiKey:'dummy-new-key',expectedRevision:0}),/还有任务/);f.bridge.active.clear();
 f.bridge.pendingTurns=1;assert.throws(()=>f.settings.save('web:owner',{apiKey:'dummy-new-key',expectedRevision:0}),/还有任务/);f.bridge.pendingTurns=0;
 f.bridge.configuring=1;assert.throws(()=>f.settings.save('web:owner',{apiKey:'dummy-new-key',expectedRevision:0}),/还有任务/);f.bridge.configuring=0;
 assert.equal(readFileSync(f.envFile,'utf8'),initial);assert.equal(f.calls.restart,0);
 const unchanged=await(await f.request({apiKey:'dummy-old-key',expectedRevision:0})).json();assert.equal(unchanged.changed,false);assert.equal(unchanged.restarting,false);
});
