import test from 'node:test';
import path from 'node:path';
import {config} from '../src/config.mjs';
import assert from 'node:assert/strict';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,copyFileSync,symlinkSync,readFileSync,rmSync} from 'node:fs';
import {Store} from '../src/store.mjs';
import {Bridge} from '../src/bridge.mjs';
import {Roles} from '../src/roles.mjs';
import {OpenCodeWorker} from '../src/opencode-workers.mjs';
import {RoleProviders} from '../src/role-providers.mjs';
import {RoleTools} from '../src/role-tools.mjs';
import {OpenCodeEngine} from '../src/engines/opencode.mjs';
const testRuntime=process.env.PONDBRIDGE_TEST_RUNTIME||config().runtime;
const enabled=process.env.PONDBRIDGE_TEST_PROVIDER_NATIVE==='1';
test('real OpenCode preserves existing sessions and tools while isolating two role providers, key rotation and reset',{skip:!enabled,timeout:90000},async t=>{
 const runtime=mkdtempSync('/tmp/pond-provider-native-'),store=new Store(runtime),requests=[];
 const backend=http.createServer(async(req,res)=>{
  let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw);requests.push({auth:req.headers.authorization,body});
  const count=body.messages?.filter(m=>m.role==='tool').length||0,tool=body.tools?.find(t=>t.function?.name==='pond_file')&&count===0;
  const delta=tool?{role:'assistant',tool_calls:[{index:0,id:'call-provider-fixture',type:'function',function:{name:'pond_file',arguments:JSON.stringify({action:'write',path:'provider-proof.txt',content:'role-scoped tool worked'})}}]}:{role:'assistant',content:'provider fixture complete'};
  if(!body.stream){res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({id:'fixture',object:'chat.completion',created:1,model:body.model,choices:[{index:0,message:delta,finish_reason:tool?'tool_calls':'stop'}]}));return;}
  res.writeHead(200,{'Content-Type':'text/event-stream'});for(const [value,reason] of [[delta,null],[{},tool?'tool_calls':'stop']])res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',created:1,model:body.model,choices:[{index:0,delta:value,finish_reason:reason}]})+'\n\n');res.end('data: [DONE]\n\n');
 });await new Promise(r=>backend.listen(0,'127.0.0.1',r));
 const reservation=http.createServer();await new Promise(r=>reservation.listen(0,'127.0.0.1',r));const port=reservation.address().port;await new Promise(r=>reservation.close(r));
 for(const d of ['home','config-root/opencode/tools','data','cache','state','work'])mkdirSync(runtime+'/'+d,{recursive:true,mode:0o700});
 copyFileSync(new URL('../src/opencode-role-tool.mjs',import.meta.url),runtime+'/config-root/opencode/tools/pond_file.ts');
 for(const name of ['package.json','package-lock.json'])copyFileSync(path.join(testRuntime,'config-root/opencode',name),runtime+'/config-root/opencode/'+name);
 symlinkSync(path.join(testRuntime,'config-root/opencode/node_modules'),runtime+'/config-root/opencode/node_modules');
 const baseURL='http://127.0.0.1:'+backend.address().port+'/v1';
 const base={model:'base/test',small_model:'base/test',autoupdate:false,share:'disabled',snapshot:false,default_agent:'pond-chat',permission:{'*':'deny'},agent:{'pond-chat':{mode:'primary',prompt:'test',permission:{'*':'deny'}},'pond-role':{mode:'primary',prompt:'test',permission:{'*':'deny',pond_file:'allow'}}},provider:{base:{npm:'@ai-sdk/openai-compatible',options:{baseURL,apiKey:'base-dummy-key'},models:{test:{name:'test',limit:{context:32000,output:1024}}}}}};
 writeFileSync(runtime+'/base.json',JSON.stringify(base),{mode:0o600});const overlay={...base};delete overlay.model;delete overlay.small_model;
 const engine=new OpenCodeEngine({url:'http://127.0.0.1:'+port,directory:runtime+'/work',password:'native-fixture',model:'base/test'});
 const personal={authorized:c=>c==='web:owner',status:()=> 'fixture',close(){}},bridge=new Bridge({store,engines:{opencode:engine},memory:personal});const roles=bridge.roles=new Roles({store,bridge,personal,office:{}});
 const tools=bridge.roleTools=new RoleTools({runtime,roles,bridge}),endpoint=await tools.listen();bridge.providers=new RoleProviders({runtime,store,engine,workerFactory:(_role,nativeConfig)=>new OpenCodeWorker({runtime,baseConfig:base,nativeConfig,toolEndpoint:endpoint})});
 const child=spawn(process.env.OPENCODE_BIN||'opencode',['serve','--hostname','127.0.0.1','--port',String(port),'--pure','--print-logs','--log-level','ERROR'],{cwd:runtime+'/work',env:{PATH:process.env.PATH,HOME:runtime+'/home',XDG_CONFIG_HOME:runtime+'/config-root',XDG_DATA_HOME:runtime+'/data',XDG_CACHE_HOME:runtime+'/cache',XDG_STATE_HOME:runtime+'/state',OPENCODE_CONFIG:runtime+'/base.json',OPENCODE_CONFIG_CONTENT:JSON.stringify(overlay),OPENCODE_SERVER_PASSWORD:'native-fixture',OPENCODE_DISABLE_AUTOUPDATE:'true',OPENCODE_DISABLE_MODELS_FETCH:'true',PONDBRIDGE_TOOL_URL:endpoint.url,PONDBRIDGE_TOOL_TOKEN:endpoint.token},stdio:['ignore','ignore','pipe']});let diagnostics='';child.stderr.on('data',c=>diagnostics+=c);
 t.after(async()=>{await bridge.close();if(child.exitCode===null){const ended=new Promise(r=>child.once('exit',r));child.kill('SIGKILL');await ended;}backend.closeAllConnections();await new Promise(r=>backend.close(r));store.close();rmSync(runtime,{recursive:true,force:true});});
 let ready=false;for(let n=0;n<120;n++){try{if((await engine.request('/global/health')).healthy){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,100));}assert.ok(ready);
 for(const id of ['role-a','role-b']){
  const session=await engine.create(),role={id,createKey:id,name:id,introduction:'test',engine:'opencode',model:'base/test',session,mindpondId:'mp-'+id,status:'active',permissions:{read:true,write:true,execute:false},memoryIds:['existing-memory']};roles.save(role);roles.bind(role);
  await engine.run({session,text:'baseline-context-'+id,signal:AbortSignal.timeout(10000),onDelta:()=>{}});
  const settings={mode:'custom',provider:'same-provider',baseURL,api:'openai-chat',modelId:'test',apiKey:'dummy-'+id,contextWindow:32000,maxOutputTokens:1024,supportsImages:false};
  await roles.configureProvider('web:owner',id,settings,0);assert.equal(roles.get(id).session,session);
 }
 requests.length=0;
 await Promise.all(['role-a','role-b'].map(async id=>{
  const role=roles.get(id),lease=tools.enter(role,'provider-'+id,AbortSignal.timeout(15000));
  try{const adapter=roles.adapter(role);assert.deepEqual(await adapter.models(),['same-provider/test']);const config=await adapter.request('/config');assert.equal(config.small_model,'pondbridge-role-'+id+'/test');assert.deepEqual(config.enabled_providers,['pondbridge-role-'+id]);await adapter.run({session:role.session,text:'write role file',model:role.model,tools:lease,signal:AbortSignal.timeout(15000),onDelta:()=>{}});}catch(error){console.error(JSON.stringify({nativeError:error.message,requests:requests.map(r=>({auth:r.auth,model:r.body.model,tools:r.body.tools?.map(t=>t.function?.name),messages:r.body.messages?.slice(-2)})),diagnostics:diagnostics.slice(-7000)}));throw error;}finally{lease.release();}
  assert.equal(readFileSync(tools.root(role)+'/provider-proof.txt','utf8'),'role-scoped tool worked');
 }));
 for(const id of ['role-a','role-b']){const own=requests.filter(r=>r.auth==='Bearer dummy-'+id);assert.ok(own.length>=2);assert.ok(own.every(r=>r.body.model==='test'));assert.ok(own.some(r=>JSON.stringify(r.body.messages).includes('baseline-context-'+id)));assert.ok(own.every(r=>!JSON.stringify(r.body.messages).includes('baseline-context-'+(id==='role-a'?'role-b':'role-a'))));}
 assert.ok(requests.every(r=>r.auth!=='Bearer base-dummy-key'),'custom role title/small-model tasks must use their own credential');
 const role=roles.get('role-a'),before={...role};await roles.configureProvider('web:owner','role-a',{mode:'custom',provider:'same-provider',baseURL,api:'openai-chat',modelId:'next-model',apiKey:'',contextWindow:32000,maxOutputTokens:1024},1);
 assert.deepEqual(await roles.models('opencode','role-a'),['same-provider/next-model']);assert.deepEqual(await roles.models('opencode','role-b'),['same-provider/test']);assert.equal(roles.get('role-a').session,before.session);assert.equal(roles.get('role-a').mindpondId,before.mindpondId);
 const updated=roles.get('role-a');await roles.adapter(updated).run({session:updated.session,text:'verify updated model',model:updated.model,signal:AbortSignal.timeout(15000),onDelta:()=>{}});assert.equal(requests.at(-1).auth,'Bearer dummy-role-a');assert.equal(requests.at(-1).body.model,'next-model');
 await roles.configureProvider('web:owner','role-a',{mode:'custom',provider:'same-provider',baseURL,api:'openai-chat',modelId:'next-model',apiKey:'dummy-rotated-role-a',contextWindow:32000,maxOutputTokens:1024},2);
 const rotated=roles.get('role-a');await roles.adapter(rotated).run({session:rotated.session,text:'verify rotated key',model:rotated.model,signal:AbortSignal.timeout(15000),onDelta:()=>{}});assert.equal(requests.at(-1).auth,'Bearer dummy-rotated-role-a');
 await roles.configureProvider('web:owner','role-a',{mode:'default'},3);assert.equal(roles.adapter(roles.get('role-a')),engine);assert.equal(roles.get('role-a').model,'base/test');assert.equal(roles.get('role-b').model,'same-provider/test');
 await engine.run({session:role.session,text:'verify reset continues original session',model:'base/test',signal:AbortSignal.timeout(15000),onDelta:()=>{}});assert.equal(requests.at(-1).auth,'Bearer base-dummy-key');assert.ok(JSON.stringify(requests.at(-1).body.messages).includes('baseline-context-role-a'));
 console.log(JSON.stringify({check:'native-role-providers',sessionContinuity:true,roleIsolation:true,toolsPreserved:true,smallModelScoped:true,resetPreservesSession:true}));
});
