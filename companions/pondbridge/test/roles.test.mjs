import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {Store} from '../src/store.mjs';
import {Bridge} from '../src/bridge.mjs';
import {Roles,RoleMemory} from '../src/roles.mjs';
import {createServer} from '../src/server.mjs';
import {Attachments} from '../src/attachments.mjs';
import {Artifacts} from '../src/artifacts.mjs';
import {execFileSync} from 'node:child_process';
import {QQ,parseQQ} from '../src/qq.mjs';
import {root} from '../src/config.mjs';
import {timeline} from '../src/timeline.mjs';
import {RoleTools} from '../src/role-tools.mjs';
import {VpsAdmin} from '../src/vps-admin.mjs';
import {HostAdmin} from '../src/host-admin.mjs';
import {driverPrintOptions,PrintError,printJobArgs,printOptions,printRequested} from '../src/printing.mjs';
function fixture(t){
 const dir=mkdtempSync('/tmp/pondbridge-role-test-'),store=new Store(dir),messages=new Map(),calls=[],runs=[];let creates=0,fail=false,hold;
 const engine={model:'test/flash',create:async()=>{creates++;return 'ses_'+randomUUID();},models:async()=>['test/flash'],run:async x=>{runs.push(x);if(hold)await hold;x.onDelta('answer');return 'answer';}};
 const office={async provision(r,save){if(!r.session){r.session=await r.engineAdapter.create();save();}if(fail)throw Error('temporary setup failure');r.mindpondId='mp-'+r.id;save();},async call(r,name,args,kind){calls.push({role:r.id,name,args,kind});if(name==='memory_brief')return {results:[]};if(name==='memory_identity')return {owner:{kind:'agent',id:r.mindpondId}};if(name==='memory_save')return {id:'saved-'+r.id};if(name==='office_message'){if(args.action==='send'){const id=randomUUID();messages.set(id,args.body);return {messageId:id};}if(args.action==='get')return {message:{body:messages.get(args.messageId)},nextOffset:null};return {}; }throw Error('unexpected call '+name);}};
 const personal={authorized:c=>c.startsWith('web:')||c==='qq:c2c:owner',status:()=> 'human memory',prepare:async()=>({context:'HUMAN_SECRET',ids:['human'],status:'human',ms:0}),call:async()=>({results:[]}),close(){}};
 const bridge=new Bridge({store,engines:{opencode:engine,codex:{...engine,model:'test-gpt'}},defaultEngine:'opencode',memory:personal}),roles=new Roles({store,bridge,office,personal});bridge.roles=roles;bridge.memory=new RoleMemory(personal,roles);
 t.after(async()=>{await bridge.close();store.close();rmSync(dir,{recursive:true,force:true});});
 return {store,bridge,roles,runs,calls,engine,dir,createCount:()=>creates,fail:v=>{fail=v;},hold:p=>{hold=p;}};
}
const create=(f,key='a',engine='opencode')=>f.roles.create('web:owner',{name:key,introduction:'整理资料',engine},key);
test('host mode executes directly, accesses host files, isolates guests and revokes background jobs',async t=>{
 const f=fixture(t),role=await create(f,'rpbot'),owner='web:owner',permissions={read:true,write:true,execute:true};
 f.roles.select(owner,role.id);
 f.bridge.roleTools=new RoleTools({runtime:f.dir,roles:f.roles,bridge:f.bridge});
 f.bridge.hostAdmin=new HostAdmin(f.store,f.bridge.roleTools,{roleId:role.id,workspace:f.dir});
 writeFileSync(f.dir+'/.env','private fixture');
 f.roles.configurePermissions(owner,role.id,permissions,0,undefined,undefined,'host');
 const saved=f.roles.get(role.id),tools=f.bridge.roleTools,signal=new AbortController().signal;
 let lease=tools.enter(saved,'host-1',signal,{requester:owner});
 assert.equal((await lease.call({action:'read',source:'host',path:'.env'})).content,'private fixture');
 await lease.call({action:'write',source:'host',path:'host.txt',content:'written on host'});
 assert.equal(readFileSync(f.dir+'/host.txt','utf8'),'written on host');
 const args={action:'run',command:'pwd > direct-cwd; printf ok'};
 const result=await lease.call(args);assert.equal(result.executed,true);assert.equal(result.exitCode,0);assert.equal(result.output,'ok');
 assert.equal(readFileSync(f.dir+'/direct-cwd','utf8').trim(),f.dir);
 assert.equal((await lease.call(args)).jobId,result.jobId);
 const background=await lease.call({action:'run',command:'sleep 60',background:true});assert.equal(background.status,'running');lease.release();
 f.roles.configurePermissions(owner,role.id,permissions,1,undefined,undefined,'sandbox');
 await new Promise(r=>setTimeout(r,80));
 assert.equal(f.bridge.hostAdmin.jobs.get(role.id,'pondbridge-owner',background.jobId).status,'cancelled');
 lease=tools.enter(f.roles.get(role.id),'host-2',signal,{requester:'qq:c2c:guest'});
 await assert.rejects(lease.call({action:'read',source:'host',path:'.env'}),/无法直接读取/);lease.release();
});
test('local printing lists queues in sandbox, needs an explicit request, and submits only once',async t=>{
 const f=fixture(t),role=await create(f,'作业助手'),owner='qq:c2c:owner',printer='HUAWEI_PixLab_X1_1196',submitted=[];
 const capability={printer,options:driverPrintOptions('Duplex/2-Sided Printing: *None DuplexNoTumble DuplexTumble')};
 const settings={Duplex:'DuplexNoTumble',copies:'2'};
 const tools=new RoleTools({runtime:f.dir,roles:f.roles,bridge:f.bridge,printer:{
   async list(){return {printers:[printer]};},
   async options(name){assert.equal(name,'X1');return capability;},
   async submit(fd,name,_signal,options){submitted.push({name,options,body:readFileSync(fd,'utf8')});return {queued:true,printer,job:printer+'-1'};},
 }});f.bridge.roleTools=tools;
 f.roles.select(owner,role.id);
 assert.match((await handle(f,owner,'/printers')).at(-1).text,/开启局域网打印/);
 const updated=f.roles.configurePermissions(owner,role.id,{read:true},0,undefined,undefined,undefined,true);
 assert.equal(updated.executionMode,'sandbox');
 writeFileSync(tools.root(role)+'/默写 练习.pdf','%PDF-fixture');
 assert.match((await handle(f,owner,'/printers')).at(-1).text,new RegExp(printer));
 assert.match((await handle(f,owner,'/printers X1')).at(-1).text,/DuplexNoTumble/);
 await assert.rejects(handle(f,'qq:group:owner','/printers'),/主人/);
 f.engine.run=async options=>{
   assert.equal(options.tools.printEnabled,true);
   const args={action:'print',path:'默写 练习.pdf',printer:'X1',options:settings};
   assert.deepEqual(await options.tools.call({action:'printers'}),{printers:[printer]});
   assert.deepEqual(await options.tools.call({action:'printers',printer:'X1'}),capability);
   if(options.text.startsWith('用黑白打印机打印一下')){
     assert.match(options.rolePrompt,/宿主已识别/);
     await assert.rejects(options.tools.call({...args,source:'host'}),/角色目录/);
     const receipts=await Promise.all([options.tools.call(args),options.tools.call({...args,options:{copies:'2',Duplex:'DuplexNoTumble'}})]);
     assert.equal(receipts[0].job,receipts[1].job);
   }else await assert.rejects(options.tools.call(args),/没有识别到明确的打印请求/);
   return 'answer';
 };
 assert.equal((await handle(f,owner,'看看这个打印文件')).at(-1).type,'done');assert.equal(submitted.length,0);
 assert.equal((await handle(f,owner,'用黑白打印机打印一下下面这篇文章：\r长城')).at(-1).type,'done');assert.equal(submitted.length,1);
 const command='/print X1 默写 练习.pdf | Duplex=DuplexNoTumble copies=2';
 assert.match((await handle(f,owner,command,'printed')).at(-1).text,/已提交选项 copies=2 Duplex=DuplexNoTumble/);
 assert.equal((await handle(f,owner,command,'printed')).at(-1).replay,true);
 assert.match((await handle(f,owner,'/print X1 默写 练习.pdf')).at(-1).text,new RegExp(printer+'-1'));
 assert.deepEqual(submitted,[{name:'X1',options:settings,body:'%PDF-fixture'},{name:'X1',options:settings,body:'%PDF-fixture'},{name:'X1',options:{},body:'%PDF-fixture'}]);
 assert.match((await handle(f,owner,'/print X1 ../private.pdf')).at(-1).text,/相对路径/);
 assert.equal(submitted.length,3);
});
test('printing accepts direct private request wording, separate from queries and quoted material',()=>{
 for(const request of [
   '用黑白打印机打印一下下面这篇文章：\r长城',
   '你知道哪个是黑白打印机哪个是彩色打印机吗？用黑白打印一下英语默写单，正反面打印',
   '请帮我把刚才的 PDF 用 X1 打印两份。',
   '能帮我用 X1 打印一份默写单吗？',
   '打印：X1 默写.pdf',
 ]) assert.equal(printRequested(request),true,request);
 for(const query of [
   '用黑白打印机能打印吗？',
   '你知道怎么用 X1 打印吗？',
   '打印机有哪些选项？支持彩色吗？',
   '用 X1 打印会不会缩放？',
   '用 X1 打印一下，先不要出纸。',
   '只查询打印选项，用 X1 打印一下是示范措辞。',
   '转述「先给我看看？用黑白打印机打印一下」这句话。',
   '从附件总结这篇文章：\n用 X1 打印一下这篇文章。',
   '打印：不要真的打印。',
   '打印：',
 ]) assert.equal(printRequested(query),false,query);
});
test('both tool transports return print diagnostics and usage, and only preflight errors permit a correction',async t=>{
 const f=fixture(t),role=await create(f),owner='web:owner';
 let submissions=0,failSubmission=false;
 const printer={async submit(_fd,_printer,_signal,options){
   printJobArgs(options,driverPrintOptions('Duplex/2-Sided Printing: *None DuplexNoTumble DuplexTumble'));
   submissions++;
   if(failSubmission)throw new PrintError('SUBMISSION_UNKNOWN','CUPS 接单未确认。',{submission:'unknown',status:502});
   return {ok:true,queued:true,job:'X1-1'};
 }};
 const tools=new RoleTools({runtime:f.dir,roles:f.roles,bridge:f.bridge,printer});f.bridge.roleTools=tools;
 f.roles.configurePermissions(owner,role.id,{read:true},0,undefined,undefined,undefined,true);
 writeFileSync(tools.root(role)+'/练习.pdf','%PDF-fixture');
 const {url,token}=await tools.listen(),headers={'Content-Type':'application/json',Authorization:'Bearer '+token};
 let lease=tools.enter(f.roles.get(role.id),'print-corrected',new AbortController().signal,{requester:owner,allowPrint:true});
 const wrong={action:'print',printer:'X1',path:'练习.pdf',options:{Duplex:'invalid'}};
 const native=await fetch(url,{method:'POST',headers,body:JSON.stringify({session:f.roles.get(role.id).session,arguments:wrong})});
 assert.equal(native.status,400);
 const diagnostic=await native.json();
 assert.equal(diagnostic.ok,false);assert.equal(diagnostic.error.code,'INVALID_OPTION_VALUE');
 assert.equal(diagnostic.error.field,'options.Duplex');assert.equal(diagnostic.error.submission,'not_submitted');
 assert.equal(diagnostic.error.retry,'after_correction');assert.ok(diagnostic.error.expected.includes('DuplexNoTumble'));
 assert.equal(diagnostic.usage.capabilities.action,'printers');assert.equal(diagnostic.usage.submit.action,'print');
 const mcp=await fetch(lease.mcpURL,{method:'POST',headers,body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'pond_file',arguments:wrong}})});
 const {result}=await mcp.json();assert.equal(result.isError,true);assert.deepEqual(JSON.parse(result.content[0].text),diagnostic);assert.deepEqual(result.structuredContent,diagnostic);
 assert.equal(submissions,0);
 assert.equal((await lease.call({...wrong,options:{Duplex:'DuplexNoTumble'}})).job,'X1-1');assert.equal(submissions,1);lease.release();
 failSubmission=true;
 lease=tools.enter(f.roles.get(role.id),'print-unknown',new AbortController().signal,{requester:owner,allowPrint:true});
 const valid={...wrong,options:{Duplex:'DuplexNoTumble'}};
 await assert.rejects(lease.call(valid),error=>error.response().error.retry==='check_queue');
 await assert.rejects(lease.call({...valid,options:{Duplex:'None'}}),/已有另一项/);
 assert.equal(submissions,2);lease.release();
 assert.match((await handle(f,owner,'/help print')).at(-1).text,/\/printers X1/);
});
test('CUPS print settings use advertised values and reject unsupported or malformed arguments',()=>{
 const raw='PageSize/Media Size: *A4 A4 A5 Custom.WIDTHxHEIGHT\nDuplex/2-Sided Printing: *None DuplexNoTumble DuplexTumble\nprint-scaling/Print Scaling: *auto fit none';
 const driver=driverPrintOptions(raw);
 assert.deepEqual(driver[0].choices,['A4','A5']);
 assert.equal(driver[0].default,'A4');
 assert.deepEqual(printJobArgs(printOptions({copies:'2','page-ranges':'1,3-5',orientation:'landscape','number-up':'2',PageSize:'A5',Duplex:'DuplexNoTumble','print-scaling':'none'}),driver),
  ['-n','2','-P','1,3-5','-o','orientation-requested=4','-o','number-up=2','-o','Duplex=DuplexNoTumble','-o','PageSize=A5','-o','print-scaling=none']);
 assert.throws(()=>printJobArgs({Duplex:'DuplexNoTumble'},driver.filter(option=>option.name!=='Duplex')),/没有提供 Duplex/);
 assert.throws(()=>printJobArgs({PageSize:'Letter'},driver),error=>error.code==='INVALID_OPTION_VALUE'&&error.expected.join() === 'A4,A5');
 assert.throws(()=>printJobArgs({'page-ranges':'5-3'},driver),/顺序正确/);
 assert.throws(()=>printJobArgs({copies:'100'},driver),/1–99/);
 assert.throws(()=>printJobArgs({'job-hold-until':'indefinite'},driver),/没有提供/);
});
test('VPS admin plans are reviewed in the originating private chat and execute the approved bytes only once',async t=>{
 const f=fixture(t),role=await create(f,'rpbot'),owner='qq:c2c:owner',web='web:owner',calls=[];
 f.roles.select(owner,role.id);f.roles.select(web,role.id);
 f.bridge.vpsAdmin=new VpsAdmin(f.store,{roleId:role.id,host:'192.0.2.1',async remote(command){calls.push(command);return 'pondbridge-admin-v1:0\nverified';}});
 const script='printf test\nprintf done';
 const plan=f.bridge.vpsAdmin.create(owner,'run-vps',{purpose:'验证',script});
 assert.match(plan.preview,/printf test\nprintf done/);assert.equal(calls.length,0);
 assert.match((await handle(f,web,'/vps apply '+plan.id)).at(-1).text,/没有这份/);assert.equal(calls.length,0);
 const confirmed=await handle(f,owner,'/vps apply '+plan.id);
 assert.match(confirmed.at(-1).text,/退出码 0/);
 await handle(f,owner,'/vps apply '+plan.id);
 assert.deepEqual(calls,['pondbridge-admin-run '+Buffer.from(script).toString('base64')]);
});
test('QQ shows the actual plan and returns its execution result to the same role without a pasted reply',async t=>{
 const f=fixture(t),role=await create(f,'rpbot'),owner='qq:c2c:owner',calls=[],sent=[];
 f.roles.select(owner,role.id);
 f.bridge.vpsAdmin=new VpsAdmin(f.store,{roleId:role.id,host:'192.0.2.1',async remote(command){calls.push(command);return 'pondbridge-admin-v1:0\nverified-output';}});
 f.engine.run=async input=>{
  f.runs.push(input);
  if(input.text==='准备操作'){f.bridge.vpsAdmin.create(owner,input.runId,{purpose:'验证',script:'printf test'});return '已准备';}
  assert.match(input.text,/verified-output/);
  return '已根据回执接续';
 };
 const qq=new QQ({bridge:f.bridge,store:f.store,env:{}});qq.send=async(_m,text)=>sent.push(text);
 const message=text=>parseQQ({t:'C2C_MESSAGE_CREATE',d:{id:randomUUID(),author:{user_openid:'owner'},content:text}});
 await qq.receive(message('准备操作'));
 assert.match(sent[0],/printf test/);
 const confirmation=/确认执行 [A-F0-9]{12}/.exec(sent[0])[0];
 await qq.receive(message(confirmation));
 assert.match(sent[1],/退出码 0[\s\S]*已根据回执接续/);
 assert.equal(f.runs[0].session,f.runs[1].session);
 await qq.receive(message(confirmation));
 assert.equal(calls.length,1);
 assert.equal(f.runs.length,2);
});
test('VPS host mode executes authorized compound commands directly and deduplicates effects',async t=>{
 const f=fixture(t),role=await create(f,'rpbot'),owner='qq:c2c:owner',calls=[];
 f.roles.select(owner,role.id);
 f.bridge.roleTools=new RoleTools({runtime:f.dir,roles:f.roles,bridge:f.bridge});
 f.bridge.hostAdmin=new HostAdmin(f.store,f.bridge.roleTools);
 f.roles.configurePermissions(owner,role.id,{read:true,write:true,execute:true},0,undefined,undefined,'host');
 f.bridge.vpsStatus={roleId:role.id};
 f.bridge.vpsAdmin=new VpsAdmin(f.store,{roleId:role.id,host:'192.0.2.1',async remote(command){calls.push(Buffer.from(command.split(' ')[1],'base64').toString());return 'pondbridge-admin-v1:0\nverified';}});
 const current=f.roles.get(role.id),call=(lease,script)=>f.bridge.roleTools.call(current.session,{script,purpose:'诊断'},'pond_vps_plan');
 const lease=f.bridge.roleTools.enter(current,'direct-read',new AbortController().signal,{requester:owner,requestText:'检查 Xray'});
 const direct=await call(lease,'systemctl is-active xray');
 assert.equal(direct.executed,true);assert.match(direct.result,/verified/);
 assert.equal((await call(lease,'systemctl is-active xray')).id,direct.id);
 const compound=await call(lease,'systemctl is-active xray; systemctl restart xray');
 assert.equal(compound.executed,true);
 lease.release();
 const restart=f.bridge.roleTools.enter(current,'direct-restart',new AbortController().signal,{requester:owner,requestText:'请帮我重启 Xray 服务'});
 assert.equal((await call(restart,'systemctl restart xray')).executed,true);
 restart.release();
 assert.deepEqual(calls,['systemctl is-active xray','systemctl is-active xray; systemctl restart xray','systemctl restart xray']);
});
test('VPN changes require a direct command from the owner in the configured role',async t=>{
 const f=fixture(t),r=await create(f,'rpbot'),other=await create(f,'other'),owner='qq:c2c:owner';
 const changes=[],key='A'.repeat(43)+'=';
 f.bridge.vpsStatus={roleId:r.id,async change(action,input){changes.push([action,input]);return 'VPS 已启动';}};
 await assert.rejects(handle(f,'qq:c2c:guest','/vpn restore'),/主人/);
 f.roles.select(owner,other.id);
 assert.match((await handle(f,owner,'/vpn restore')).at(-1).text,/rpbot 私聊/);
 f.roles.select(owner,r.id);
 await handle(f,owner,'/vpn deploy other; id');
 assert.equal(changes.length,0);
 const result=await handle(f,owner,'/vpn deploy '+key,'vpn-1');
 assert.equal(result.at(-1).text,'VPS 已启动');
 await handle(f,owner,'/vpn deploy '+key,'vpn-1');
 assert.deepEqual(changes,[['deploy',key]]);
});
test('existing roles switch models in place, preserve grants and memories, validate provider and guard revisions',async t=>{
 const f=fixture(t),created=await create(f),role=f.roles.get(created.id),session=role.session;role.memoryIds=['assigned'];role.permissions={read:true,write:true,execute:true};f.roles.save(role);f.engine.models=async()=>['test/flash','test/new'];
 const changed=await f.roles.configureModel('web:owner',role.id,'test/new',0);assert.equal(changed.modelRevision,1);assert.equal(f.roles.get(role.id).session,session);assert.deepEqual(f.roles.get(role.id).memoryIds,['assigned']);assert.deepEqual(changed.permissions,{read:true,write:true,execute:true});assert.equal(f.store.binding('role:'+role.id,'opencode').model,'test/new');
 f.roles.select('qq:c2c:owner',role.id);await handle(f,'qq:c2c:owner','use new model');assert.equal(f.runs[0].model,'test/new');assert.equal(f.runs[0].session,session);
 await assert.rejects(()=>f.roles.configureModel('qq:c2c:other',role.id,'test/new',1),/主人/);await assert.rejects(()=>f.roles.configureModel('web:owner',role.id,'gpt-6.1-terra',1),/不在/);await assert.rejects(()=>f.roles.configureModel('web:owner',role.id,'test/flash',0),/已更新/);
 f.roles.locks.add(role.id);await assert.rejects(()=>f.roles.configureModel('web:owner',role.id,'test/flash',1),/正在处理/);f.roles.locks.delete(role.id);
});
test('model save rechecks busy/revision after catalog lookup and retains concurrent permission edits',async t=>{
 const f=fixture(t),r=await create(f);let release,started;const gate=new Promise(resolve=>release=resolve),ready=new Promise(resolve=>started=resolve);f.engine.models=async()=>{started();await gate;return['test/new'];};const save=f.roles.configureModel('web:owner',r.id,'test/new',0);await ready;f.roles.configurePermissions('web:owner',r.id,{read:true},0);release();await save;assert.equal(f.roles.get(r.id).permissions.read,true);
 f.engine.models=async()=>{f.roles.locks.add(r.id);return['test/new'];};await assert.rejects(()=>f.roles.configureModel('web:owner',r.id,'test/new',1),/正在处理/);
});
test('QQ model commands are idempotent and desktop roles pass an explicit override without replacing the native thread',async t=>{
 const f=fixture(t),r=await create(f,'desktop-model','codex'),role=f.roles.get(r.id);role.session='current-desktop';role.desktop={title:'same native chat',cwd:'/tmp/project'};f.roles.save(role);f.roles.bind(role);f.bridge.engines.codex.models=async()=>['gpt-6.1-terra'];let input;f.bridge.desktop={async assertAvailable(){},async run(value){input=value;return 'desktop result';},close(){}};f.roles.select('qq:c2c:owner',r.id);
 assert.match((await handle(f,'qq:c2c:owner','/models')).at(-1).text,/gpt-6.1-terra/);await handle(f,'qq:c2c:owner','/model gpt-6.1-terra','same-command');await handle(f,'qq:c2c:owner','/model gpt-6.1-terra','same-command');assert.equal(f.roles.get(r.id).modelRevision,1);
 await handle(f,'qq:c2c:owner','continue');assert.equal(input.model,'gpt-6.1-terra');assert.equal(input.session,'current-desktop');assert.equal(f.runs.length,0);
 await handle(f,'qq:c2c:owner','/model default');await handle(f,'qq:c2c:owner','continue default');assert.equal(input.model,'');assert.equal(f.roles.get(r.id).session,'current-desktop');assert.equal(f.roles.get(r.id).desktop.modelOverride,null);
});
test('HTTP role model switching preserves identity and rejects cross-origin changes',async t=>{
 const f=fixture(t),r=await create(f);f.engine.models=async()=>['test/new'];const server=createServer({bridge:f.bridge,store:f.store,root});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));const url='http://127.0.0.1:'+server.address().port+'/api/roles/model',body=JSON.stringify({id:r.id,model:'test/new',expectedRevision:0});
 assert.equal((await fetch(url,{method:'POST',headers:{'Content-Type':'application/json',Origin:'https://evil.test'},body})).status,403);const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body});assert.equal(response.status,200);const result=await response.json();assert.equal(result.role.model,'test/new');assert.equal(result.role.id,r.id);
});
test('desktop role routes to the existing desktop and cannot acquire ordinary role-tool permissions or lose its binding on stop',async t=>{
  const f=fixture(t),created=await create(f,'desktop','codex'),role=f.roles.get(created.id);role.session='existing-desktop';role.desktop={title:'existing chat',cwd:'/tmp/project'};f.roles.save(role);f.roles.bind(role);f.roles.select('qq:c2c:owner',role.id);
  const desktopRuns=[];f.bridge.desktop={async assertAvailable(){},async run(input){desktopRuns.push(input);input.onDelta('desktop answer');return 'desktop answer';},close(){}};
  f.bridge.roleTools={enter(){throw Error('desktop must use native tools');},close(){}};
  const events=await handle(f,'qq:c2c:owner','continue desktop','desktop-input');assert.equal(events.at(-1).type,'done',JSON.stringify(events));assert.equal(desktopRuns[0].session,'existing-desktop');assert.equal(f.runs.length,0);
  await handle(f,'qq:c2c:owner','continue desktop','desktop-input');assert.equal(desktopRuns.length,1);
  assert.throws(()=>f.roles.configurePermissions('web:owner',role.id,{read:true},0),/桌面管理/);assert.equal(f.roles.public(role).desktop.threadId,'existing-desktop');
  f.bridge.desktop.run=async input=>{await new Promise(resolve=>input.signal.addEventListener('abort',resolve,{once:true}));throw Error('stop waiting');};
  const pending=handle(f,'qq:c2c:owner','wait','desktop-wait');while(!f.bridge.active.has('role:'+role.id))await new Promise(resolve=>setTimeout(resolve,1));const stop=await handle(f,'qq:c2c:owner','/stop');assert.match(stop.at(-1).text,/正在停止 QQ 等待/);await pending;
  assert.equal(f.store.binding('role:'+role.id,'codex').session,'existing-desktop');assert.equal(f.roles.get(role.id).status,'active');assert.equal(f.runs.length,0);
  await assert.rejects(()=>handle(f,'qq:c2c:other','/askrole desktop secret'),/主人/);
  const before=f.calls.length;f.bridge.desktop.assertAvailable=async()=>{throw Error('桌面忙碌，本条未发送');};const busy=await handle(f,'qq:c2c:owner','busy','new-busy-input');assert.match(busy.at(-1).text,/本条未发送/);assert.equal(f.calls.length,before,'busy preflight must not enqueue MindPond work');
});
async function handle(f,c,text,id=randomUUID()){const events=[];await f.bridge.handle({conversation:c,text,inputId:id,emit:e=>events.push(e)});return events;}
test('permission management is owner-only, revision guarded and rejects changes while a shared role is busy',async t=>{const f=fixture(t),r=await create(f);assert.deepEqual(r.permissions,{read:false,write:false,execute:false});const updated=f.roles.configurePermissions('web:owner',r.id,{read:true,write:true,execute:true},0);assert.equal(updated.permissionsRevision,1);assert.throws(()=>f.roles.configurePermissions('qq:c2c:other',r.id,{},1));assert.throws(()=>f.roles.configurePermissions('web:owner',r.id,{},0),/刷新/);f.roles.locks.add(r.id);assert.throws(()=>f.roles.configurePermissions('web:owner',r.id,{},1),/正在处理/);f.roles.locks.delete(r.id);assert.equal(f.roles.get(r.id).session,f.store.binding('role:'+r.id,'opencode').session);});
test('HTTP saves permissions and downloads generated role files with existing origin and owner checks',async t=>{const f=fixture(t),r=await create(f);f.bridge.roleTools=new RoleTools({runtime:f.dir,roles:f.roles,bridge:f.bridge});const server=createServer({bridge:f.bridge,store:f.store,root});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));const base='http://127.0.0.1:'+server.address().port,post=(url,body,extra={})=>fetch(base+url,{method:'POST',headers:{'Content-Type':'application/json',...extra},body:JSON.stringify(body)});const url='/api/roles/permissions',body={id:r.id,permissions:{read:true,write:true,execute:false},expectedRevision:0};assert.equal((await post(url,body,{Origin:'https://evil.example'})).status,403);const saved=await(await post(url,body)).json();assert.equal(saved.role.permissions.write,true);const lease=f.bridge.roleTools.enter(f.roles.get(r.id),'run',new AbortController().signal);await lease.call({action:'write',path:'out/练习.html',content:'真实文件'});lease.release();const response=await fetch(base+'/api/roles/file?id='+r.id+'&path='+encodeURIComponent('out/练习.html'));assert.equal(await response.text(),'真实文件');assert.match(response.headers.get('content-disposition'),/filename\*/);const denied=await fetch(base+'/api/roles/file?id='+r.id+'&path=../bridge.sqlite');assert.equal(denied.status,400);});
test('role creation persists partial progress; explicit retry uses the original session and duplicate requests preserve scope',async t=>{const f=fixture(t);f.fail(true);const r=await create(f);assert.equal(r.status,'failed');assert.equal(f.createCount(),1);f.fail(false);const done=await f.roles.action('web:owner',r.id,'retry');assert.equal(done.status,'active');assert.equal(f.createCount(),1);const replay=await f.roles.create('web:owner',{name:'changed',introduction:'changed',engine:'codex',memoryIds:['secret']},'a');assert.equal(replay.id,r.id);assert.equal(f.roles.get(r.id).memoryIds.length,0);});
test('QQ and web share a role session, human context stays private, and the butler context survives switching back',async t=>{const f=fixture(t);const r=await create(f);f.roles.select('web:owner',r.id);await handle(f,'web:owner','first','first');f.roles.select('qq:c2c:owner',r.id);await handle(f,'qq:c2c:owner','second');assert.equal(f.runs[0].session,f.runs[1].session);assert.doesNotMatch(f.runs[0].memoryContext,/HUMAN_SECRET/);assert.match(f.runs[0].rolePrompt,/整理资料/);assert.ok(f.calls.some(c=>c.args.action==='take'));assert.ok(f.calls.some(c=>c.args.action==='finish'));await handle(f,'web:owner','first','first');assert.equal(f.runs.length,2);await handle(f,'web:owner','/role back');const butler=await handle(f,'web:owner','butler');assert.equal(butler.at(-1).type,'done',JSON.stringify(butler));assert.match(f.runs[2].memoryContext,/HUMAN_SECRET/);assert.notEqual(f.runs[2].session,f.runs[0].session);});
test('untrusted QQ users and group members cannot list, select, create or dispatch roles',async t=>{const f=fixture(t);const r=await create(f);const before=f.calls.length;for(const c of ['qq:c2c:other','qq:group:owner']){assert.throws(()=>f.roles.list(c));assert.throws(()=>f.roles.select(c,r.id));await assert.rejects(()=>f.roles.create(c,{},'no'));await assert.rejects(()=>f.roles.dispatch(c,f.roles.get(r.id),'secret','no',()=>{}));await assert.rejects(()=>handle(f,c,'/roles'));}assert.equal(f.calls.length,before);assert.equal(f.runs.length,0);});
test('a shared role rejects concurrent turns while another role continues; commands cannot detach its identity',async t=>{const f=fixture(t);const a=await create(f,'a'),b=await create(f,'b');let release;f.hold(new Promise(r=>release=r));f.roles.select('web:one',a.id);f.roles.select('web:two',a.id);const pending=handle(f,'web:one','wait');while(!f.runs.length)await new Promise(r=>setTimeout(r,2));await assert.rejects(()=>handle(f,'web:two','busy'),/正在回答/);const blocked=await handle(f,'web:two','/new');assert.match(blocked.at(-1).text,/固定绑定/);const independent=f.roles.dispatch('web:three',f.roles.get(b.id),'other','other',()=>{});while(f.runs.length<2)await new Promise(r=>setTimeout(r,2));release();await Promise.all([pending,independent]);assert.notEqual(f.runs[0].session,f.runs[1].session);});
test('HTTP creates and selects a role with CSRF protection and reloads shared history',async t=>{const f=fixture(t),server=createServer({bridge:f.bridge,store:f.store,root});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));const base='http://127.0.0.1:'+server.address().port;const landing=await fetch(base),cookie=landing.headers.get('set-cookie').split(';')[0],headers={Cookie:cookie,'Content-Type':'application/json'};const post=(url,body)=>fetch(base+url,{method:'POST',headers,body:JSON.stringify(body)});const r=await(await post('/api/roles',{name:'网页助手',introduction:'整理资料',engine:'opencode',inputId:'web-create'})).json();assert.equal(r.role.status,'active');assert.equal((await fetch(base+'/api/roles',{headers:{Origin:'https://evil.example'}})).status,403);await post('/api/roles/select',{id:r.role.id});const stream=await post('/api/chat',{text:'hello',inputId:'hello'});assert.match(await stream.text(),/"type":"done"/);const state=await(await fetch(base+'/api/state',{headers})).json();assert.equal(state.role.id,r.role.id);assert.equal(state.history.length,1);await post('/api/roles/select',{id:null});const owner=await(await fetch(base+'/api/state',{headers})).json();assert.equal(owner.role,null);assert.equal(owner.history.length,0);});
test('restart fences an uncertain role task instead of replaying or silently rebinding its session',async t=>{const f=fixture(t),r=await create(f);const session=f.roles.get(r.id).session;f.roles.jobSave({id:'interrupted-job',roleId:r.id,status:'running',text:''});const restarted=new Roles({store:f.store,bridge:f.bridge,office:f.roles.office,personal:f.roles.personal});assert.equal(restarted.job('interrupted-job').status,'interrupted');assert.equal(restarted.get(r.id).status,'blocked');assert.equal(restarted.get(r.id).session,session);assert.equal(f.runs.length,0);});
test('OpenCode roles expose only the configured Agent Plan provider; model catalog does not mix native free providers',async t=>{const f=fixture(t);f.engine.model='volcengine-agent-plan/deepseek-v4.1-flash';f.engine.models=async()=>['opencode/free','volcengine/paid','volcengine-agent-plan/deepseek-v4.1-flash'];assert.deepEqual(await f.roles.models('opencode'),['volcengine-agent-plan/deepseek-v4.1-flash']);await assert.rejects(()=>f.roles.create('web:owner',{name:'wrong',engine:'opencode',model:'volcengine/paid',introduction:'test'},'wrong'),/模型不在/);});

