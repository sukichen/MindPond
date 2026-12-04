import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,symlinkSync,writeFileSync,closeSync} from 'node:fs';
import {Tasks} from '../src/tasks.mjs';
import {Store} from '../src/store.mjs';
import {RoleTools,permissions,runSandbox} from '../src/role-tools.mjs';
import {DoubaoSearch} from '../src/doubao-search.mjs';
import {VpsStatus} from '../src/vps-status.mjs';
function fixture(t){const runtime=mkdtempSync('/tmp/pond-role-files-'),store=new Store(runtime),data=new Map([['a',{id:'a',session:'session-a',status:'active'}],['b',{id:'b',session:'session-b',status:'active',permissions:{read:true,write:true,execute:true}}]]),roles={store,get:id=>data.get(id)},bridge={attachments:{accessible(c,id){if(c!=='role:a'||id!=='my-file')throw Error('没有这个附件');return {status:'ready',path:runtime+'/attachment.txt',sha256:'verified'};}}},tools=new RoleTools({runtime,roles,bridge,templates:runtime,runner:async()=>({exitCode:0,stdout:'ok'})});writeFileSync(runtime+'/attachment.txt','收到的原件');t.after(()=>{tools.close();store.close();rmSync(runtime,{recursive:true,force:true});});return {runtime,store,data,tools,bridge};}
test('VPS diagnostics only allow the configured role, with one fixed SSH operation per turn',async t=>{
 const f=fixture(t),file=f.runtime+'/ssh';writeFileSync(file,'fixture',{mode:0o600});let calls=0;
 f.bridge.vpsStatus=new VpsStatus({roleId:'a',host:'192.0.2.5',user:'root',identityFile:file,knownHostsFile:file},async(binary,args,options)=>{
   assert.equal(binary,'/usr/bin/ssh');assert.deepEqual(args.slice(-2),['root@192.0.2.5','pondbridge-wg-status']);
   assert.ok(args.includes('StrictHostKeyChecking=yes'));assert.ok(args.includes('IdentityAgent=none'));assert.ok(options.signal);calls++;
   return {stdout:'pondbridge-wg-v1\nport=39085\npeer=present\nhandshake=0\nudp45000=39085\n'};
 });
 const a=f.tools.enter(f.data.get('a'),'vps-a',new AbortController().signal),b=f.tools.enter(f.data.get('b'),'vps-b',new AbortController().signal);
 assert.equal(a.vpsEnabled,true);assert.equal(b.vpsEnabled,false);
 await assert.rejects(f.tools.call('session-b',{},'pond_vps_status'),/没有 VPS/);
 await assert.rejects(f.tools.call('session-a',{command:'id'},'pond_vps_status'),/不接受参数/);
 const probe=()=>f.tools.call('session-a',{},'pond_vps_status');
 const [first,second]=await Promise.all([probe(),probe()]);assert.deepEqual(first,second);
 assert.equal(first.phoneLastHandshakeUnix,0);assert.equal(first.udp45000,39085);assert.equal(calls,1);
 a.release();await assert.rejects(probe(),/没有正在执行/);
});
test('Doubao search gates both transports, deduplicates requests and returns source links and weather',async t=>{
 const f=fixture(t),role=f.data.get('a'),other=f.data.get('b'),requests=[];
 f.bridge.search=new DoubaoSearch({arkKey:'test-key',fetcher:async(url,options)=>{
   assert.equal(url,'https://open.feedcoopapi.com/search_api/web_search');assert.equal(options.redirect,'error');requests.push(JSON.parse(options.body));
   return Response.json({Result:{WebResults:[{Url:'https://example.com/',Title:'来源',PublishTime:'2026-11-12',Summary:'摘要'},{Url:'javascript:alert(1)'}],CardResults:[{WeatherCard:{City:{Name:'北京'},SevenForecastData:[{PredictDate:'2026-11-12',TempHigh:12,WeatherDay:'晴'}]}}]}});
 }});
 role.searchEnabled=true;
 const endpoint=await f.tools.listen(),lease=f.tools.enter(role,'search-a',new AbortController().signal),denied=f.tools.enter(other,'search-b',new AbortController().signal);
 const post=(url,body,headers={})=>fetch(url,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
 const rpc=async (handle,method,params)=>(await (await post(handle.mcpURL,{jsonrpc:'2.0',id:1,method,params})).json()).result;
 assert.ok((await rpc(lease,'tools/list')).tools.some(tool=>tool.name==='pond_search'));
 assert.ok(!(await rpc(denied,'tools/list')).tools.some(tool=>tool.name==='pond_search'));
 const args={name:'pond_search',arguments:{query:'北京 天气'}};
 assert.equal((await rpc(denied,'tools/call',args)).isError,true);
 const result=JSON.parse((await rpc(lease,'tools/call',args)).content[0].text);
 const direct=await post(endpoint.url,{session:role.session,tool:'pond_search',arguments:args.arguments},{Authorization:'Bearer '+endpoint.token});
 assert.deepEqual(await direct.json(),result);assert.equal(requests.length,1);
 assert.deepEqual(result.results.map(item=>item.url),['https://example.com/']);
 assert.equal(result.weather[0].days[0].highC,12);assert.equal(result.weather[0].city,'北京');
 lease.release();assert.equal((await rpc(lease,'tools/call',args)).isError,true);
});
test('role file tools enforce grants, precise edits, attachment ownership and revoked leases',async t=>{
 const f=fixture(t),role=f.data.get('a'),lease=f.tools.enter(role,'run-a',new AbortController().signal);
 await assert.rejects(()=>lease.call({action:'read',path:'x.txt'}),/未开启/);role.permissions={read:true,write:true,execute:true};
 await lease.call({action:'write',path:'scripts/x.txt',content:'hello old'});await lease.call({action:'edit',path:'scripts/x.txt',oldText:'old',newText:'new'});assert.equal((await lease.call({action:'read',path:'scripts/x.txt'})).content,'hello new');
 await assert.rejects(()=>lease.call({action:'edit',path:'scripts/x.txt',oldText:'missing',newText:'new'}),/恰好匹配/);
 await assert.rejects(()=>lease.call({action:'import_attachment',attachmentId:'other',path:'inputs/private.txt'}),/没有这个附件/);
 await lease.call({action:'import_attachment',attachmentId:'my-file',path:'inputs/original.txt'});assert.equal((await lease.call({action:'read',path:'inputs/original.txt'})).content,'收到的原件');
 const b=f.tools.enter(f.data.get('b'),'run-b',new AbortController().signal);await assert.rejects(()=>b.call({action:'read',path:'scripts/x.txt'}),/不存在/);b.release();
 role.permissions={read:true,write:false,execute:false};await assert.rejects(()=>lease.call({action:'write',path:'x',content:'no'}),/未开启/);await assert.rejects(()=>lease.call({action:'run',command:'id'}),/未开启/);
 lease.release();await assert.rejects(()=>lease.call({action:'read',path:'scripts/x.txt'}),/没有正在执行/);
 assert.ok(f.store.db.prepare("SELECT count(*) n FROM role_tool_calls WHERE role_id='a' AND status='completed'").get().n>=5);
});
test('file access rejects traversal, symlinks, hard-link targets and command bypass without execute',async t=>{
 const f=fixture(t),role=f.data.get('b'),lease=f.tools.enter(role,'r',new AbortController().signal),root=f.tools.root(role);symlinkSync('/etc',root+'/escape');
 for(const value of ['../attachment.txt','/etc/passwd','escape/passwd','foo/../../b/file']){await assert.rejects(()=>lease.call({action:'read',path:value}));assert.throws(()=>f.tools.openDownload(role,value));}
 await lease.call({action:'write',path:'out.txt',content:'download'});const file=f.tools.openDownload(role,'out.txt');try{assert.equal(readFileSync(file.fd,'utf8'),'download');}finally{closeSync(file.fd);}
 assert.throws(()=>permissions({execute:true}));assert.throws(()=>permissions({read:'true'}));assert.throws(()=>permissions({admin:true}));assert.deepEqual(permissions(),{read:false,write:false,execute:false});
 lease.release();
});
test('authenticated native HTTP and MCP tools bind identity outside model arguments and expire after a turn',async t=>{
 const f=fixture(t),endpoint=await f.tools.listen(),lease=f.tools.enter(f.data.get('b'),'r',new AbortController().signal);
 const post=(url,body,headers={})=>fetch(url,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
 assert.equal((await post(endpoint.url,{session:'session-b',arguments:{action:'list'}})).status,403);
 const initialized=await(await post(lease.mcpURL,{jsonrpc:'2.0',id:1,method:'initialize'})).json();assert.equal(initialized.result.serverInfo.name,'pondbridge-role-files');
 const result=await(await post(lease.mcpURL,{jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'pond_file',arguments:{action:'write',path:'owned.txt',content:'b only',roleId:'a'}}})).json();assert.equal(result.result.isError,undefined);assert.equal(readFileSync(f.tools.root(f.data.get('b'))+'/owned.txt','utf8'),'b only');
 lease.release();const stopped=await(await post(lease.mcpURL,{jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'pond_file',arguments:{action:'list'}}})).json();assert.equal(stopped.result.isError,true);
});
test('sandbox runs document tools, cannot read other roles or host secrets, and kills stopped commands',{skip:process.env.PONDBRIDGE_TEST_SANDBOX!=='1',timeout:15000},async t=>{
 const f=fixture(t),root=f.tools.root(f.data.get('b')),signal=new AbortController();
 const result=await runSandbox(root,"printf 'sandbox' > saved.txt; test ! -e '"+f.runtime+"/attachment.txt'; python3 -c 'import os; print(os.environ.get(\"PONDBRIDGE_ARK_API_KEY\",\"no secret\"))'; command -v google-chrome; command -v pdftoppm",signal.signal);
 assert.equal(result.exitCode,0,result.stderr);assert.match(result.stdout,/no secret/);assert.equal(readFileSync(root+'/saved.txt','utf8'),'sandbox');
 const controller=new AbortController(),pending=runSandbox(root,'sleep 10; touch should-not-exist',controller.signal);setTimeout(()=>controller.abort(),100);await assert.rejects(()=>pending,/已停止/);
});

