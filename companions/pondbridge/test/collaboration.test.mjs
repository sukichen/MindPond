import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {Store} from '../src/store.mjs';
import {Collaboration} from '../src/collaboration.mjs';
import {RoleTools} from '../src/role-tools.mjs';
import {HostAdmin} from '../src/host-admin.mjs';
import {createServer} from '../src/server.mjs';

function fixture(t){
  const dir=mkdtempSync('/tmp/pond-collaboration-'),repo=dir+'/repo';mkdirSync(repo);
  const git=(...args)=>execFileSync('git',['-c','core.hooksPath=/dev/null','-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args],{cwd:repo,encoding:'utf8'}).trim();
  git('init','-q');writeFileSync(repo+'/base.txt','base\n');git('add','.');git('commit','-qm','baseline');
  const store=new Store(dir+'/runtime'),parent={id:'parent',name:'测试主管',status:'active',engine:'opencode',model:'fixture/model',session:'parent-session',executionMode:'host',permissions:{read:true,write:true,execute:true}},workers=new Map(),bridge={engines:{},active:new Map()};
  let calls=0;const engine={async create({roleId,tools}){assert.equal(tools.collaborationEnabled,false);assert.ok(roleId.startsWith('worker-'));calls++;return 'worker-session-'+calls;},async run({session,text,signal}){const task=JSON.parse(text);await bridge.roleTools.call(session,{action:'write',source:'host',path:task.repository+'/result.txt',content:'worker result'});await bridge.roleTools.call(session,{action:'run',command:"node -e 'console.log(7*6)'"});signal.throwIfAborted();return '新增 result.txt；命令返回42。待主管验收。';}};
  bridge.engines.opencode=engine;
  const roles={store,workers,get:id=>workers.get(id)||(id===parent.id?parent:null),resolve(id){const r=this.get(id);if(!r)throw Error('角色不存在');return r;},authorized:c=>c==='owner'||c?.startsWith('web:'),require(c){if(!this.authorized(c))throw Error('未授权');},adapter:()=>engine,selected:()=>parent};bridge.roles=roles;
  bridge.roleTools=new RoleTools({runtime:dir+'/runtime',roles,bridge});bridge.hostAdmin=new HostAdmin(store,bridge.roleTools,{roleId:parent.id,workspace:repo});
  const collaboration=new Collaboration({bridge,store,runtime:dir+'/runtime'});bridge.collaboration=collaboration;
  const controller=new AbortController(),lease={requester:'owner',runId:'parent-run',signal:controller.signal};
  t.after(async()=>{await collaboration.close();await bridge.hostAdmin.jobs.close();bridge.roleTools.close();store.close();rmSync(dir,{recursive:true,force:true});});
  const configure=(enabled=true)=>collaboration.configure('owner',{enabled,supervisorRoleId:parent.id,timeoutSeconds:120,expectedRevision:collaboration.settings().revision});
  const request={action:'dispatch',key:'first',repository:repo,task:'新增 result.txt，内容为 worker result，并检查命令返回42。',context:'保留 base.txt。'};
  return {dir,repo,git,store,parent,engine,bridge,collaboration,roles,controller,lease,configure,request,calls:()=>calls};
}

test('off by default, owner-only, explicit supervisor and host permission; revisions cannot overwrite settings',async t=>{
  const f=fixture(t);assert.equal(f.collaboration.settings().enabled,false);
  await assert.rejects(f.collaboration.call(f.parent,f.lease,f.request),/未开启/);
  assert.throws(()=>f.collaboration.configure('stranger',{enabled:true}),/未授权/);
  assert.throws(()=>f.collaboration.configure('owner',{enabled:true,supervisorRoleId:'',timeoutSeconds:120,expectedRevision:0}),/请选择/);
  f.parent.executionMode='sandbox';assert.throws(()=>f.configure(),/主机模式/);f.parent.executionMode='host';f.configure();
  assert.equal(f.collaboration.enabled(f.parent),true);assert.equal(f.collaboration.enabled({...f.parent,worker:true}),false);
  assert.throws(()=>f.collaboration.configure('owner',{enabled:false,supervisorRoleId:'parent',timeoutSeconds:120,expectedRevision:0}),/已更新/);
  await assert.rejects(f.collaboration.call(f.parent,{...f.lease,requester:'stranger'},f.request),/没有派工授权/);
  await assert.rejects(f.collaboration.call(f.parent,f.lease,{...f.request,model:'unapproved'}),/参数无效/);
});

test('one isolated native session and real Git worktree, duplicate keys cannot duplicate side effects or change work',async t=>{
  const f=fixture(t);f.configure();
  const [a,b]=await Promise.all([f.collaboration.call(f.parent,f.lease,f.request),f.collaboration.call(f.parent,f.lease,f.request)]);
  assert.deepEqual(a,b);assert.equal(f.calls(),1);assert.equal(a.status,'submitted');assert.equal(a.verification,'pending');assert.equal(readFileSync(a.worktree+'/result.txt','utf8'),'worker result');
  assert.throws(()=>readFileSync(f.repo+'/result.txt'));assert.equal(f.git('status','--porcelain'),'');assert.match(a.changes.status,/result.txt/);assert.equal(a.baseCommit,f.git('rev-parse','HEAD'));
  assert.ok(a.toolReceipts.some(r=>r.action==='host_run'&&r.status==='completed'&&r.exitCode===0&&r.outputPreview.includes('42')));assert.equal(f.roles.workers.size,0);assert.equal(f.bridge.roleTools.active.size,0);
  assert.equal((await f.collaboration.call(f.parent,f.lease,f.request)).jobId,a.jobId);assert.equal(f.calls(),1);
  await assert.rejects(f.collaboration.call(f.parent,f.lease,{...f.request,task:'different'}),/不同工作包/);
  await assert.rejects(f.collaboration.call({...f.parent,id:'other'},f.lease,{action:'status',jobId:a.jobId}),/没有此主管/);
});

test('a dirty source never starts a model or silently loses uncommitted code',async t=>{
  const f=fixture(t);f.configure();writeFileSync(f.repo+'/unsaved.txt','important');
  const result=await f.collaboration.call(f.parent,f.lease,f.request);assert.equal(result.status,'failed');assert.match(result.error,/未提交/);assert.equal(f.calls(),0);assert.equal(readFileSync(f.repo+'/unsaved.txt','utf8'),'important');
});

test('turn cancellation and disabling the global switch stop workers without losing receipts or replaying them',async t=>{
  const f=fixture(t);f.configure();let started;
  const ready=new Promise(resolve=>{started=resolve;});
  f.engine.run=async({signal})=>{started();await new Promise((resolve,reject)=>{signal.addEventListener('abort',()=>reject(signal.reason),{once:true});});};
  const work=f.collaboration.call(f.parent,f.lease,f.request);await ready;
  await assert.rejects(f.collaboration.call(f.parent,f.lease,{...f.request,key:'second'}),/已有一个工作员/);
  f.configure(false);const result=await work;assert.equal(result.status,'cancelled');assert.equal(f.roles.workers.size,0);assert.equal(f.bridge.roleTools.active.size,0);
  const restored=new Collaboration({bridge:f.bridge,store:f.store,runtime:f.dir+'/runtime'});
  assert.equal(restored.get(result.jobId).status,'cancelled');assert.equal(restored.settings().enabled,false);
  const saved=restored.get(result.jobId);saved.status='running';restored.put(saved);
  const restarted=new Collaboration({bridge:f.bridge,store:f.store,runtime:f.dir+'/runtime'});assert.equal(restarted.get(result.jobId).status,'interrupted');assert.match(restarted.get(result.jobId).error,/未自动重放/);assert.equal(f.calls(),1);
});

test('MCP discovery and calls enforce the switch and active role lease rather than model-supplied identity',async t=>{
  const f=fixture(t);await f.bridge.roleTools.listen();const roleLease=f.bridge.roleTools.enter(f.parent,f.lease.runId,f.lease.signal,{requester:'owner'});
  const rpc=async(method,params)=>(await(await fetch(roleLease.mcpURL,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})})).json()).result;
  assert.ok(!(await rpc('tools/list')).tools.some(t=>t.name==='pond_work'));f.configure();assert.ok((await rpc('tools/list')).tools.some(t=>t.name==='pond_work'));
  const called=await rpc('tools/call',{name:'pond_work',arguments:f.request});assert.equal(called.isError,undefined);assert.equal(JSON.parse(called.content[0].text).status,'submitted');
  roleLease.release();assert.equal((await rpc('tools/call',{name:'pond_work',arguments:f.request})).isError,true);
});