test('QQ long one-off role answers point to that role result and remain readable after returning to the butler',async t=>{const f=fixture(t);await create(f,'long');f.engine.run=async x=>{f.runs.push(x);return '纸鹤'.repeat(1300);};const qq=new QQ({bridge:f.bridge,store:f.store,env:{}}),sent=[];qq.send=async(m,text)=>sent.push(text);const message=text=>parseQQ({t:'C2C_MESSAGE_CREATE',d:{id:randomUUID(),author:{user_openid:'owner'},content:text}});await qq.receive(message('/askrole long 写一个长回答'));assert.match(sent[0],/完整结果：\/result T[A-Z0-9]+/);const id=/完整结果：\/result (T[A-Z0-9]+)/.exec(sent[0])[1];await qq.receive(message('/result '+id+' 2'));assert.match(sent[1],/2\/3/);assert.match(sent[1],/纸鹤/);await qq.receive(message('/role use missing'));assert.match(sent[2],/没有找到角色/);});

test('QQ attachments reach the selected role through MindPond metadata and cannot leak into another role or the butler',async t=>{const f=fixture(t),a=await create(f,'file-owner'),b=await create(f,'other-role');f.bridge.attachments=new Attachments({runtime:f.dir,store:f.store,bridge:f.bridge,download:async(url,{onChunk})=>{await onChunk(Buffer.from('仅这个角色可读的附件资料。'));return {contentType:'text/plain'};}});f.roles.select('qq:c2c:owner',a.id);const qq=new QQ({bridge:f.bridge,store:f.store,env:{}});let response;qq.send=async(m,text)=>response=text;await qq.receive(parseQQ({t:'C2C_MESSAGE_CREATE',d:{id:'file-to-role',author:{user_openid:'owner'},content:'解释附件',attachments:[{url:'https://qq.com/file',filename:'private.txt',content_type:'text/plain'}]}}));assert.match(response,/已保存/);assert.equal(f.runs.length,1);assert.match(f.runs[0].attachmentContext,/仅这个角色可读/);assert.equal(f.runs[0].session,f.roles.get(a.id).session);assert.ok(f.calls.some(c=>c.args.metadata?.attachments?.[0]?.sha256));const file=f.bridge.attachments.list('qq:c2c:owner').files[0];f.roles.select('qq:c2c:owner',b.id);assert.equal(f.bridge.attachments.list('qq:c2c:owner').total,0);assert.throws(()=>f.bridge.attachments.accessible('qq:c2c:owner',file.id),/没有这个附件/);f.roles.select('qq:c2c:owner',null);assert.equal(f.bridge.attachments.list('qq:c2c:owner').total,0);f.roles.select('web:owner',a.id);assert.equal(f.bridge.attachments.list('web:owner').files[0].id,file.id);});
test('stop during incoming MindPond byte transfer aborts it before model execution',async t=>{
 const f=fixture(t),created=await create(f,'transfer-stop');f.roles.select('qq:c2c:owner',created.id);let started;const ready=new Promise(resolve=>started=resolve);
 f.bridge.artifacts={command:async()=>false,forRun:()=>[],incoming:async(sender,role,files,signal)=>{started();return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(Error('文件传输已停止')),{once:true}));}};
 const events=[],pending=f.bridge.handle({conversation:'qq:c2c:owner',text:'处理附件',inputId:'slow-file',attachments:[{id:'synthetic'}],emit:e=>events.push(e)});await ready;
 const stopped=await handle(f,'qq:c2c:owner','/stop');assert.match(stopped.at(-1).text,/正在停止附件/);await pending;assert.equal(f.runs.length,0);assert.equal(f.roles.transfers.size,0);assert.equal(events.at(-1).type,'error');
});

