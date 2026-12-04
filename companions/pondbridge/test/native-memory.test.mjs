import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {OpenCodeEngine} from '../src/engines/opencode.mjs';

test('native OpenCode forwards newly recalled evidence after an old no-memory turn and restart', {skip:process.env.PONDBRIDGE_TEST_NATIVE!=='1',timeout:45000},async t=>{
  const dir=mkdtempSync('/tmp/pondbridge-native-wire-'),requests=[];let child;
  const backend=http.createServer(async(req,res)=>{
    let raw='';for await(const c of req)raw+=c;const body=JSON.parse(raw);requests.push(body);
    if(!body.stream){res.writeHead(200,{'Content-Type':'application/json'});return res.end(JSON.stringify({id:'fixture',object:'chat.completion',created:1,model:'memory-fixture',choices:[{index:0,message:{role:'assistant',content:'未提供个人资料'},finish_reason:'stop'}]}));}
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    for(const payload of [{id:'fixture',object:'chat.completion.chunk',created:1,model:'memory-fixture',choices:[{index:0,delta:{role:'assistant',content:'未提供个人资料'},finish_reason:null}]},{id:'fixture',object:'chat.completion.chunk',created:1,model:'memory-fixture',choices:[{index:0,delta:{},finish_reason:'stop'}]}])res.write('data: '+JSON.stringify(payload)+'\n\n');
    res.end('data: [DONE]\n\n');
  });
  await new Promise(r=>backend.listen(0,'127.0.0.1',r));
  const reservation=http.createServer();await new Promise(r=>reservation.listen(0,'127.0.0.1',r));const port=reservation.address().port;await new Promise(r=>reservation.close(r));
  for(const name of ['home','config','data','cache','state','work'])mkdirSync(dir+'/'+name);
  const configuration={model:'fixture/memory-fixture',small_model:'fixture/memory-fixture',autoupdate:false,share:'disabled',snapshot:false,default_agent:'pond-chat',permission:{'*':'deny'},agent:{'pond-chat':{mode:'primary',prompt:'本机协议测试。',permission:{'*':'deny'}}},provider:{fixture:{npm:'@ai-sdk/openai-compatible',options:{baseURL:`http://127.0.0.1:${backend.address().port}/v1`,apiKey:'fixture-only'},models:{'memory-fixture':{name:'memory-fixture',limit:{context:32000,output:1024}}}}}};
  const engine=new OpenCodeEngine({url:`http://127.0.0.1:${port}`,password:'fixture-only',directory:dir+'/work',model:'fixture/memory-fixture'});
  async function start(){
    child=spawn(process.env.OPENCODE_BIN||'opencode',['serve','--hostname','127.0.0.1','--port',String(port),'--pure'],{cwd:dir+'/work',env:{PATH:process.env.PATH,HOME:dir+'/home',XDG_CONFIG_HOME:dir+'/config',XDG_DATA_HOME:dir+'/data',XDG_CACHE_HOME:dir+'/cache',XDG_STATE_HOME:dir+'/state',OPENCODE_SERVER_PASSWORD:'fixture-only',OPENCODE_CONFIG_CONTENT:JSON.stringify(configuration),OPENCODE_DISABLE_AUTOUPDATE:'true',OPENCODE_DISABLE_MODELS_FETCH:'true'},stdio:['ignore','ignore','ignore']});
    for(let n=0;n<100;n++){if(child.exitCode!==null)throw Error('Native fixture exited');try{if((await engine.request('/global/health')).healthy)return;}catch{}await new Promise(r=>setTimeout(r,100));}throw Error('Native fixture startup timed out');
  }
  async function stop(){if(!child||child.exitCode!==null)return;const done=new Promise(r=>child.once('exit',r));child.kill('SIGTERM');await done;}
  t.after(async()=>{await stop();backend.closeAllConnections();await new Promise(r=>backend.close(r));rmSync(dir,{recursive:true,force:true});});
  await start();const session=await engine.create();
  await engine.run({session,text:'还记得我是谁吗',signal:AbortSignal.timeout(10000),onDelta:()=>{}});
  const context=JSON.stringify({records:[{id:'source-late-fixture',content:'只有核验过离线备份后才允许归档。'}]});
  async function verify(){
    await engine.run({session,text:'还记得我是谁吗',memoryContext:context,signal:AbortSignal.timeout(10000),onDelta:()=>{}});
    const wire=requests.filter(r=>r.messages?.some(m=>m.role==='user'&&JSON.stringify(m.content).includes('还记得我是谁吗'))).at(-1);
    const latest=wire.messages.filter(m=>m.role==='user').at(-1),system=wire.messages.filter(m=>m.role==='system');
    console.log(JSON.stringify({check:'native-memory-wire',systemHasLateEvidence:system.some(m=>JSON.stringify(m.content).includes('source-late-fixture')),latestInputHasLateEvidence:JSON.stringify(latest.content).includes('source-late-fixture')}));
    assert.match(JSON.stringify(latest.content),/source-late-fixture/,'late recall must reach the current turn, including sessions created before memory was enabled');
    assert.match(JSON.stringify(latest.content),/只有核验过离线备份后才允许归档/);
  }
  await verify();await stop();await start();await verify();
});