test('stopping the parent turn cancels its worker, and a worker can never recursively dispatch',async t=>{
  const f=fixture(t);f.configure();let started;
  const ready=new Promise(resolve=>{started=resolve;});
  f.engine.run=async({signal})=>{const worker=[...f.roles.workers.values()][0];await assert.rejects(f.collaboration.call(worker,f.lease,f.request),/没有派工授权/);started();await new Promise((resolve,reject)=>{signal.addEventListener('abort',()=>reject(signal.reason),{once:true});});};
  const running=f.collaboration.call(f.parent,f.lease,f.request);await ready;f.controller.abort();
  assert.equal((await running).status,'cancelled');assert.equal(f.collaboration.running.size,0);assert.equal(f.roles.workers.size,0);
});

test('web settings and QQ commands share durable configuration, with revision and origin checks',async t=>{
  const f=fixture(t),server=createServer({bridge:f.bridge,store:f.store,root:new URL('..',import.meta.url).pathname});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();server.close();});const url='http://127.0.0.1:'+server.address().port+'/api/settings/collaboration';
  let data=await(await fetch(url)).json();assert.equal(data.enabled,false);
  const post=body=>fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const saved=await post({enabled:true,supervisorRoleId:'parent',timeoutSeconds:120,expectedRevision:data.revision});assert.equal(saved.status,200);data=await saved.json();assert.equal(data.enabled,true);
  assert.equal((await post({enabled:false,supervisorRoleId:'parent',timeoutSeconds:120,expectedRevision:0})).status,400);
  assert.equal((await fetch(url,{headers:{Origin:'https://untrusted.invalid'}})).status,403);
  const replies=[];assert.equal(f.collaboration.command({conversation:'owner',text:'/collab off',inputId:'disable',emit:e=>replies.push(e)}),true);assert.match(replies[0].text,/关闭/);assert.equal((await(await fetch(url)).json()).enabled,false);
  assert.equal(f.collaboration.command({conversation:'owner',text:'/collab on',inputId:'enable',emit:()=>{}}),true);assert.equal(f.collaboration.settings().supervisorRoleId,'parent');
});

