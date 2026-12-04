import test from 'node:test';
import path from 'node:path';
import {config} from '../src/config.mjs';
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,readFileSync,cpSync,rmSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {createServer as netServer} from 'node:net';
import {OpenCodeEngine} from '../src/engines/opencode.mjs';
import {CodexEngine} from '../src/engines/codex.mjs';
import {Store} from '../src/store.mjs';
import {Bridge} from '../src/bridge.mjs';
import {Attachments} from '../src/attachments.mjs';
import {QQ,parseQQ} from '../src/qq.mjs';
const testRuntime=process.env.PONDBRIDGE_TEST_RUNTIME||config().runtime;
const wait=ms=>new Promise(r=>setTimeout(r,ms));
test('real QQ receive path sends saved image bytes to native DeepSeek and Codex image input',{skip:process.env.PONDBRIDGE_TEST_ATTACHMENT_MODELS!=='1',timeout:120000},async t=>{
 const dir=mkdtempSync('/tmp/pondbridge-native-files-');for(const d of ['home','work','config','data','state','cache','codex-home'])mkdirSync(dir+'/'+d,{mode:0o700});
 cpSync(path.join(testRuntime,'cache'),dir+'/cache',{recursive:true});cpSync(path.join(testRuntime,'codex-home/auth.json'),dir+'/codex-home/auth.json');
 const reservation=netServer();await new Promise(r=>reservation.listen(0,'127.0.0.1',r));const port=reservation.address().port;await new Promise(r=>reservation.close(r));
 const child=spawn(process.env.OPENCODE_BIN||'opencode',['serve','--hostname','127.0.0.1','--port',String(port),'--pure'],{cwd:dir+'/work',env:{...process.env,HOME:dir+'/home',XDG_CONFIG_HOME:dir+'/config',XDG_DATA_HOME:dir+'/data',XDG_STATE_HOME:dir+'/state',XDG_CACHE_HOME:dir+'/cache',OPENCODE_CONFIG_CONTENT:readFileSync(path.join(testRuntime,'config/opencode.json'),'utf8'),OPENCODE_SERVER_PASSWORD:'attachment-acceptance',OPENCODE_DISABLE_AUTOUPDATE:'true'},stdio:'ignore',detached:true});
 const engines={opencode:new OpenCodeEngine({url:'http://127.0.0.1:'+port,directory:dir+'/work',password:'attachment-acceptance',model:'volcengine-agent-plan/deepseek-v4.1-flash'}),codex:new CodexEngine({directory:dir+'/work',home:dir+'/codex-home'})};
 const store=new Store(dir+'/bridge'),memory={authorized:c=>c==='qq:c2c:owner',status:()=> 'isolated fixture',prepare:async()=>({context:'',status:'ok',ids:[],ms:0}),close(){}},bridge=new Bridge({store,engines,memory,timeout:60000});
 t.after(async()=>{const exited=child.exitCode===null?new Promise(r=>child.once('exit',r)):Promise.resolve();await bridge.close();try{process.kill(-child.pid,'SIGTERM');}catch{}await Promise.race([exited,wait(3000)]);try{process.kill(-child.pid,'SIGKILL');}catch{}store.close();await rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:200});});
 let ready=false;for(let n=0;n<150;n++){try{if((await engines.opencode.request('/global/health')).healthy){ready=true;break;}}catch{}await wait(100);}assert.ok(ready);
 execFileSync('/usr/bin/python3',['-c',"from PIL import Image;import sys;Image.new('RGB',(320,240),'red').save(sys.argv[1])",dir+'/fixture.png']);const bytes=readFileSync(dir+'/fixture.png');
 bridge.attachments=new Attachments({runtime:dir,store,bridge,download:async(url,{onChunk})=>{await onChunk(bytes);return {size:bytes.length,contentType:'image/png'};}});
 const qq=new QQ({bridge,store,env:{}}),sent=[];qq.send=async(m,text)=>sent.push(text);
 for(const engine of ['opencode','codex']){
  store.conversation('qq:c2c:owner',engine);store.select('qq:c2c:owner',engine);
  const m=parseQQ({t:'C2C_MESSAGE_CREATE',d:{id:'vision-'+engine,author:{user_openid:'owner'},content:'图片中大面积是什么颜色？只回复颜色。',attachments:[{filename:'sample.png',content_type:'image/png',url:'https://multimedia.nt.qq.com.cn/fixture'}]}});
  const start=Date.now();await qq.receive(m);const run=store.latest(m.conversation);assert.equal(run.status,'completed',run.error);assert.match(run.text,/红|red/i);assert.match(sent.at(-1),/已保存/);console.log(JSON.stringify({check:'native-attachment-vision',engine,model:engine==='opencode'?engines.opencode.model:'Codex default',elapsedMs:Date.now()-start,result:run.text}));
 }
});
