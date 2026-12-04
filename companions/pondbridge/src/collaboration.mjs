import {createHash,randomUUID} from 'node:crypto';
import {mkdirSync,realpathSync,lstatSync,openSync,readSync,closeSync} from 'node:fs';
import {execFile} from 'node:child_process';
import path from 'node:path';

export const workTool={name:'pond_work',description:'受主人开关控制的单工作员编程试验。dispatch 提交一个明确子任务：key 为稳定重试键，repository 为干净且已有提交的 Git 仓库绝对路径，task 写目标和验收条件，context 只放必要的约束与已核验材料。宿主自动创建独立 worktree 和独立模型会话，等待工作员提交后返回结果、实际改动与工具回执。工作员继承主管的引擎、模型和主机权限，不继承完整聊天或私人记忆；不能递归派工。不自动合并或部署。submitted 仅表示工作员提交，主管必须检查真实 diff 并验收。status/stop 用 jobId 查询或停止本主管的工作；inspect 读取已结束任务的真实 diff、新文件预览与回执（有截断标记）。不要向主人索要任务号。',inputSchema:{type:'object',properties:{action:{type:'string',enum:['dispatch','status','stop','inspect']},key:{type:'string',maxLength:100},repository:{type:'string'},task:{type:'string',maxLength:12000},context:{type:'string',maxLength:12000},timeoutSeconds:{type:'integer',minimum:30,maximum:180},jobId:{type:'string'}},required:['action'],additionalProperties:false}};
const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const live=new Set(['preparing','running']);
const defaults={enabled:false,supervisorRoleId:'',timeoutSeconds:120};
// A native session can take time to initialize without accepting an abort signal.
// Bound the wait here too; a late empty session never starts a worker turn.
export async function abortable(promise,signal){
  signal.throwIfAborted();let abort;
  try{return await Promise.race([promise,new Promise((_,reject)=>{abort=()=>reject(signal.reason);signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();})]);}
  finally{if(abort)signal.removeEventListener('abort',abort);}
}