// Actual HTTP, Git and host tools; only the upstream Office directory and LLM
// are fixtures. No production role, credential or QQ message is touched.
async function externalFixture(t){
  const f=fixture(t);
  const {CollaborationMcp}=await import('../src/collaboration-mcp.mjs');
  f.profile={id:'office-a',name:'Office 主管',state:'active',epoch:3,connection:{bindingId:'binding-a',connectorId:'external-host',host:'codex',hostState:'active',chatRef:'chat-a'}};
  f.directoryCalls=0;f.roles.office={admin:async()=>{f.directoryCalls++;return {roles:[structuredClone(f.profile)]};}};
  f.bridge.collaborationMcp=new CollaborationMcp({bridge:f.bridge,store:f.store});f.configure();
  f.issue=()=>f.bridge.collaborationMcp.issue('owner',{officeRoleId:f.profile.id,expectedRevision:f.collaboration.settings().revision});
  f.server=createServer({bridge:f.bridge,store:f.store,root:new URL('..',import.meta.url).pathname});await new Promise(r=>f.server.listen(0,'127.0.0.1',r));
  t.after(()=>{f.server.closeAllConnections();f.server.close();});f.url='http://127.0.0.1:'+f.server.address().port;
  f.http=(grant,method,params)=>fetch(f.url+'/mcp/work',{method:'POST',headers:{'Content-Type':'application/json',...(grant?{Authorization:'Bearer '+grant.token}:{})},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
  f.rpc=async(g,method,params)=>(await(await f.http(g,method,params)).json()).result;
  return f;
}

test('review: cancellation bounds native session creation, late empty sessions do not launch model turns',async t=>{
  const f=fixture(t);f.configure();let finishCreate,started;
  const ready=new Promise(r=>{started=r;});f.engine.create=async()=>{started();return new Promise(r=>{finishCreate=r;});};
  let turns=0;f.engine.run=async()=>{turns++;return 'should not run';};
  const running=f.collaboration.call(f.parent,f.lease,f.request);await ready;f.controller.abort();
  const result=await running;assert.equal(result.status,'cancelled');assert.equal(f.roles.workers.size,0);assert.equal(f.collaboration.running.size,0);
  finishCreate('late-session');await new Promise(r=>setImmediate(r));assert.equal(f.collaboration.get(result.jobId).session,'late-session');assert.equal(f.collaboration.get(result.jobId).status,'cancelled');assert.equal(turns,0);
});

test('external MCP uses separate owner-issued hashes, current Office binding, global switch and a narrow tool catalogue',async t=>{
  const f=await externalFixture(t),g=await f.issue();
  assert.equal((await f.http(null,'initialize')).status,401);assert.equal((await f.http({token:'0'.repeat(64)},'initialize')).status,401);
  const response=await f.http(g,'initialize');assert.equal(response.status,200);assert.equal(response.headers.get('set-cookie'),null);assert.equal((await response.json()).result.serverInfo.name,'pondbridge-work');
  assert.deepEqual((await f.rpc(g,'tools/list')).tools.map(t=>t.name),['pond_work']);
  assert.equal((await f.rpc(g,'tools/call',{name:'pond_file',arguments:{action:'run',command:'whoami'}})).isError,true);
  const rows=f.store.db.prepare('SELECT * FROM collaboration_grants').all();assert.ok(!JSON.stringify(rows).includes(g.token));assert.ok(!JSON.stringify(f.bridge.collaborationMcp.list('owner')).includes(g.token));
  f.configure(false);assert.deepEqual((await f.rpc(g,'tools/list')).tools,[]);assert.equal((await f.rpc(g,'tools/call',{name:'pond_work',arguments:f.request})).isError,true);
  f.profile.epoch++;assert.equal((await f.http(g,'tools/list')).status,401);assert.equal(f.calls(),0);
});

test('external dispatch survives HTTP disconnect, polls actual host receipts and separates grant idempotency and result access',async t=>{
  const f=await externalFixture(t),g=await f.issue(),other=await f.issue();
  const accepted=await f.rpc(g,'tools/call',{name:'pond_work',arguments:f.request});assert.equal(accepted.isError,undefined);
  const first=JSON.parse(accepted.content[0].text);assert.ok(['preparing','running'].includes(first.status));
  const entry=f.collaboration.running.get(first.jobId);if(entry)await entry.promise;
  const final=JSON.parse((await f.rpc(g,'tools/call',{name:'pond_work',arguments:{action:'status',jobId:first.jobId}})).content[0].text);
  assert.equal(final.status,'submitted');assert.ok(final.toolReceipts.some(r=>r.exitCode===0&&r.outputPreview.includes('42')));assert.equal(f.git('status','--porcelain'),'');
  assert.equal(JSON.parse((await f.rpc(g,'tools/call',{name:'pond_work',arguments:f.request})).content[0].text).jobId,first.jobId);assert.equal(f.calls(),1);
  assert.equal((await f.rpc(other,'tools/call',{name:'pond_work',arguments:{action:'status',jobId:first.jobId}})).isError,true);
  await assert.rejects(f.collaboration.call(f.parent,f.lease,{action:'status',jobId:first.jobId}),/没有此主管/);
  assert.equal((await f.rpc(g,'tools/call',{name:'pond_work',arguments:{...f.request,officeRoleId:'forged'}})).isError,true);
  assert.equal(f.collaboration.get(first.jobId).officeRoleId,'office-a');assert.equal(f.collaboration.get(first.jobId).originGrantId,g.id);
});

test('external credential revocation cancels a live worker and its stale tool lease',async t=>{
  const f=await externalFixture(t),g=await f.issue();let started;
  const ready=new Promise(r=>{started=r;});f.engine.run=async({signal})=>{started();return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));};
  const output=await f.rpc(g,'tools/call',{name:'pond_work',arguments:f.request}),id=JSON.parse(output.content[0].text).jobId;await ready;
  const done=f.collaboration.running.get(id).promise;assert.equal(f.collaboration.busy(f.parent.id),true);
  f.bridge.collaborationMcp.revoke('owner',{id:g.id});assert.equal((await done).status,'cancelled');assert.equal(f.bridge.roleTools.active.size,0);assert.equal((await f.http(g,'tools/list')).status,401);
  assert.equal(f.collaboration.busy(f.parent.id),false);
});

