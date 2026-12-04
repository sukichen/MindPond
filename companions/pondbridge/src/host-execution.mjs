import {spawn,execFile} from 'node:child_process';
import {randomBytes,createHash} from 'node:crypto';
import {homedir} from 'node:os';
import {realpathSync,statSync} from 'node:fs';
import path from 'node:path';

// Every host operation is claimed durably before starting a process. A restart
// reports interruption and never replays a command whose side effects are unknown.
export class HostExecution {
  constructor(store){
    this.db=store.db;this.live=new Map();
    this.db.exec(`CREATE TABLE IF NOT EXISTS host_jobs(id TEXT PRIMARY KEY,role_id TEXT NOT NULL,owner TEXT NOT NULL,operation TEXT UNIQUE NOT NULL,status TEXT NOT NULL,data TEXT NOT NULL)`);
    const stale=this.db.prepare("SELECT id,data FROM host_jobs WHERE status='running'").all();
    this.recovery=Promise.all(stale.map(async row=>{const job=JSON.parse(row.data);if(job.container)await this.remove(job.container);job.status='interrupted';job.finished=Date.now();job.notice='宿主重启，命令未重跑；请核对实际状态。';this.save(job);}));
  }
  save(job){this.db.prepare('INSERT INTO host_jobs VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,data=excluded.data').run(job.id,job.roleId,job.owner,job.operation,job.status,JSON.stringify(job));}
  view(job,offset=0){const at=Math.max(0,Number.isSafeInteger(offset)?offset:0),output=job.output.slice(at,at+60000);return {jobId:job.id,status:job.status,executed:true,asRoot:job.asRoot,cwd:job.cwd,exitCode:job.exitCode??null,output,nextOffset:at+output.length,outputTruncated:job.outputTruncated||false,notice:job.notice||'',...(job.status==='running'?{usage:'用 pond_file action=process,jobId 查询日志；operation=stop 停止。'}:{})};}
  async remove(name){if(!/^pondbridge-host-[a-f0-9]{24}$/.test(name||''))return;await new Promise(resolve=>execFile('/usr/bin/docker',['rm','--force',name],{timeout:5000,maxBuffer:4096},()=>resolve()));}
  get(roleId,owner,id){const row=this.db.prepare('SELECT data FROM host_jobs WHERE id=? AND role_id=? AND owner=?').get(id,roleId,owner);if(!row)throw Error('此对话没有获授权的主机任务');return JSON.parse(row.data);}
  async process(roleId,owner,args){await this.recovery;let job=this.get(roleId,owner,args.jobId);if(args.operation==='stop'){const live=this.live.get(job.id);if(live){live.stop('cancelled');await live.done;job=this.get(roleId,owner,args.jobId);}}else if(args.operation&&args.operation!=='status')throw Error('process operation 只能是 status 或 stop');return this.view(job,args.offset);}
  async run(role,owner,runId,args,signal,workspace){
    await this.recovery;signal.throwIfAborted();
    if(typeof args.command!=='string'||!args.command.trim()||Buffer.byteLength(args.command)>128000||args.command.includes('\0'))throw Error('command 应为 1–128 KB 的 shell 命令');
    if(args.background!==undefined&&typeof args.background!=='boolean'||args.asRoot!==undefined&&typeof args.asRoot!=='boolean')throw Error('background、asRoot 必须为布尔值');
    const requested=path.resolve(workspace,args.cwd||'.'),cwd=args.asRoot?requested:realpathSync(requested);if(!args.asRoot&&!statSync(cwd).isDirectory())throw Error('cwd 必须是本机目录');
    const timeout=args.timeoutSeconds??(args.background?3600:180);if(!Number.isInteger(timeout)||timeout<1||timeout>(args.background?86400:180))throw Error('前台 timeoutSeconds 为 1–180 秒；后台为 1–86400 秒');
    const operation=runId+':'+createHash('sha256').update(JSON.stringify([args.command,cwd,!!args.background,!!args.asRoot,timeout])).digest('hex');
    const old=this.db.prepare('SELECT data FROM host_jobs WHERE operation=?').get(operation);if(old)return this.view(JSON.parse(old.data));
    const job={id:'H'+randomBytes(12).toString('hex'),roleId:role.id,owner,operation,status:'running',cwd,asRoot:args.asRoot===true,started:Date.now(),output:''};
    const env={HOME:homedir(),PATH:`${homedir()}/.local/bin:${homedir()}/.npm-global/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`,LANG:'C.UTF-8'};
    for(const key of ['XDG_RUNTIME_DIR','DBUS_SESSION_BUS_ADDRESS','DISPLAY','WAYLAND_DISPLAY','SSH_AUTH_SOCK'])if(process.env[key])env[key]=process.env[key];
    let binary='/bin/bash',argv=['--noprofile','--norc','-c',args.command];
    if(job.asRoot){
      // Docker membership is already a host-administrator grant on this machine.
      // Use a disposable local container only as a root launcher; no sudoers or
      // passwords are changed and the command runs against the real host root.
      job.container='pondbridge-host-'+job.id.slice(1);
      binary='/usr/bin/docker';argv=['run','--rm','--pull','never','--name',job.container,'--label','pondbridge.host-admin=true','--network','host','--pid','host','--privileged','--user','0','--mount','type=bind,source=/,target=/host','ubuntu:22.04','/usr/sbin/chroot','/host','/bin/bash','--noprofile','--norc','-c','cd -- "$1" && eval "$2"','pondbridge',cwd,args.command];
    }
    this.save(job);
    const child=spawn(binary,argv,{cwd:job.asRoot?workspace:cwd,env,stdio:['ignore','pipe','pipe'],detached:true});
    let resolve;const done=new Promise(r=>{resolve=r;});let stopped=null,timer,finishing=false,lastSave=0;
    const stop=reason=>{if(stopped)return;stopped=reason;if(child.pid)try{process.kill(-child.pid,'SIGKILL');}catch{}if(job.container)void this.remove(job.container);};
    const abort=()=>stop('cancelled');
    const collect=chunk=>{const text=chunk.toString('utf8'),remaining=1024*1024-job.output.length;if(text.length>remaining)job.outputTruncated=true;if(remaining>0){job.output+=text.slice(0,remaining);if(Date.now()-lastSave>250){this.save(job);lastSave=Date.now();}}};
    child.stdout.on('data',collect);child.stderr.on('data',collect);
    const finish=async(code,error)=>{if(finishing)return;finishing=true;clearTimeout(timer);signal.removeEventListener('abort',abort);if(job.container)await this.remove(job.container);job.status=stopped||(code===0?'completed':'failed');job.exitCode=Number.isInteger(code)?code:null;job.finished=Date.now();if(error)job.notice=error.message;if(job.asRoot&&job.status==='failed'&&!job.output)job.notice='管理员通道不可用；需要本机 Docker 管理权限和已安装的 ubuntu:22.04 镜像。';this.save(job);this.live.delete(job.id);resolve();};
    this.live.set(job.id,{roleId:role.id,stop,done});
    child.once('error',error=>void finish(null,error));child.once('close',code=>void finish(code));
    timer=setTimeout(()=>stop('timed_out'),timeout*1000);timer.unref();
    if(!args.background){signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();await done;}
    return this.view(job);
  }
  stopRole(id){for(const live of this.live.values())if(live.roleId===id)live.stop('cancelled');}
  async close(){await this.recovery;for(const live of this.live.values())live.stop('interrupted');await Promise.all([...this.live.values()].map(x=>x.done));}
}