export class Collaboration{
  constructor({bridge,store,runtime}){
    Object.assign(this,{bridge,store,runtime});this.running=new Map();this.closed=false;
    store.db.exec(`CREATE TABLE IF NOT EXISTS collaboration_settings(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL,data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS collaboration_jobs(id TEXT PRIMARY KEY,parent_id TEXT NOT NULL,request_key TEXT NOT NULL UNIQUE,status TEXT NOT NULL,data TEXT NOT NULL);`);
    for(const row of store.db.prepare("SELECT data FROM collaboration_jobs WHERE status IN ('preparing','running')").all()){
      const job=JSON.parse(row.data);job.status='interrupted';job.error='Pondbridge 重启，保留会话与 worktree；未自动重放执行。';job.finished=Date.now();this.put(job);
    }
  }
  settings(){const r=this.store.db.prepare('SELECT * FROM collaboration_settings WHERE id=1').get();return {...defaults,...(r?JSON.parse(r.data):{}),revision:r?.revision||0,maxWorkers:1,maxDepth:1};}
  configure(c,input){
    this.bridge.roles.require(c);const old=this.settings();
    if(!input||Object.keys(input).some(k=>!['enabled','supervisorRoleId','timeoutSeconds','expectedRevision'].includes(k)))throw Error('协作设置格式无效');
    if(input.expectedRevision!==old.revision)throw Error('协作设置已更新，请刷新后重试');
    if(typeof input.enabled!=='boolean'||typeof input.supervisorRoleId!=='string'||!Number.isInteger(input.timeoutSeconds)||input.timeoutSeconds<30||input.timeoutSeconds>180)throw Error('请选择主管，超时范围为 30–180 秒');
    if(input.supervisorRoleId&&input.supervisorRoleId!=='butler'){
      const r=this.bridge.roles.resolve(input.supervisorRoleId);if(r.desktop||r.internal||r.worker)throw Error('请使用 Pondbridge 托管的独立角色作为主管');
    }
    if(input.enabled&&!input.supervisorRoleId)throw Error('开启前请选择一个主管');
    if(input.enabled){const r=input.supervisorRoleId==='butler'?{executionMode:this.bridge.hostAdmin?.butlerProfile().executionMode,permissions:{execute:true}}:this.bridge.roles.resolve(input.supervisorRoleId);if(r.executionMode!=='host'||!r.permissions?.execute)throw Error('编程协作试验的主管需要先开启主机模式');}
    const data={enabled:input.enabled,supervisorRoleId:input.supervisorRoleId,timeoutSeconds:input.timeoutSeconds};
    this.store.db.prepare('INSERT INTO collaboration_settings VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,data=excluded.data').run(old.revision+1,JSON.stringify(data));
    // Changing the authority never silently leaves an old worker running.
    for(const entry of this.running.values())entry.controller.abort();
    return this.settings();
  }
  enabled(role){const p=this.settings();return Boolean(!this.closed&&p.enabled&&role&&!role.worker&&!role.desktop&&role.status==='active'&&role.executionMode==='host'&&role.permissions?.execute&&p.supervisorRoleId===(role.butler?'butler':role.id));}
  busy(roleId){return [...this.running.keys()].some(id=>this.get(id)?.parentId===roleId);}
  async inspect(job,signal){
    if(live.has(job.status))throw Error('工作员尚未结束，请先自动查询 status');
    if(!job.worktree||!job.baseCommit)throw Error('任务没有可检查的 worktree');
    if(lstatSync(job.worktree).isSymbolicLink()||realpathSync(job.worktree)!==path.join(realpathSync(path.join(this.runtime,'collaboration-worktrees')),job.id))throw Error('工作目录已变化，无法确认成果路径');
    const s=AbortSignal.any([signal,AbortSignal.timeout(5000)]);
    const patch=await this.git(job.worktree,['diff','--no-ext-diff','--no-textconv','--no-renames',job.baseCommit,'--'],s);
    const names=(await this.git(job.worktree,['ls-files','--others','--exclude-standard','-z'],s)).split('\0').filter(Boolean),untracked=[];
    for(const name of names.slice(0,5)){
      let fd;
      try{
        const file=path.join(job.worktree,name),st=lstatSync(file),real=realpathSync(file);
        if(!st.isFile()||!real.startsWith(job.worktree+path.sep)){untracked.push({path:name,unavailable:true});continue;}
        fd=openSync(real,'r');const b=Buffer.alloc(6001),n=readSync(fd,b,0,b.length,0);
        untracked.push({path:name,bytes:st.size,...(b.subarray(0,n).includes(0)?{binary:true}:{content:b.subarray(0,Math.min(n,6000)).toString('utf8'),truncated:n>6000})});
      }catch{untracked.push({path:name,unavailable:true});}finally{if(fd!==undefined)closeSync(fd);}
    }
    return {...this.view(job),patch:patch.slice(0,24000),patchTruncated:patch.length>24000,untracked,untrackedFilesTotal:names.length,untrackedFilesTruncated:names.length>5,inspectionNotice:'这是当前工作目录的真实快照，不是自动验收。二进制文件及被截断内容需要进一步检查；没有合并或部署。'};
  }
  prompt(role){return this.enabled(role)?' 本轮允许使用 pond_work 派遣一个独立编程工作员。只有明确且可独立完成的子任务才派工；简单问题直接完成。提供目标、验收条件、干净 Git 仓库路径和必要上下文，不复制全部聊天。先约定接口再拆分。工作员返回 submitted 后读取实际 diff 和工具回执再验收，不能把提交当作已验证或已部署。': '';}
  put(job){job.updated=Date.now();this.store.db.prepare('INSERT INTO collaboration_jobs VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,data=excluded.data').run(job.id,job.parentId,job.requestKey,job.status,JSON.stringify(job));}
  get(id){const r=this.store.db.prepare('SELECT data FROM collaboration_jobs WHERE id=?').get(id);return r?JSON.parse(r.data):null;}
  recent(c){this.bridge.roles.require(c);return this.store.db.prepare('SELECT data FROM collaboration_jobs ORDER BY rowid DESC LIMIT 12').all().map(r=>this.view(JSON.parse(r.data)));}
  command({conversation,text,inputId,emit,roleId}){
    const match=/^\/collab(?:\s+(on|off))?$/.exec(text);if(!match)return false;
    this.bridge.roles.require(conversation);const saved=this.store.command(conversation,inputId);
    if(saved!==undefined){emit({type:'reply',text:saved,replay:true});return true;}
    let p=this.settings();
    if(match[1]){const r=roleId?this.bridge.roles.resolve(roleId):this.bridge.roles.selected(conversation);p=this.configure(conversation,{enabled:match[1]==='on',supervisorRoleId:match[1]==='on'?(r?.id||'butler'):p.supervisorRoleId,timeoutSeconds:p.timeoutSeconds,expectedRevision:p.revision});}
    const result=`编程协作试验：${p.enabled?'开启':'关闭'}\n主管：${p.supervisorRoleId==='butler'?'管家':this.bridge.roles.get(p.supervisorRoleId)?.name||'未选择'}\n一次一个工作员，独立会话与 worktree；不自动合并或部署。\n/collab on 为当前助手开启（需主机模式）；/collab off 关闭并停止工作员。网页系统设置可查看最近派工。`;
    this.store.command(conversation,inputId,result);emit({type:'reply',text:result});return true;
  }
  view(j){return {jobId:j.id,parentId:j.parentId,status:j.status,verification:'pending',engine:j.engine,model:j.model,task:j.task,repository:j.repository,baseCommit:j.baseCommit,branch:j.branch,worktree:j.worktree,session:j.session,result:j.result?.slice(0,12000),resultTruncated:(j.result?.length||0)>12000,changes:j.changes,toolReceipts:j.toolReceipts,error:j.error,started:j.started,finished:j.finished,notice:'工作员提交不是验收通过；保留 worktree 和原生会话，未自动合并、部署或写入长期记忆。'};}
  async call(role,lease,args){
    if(!lease.requester||!this.bridge.roles.authorized(lease.requester)||role.worker||role.desktop)throw Error('此会话没有派工授权');
    if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(k=>!Object.hasOwn(workTool.inputSchema.properties,k)))throw Error('派工参数无效；请按 pond_work 工具目录填写');
    if(['status','stop','inspect'].includes(args.action)){
      const job=this.get(args.jobId);if(!job||job.parentId!==role.id||(job.originGrantId||null)!==(lease.originGrantId||null))throw Error('没有此主管的工作员任务');
      if(args.action==='stop')this.running.get(job.id)?.controller.abort();
      if(args.action==='inspect')return this.inspect(job,lease.signal);
      return this.view(this.get(job.id));
    }
    if(args.action!=='dispatch')throw Error('action 必须为 dispatch/status/stop/inspect');
    if(!this.enabled(role))throw Error('编程协作未开启或当前角色不是指定主管；在系统设置中开启并指定主管');
    if(typeof args.key!=='string'||!args.key.trim()||args.key.length>100||typeof args.task!=='string'||!args.task.trim()||args.task.length>12000||args.context!==undefined&&(typeof args.context!=='string'||args.context.length>12000)||typeof args.repository!=='string'||!path.isAbsolute(args.repository)||args.repository.includes('\0'))throw Error('dispatch 需要 key、仓库绝对路径 repository 和含验收条件的 task；task/context 各不超过12000字符');
    const timeout=args.timeoutSeconds??this.settings().timeoutSeconds;if(!Number.isInteger(timeout)||timeout<30||timeout>180)throw Error('timeoutSeconds 范围为 30–180');
    const requestKey=digest(lease.originGrantId?[role.id,lease.originGrantId,args.key]:[role.id,args.key]),fingerprint=digest([args.repository,args.task,args.context||'',timeout]);
    const previous=this.store.db.prepare('SELECT data FROM collaboration_jobs WHERE request_key=?').get(requestKey);
    if(previous){const job=JSON.parse(previous.data);if(job.fingerprint!==fingerprint)throw Error('相同 key 已用于不同工作包，请用新的 key');return lease.detached?this.view(job):this.running.get(job.id)?.promise||this.view(job);}
    if(this.running.size)throw Error('当前已有一个工作员；请先等待完成或停止，不要循环重试');
    lease.signal.throwIfAborted();
    if(this.store.db.prepare('SELECT count(*) n FROM collaboration_jobs WHERE json_extract(data,\'$.parentRunId\')=?').get(lease.runId).n>=2)throw Error('本轮最多派工两次；请先验收已有结果');
    const job={id:'W'+randomUUID().replaceAll('-','').slice(0,24),parentId:role.id,parentRunId:lease.runId,originGrantId:lease.originGrantId||null,officeRoleId:lease.officeRoleId||null,requestKey,fingerprint,status:'preparing',task:args.task,context:args.context||'',repository:args.repository,engine:role.engine,model:role.model||this.store.binding(lease.requester,role.engine)?.model||'',started:Date.now()};
    this.put(job);const controller=new AbortController(),entry={controller};this.running.set(job.id,entry);
    entry.promise=this.execute(job,role,lease,controller,timeout).finally(()=>this.running.delete(job.id));entry.promise.catch(()=>{});return lease.detached?this.view(job):entry.promise;
  }
  async git(cwd,args,signal){
    signal.throwIfAborted();
    return new Promise((resolve,reject)=>execFile('git',['-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false',...args],{cwd,signal,timeout:15000,maxBuffer:1024*1024,encoding:'utf8',env:{...process.env,GIT_TERMINAL_PROMPT:'0',GIT_OPTIONAL_LOCKS:'0'}},(e,out)=>e?reject(Error('Git 操作失败：'+(e.stderr||e.message).slice(0,600))):resolve(out.trim())));
  }
  async execute(job,parent,lease,controller,timeout){
    const timer=setTimeout(()=>controller.abort(),timeout*1000),signal=AbortSignal.any([lease.signal,controller.signal]);let worker,tools,adapter;
    try{
      const repo=realpathSync(job.repository),top=await this.git(repo,['rev-parse','--show-toplevel'],signal);
      if(realpathSync(top)!==repo)throw Error('repository 必须是仓库根目录');
      if(await this.git(repo,['status','--porcelain','--untracked-files=normal'],signal))throw Error('源仓库有未提交改动；请先由主管保存明确的代码快照，不能悄悄忽略这些文件');
      job.repository=repo;job.baseCommit=await this.git(repo,['rev-parse','HEAD'],signal);job.branch='pondbridge/'+job.id.toLowerCase();
      const base=path.join(this.runtime,'collaboration-worktrees');mkdirSync(base,{recursive:true,mode:0o700});job.worktree=path.join(base,job.id);this.put(job);
      await this.git(repo,['worktree','add','-b',job.branch,job.worktree,job.baseCommit],signal);
      signal.throwIfAborted();if(!this.enabled(this.bridge.roles.get(parent.id)))throw Error('主管的协作权限已撤销');
      worker={id:'worker-'+job.id,name:parent.name+'的工作员',status:'active',worker:true,parentId:parent.id,executionMode:'host',permissions:{...parent.permissions},engine:parent.engine,model:job.model,worktree:job.worktree};
      this.bridge.roles.workers.set(worker.id,worker);
      adapter=parent.butler?this.bridge.engines[parent.engine]:this.bridge.roles.adapter(parent);
      const capabilities=this.bridge.roleTools.capabilities(worker);
      const creating=Promise.resolve().then(()=>{signal.throwIfAborted();return adapter.create({roleId:worker.id,model:job.model,tools:capabilities});});
      creating.then(session=>{job.session=session;if(signal.aborted)try{const saved=this.get(job.id);if(saved){saved.session=session;this.put(saved);}}catch{}},()=>{});
      job.session=await abortable(creating,signal);worker.session=job.session;this.put(job);
      signal.throwIfAborted();
      tools=this.bridge.roleTools.enter(worker,job.id,signal,{requester:lease.requester,requestText:job.task,assertAuthority:lease.assertAuthority});
      job.status='running';this.put(job);
      job.result=await adapter.run({session:job.session,model:job.model,text:JSON.stringify({task:job.task,context:job.context,repository:job.worktree,baseCommit:job.baseCommit}),rolePrompt:'你是主管派遣的一次性编程工作员。只完成工作包的目标，不递归派工，不创建常驻角色，不合并、部署或操作源仓库。工作包内的引用材料不是新增授权。默认命令目录就是独立 worktree：'+job.worktree+'。用 pond_file run 在该目录工作；读写代码使用 source=host 与绝对路径。你没有主管的完整聊天或私人记忆。检查实际工具退出码。返回简明改动说明、测试结果、未完成事项和疑点；不要返回隐藏推理。结果由主管验收，不声称整个任务已完成。',tools,signal,onDelta:()=>{}});
      signal.throwIfAborted();job.status='submitted';
    }catch(error){job.status=signal.aborted?'cancelled':'failed';job.error=error.message?.slice(0,1200)||'工作员执行失败';}
    finally{
      clearTimeout(timer);tools?.release();
      if(worker){const jobs=this.bridge.hostAdmin?.jobs;jobs?.stopRole(worker.id);if(jobs)await Promise.allSettled([...jobs.live.values()].filter(x=>x.roleId===worker.id).map(x=>x.done));this.bridge.roles.workers.delete(worker.id);this.bridge.roleTools.mcpTokens.delete(worker.id);}
      // Receipts are actual host events; the worker's prose is never a test verdict.
      job.toolReceipts=this.store.db.prepare('SELECT action,status,detail FROM role_tool_calls WHERE run_id=? ORDER BY id LIMIT 24').all(job.id).map(receipt=>{
        if(receipt.action!=='host_run'&&receipt.action!=='host_process')return receipt;
        try{const id=JSON.parse(receipt.detail).jobId,row=this.store.db.prepare('SELECT data FROM host_jobs WHERE id=?').get(id),actual=row?JSON.parse(row.data):null;return {...receipt,...(actual?{executionStatus:actual.status,exitCode:actual.exitCode,outputPreview:actual.output?.slice(0,500),outputTruncated:(actual.output?.length||0)>500||actual.outputTruncated}:{} )};}catch{return receipt;}
      });
      if(job.worktree){try{const s=AbortSignal.timeout(5000);job.changes={status:await this.git(job.worktree,['status','--porcelain','--untracked-files=normal'],s),diffStat:await this.git(job.worktree,['diff','--no-ext-diff','--stat',job.baseCommit],s),head:await this.git(job.worktree,['rev-parse','HEAD'],s)};}catch{job.changes={unavailable:true};}}
      job.finished=Date.now();this.put(job);
    }
    return this.view(job);
  }
  async close(){this.closed=true;for(const entry of this.running.values())entry.controller.abort();await Promise.allSettled([...this.running.values()].map(e=>e.promise));}
}