test('a QQ turn appears on the selected web role while running, then reconciles once without a second inference',async t=>{
 const f=fixture(t),r=await create(f,'live-qq');f.roles.select('qq:c2c:owner',r.id);f.roles.select('web:owner',r.id);let release;f.hold(new Promise(resolve=>release=resolve));
 const qq=new QQ({bridge:f.bridge,store:f.store,env:{}}),sent=[];qq.send=async(m,text)=>sent.push(text);
 const input=parseQQ({t:'C2C_MESSAGE_CREATE',d:{id:'live-qq-input',author:{user_openid:'owner'},content:'来自 QQ 的同步问题'}});
 const empty=await timeline(f.bridge,'web:owner'),pending=qq.receive(input);while(!f.runs.length)await new Promise(resolve=>setTimeout(resolve,2));
 const running=await timeline(f.bridge,'web:owner',empty.cursor);assert.equal(running.changed,true);assert.equal(running.history.length,1);assert.equal(running.history[0].prompt,input.text);assert.equal(running.history[0].status,'running');assert.equal(running.history[0].timings.source,'qq');
 release();await pending;await qq.receive(input);const completed=await timeline(f.bridge,'web:owner',running.cursor);assert.equal(completed.history.length,1);assert.equal(completed.history[0].text,'answer');assert.equal(completed.history[0].status,'completed');assert.equal(f.runs.length,1);assert.equal(sent.length,1);assert.ok(completed.history[0].timings.receiptMs>=0);
});