test('Office binding changes or upstream failures deny worker host operations without trusting model identity',async t=>{
  const f=await externalFixture(t),g=await f.issue();let started,continueRun;
  const ready=new Promise(r=>{started=r;}),proceed=new Promise(r=>{continueRun=r;});
  f.engine.run=async({session})=>{started();await proceed;await assert.rejects(f.bridge.roleTools.call(session,{action:'write',source:'host',path:f.repo+'/must-not-exist',content:'bad'}),/绑定已变化/);throw Error('binding revoked');};
  const out=await f.rpc(g,'tools/call',{name:'pond_work',arguments:f.request}),id=JSON.parse(out.content[0].text).jobId;await ready;const done=f.collaboration.running.get(id).promise;
  f.profile.connection.chatRef='new-chat';continueRun();assert.equal((await done).status,'failed');assert.throws(()=>readFileSync(f.repo+'/must-not-exist'));
  assert.equal((await f.http(g,'tools/list')).status,401);
  const valid=await f.issue();f.roles.office.admin=async()=>{throw Error('MindPond down');};assert.equal((await f.http(valid,'tools/list')).status,401);assert.equal(f.calls(),1);
});

test('external credentials expire, issuance requires owner/current settings, and choices exhaust directory pages',async t=>{
  const f=await externalFixture(t);
  await assert.rejects(f.bridge.collaborationMcp.issue('stranger',{}),/未授权/);
  await assert.rejects(f.bridge.collaborationMcp.issue('owner',{officeRoleId:'office-a',expectedRevision:0}),/已更新/);
  const g=await f.issue(),saved=f.bridge.collaborationMcp.get(g.id);saved.expires=Date.now()-1;f.bridge.collaborationMcp.save(saved);assert.equal((await f.http(g,'tools/list')).status,401);
  f.roles.office.admin=async(route,body)=>body.directoryThrough?{roles:[f.profile],directory:{roles:{nextCursor:null}}}:{roles:[],directory:{roles:{nextCursor:'page-two'}}};
  assert.equal((await f.bridge.collaborationMcp.choices('owner'))[0].id,'office-a');
  f.roles.office.admin=async()=>({roles:[],directory:{roles:{nextCursor:'repeat'}}});await assert.rejects(f.bridge.collaborationMcp.choices('owner'),/分页未完成/);
});

