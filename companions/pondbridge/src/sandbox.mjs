import {existsSync,realpathSync} from 'node:fs';
import {spawn,spawnSync,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomBytes} from 'node:crypto';
const exec=promisify(execFile),safeEnv={PATH:'/usr/bin:/bin',HOME:'/nonexistent',LANG:'C.UTF-8'};
const systemPaths=['/usr','/bin','/lib','/lib64','/opt/google','/etc/fonts','/etc/ld.so.cache','/etc/alternatives','/etc/libreoffice'].filter(existsSync);
const shellPrefix='ulimit -t 35; ulimit -f 262144; ulimit -n 4096; ulimit -c 0; ';
let detected;
async function dockerImage(){
  const {stdout}=await exec('/usr/bin/docker',['image','inspect','ubuntu:22.04','--format','{{.Id}}'],{env:safeEnv,timeout:5000,maxBuffer:4096});
  const id=stdout.trim();if(!/^sha256:[a-f0-9]{64}$/.test(id))throw Error('没有可用的本地隔离镜像');return id;
}
async function selectBackend(){
  if(!detected)detected=(async()=>{
    // Run this in the service's own security context. A terminal probe can pass
    // while Ubuntu's unprivileged_userns AppArmor transition blocks the service.
    const probe=spawnSync('/usr/bin/bwrap',['--unshare-all','--die-with-parent','--ro-bind','/usr','/usr','--ro-bind','/bin','/bin','--ro-bind','/lib','/lib','--ro-bind','/lib64','/lib64','--','/bin/true'],{env:{},timeout:3000,encoding:'utf8'});
    if(probe.status===0)return {kind:'bwrap'};
    try{return {kind:'docker',image:await dockerImage()};}catch{throw Error('隔离环境不可用：当前系统限制用户命名空间，且未找到可用的本地容器；未执行宿主命令');}
  })().catch(e=>{detected=null;throw e;});return detected;
}
function bwrapArguments(root,command){
  const args=['--unshare-all','--die-with-parent','--new-session','--cap-drop','ALL','--clearenv'];
  for(const entry of systemPaths)args.push('--ro-bind',entry,entry);
  args.push('--proc','/proc','--dev','/dev','--tmpfs','/tmp','--dir','/home','--dir','/home/agent','--bind',root,'/workspace','--chdir','/workspace','--setenv','HOME','/home/agent','--setenv','PATH','/usr/local/bin:/usr/bin:/bin','--setenv','LANG','C.UTF-8','--setenv','TMPDIR','/tmp','--','/bin/bash','--noprofile','--norc','-c',shellPrefix+command);
  return args;
}
export function dockerArguments(root,command,image,name){
  if(root.includes(',')||!root.startsWith('/'))throw Error('角色工作目录格式不支持');
  const args=['create','--rm','--pull','never','--name',name,'--label','pondbridge.role-task=true','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--user',`${process.getuid()}:${process.getgid()}`,'--pids-limit','256','--memory','1g','--cpus','2','--ulimit','nofile=4096:4096','--ulimit','core=0:0','--tmpfs','/tmp:rw,nosuid,nodev,size=268435456','--tmpfs','/home:rw,nosuid,nodev,mode=1777,size=33554432','--mount',`type=bind,source=${root},target=/workspace`,'--workdir','/workspace','--env','HOME=/home/agent','--env','PATH=/usr/local/bin:/usr/bin:/bin','--env','LANG=C.UTF-8','--env','TMPDIR=/tmp'];
  for(const entry of systemPaths)args.push('--mount',`type=bind,source=${realpathSync(entry)},target=${entry},readonly`);
  // An in-container deadline also stops orphaned work if the host is killed.
  args.push('--entrypoint','/usr/bin/timeout',image,'--signal=KILL','40s','/bin/bash','--noprofile','--norc','-c','mkdir -p /home/agent; '+shellPrefix+command);
  return args;
}
async function removeContainer(name){try{await exec('/usr/bin/docker',['rm','--force',name],{env:safeEnv,timeout:5000,maxBuffer:4096});}catch(e){if(!/No such container/.test(e.stderr||''))throw Error('临时执行容器停止未确认');}}
function attachedProcess(bin,args,signal,{env={},stopExtra=()=>{}}={}){
  return new Promise((resolve,reject)=>{
    if(signal.aborted)return reject(Error('任务已停止'));
    const child=spawn(bin,args,{env,stdio:['ignore','pipe','pipe']});let stdout='',stderr='',size=0,reason=null;
    const kill=()=>{child.kill('SIGKILL');void Promise.resolve(stopExtra()).catch(()=>{});};
    const stop=()=>{reason='任务已停止';kill();};signal.addEventListener('abort',stop,{once:true});
    const timer=setTimeout(()=>{reason='脚本超过 40 秒，已停止';kill();},40000);
    const collect=stream=>chunk=>{size+=chunk.length;if(size>60000){reason='脚本输出超过 60 KB，已停止';kill();return;}if(stream==='out')stdout+=chunk.toString();else stderr+=chunk.toString();};child.stdout.on('data',collect('out'));child.stderr.on('data',collect('err'));
    const cleanup=()=>{clearTimeout(timer);signal.removeEventListener('abort',stop);};
    child.on('error',()=>{cleanup();reject(Error('无法启动角色脚本隔离环境'));});
    child.on('close',(exitCode,termination)=>{cleanup();if(reason)reject(Error(reason));else resolve({exitCode,signal:termination,stdout,stderr});});
  });
}
export async function runSandbox(root,command,signal,backend='auto'){
  if(signal.aborted)throw Error('任务已停止');
  root=realpathSync(root);const selected=backend==='auto'?await selectBackend():backend==='docker'?{kind:'docker',image:await dockerImage()}:{kind:'bwrap'};
  if(signal.aborted)throw Error('任务已停止');
  if(selected.kind==='bwrap')return attachedProcess('/usr/bin/bwrap',bwrapArguments(root,command),signal);
  const name='pondbridge-role-'+randomBytes(12).toString('hex');
  let removal;const remove=()=>removal??=(removeContainer(name));
  try{
    await exec('/usr/bin/docker',dockerArguments(root,command,selected.image,name),{env:safeEnv,timeout:10000,maxBuffer:4096});
    if(signal.aborted)throw Error('任务已停止');
    return await attachedProcess('/usr/bin/docker',['start','--attach',name],signal,{env:safeEnv,stopExtra:remove});
  }finally{await remove();}
}