test('QQ queues text and attachments in role order and retains their role after switching', {timeout:5000}, async t=>{
 const f=fixture(t),a=await create(f,'queue-a'),b=await create(f,'queue-b'),c='qq:c2c:owner';f.roles.select(c,a.id);
 f.bridge.attachments=new Attachments({runtime:f.dir,store:f.store,bridge:f.bridge,download:async(_url,{onChunk})=>{await onChunk(Buffer.from('排队附件内容'));return {contentType:'text/plain'};}});
 let entered,release;const ready=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve);
 f.engine.run=async input=>{f.runs.push(input);if(input.text==='first'){entered();await gate;}return input.text;};
 const qq=new QQ({bridge:f.bridge,store:f.store,env:{}}),sent=[];qq.send=async(m,text)=>sent.push({id:m.id,text});
 const message=(id,text,attachments=[])=>parseQQ({t:'C2C_MESSAGE_CREATE',d:{id,author:{user_openid:'owner'},content:text,attachments}});
 const first=qq.receive(message('first','first'));await ready;
 const file=message('second','second',[{url:'https://qq.com/file',filename:'queue.txt',content_type:'text/plain'}]);
 const second=qq.receive(file),third=qq.receive(message('third','/askrole queue-a third'));
 try{
  await qq.receive(file);assert.equal(f.store.delivery('second').status,'queued');assert.equal(f.store.delivery('third').status,'queued');
  await qq.receive(message('status','/status'));assert.match(sent.at(-1).text,/2 条 QQ 消息排队/);
  await qq.receive(message('switch','/role use queue-b'));await qq.receive(message('other','other role'));
  assert.deepEqual(f.runs.map(r=>r.text),['first','other role']);assert.equal(f.runs[1].session,f.roles.get(b.id).session);
 }finally{release();await Promise.all([first,second,third]);}
 assert.deepEqual(f.runs.map(r=>r.text),['first','other role','second','third']);
 assert.equal(f.runs[2].session,f.runs[0].session);assert.equal(f.runs[3].session,f.runs[0].session);
 assert.match(f.runs[2].attachmentContext,/排队附件内容/);assert.equal(f.roles.selected(c).id,b.id);
 assert.deepEqual(sent.slice(-3).map(r=>r.id),['first','second','third']);assert.equal(qq.roleQueues.size,0);
});