test('external inspect reads real patches and bounded new files, while other grants cannot read the same worktree',async t=>{
  const f=await externalFixture(t),g=await f.issue(),other=await f.issue();
  const out=await f.rpc(g,'tools/call',{name:'pond_work',arguments:f.request}),id=JSON.parse(out.content[0].text).jobId;const entry=f.collaboration.running.get(id);if(entry)await entry.promise;
  const worktree=f.collaboration.get(id).worktree;
  writeFileSync(worktree+'/base.txt','changed base\n');writeFileSync(worktree+'/big.txt','a'.repeat(7000));
  const inspected=JSON.parse((await f.rpc(g,'tools/call',{name:'pond_work',arguments:{action:'inspect',jobId:id}})).content[0].text);
  assert.match(inspected.patch,/-base\n\+changed base/);assert.equal(inspected.untracked.find(x=>x.path==='result.txt').content,'worker result');assert.equal(inspected.untracked.find(x=>x.path==='big.txt').truncated,true);assert.equal(inspected.verification,'pending');assert.equal(f.git('status','--porcelain'),'');
  assert.equal((await f.rpc(other,'tools/call',{name:'pond_work',arguments:{action:'inspect',jobId:id}})).isError,true);
});

test('live grant listings survive a long revoked history and the active grant limit counts all rows',async t=>{
  const f=await externalFixture(t),g=await f.issue();
  for(let i=0;i<60;i++)f.bridge.collaborationMcp.save({...f.bridge.collaborationMcp.get(g.id),id:'old-'+i,tokenHash:'old-hash-'+i,revoked:Date.now()});
  assert.ok(f.bridge.collaborationMcp.list('owner').some(x=>x.id===g.id&&!x.revoked));
  for(let i=0;i<15;i++)await f.issue();await assert.rejects(f.issue(),/最多16/);
});

test('background Office binding observation cancels an already running worker without another client request',{timeout:10000},async t=>{
  const f=await externalFixture(t),g=await f.issue();let started;
  const ready=new Promise(r=>{started=r;});f.engine.run=async({signal})=>{started();return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));};
  const response=await f.rpc(g,'tools/call',{name:'pond_work',arguments:f.request}),id=JSON.parse(response.content[0].text).jobId;await ready;const done=f.collaboration.running.get(id).promise;
  f.profile.epoch++;assert.equal((await done).status,'cancelled');assert.equal(f.bridge.roleTools.active.size,0);
});
