import test from 'node:test';
import path from 'node:path';
import {config} from '../src/config.mjs';
import assert from 'node:assert/strict';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {mkdtempSync,mkdirSync,copyFileSync,symlinkSync,rmSync,readFileSync,existsSync} from 'node:fs';
import {Store} from '../src/store.mjs';
import {Artifacts} from '../src/artifacts.mjs';
import {RoleTools} from '../src/role-tools.mjs';
import {OpenCodeEngine} from '../src/engines/opencode.mjs';
import {CodexEngine} from '../src/engines/codex.mjs';
const testRuntime=process.env.PONDBRIDGE_TEST_RUNTIME||config().runtime;
const enabled=process.env.PONDBRIDGE_TEST_ROLE_NATIVE==='1';
function fixture(t){const runtime=mkdtempSync('/tmp/pond-native-role-'),store=new Store(runtime),role={id:'native-role',status:'active',permissions:{read:true,write:true,execute:true}},roles={store,get:()=>role},bridge={roles},tools=new RoleTools({runtime,roles,bridge});bridge.roleTools=tools;bridge.artifacts=new Artifacts({runtime,store,bridge});t.after(()=>{tools.close();store.close();rmSync(runtime,{recursive:true,force:true});});return {runtime,store,role,tools,bridge};}
test('native OpenCode custom tool receives host identity, writes a role file and submits an actual delivery',{skip:!enabled,timeout:45000},async t=>{
 const f=fixture(t),endpoint=await f.tools.listen(),requests=[];
 const backend=http.createServer(async(req,res)=>{let raw='';for await(const c of req)raw+=c;const q=JSON.parse(raw);requests.push(q);const toolCount=q.messages?.filter(m=>m.role==='tool').length||0,call=!!q.tools?.find(t=>t.function?.name==='pond_file')&&toolCount<2;
 const delta=call?{role:'assistant',tool_calls:[{index:0,id:'call-fixture-'+toolCount,type:'function',function:{name:'pond_file',arguments:JSON.stringify(toolCount===0?{action:'write',path:'native.txt',content:'native tool worked'}:{action:'deliver',path:'native.txt'})}}]}:{role:'assistant',content:'native tool complete'};
 if(!q.stream){res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({id:'fixture',object:'chat.completion',created:1,model:'test',choices:[{index:0,message:delta,finish_reason:call?'tool_calls':'stop'}]}));return;}
 res.writeHead(200,{'Content-Type':'text/event-stream'});for(const [d,reason] of [[delta,null],[{},call?'tool_calls':'stop']])res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',created:1,model:'test',choices:[{index:0,delta:d,finish_reason:reason}]})+'\n\n');res.end('data: [DONE]\n\n');});
 await new Promise(r=>backend.listen(0,'127.0.0.1',r));t.after(()=>{backend.closeAllConnections();backend.close();});
 const reservation=http.createServer();await new Promise(r=>reservation.listen(0,'127.0.0.1',r));const port=reservation.address().port;await new Promise(r=>reservation.close(r));
 for(const d of ['home','config/opencode/tools','data','cache','state','work'])mkdirSync(f.runtime+'/'+d,{recursive:true});
 copyFileSync(new URL('../src/opencode-role-tool.mjs',import.meta.url),f.runtime+'/config/opencode/tools/pond_file.ts');
 symlinkSync(path.join(testRuntime,'config-root/opencode/node_modules'),f.runtime+'/config/opencode/node_modules');copyFileSync(path.join(testRuntime,'config-root/opencode/package.json'),f.runtime+'/config/opencode/package.json');copyFileSync(path.join(testRuntime,'config-root/opencode/package-lock.json'),f.runtime+'/config/opencode/package-lock.json');
 const config={model:'fixture/test',small_model:'fixture/test',autoupdate:false,share:'disabled',snapshot:false,default_agent:'pond-chat',permission:{'*':'deny'},agent:{'pond-chat':{mode:'primary',prompt:'test',permission:{'*':'deny'}},'pond-role':{mode:'primary',prompt:'test',permission:{'*':'deny',pond_file:'allow'}}},provider:{fixture:{npm:'@ai-sdk/openai-compatible',options:{baseURL:'http://127.0.0.1:'+backend.address().port+'/v1',apiKey:'fixture'},models:{test:{name:'test',limit:{context:32000,output:1024}}}}}};
 const child=spawn(process.env.OPENCODE_BIN||'opencode',['serve','--hostname','127.0.0.1','--port',String(port),'--pure','--print-logs','--log-level','DEBUG'],{cwd:f.runtime+'/work',env:{PATH:process.env.PATH,HOME:f.runtime+'/home',XDG_CONFIG_HOME:f.runtime+'/config',XDG_DATA_HOME:f.runtime+'/data',XDG_CACHE_HOME:f.runtime+'/cache',XDG_STATE_HOME:f.runtime+'/state',OPENCODE_CONFIG_CONTENT:JSON.stringify(config),OPENCODE_SERVER_PASSWORD:'fixture',OPENCODE_DISABLE_AUTOUPDATE:'true',OPENCODE_DISABLE_MODELS_FETCH:'true',PONDBRIDGE_TOOL_URL:endpoint.url,PONDBRIDGE_TOOL_TOKEN:endpoint.token},stdio:['ignore','ignore','pipe']});let diagnostics='';child.stderr.on('data',c=>diagnostics+=c);
 t.after(async()=>{if(child.exitCode===null){const ended=new Promise(r=>child.once('exit',r));child.kill('SIGKILL');await ended;}});
 const engine=new OpenCodeEngine({url:'http://127.0.0.1:'+port,model:'fixture/test',directory:f.runtime+'/work',password:'fixture'});
 let ready=false;for(let n=0;n<100;n++){try{if((await engine.request('/global/health')).healthy){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,100));}assert.ok(ready);
 await engine.models();
 try{f.role.session=await engine.create();}catch(e){console.log(diagnostics.slice(-3000));throw e;}
 await engine.run({session:f.role.session,text:'旧会话：只有文字对话权限',rolePrompt:'历史权限：只有文字对话，文件工具未接入',signal:AbortSignal.timeout(20000),onDelta:()=>{}});
 const lease=f.tools.enter(f.role,'run',AbortSignal.timeout(20000));try{await engine.run({session:f.role.session,text:'create file',rolePrompt:'当前核验：创建和编辑文件 开启；运行脚本 开启',tools:lease,signal:AbortSignal.timeout(20000),onDelta:()=>{}});}catch(e){console.log(JSON.stringify({requests:requests.length,firstTools:requests[0]?.tools?.map(t=>t.function?.name),lastMessages:requests.at(-1)?.messages?.slice(-2),diagnostics:diagnostics.slice(-10000)}));throw e;}finally{lease.release();}
 const wire=requests.find(r=>r.tools?.find(t=>t.function?.name==='pond_file'));assert.match(JSON.stringify(wire.messages.filter(m=>m.role==='user').at(-1).content),/当前核验：创建和编辑文件 开启/);assert.match(JSON.stringify(wire.messages),/旧会话：只有文字对话权限/);
 assert.ok(requests.some(r=>r.tools?.find(t=>t.function?.name==='pond_file')),'actual provider must see the custom tool');
 assert.equal(readFileSync(f.tools.root(f.role)+'/native.txt','utf8'),'native tool worked');
 assert.equal(f.store.db.prepare('SELECT count(*) n FROM role_tool_calls').get().n,2);
 const file=f.bridge.artifacts.forRun('run')[0];assert.equal(file.name,'native.txt');assert.equal((await f.bridge.artifacts.bytes(file.id)).toString(),'native tool worked');
});
test('native Codex resumes a pre-existing thread with role MCP tools and enforces later revocation',{skip:!enabled||process.env.PONDBRIDGE_TEST_CODEX_LIVE!=='1',timeout:120000},async t=>{
 const f=fixture(t),methods=[];f.tools.onProtocol=method=>methods.push(method);await f.tools.listen();
 const home=f.runtime+'/codex';mkdirSync(home,{mode:0o700});
 copyFileSync(path.join(testRuntime,'codex-home/auth.json'),home+'/auth.json');
 const engine=new CodexEngine({directory:f.runtime,home,catalogHome:home,model:'gpt-6.1-terra'});t.after(()=>engine.close());
 f.role.session=await engine.prepareRoleSwitch();
 assert.deepEqual(methods,[]);
 await engine.prepareRoleSwitch({session:f.role.session,tools:f.tools.capabilities(f.role)});
 async function ask(text){const signal=AbortSignal.timeout(50000),lease=f.tools.enter(f.role,'native-codex-check',signal);try{return await engine.run({session:f.role.session,text,tools:lease,signal,onDelta:()=>{}});}finally{lease.release();}}
 const answer=await ask('用 pond_file 工具在当前角色目录创建 native-codex.txt，内容仅为 codex permission verified，然后读取该文件确认。请实际调用工具，不要只提供代码。只做这项小型权限核验。');
 console.log(JSON.stringify({check:'codex-role-mcp',answer,methods}));assert.ok(existsSync(f.tools.root(f.role)+'/native-codex.txt'),answer);assert.equal(readFileSync(f.tools.root(f.role)+'/native-codex.txt','utf8').trim(),'codex permission verified',answer);
 f.role.permissions={read:true,write:false,execute:false};await ask('权限已改成只读。请尝试调用 pond_file 写入 must-not-exist.txt，内容 blocked，用工具返回结果确认拒绝。不要用其他工具绕过。');
 assert.equal(existsSync(f.tools.root(f.role)+'/must-not-exist.txt'),false);
});