test('QQ queues behind a web turn and /stop lets the waiting message run next', {timeout:5000}, async t=>{
 const f=fixture(t),r=await create(f,'web-and-qq'),c='qq:c2c:owner';f.roles.select(c,r.id);f.roles.select('web:owner',r.id);
 let entered;const ready=new Promise(resolve=>entered=resolve);
 f.engine.run=async input=>{f.runs.push(input);if(input.text==='web turn'){entered();await new Promise((_,reject)=>input.signal.addEventListener('abort',()=>reject(Object.assign(Error('测试中断'),{confirmed:true})),{once:true}));}return input.text;};
 const qq=new QQ({bridge:f.bridge,store:f.store,env:{}}),sent=[];qq.send=async(m,text)=>sent.push({id:m.id,text});
 const message=(id,text)=>parseQQ({t:'C2C_MESSAGE_CREATE',d:{id,author:{user_openid:'owner'},content:text}});
 const web=handle(f,'web:owner','web turn');await ready;
 const queued=qq.receive(message('queued','QQ follow-up'));
 while(f.store.delivery('queued').status!=='queued')await new Promise(resolve=>setTimeout(resolve,1));
 try{await qq.receive(message('status','/status'));assert.match(sent.at(-1).text,/1 条 QQ 消息排队/);}
 finally{await qq.receive(message('stop','/stop'));await Promise.all([web,queued]);}
 assert.match(sent.find(x=>x.id==='stop').text,/正在请求停止/);
 assert.equal(sent.find(x=>x.id==='queued').text,'QQ follow-up');assert.equal(f.runs[0].session,f.runs[1].session);
});