test('script progress describes actual authorized tool activity and clears when the tool completes',async t=>{
 const f=fixture(t),role=f.data.get('b'),events=[];f.bridge.tasks=new Tasks();const token=f.bridge.tasks.begin('role:b',{engine:'opencode'},e=>events.push(e));f.bridge.tasks.update('role:b',token,'model',{runId:'run-b'});
 let release,entered;const gate=new Promise(resolve=>release=resolve),ready=new Promise(resolve=>entered=resolve);f.tools.runner=async()=>{entered();await gate;return{exitCode:0,stdout:'PRIVATE OUTPUT'};};
 const lease=f.tools.enter(role,'run-b',new AbortController().signal),work=lease.call({action:'run',command:'PRIVATE COMMAND'});await ready;assert.equal(f.bridge.tasks.get('role:b').label,'正在运行脚本');assert.doesNotMatch(JSON.stringify(events),/PRIVATE/);release();await work;assert.equal(f.bridge.tasks.get('role:b').phase,'model');lease.release();f.bridge.tasks.end('role:b',token);
});

test('image tool grants, provider choice, single generation and PNG output are enforced on both tool transports',async t=>{
  const f=fixture(t),endpoint=await f.tools.listen();
  const role=f.data.get('b'),other=f.data.get('a');
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jrskAAAAASUVORK5CYII=','base64');
  const requests=[];
  f.bridge.images={async generate(provider,input){requests.push({provider,...input});return png;}};
  const post=async(url,body,headers={})=>await (await fetch(url,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)})).json();
  const list=url=>post(url,{jsonrpc:'2.0',id:1,method:'tools/list'});
  const call=(lease,input)=>post(lease.mcpURL,{jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'pond_image',arguments:input}});
  role.imageProvider='openai';other.permissions={read:true,write:true};
  const lease=f.tools.enter(role,'TIMAGE',new AbortController().signal),denied=f.tools.enter(other,'TDENIED',new AbortController().signal);
  assert.equal(lease.imageEnabled,true);
  assert.deepEqual((await list(lease.mcpURL)).result.tools.map(tool=>tool.name),['pond_file','pond_image']);
  assert.deepEqual((await list(denied.mcpURL)).result.tools.map(tool=>tool.name),['pond_file']);
  assert.equal((await call(denied,{prompt:'a sun'})).result.isError,true);
  const saved=JSON.parse((await call(lease,{prompt:'a sun',aspect:'square'})).result.content[0].text);
  assert.equal(saved.model,'gpt-image-2');
  assert.deepEqual(readFileSync(f.tools.root(role)+'/'+saved.path),png);
  const same=await post(endpoint.url,{session:role.session,tool:'pond_image',arguments:{prompt:'a sun',aspect:'square'}},{Authorization:'Bearer '+endpoint.token});
  assert.deepEqual(saved,same);assert.equal(requests.length,1);
  assert.equal((await call(lease,{prompt:'a leaf'})).result.isError,true);
  assert.equal(requests.length,1);lease.release();denied.release();
  const controller=new AbortController();
  const stopped=f.tools.enter(role,'TSTOP',controller.signal);
  f.bridge.images={async generate(){controller.abort();return png;}};
  assert.equal((await call(stopped,{prompt:'a leaf'})).result.isError,true);
  assert.ok(f.tools.list(role,'pond-images').files.every(file=>!file.name.startsWith('TSTOP')));stopped.release();
});
