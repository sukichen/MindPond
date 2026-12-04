import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {HostExecution} from './host-execution.mjs';
import {readFileSync,realpathSync,statSync} from 'node:fs';
import {homedir} from 'node:os';
import path from 'node:path';
import {CommandPlans} from './vps-admin.mjs';

export const hostEnabled=(role,bridge)=>role?.executionMode==='host'&&Boolean(bridge.hostAdmin?.workspaceFor(role));

export class HostAdmin {
  static load(store,file,roleTools){
    let raw;
    try{raw=readFileSync(file,'utf8');}catch(error){if(error.code==='ENOENT')return new HostAdmin(store,roleTools);throw error;}
    const {roleId,workspace}=JSON.parse(raw);
    if(!/^[a-zA-Z0-9_-]{1,100}$/.test(roleId??'')||typeof workspace!=='string'||!path.isAbsolute(workspace)||realpathSync(workspace)!==workspace||!statSync(workspace).isDirectory())throw Error('主机工作目录配置无效');
    return new HostAdmin(store,roleTools,{roleId,workspace});
  }
  constructor(store,roleTools,project){
    Object.assign(this,{store,roleTools,project});
    CommandPlans.initialize(store.db,'host_command_plans');
    store.db.exec('CREATE TABLE IF NOT EXISTS execution_profiles(id TEXT PRIMARY KEY,revision INTEGER NOT NULL,data TEXT NOT NULL)');
    this.jobs=new HostExecution(store);
  }
  butlerProfile(){
    const row=this.store.db.prepare("SELECT revision,data FROM execution_profiles WHERE id='butler'").get();
    return {...(row?JSON.parse(row.data):{executionMode:'sandbox'}),revision:row?.revision||0,workspace:homedir()};
  }
  configureButler(c,input){
    this.roleTools.roles.require(c);
    const previous=this.butlerProfile();
    if(!['sandbox','host'].includes(input.executionMode))throw Error('执行模式只能是 sandbox 或 host');
    if(input.expectedRevision!==previous.revision)throw Error('管家执行模式已更新，请刷新后重试');
    if([...this.roleTools.bridge.active.keys()].some(c=>!c.startsWith('role:')))throw Error('管家正在处理任务，请停止或等待后切换模式');
    if([...this.roleTools.active.values()].some(x=>this.roleTools.roles.get(x.roleId)?.butler))throw Error('管家正在处理任务，请停止或等待后切换模式');
    const revision=previous.revision+1;
    this.store.db.prepare("INSERT INTO execution_profiles VALUES('butler',?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,data=excluded.data").run(revision,JSON.stringify({executionMode:input.executionMode}));
    for(const role of this.roleTools.roles.butlers.values()){if(input.executionMode!=='host')this.jobs.stopRole(role.id);role.executionMode=input.executionMode;}
    return this.butlerProfile();
  }
  butler(conversation,engine,session){
    if(!this.roleTools.roles.authorized(conversation))return null;
    const id='butler-'+createHash('sha256').update(conversation).digest('hex').slice(0,24);
    const role={id,name:'管家',butler:true,introduction:'沿用主人的私人记忆，处理日常问题和本机操作',status:'active',engine,session,executionMode:this.butlerProfile().executionMode,permissions:{read:true,write:true,execute:true}};
    this.roleTools.roles.butlers.set(id,role);return role;
  }
  workspaceFor(role,create=false){
    if(!role||role.internal||role.desktop)return null;
    if(role.worker)return role.worktree;
    if(role.butler)return homedir();
    const project=this.project;
    if(project?.roleId!==role.id)return this.roleTools.root(role,{create});
    if(create&&realpathSync(project.workspace)!==project.workspace)throw Error('主机工作目录已经变化，请检查设置');
    return project.workspace;
  }
  plans(role){
    const target=this.workspaceFor(role);
    if(!target)return null;
    return new CommandPlans(this.store,{roleId:role.id,target,label:'本机',command:'host',execute:(script,signal)=>runHost(this.workspaceFor(role,true),script,signal)},false);
  }
  visible(relative){
    if(typeof relative!=='string')return false;
    const parts=relative.split(/[\\/]/).map(part=>part.toLowerCase());
    return !parts.some(part=>part.startsWith('.')&&part!=='.'||['data','logs','memory','node_modules','dist'].includes(part)||/\.(?:key|pem|pfx|p12|sqlite3?|db)(?:$|-)/.test(part)||/^id_(?:rsa|ed25519|ecdsa)/.test(part));
  }
}

function runHost(workspace,script,signal){
  signal.throwIfAborted();
  if(realpathSync(workspace)!==workspace)throw Error('主机工作目录已经变化，请检查设置');
  const home=homedir(),env={
    HOME:home,PATH:`${home}/.local/bin:${home}/.npm-global/bin:/usr/local/bin:/usr/bin:/bin`,LANG:'C.UTF-8',
  };
  for(const key of ['XDG_RUNTIME_DIR','DBUS_SESSION_BUS_ADDRESS'])if(process.env[key])env[key]=process.env[key];
  return new Promise((resolve,reject)=>{
    const child=spawn('/bin/sh',['-c',script],{cwd:workspace,env,stdio:['ignore','pipe','pipe'],detached:true});
    const chunks=[];let bytes=0,stopped=false;
    const collect=chunk=>{const part=chunk.subarray(0,Math.max(0,4096-bytes));if(part.length){chunks.push(part);bytes+=part.length;}};
    child.stdout.on('data',collect);child.stderr.on('data',collect);
    const stop=()=>{stopped=true;if(child.pid)try{process.kill(-child.pid,'SIGKILL');}catch{}};
    const timer=setTimeout(stop,40000);signal.addEventListener('abort',stop,{once:true});
    const clean=()=>{clearTimeout(timer);signal.removeEventListener('abort',stop);};
    child.once('error',error=>{clean();reject(error);});
    child.once('close',code=>{clean();resolve(stopped?null:{code,output:Buffer.concat(chunks).toString('utf8').trim()});});
  });
}