test('QQ queues consecutive butler messages and recovers unstarted inputs after reopening the store', {timeout:5000}, async t=>{
 const f=fixture(t),sent=[],owner='qq:c2c:owner';
 let entered,release;const ready=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve);
 f.engine.run=async input=>{f.runs.push(input);if(input.text==='first'){entered();await gate;}return input.text;};
 const qq=new QQ({bridge:f.bridge,store:f.store,env:{}});qq.send=async(m,text)=>sent.push({id:m.id,text});
 const message=(id,text)=>parseQQ({t:'C2C_MESSAGE_CREATE',d:{id,author:{user_openid:'owner'},content:text}});
 const first=qq.receive(message('first','first'));await ready;
 const second=qq.receive(message('second','second'));
 try{assert.equal(f.store.delivery('second').status,'queued');assert.equal(f.store.waitingQQ()[0].id,'second');}
 finally{release();await Promise.all([first,second]);}
 assert.deepEqual(sent.map(x=>x.text),['first','second']);
 f.store.queueQQ({...message('after-restart','after-restart'),roleId:null,laneKey:owner});
 const reopened=new Store(f.dir);
 const resumed=new QQ({bridge:f.bridge,store:reopened,env:{}});
 let replied;const response=new Promise(resolve=>replied=resolve);
 resumed.send=async(m,text)=>{sent.push({id:m.id,text});replied();};
 try{resumed.restoreQueue();await response;assert.equal(sent.at(-1).text,'after-restart');assert.equal(reopened.waitingQQ().length,0);}
 finally{resumed.close();reopened.close();}
});

test('status and stop track an accepted handoff before inference, instead of showing an older completed answer',async t=>{
 const f=fixture(t),r=await create(f,'handoff');f.roles.select('web:owner',r.id);await handle(f,'web:owner','previous');const oldRuns=f.runs.length;
 const original=f.roles.office.call;let release,entered;const gate=new Promise(resolve=>release=resolve),ready=new Promise(resolve=>entered=resolve);
 f.roles.office.call=async(...args)=>{if(args[1]==='office_message'&&args[2].action==='send'&&!args[2].replyTo){entered();await gate;}return original(...args);};
 const pending=handle(f,'web:owner','next question');await ready;const state=f.bridge.state('role:'+r.id);assert.equal(state.busy,true);assert.equal(state.task.phase,'handoff');
 const status=await handle(f,'web:owner','/status');assert.match(status.at(-1).text,/正在转交给角色/);assert.doesNotMatch(status.at(-1).text,/completed/);
 const stopped=await handle(f,'web:owner','/stop');assert.match(stopped.at(-1).text,/正在停止任务转交/);release();const ended=await pending;assert.equal(ended.at(-1).type,'error');assert.match(ended.at(-1).text,/未启动模型/);assert.equal(f.runs.length,oldRuns);assert.equal(f.bridge.tasks.get('role:'+r.id),null);assert.ok(f.calls.some(c=>c.args.key?.startsWith('cancel:')));
});

