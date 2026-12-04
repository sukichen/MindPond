import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,statSync,existsSync,symlinkSync} from 'node:fs';
import http from 'node:http';
import {Store} from '../src/store.mjs';
import {Bridge} from '../src/bridge.mjs';
import {Roles} from '../src/roles.mjs';
import {OpenCodeEngine} from '../src/engines/opencode.mjs';
import {RoleProviders} from '../src/role-providers.mjs';
import {createServer} from '../src/server.mjs';
import {root} from '../src/config.mjs';
const input=(key='dummy-role-key')=>({mode:'custom',provider:'my-provider',baseURL:'https://models.example.test/v1',api:'openai-chat',modelId:'test-model',apiKey:key,supportsImages:true,contextWindow:128000,maxOutputTokens:8192});
async function fixture(t){
 const runtime=mkdtempSync('/tmp/pond-role-provider-'),store=new Store(runtime),reloads=[];let fail=false,release=null;
 const native=http.createServer(async(req,res)=>{
   const directory=req.headers['x-opencode-directory'];
   if(req.url==='/instance/dispose'){reloads.push(directory);if(release)await release;if(fail){res.writeHead(500).end();return;}res.writeHead(200,{'Content-Type':'application/json'}).end('true');return;}
   if(req.url==='/provider'){reloads.push(directory);if(release)await release;if(fail){res.writeHead(500).end();return;}const conf=JSON.parse(readFileSync(directory+'/opencode.json','utf8'));res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({all:Object.entries(conf.provider).map(([id,p])=>({id,models:p.models})),connected:Object.keys(conf.provider)}));return;}
   res.writeHead(404).end();
 });await new Promise(r=>native.listen(0,'127.0.0.1',r));
 const engine=new OpenCodeEngine({url:'http://127.0.0.1:'+native.address().port,model:'ark/default',directory:runtime+'/work'});engine.models=async()=>['ark/default','ark/other'];
 const personal={authorized:c=>c.startsWith('web:'),status:()=> 'fixture',close(){}},bridge=new Bridge({store,engines:{opencode:engine,codex:{model:'codex-test',models:async()=>['codex-test']}},memory:personal});
 const roles=bridge.roles=new Roles({store,bridge,personal,office:{}}),providers=bridge.providers=new RoleProviders({runtime,store,engine});
 for(const [id,name,engine] of [['role-a','助手甲','opencode'],['role-b','助手乙','opencode'],['role-c','Codex角色','codex']]){const r={id,createKey:id,name,introduction:'test',engine,model:engine==='opencode'?'ark/other':'codex-test',session:'original-session-'+id,mindpondId:'mp-'+id,status:'active',permissions:{read:true,write:true,execute:false},memoryIds:['memory-'+id]};roles.save(r);roles.bind(r);}
 const server=createServer({bridge,store,root});await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port,state=await fetch(base+'/api/state'),cookie=state.headers.get('set-cookie').split(';')[0],c='web:'+cookie.split('=')[1];
 const post=(body,headers={})=>fetch(base+'/api/roles/provider',{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/json',...headers},body:JSON.stringify(body)}),get=p=>fetch(base+p,{headers:{Cookie:cookie}}).then(r=>r.json());
 t.after(async()=>{await bridge.close();native.closeAllConnections();server.closeAllConnections();await Promise.all([new Promise(r=>native.close(r)),new Promise(r=>server.close(r))]);store.close();rmSync(runtime,{recursive:true,force:true});});
 return{runtime,store,bridge,roles,providers,reloads,c,post,get,setFail:value=>fail=value,setGate:value=>release=value};
}
test('role-scoped provider API stores private credentials, updates model, preserves native identity and never returns the key',async t=>{
 const f=await fixture(t),before=f.roles.get('role-a');
 const response=await f.post({id:'role-a',settings:input(),expectedRevision:0});assert.equal(response.status,200);const saved=await response.json();assert.equal(saved.role.provider.keyConfigured,true);assert.equal(saved.role.busy,false);assert.equal(saved.role.model,'my-provider/test-model');assert.doesNotMatch(JSON.stringify(saved),/dummy-role-key|apiKey/);
 const file=f.providers.file('role-a');assert.equal(statSync(file).mode&0o777,0o600);assert.equal(statSync(f.providers.root).mode&0o777,0o700);assert.match(readFileSync(file,'utf8'),/dummy-role-key/);
 const after=f.roles.get('role-a');for(const key of ['session','mindpondId','memoryIds','permissions'])assert.deepEqual(after[key],before[key]);assert.equal(f.store.binding('role:role-a','opencode').session,before.session);assert.equal(f.roles.get('role-b').model,'ark/other');
 assert.deepEqual(await f.roles.models('opencode','role-a'),['my-provider/test-model']);assert.deepEqual(await f.roles.models('opencode','role-b'),['ark/default','ark/other']);assert.equal(await f.roles.adapter(after).supportsImages('my-provider/test-model'),true);
 f.roles.select(f.c,'role-a');for(const p of ['/api/state','/api/roles','/api/roles/models?engine=opencode&id=role-a'])assert.doesNotMatch(JSON.stringify(await f.get(p)),/dummy-role-key|apiKey/);
 assert.doesNotMatch(JSON.stringify(f.store.db.prepare('SELECT data FROM role_providers').all()),/dummy-role-key|apiKey/);
 const defaulted=await f.roles.configureModel(f.c,'role-a','',after.modelRevision);assert.equal(defaulted.model,'my-provider/test-model');
 const reopened=new RoleProviders({runtime:f.runtime,store:f.store,engine:f.bridge.engines.opencode});assert.equal(reopened.adapter(after).model,'my-provider/test-model');assert.ok(f.reloads.length>=1);
});
test('blank keys preserve only the same destination, revisions reject stale saves, and reset removes the role secret',async t=>{
 const f=await fixture(t);await f.roles.configureProvider(f.c,'role-a',input(),0);
 const update={...input(''),modelId:'next-model'};const saved=await f.roles.configureProvider(f.c,'role-a',update,1);assert.equal(saved.provider.revision,2);assert.equal(saved.model,'my-provider/next-model');assert.match(readFileSync(f.providers.file('role-a'),'utf8'),/dummy-role-key/);
 for(const change of [{baseURL:'https://other.example.test/v1'},{provider:'another'},{api:'openai-responses'}])await assert.rejects(f.roles.configureProvider(f.c,'role-a',{...update,...change},2),/填写 API Key/);
 await assert.rejects(f.roles.configureProvider(f.c,'role-a',input('rotated-key'),1),/已更新/);assert.match(readFileSync(f.providers.file('role-a'),'utf8'),/dummy-role-key/);
 const reset=await f.roles.configureProvider(f.c,'role-a',{mode:'default'},2);assert.equal(reset.provider.mode,'default');assert.equal(reset.provider.keyConfigured,false);assert.equal(reset.model,'ark/other');assert.equal(existsSync(f.providers.file('role-a')),false);assert.equal(f.roles.adapter(f.roles.get('role-a')),f.bridge.engines.opencode);
});
test('provider edits reject unauthorized callers, Codex roles, unsafe configuration and changes during live tasks',async t=>{
 const f=await fixture(t);
 await assert.rejects(f.roles.configureProvider('qq:c2c:stranger','role-a',input(),0),/主人/);await assert.rejects(f.roles.configureProvider(f.c,'role-c',input(),0),/OpenCode/);
 const badOrigin=await f.post({id:'role-a',settings:input(),expectedRevision:0},{Origin:'https://evil.test'});assert.equal(badOrigin.status,403);
 for(const patch of [{provider:'__proto__'},{baseURL:'http://public.example.test/v1'},{baseURL:'https://models.example.test/v1?api_key=secret'},{baseURL:'https://{env:SECRET}/v1'},{apiKey:'{file:/etc/passwd}'},{apiKey:'bad\nkey'},{modelId:'../bad'},{api:'unknown'},{contextWindow:1024,maxOutputTokens:4096}])await assert.rejects(f.roles.configureProvider(f.c,'role-a',{...input(),...patch},0));
 f.bridge.active.set('role:role-a',{controller:new AbortController()});await assert.rejects(f.roles.configureProvider(f.c,'role-a',input(),0),/正在处理任务/);f.bridge.active.clear();assert.equal(f.reloads.length,0);
});
test('a failed reload restores previous credentials and metadata, and prevents fallback to another provider',async t=>{
 const f=await fixture(t);await f.roles.configureProvider(f.c,'role-a',input(),0);f.setFail(true);
 await assert.rejects(f.roles.configureProvider(f.c,'role-a',input('rotated-key'),1),/旧设置已保留/);assert.equal(f.providers.get('role-a').revision,1);assert.match(readFileSync(f.providers.file('role-a'),'utf8'),/dummy-role-key/);assert.doesNotMatch(readFileSync(f.providers.file('role-a'),'utf8'),/rotated-key/);
 assert.equal(f.roles.adapter(f.roles.get('role-a')).model,'my-provider/test-model');assert.equal(f.roles.adapter(f.roles.get('role-b')),f.bridge.engines.opencode);
 f.setFail(false);await f.roles.configureProvider(f.c,'role-a',input(''),1);assert.equal(f.roles.adapter(f.roles.get('role-a')).model,'my-provider/test-model');
 rmSync(f.providers.file('role-a'));assert.throws(()=>f.roles.adapter(f.roles.get('role-a')),/凭据缺失/);
});
test('saving a provider holds the role lock across reload, so simultaneous tasks and permission/model edits cannot race',async t=>{
 const f=await fixture(t);let release;f.setGate(new Promise(r=>release=r));const saving=f.roles.configureProvider(f.c,'role-a',input(),0);
 assert.equal(f.roles.locks.has('role-a'),true);assert.throws(()=>f.roles.configurePermissions(f.c,'role-a',{read:true},0),/正在处理任务/);await assert.rejects(f.roles.configureModel(f.c,'role-a','ark/default',0),/正在处理任务/);await assert.rejects(f.roles.configureProvider(f.c,'role-a',input('other-key'),0),/正在处理任务/);
 release();await saving;assert.equal(f.roles.locks.has('role-a'),false);assert.equal(f.providers.get('role-a').revision,1);
});
