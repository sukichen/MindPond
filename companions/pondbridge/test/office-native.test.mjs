import test from 'node:test';
import path from 'node:path';
import {config} from '../src/config.mjs';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync,existsSync,mkdirSync,readFileSync,cpSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {createServer as netServer} from 'node:net';
import {Store} from '../src/store.mjs';
import {Bridge} from '../src/bridge.mjs';
import {OpenCodeEngine} from '../src/engines/opencode.mjs';
import {CodexEngine} from '../src/engines/codex.mjs';
import {Office} from '../src/office.mjs';
import {Attachments} from '../src/attachments.mjs';
import {QQ,parseQQ} from '../src/qq.mjs';
import {Roles,RoleMemory} from '../src/roles.mjs';
const testRuntime=process.env.PONDBRIDGE_TEST_RUNTIME||config().runtime;
const release=process.env.PONDBRIDGE_TEST_MINDPOND_RELEASE||path.resolve(import.meta.dirname,'../../..');
async function port(){const s=netServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const p=s.address().port;await new Promise(r=>s.close(r));return p;}
const wait=ms=>new Promise(r=>setTimeout(r,ms));
test('real MindPond role approval, native metadata, private memory, allocation and full message lifecycle',{skip:process.env.PONDBRIDGE_TEST_OFFICE!=='1',timeout:120000},async t=>{
  assert.ok(existsSync(release+'/dist/mcp-http.js'));const dir=mkdtempSync('/tmp/pondbridge-real-office-'),webPort=await port(),mcpPort=await port(),accounts=dir+'/accounts.json';writeFileSync(accounts,JSON.stringify({version:2,grants:[]}),{mode:0o600});
  const env={PATH:process.env.PATH,HOME:dir,LANG:'C.UTF-8',MEMORY_DB_PATH:dir+'/graph.db',MEMORY_PORT:String(webPort),MEMORY_HOST:'127.0.0.1',MINDPOND_MCP_ACCOUNTS:accounts,MINDPOND_LOG_STDERR:'1',MINDPOND_EMBEDDING_MODE:'text'};
  let diagnostics='';const children=[spawn(process.execPath,[release+'/dist/server.js'],{cwd:dir,env}),spawn(process.execPath,[release+'/dist/mcp-http.js','serve','--config',accounts,'--db',dir+'/graph.db','--port',String(mcpPort)],{cwd:dir,env})];for(const child of children){child.stdout.on('data',c=>diagnostics+=c);child.stderr.on('data',c=>diagnostics+=c);}
  t.after(async()=>{for(const c of children)c.kill('SIGTERM');await wait(300);rmSync(dir,{recursive:true,force:true});});
  const adminURL=`http://127.0.0.1:${webPort}`,mcpURL=`http://127.0.0.1:${mcpPort}`;
  for(const url of [adminURL+'/health',mcpURL]){let ready=false;for(let n=0;n<100;n++){try{await fetch(url,{signal:AbortSignal.timeout(300)});ready=true;break;}catch{}await wait(100);}assert.ok(ready,diagnostics.slice(-3000));}
  const office=new Office({runtime:dir,adminURL,mcpURL}),store=new Store(dir+'/bridge');t.after(()=>store.close());
  const seen=[];const engines=Object.fromEntries(['opencode','codex'].map(engine=>[engine,{model:engine==='opencode'?'test/flash':'test-gpt',models:async()=>[engine==='opencode'?'test/flash':'test-gpt'],create:async()=>engine==='opencode'?'ses_'+randomUUID().replaceAll('-',''):randomUUID(),run:async x=>{seen.push(x);x.onDelta('角色回答');return '角色回答';}}]));
  const personal={authorized:c=>c==='web:owner'||c==='qq:c2c:owner',status:()=> 'human',prepare:async()=>{throw Error('role must never read human');},call:async()=>{throw Error('role must never use human');},close(){}};
  if(process.env.PONDBRIDGE_TEST_MODELS==='1'){
    for(const d of ['work','home','config','data','state','cache','codex-home'])mkdirSync(dir+'/'+d,{recursive:true,mode:0o700});
    cpSync(path.join(testRuntime,'cache'),dir+'/cache',{recursive:true});
    cpSync(path.join(testRuntime,'codex-home/auth.json'),dir+'/codex-home/auth.json');
    const p=await port(),configuration=readFileSync(path.join(testRuntime,'config/opencode.json'),'utf8');
    const child=spawn(process.env.OPENCODE_BIN||'opencode',['serve','--hostname','127.0.0.1','--port',String(p),'--pure'],{cwd:dir+'/work',env:{...process.env,HOME:dir+'/home',XDG_CONFIG_HOME:dir+'/config',XDG_DATA_HOME:dir+'/data',XDG_STATE_HOME:dir+'/state',XDG_CACHE_HOME:dir+'/cache',OPENCODE_CONFIG_CONTENT:configuration,OPENCODE_SERVER_PASSWORD:'isolated-acceptance',OPENCODE_DISABLE_AUTOUPDATE:'true'},stdio:'ignore'});children.push(child);
    engines.opencode=new OpenCodeEngine({url:'http://127.0.0.1:'+p,password:'isolated-acceptance',directory:dir+'/work',model:'volcengine-agent-plan/deepseek-v4.1-flash'});
    engines.codex=new CodexEngine({directory:dir+'/work',home:dir+'/codex-home'});t.after(()=>engines.codex.close());
    let healthy=false;for(let n=0;n<150;n++){try{if((await engines.opencode.request('/global/health')).healthy){healthy=true;break;}}catch{}await wait(100);}assert.ok(healthy,'native OpenCode startup');
    for(const engine of Object.values(engines)){const run=engine.run.bind(engine);engine.run=async x=>{seen.push(x);return run(x);};}
  }
  const bridge=new Bridge({store,engines,defaultEngine:'opencode',timeout:60000}),roles=new Roles({store,bridge,office,personal});bridge.roles=roles;bridge.memory=new RoleMemory(personal,roles);
  const human=await (await fetch(adminURL+'/api/memory/save',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({content:'主人偏好蓝色纸鹤',dimensions:['profile']})})).json();assert.ok(human.id,JSON.stringify(human));
  const first=await roles.create('web:owner',{name:'资料助手',introduction:'整理资料',engine:'opencode'},'create-first');assert.equal(first.status,'active',first.error);assert.ok(first.mindpondId);
  const again=await roles.create('web:owner',{name:'资料助手',introduction:'changed',engine:'codex'},'create-first');assert.equal(again.id,first.id);
  const second=await roles.create('web:owner',{name:'代码助手',introduction:'解释代码',engine:'codex',memoryIds:[human.id]},'create-second');assert.equal(second.status,'active',second.error);
  const r1=roles.get(first.id),r2=roles.get(second.id);
  const identity=await office.call(r1,'memory_identity',{},'memory');assert.deepEqual(identity.owner,{kind:'agent',id:first.mindpondId});
  await assert.rejects(()=>office.call(r1,'memory_get',{nodeId:human.id},'memory'));
  const brief=await office.call(r2,'memory_brief',{task:'主人偏好蓝色纸鹤'},'memory');assert.ok(brief.results.some(r=>(r.content||r.node?.content||'').includes('蓝色纸鹤')),JSON.stringify(brief));
  const saved=await bridge.memory.remember('role:'+first.id,'资料助手只用绿色纸鹤','remember1');assert.ok(saved.id);
  await assert.rejects(()=>office.call(r2,'memory_get',{nodeId:saved.id},'memory'));
  roles.select('qq:c2c:owner',first.id);const events=[];await bridge.handle({conversation:'qq:c2c:owner',text:'整理一下纸鹤资料',inputId:'task1',emit:e=>events.push(e)});assert.equal(events.at(-1).type,'done',JSON.stringify(events));assert.equal(seen.length,1);assert.equal(seen[0].session,r1.session);assert.match(seen[0].rolePrompt,/资料助手/);
  roles.select('web:owner',first.id);await bridge.handle({conversation:'web:owner',text:'继续',inputId:'task2',emit:()=>{}});assert.equal(seen[1].session,r1.session);
  if(process.env.PONDBRIDGE_TEST_MODELS==='1'){roles.select('web:owner',second.id);const gpt=[];await bridge.handle({conversation:'web:owner',text:'用一句话介绍你的角色职责。',inputId:'gpt-task',emit:e=>gpt.push(e)});assert.equal(gpt.at(-1).type,'done',JSON.stringify(gpt));assert.equal(seen.at(-1).session,r2.session);console.log(JSON.stringify({check:'real-models',opencodeSession:r1.session,codexSession:r2.session,models:[engines.opencode.model,engines.codex.model||'Codex default'],runs:seen.length}));}
  bridge.attachments=new Attachments({runtime:dir,store,bridge,download:async(url,{onChunk})=>{await onChunk(Buffer.from('角色附件证据：检索结果先核对来源。'));return {contentType:'text/plain'};}});
  roles.select('qq:c2c:owner',first.id);const qq=new QQ({bridge,store,env:{}});let reply;qq.send=async(m,text)=>reply=text;
  await qq.receive(parseQQ({t:'C2C_MESSAGE_CREATE',d:{id:'real-office-file',author:{user_openid:'owner'},content:'概括这个附件',attachments:[{url:'https://qq.com/fixture',filename:'role-note.txt',content_type:'text/plain'}]}}));
  assert.match(reply,/已保存/);assert.match(seen.at(-1).attachmentContext,/角色附件证据/);assert.equal(seen.at(-1).session,r1.session);const file=bridge.attachments.list('qq:c2c:owner').files[0];
  const state=await office.admin('/api/office-admin/role/state');assert.ok(state.messages.some(m=>JSON.stringify(m).includes(file.id)),'MindPond retains attachment reference');assert.ok(state.messages.some(m=>m.state==='archived'),'completion must be durable');
  await roles.action('web:owner',first.id,'pause');await assert.rejects(()=>roles.dispatch('web:owner',roles.get(first.id),'test','paused',()=>{}));await roles.action('web:owner',first.id,'resume');assert.equal(roles.get(first.id).status,'active');
  await assert.rejects(()=>roles.create('qq:group:owner',{name:'bad',engine:'codex',introduction:'bad'},'bad'));
});