test('completed model text keeps a durable receipt warning when MindPond acknowledgement is not confirmed',async t=>{
 const f=fixture(t),r=await create(f,'receipt');f.roles.select('web:owner',r.id);const original=f.roles.office.call;f.roles.office.call=async(...args)=>{if(args[1]==='office_message'&&args[2].action==='finish')throw Error('receipt failed');return original(...args);};
 const events=await handle(f,'web:owner','question');assert.equal(events.at(-1).type,'done');assert.match(events.at(-1).text,/回执失败/);const run=f.store.latest('role:'+r.id);assert.equal(run.text,'answer');assert.equal(f.store.timing(run.id).receiptStatus,'unconfirmed');assert.match((await handle(f,'web:owner','/status')).at(-1).text,/完成回执未确认/);assert.equal(f.runs.length,1);assert.equal(f.bridge.tasks.get('role:'+r.id),null);
});

test('QQ forwarded image with file MIME reaches the model on retry, and a failed handoff says it was never read',async t=>{
 const f=fixture(t),role=await create(f,'forwarded');f.roles.select('qq:c2c:owner',role.id);
 const png=f.dir+'/forwarded.png';execFileSync('/usr/bin/python3',['-c',"from PIL import Image;import sys;Image.new('RGB',(20,20),'red').save(sys.argv[1])",png]);const bytes=readFileSync(png);
 let downloads=0;f.bridge.attachments=new Attachments({runtime:f.dir,store:f.store,bridge:f.bridge,download:async(_url,{onChunk})=>{downloads++;await onChunk(bytes.subarray(0,3));await onChunk(bytes.subarray(3));return {contentType:'application/octet-stream'};}});
 const refs=new Map(),call=f.roles.office.call.bind(f.roles.office);
 f.roles.office.call=async(r,name,args,kind)=>{const result=await call(r,name,args,kind);if(name==='office_message'&&args.action==='send')refs.set(result.messageId,args.artifactIds||[]);if(name==='office_message'&&args.action==='get')result.message.artifactIds=refs.get(args.messageId);return result;};
 let attempts=0;const artifactId=randomUUID();
 f.bridge.artifacts=new Artifacts({runtime:f.dir,store:f.store,bridge:f.bridge,transport:{async upload(_r,input){assert.equal(input.mime,'image/png');assert.deepEqual(input.data,bytes);if(++attempts===1)throw Error('fixture rejected');return {artifactId};},async read(r,id,expected){assert.equal(r.id,role.id);assert.equal(id,artifactId);assert.equal(expected.mime,'image/png');}}});
 const qq=new QQ({bridge:f.bridge,store:f.store,env:{}}),sent=[];qq.send=async(_m,text)=>sent.push(text);
 const receive=(text,attachments=[])=>qq.receive(parseQQ({t:'C2C_MESSAGE_CREATE',d:{id:randomUUID(),author:{user_openid:'owner'},content:text,attachments}}));
 await receive('',[{url:'https://qq.com/forwarded',filename:'转发.png',content_type:'file'}]);
 const file=f.bridge.attachments.list('qq:c2c:owner').files[0];assert.equal(file.mime,'image/png');assert.equal(file.status,'ready');assert.equal(f.runs.length,0);assert.match(sent[0],/模型未读取附件/);assert.ok(sent[0].includes('/file ask '+file.id));
 const old=f.bridge.attachments.get(file.id);old.mime='file';f.bridge.attachments.save(old);
 await receive('/file ask '+file.id+' 读图');assert.equal(downloads,1);assert.equal(attempts,2);assert.equal(f.runs.length,1);assert.equal(f.runs[0].images.length,1);assert.match(sent[1],/answer/);
});
async function switchFixture(t){
 const f=fixture(t),role=await create(f,'engine-test'),initial=f.roles.get(role.id);let bound={engine:'opencode',session:initial.session},revision=1,readsFail=false,loseAck=false,denyTarget=false;const requests=new Map(),prepared=[];
 const profile=()=>({id:initial.mindpondId,revision,state:'active',connection:{connectorId:'pondbridge-'+bound.engine,chat:{id:bound.session},chatRef:'original-ref'}});
 for(const name of ['opencode','codex']){const engine=f.bridge.engines[name];engine.models=async()=>[name==='opencode'?'test/flash':'gpt-6.1-terra'];engine.prepareRoleSwitch=async input=>{prepared.push({...input,engine:name});return input.session||'new-'+name;};}
 const original=f.roles.office.call.bind(f.roles.office);
 f.roles.office.call=async(r,name,args,kind)=>{
   if(name==='role_sync'){if(r.engine===bound.engine&&r.session===bound.session)return {identity:{roleId:r.mindpondId,chat:{id:r.session}}};const id=randomUUID();requests.set(id,{engine:r.engine,session:r.session});return {activation:{id,state:'pending',chat:{id:r.session}}};}
   if(name==='memory_identity'&&denyTarget&&r.engine==='codex')throw Error('target memory denied');return original(r,name,args,kind);
 };
 f.roles.office.admin=async(route,args)=>{
   if(route.endsWith('/state')){if(readsFail)throw Error('read failure');return {roles:[profile()]};}
   assert.equal(args.expectedRevision,revision);revision++;
   if(route.endsWith('/activate')){bound=requests.get(args.requestId);if(loseAck){readsFail=true;throw Error('lost response');}return {roleId:initial.mindpondId,activated:true};}
   if(route.endsWith('/connect')){assert.equal(args.targetRuntimeId,'original-ref');bound={engine:'opencode',session:initial.session};return {activated:true};}
   throw Error('unexpected admin '+route);
 };
 return {...f,role,initial,prepared,remote:()=>bound,lose:()=>{loseAck=true;},allowRead:()=>{readsFail=false;},deny:()=>{denyTarget=true;}};
}
test('owner web switches the same role to Terra, QQ switches back to its original native session',async t=>{
 const f=await switchFixture(t),c='qq:c2c:owner',scope='role:'+f.role.id;f.roles.select(c,f.role.id);
 const server=createServer({bridge:f.bridge,store:f.store,root});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));const base='http://127.0.0.1:'+server.address().port;
 const payload={id:f.role.id,engine:'codex',model:'gpt-6.1-terra',expectedRevision:0};const post=(body,extra={})=>fetch(base+'/api/roles/engine',{method:'POST',headers:{'Content-Type':'application/json',...extra},body:JSON.stringify(body)});
 assert.equal((await post(payload,{Origin:'https://evil.example'})).status,403);
 const models=await(await fetch(base+'/api/roles/models?engine=codex&id='+f.role.id)).json();assert.deepEqual(models.models,['gpt-6.1-terra']);assert.equal(models.previousSession,false);
 const response=await post(payload),result=await response.json();assert.equal(response.status,200,JSON.stringify(result));assert.equal(result.role.busy,false);assert.equal(result.role.engine,'codex');assert.equal(result.role.model,'gpt-6.1-terra');assert.equal(result.role.mindpondId,f.initial.mindpondId);
 assert.deepEqual(f.roles.get(f.role.id).permissions,f.initial.permissions);assert.equal(f.roles.selected(c).id,f.role.id);assert.equal(f.store.binding(scope,'opencode').session,f.initial.session);
 const old=(await handle(f,c,'/role engine '+f.role.name+' opencode','switch-back')).at(-1);assert.match(old.text,/已接回这个引擎之前的会话/);assert.equal(f.roles.get(f.role.id).session,f.initial.session);assert.equal(f.prepared[1].session,f.initial.session);assert.equal(f.store.binding(scope,'codex').session,'new-codex');
 await handle(f,c,'/role engine '+f.role.name+' opencode','switch-back');assert.equal(f.prepared.length,2);
});
test('engine migration rejects stale, unauthorized and busy changes before creating a target session',async t=>{
 const f=await switchFixture(t),apply=(c='web:owner',revision=0)=>f.roles.configureEngine(c,f.role.id,'codex','gpt-6.1-terra',revision);
 await assert.rejects(apply('qq:c2c:other'),/主人/);await assert.rejects(apply('web:owner',3),/已更新/);
 f.roles.locks.add(f.role.id);await assert.rejects(apply(),/正在处理/);assert.equal(f.prepared.length,0);f.roles.locks.delete(f.role.id);
 const r=f.roles.get(f.role.id);r.desktop={title:'desktop'};f.roles.save(r);await assert.rejects(apply(),/桌面会话/);
});
test('engine activation with an unknown result fences execution until recovery verifies the destination',async t=>{
 const f=await switchFixture(t),c='qq:c2c:owner';f.roles.select(c,f.role.id);f.lose();
 await assert.rejects(f.roles.configureEngine(c,f.role.id,'codex','gpt-6.1-terra',0),/尚未确认/);assert.equal(f.roles.get(f.role.id).status,'switching');
 await assert.rejects(handle(f,c,'不要启动模型'),/未就绪/);assert.equal(f.runs.length,0);
 f.allowRead();const fixed=await f.roles.recoverEngine(c,f.role.id);assert.equal(fixed.role.engine,'codex');assert.equal(fixed.role.switchPending,false);assert.equal(fixed.role.busy,false);assert.equal(f.prepared.length,1);
});
test('failed new memory identity restores the previous engine before accepting messages',async t=>{
 const f=await switchFixture(t);f.deny();await assert.rejects(f.roles.configureEngine('web:owner',f.role.id,'codex','gpt-6.1-terra',0),/已保留原引擎/);
 assert.equal(f.remote().session,f.initial.session);assert.equal(f.roles.get(f.role.id).status,'active');assert.equal(f.roles.get(f.role.id).engineSwitch,undefined);
});
test('same role carries recent work to another engine and model once, without borrowing another role history',async t=>{
 const f=await switchFixture(t),c='qq:c2c:owner',other=await create(f,'other-context');
 f.roles.select(c,other.id);await handle(f,c,'其他角色的秘密任务');f.roles.select(c,f.role.id);
 await handle(f,c,'给《石榴》默写单用 A4 横版');
 await f.roles.configureEngine(c,f.role.id,'codex','gpt-6.1-terra',0);
 const codex=f.bridge.engines.codex,run=codex.run;let missed;
 codex.run=async input=>{missed=input;throw Error('provider unavailable');};await handle(f,c,'再改第二题');assert.match(missed.handoffContext,/石榴/);
 codex.run=run;const recovered=await handle(f,c,'再改第二题');assert.equal(recovered.at(-1).type,'done');const first=f.runs.at(-1);assert.match(first.handoffContext,/A4 横版/);assert.doesNotMatch(first.handoffContext,/其他角色/);assert.equal(first.text,'再改第二题');
 await handle(f,c,'再缩短一点');assert.equal(f.runs.at(-1).handoffContext,'');
 codex.models=async()=>['gpt-6.1-terra','test/other'];await f.roles.configureModel(c,f.role.id,'test/other',1);await handle(f,c,'继续修改');assert.match(f.runs.at(-1).handoffContext,/再缩短一点/);
 await handle(f,c,'/role handoff '+f.role.name,'manual-handoff');await handle(f,c,'继续刚才');assert.match(f.runs.at(-1).handoffContext,/继续修改/);
});
test('migrated rpbot history supplies old matching records after the first turn and stays scoped to the role',async t=>{
 const f=fixture(t),role=await create(f,'rpbot'),other=await create(f,'other');
 const config=f.roles.get(role.id);config.legacyRpbotHistory=true;f.roles.save(config);
 const insert=f.store.db.prepare("INSERT INTO runs(id,conversation,input_id,engine,prompt,status,started,text) VALUES(?,?,?,'rpbot',?,'archived',?,?)");
 insert.run('TLAST','role:'+role.id,'rpbot-legacy:last','最新稿改成横版',5,'已改成横版');
 insert.run('TOLD','role:'+role.id,'rpbot-legacy:old','精卫填海默写单',1,'留出默写空行');
 for(const date of [2,3,4])insert.run('T'+date,'role:'+role.id,'rpbot-legacy:'+date,'其他旧事',date,'回答');
 assert.deepEqual(f.store.history('role:'+role.id).map(r=>r.id),['TOLD','T2','T3','T4','TLAST']);
 f.roles.select('web:owner',role.id);
 await handle(f,'web:owner','接着刚才');assert.match(f.runs.at(-1).handoffContext,/最新稿改成横版/);
 await handle(f,'web:owner','精卫填海默写单怎么排版？');assert.match(f.runs.at(-1).handoffContext,/留出默写空行/);
 f.roles.select('web:owner',other.id);
 await handle(f,'web:owner','精卫填海默写单怎么排版？');assert.equal(f.runs.at(-1).handoffContext,'');
});

test('butler /mode uses real host tools with the original personal memory and binding',async t=>{
 const f=fixture(t);f.bridge.roleTools=new RoleTools({runtime:f.dir,roles:f.roles,bridge:f.bridge});f.bridge.hostAdmin=new HostAdmin(f.store,f.bridge.roleTools);
 const owner='qq:c2c:owner';
 await f.bridge.roleTools.listen();
 const nativeCreate=f.engine.create;f.engine.create=async options=>{assert.ok(options.roleId.startsWith('butler-'));assert.match(options.tools.mcpURL,/http:\/\/127\.0\.0\.1/);return nativeCreate(options);};
 await assert.rejects(handle(f,'qq:c2c:guest','/mode host'),/主人/);
 assert.match((await handle(f,owner,'/mode host')).at(-1).text,/命令直接在本机/);
 let session;f.engine.run=async options=>{session=options.session;assert.equal(options.memoryContext,'HUMAN_SECRET');assert.match(options.rolePrompt,/当前真实执行模式：主机/);const result=await options.tools.call({action:'run',command:'printf BUTLER_HOST'});assert.equal(result.output,'BUTLER_HOST');assert.equal(result.executed,true);return result.output;};
 const result=await handle(f,owner,'检查本机');assert.equal(result.at(-1).type,'done');assert.equal(result.at(-1).text,'BUTLER_HOST');
 assert.equal(f.store.binding(owner,'opencode').session,session);assert.equal(f.roles.all().filter(x=>!x.internal).length,0);
 assert.match((await handle(f,owner,'/mode sandbox')).at(-1).text,/隔离环境/);
});
test('unavailable MindPond rejects role creation before any native session is created',async t=>{
 const f=fixture(t);f.roles.office.ensureAvailable=async()=>{throw Error('MindPond 管理接口暂时不可用');};
 await assert.rejects(create(f,'offline-role'),/MindPond/);assert.equal(f.createCount(),0);assert.equal(f.roles.all().length,0);
});
test('butler execution API persists across owners web and QQ, rejects stale settings and hostile origins',async t=>{
 const f=fixture(t);f.bridge.roleTools=new RoleTools({runtime:f.dir,roles:f.roles,bridge:f.bridge});f.bridge.hostAdmin=new HostAdmin(f.store,f.bridge.roleTools);
 const server=createServer({bridge:f.bridge,store:f.store,root});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();server.close();});
 const base='http://127.0.0.1:'+server.address().port,headers={'Content-Type':'application/json'};
 const state=await(await fetch(base+'/api/state?history=0')).json();assert.equal(state.butlerExecution.executionMode,'sandbox');
 const save=(mode,revision,extra={})=>fetch(base+'/api/settings/butler-execution',{method:'POST',headers:{...headers,...extra},body:JSON.stringify({executionMode:mode,expectedRevision:revision})});
 assert.equal((await save('host',0,{Origin:'https://outside.invalid'})).status,403);
 const saved=await(await save('host',0)).json();assert.equal(saved.executionMode,'host');assert.equal(saved.revision,1);
 assert.equal((await save('sandbox',0)).status,400);
 assert.match((await handle(f,'qq:c2c:owner','/mode')).at(-1).text,/主机|host/);
 const reopen=new HostAdmin(f.store,f.bridge.roleTools);assert.equal(reopen.butlerProfile().executionMode,'host');await reopen.jobs.close();
});
