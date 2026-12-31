/** Codex supplies an event, not a summary. Pair the hooks locally and read only
 * a new compacted.message from this thread. Rollouts never cross the wire. */
import {createHash,randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {lstat,mkdir,open,realpath,rename,unlink,type FileHandle} from 'node:fs/promises';
import {homedir} from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {z} from 'zod';
import {compactEndpoint,compactSender,type CompactHost,type CompactSender} from './compact-host.js';
import {signHostSession} from './host-correlation.js';

const event=z.object({
  hook_event_name:z.enum(['PreCompact','PostCompact']),trigger:z.enum(['manual','auto']),
  session_id:z.string().uuid(),turn_id:z.string().min(1).max(128),
  transcript_path:z.string().max(8192).nullish(),agent_id:z.null().optional(),agent_type:z.null().optional()
});
type Hook=z.infer<typeof event>;
const cursor=z.object({dev:z.number(),ino:z.number(),size:z.number().int().positive()});
const marker=z.object({ticket:z.string().uuid(),match:z.string(),at:z.number(),start:cursor.optional()});
const digest=(...args:string[])=>createHash('sha256').update(JSON.stringify(args)).digest('hex');
const owned=(uid:number)=>!process.getuid||uid===process.getuid();
const readFlags=constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0);
const maxAppend=8*1024*1024;

async function read(file:FileHandle,position:number,length:number){
  const buffer=Buffer.alloc(length);
  const {bytesRead}=await file.read(buffer,0,length,position);
  if(bytesRead!==length)throw Error('Incomplete read');
  return buffer;
}

async function rollout<T>(home:string,h:Hook,fn:(f:FileHandle,c:z.infer<typeof cursor>)=>Promise<T>){
  const name=h.transcript_path;
  if(!name||!path.isAbsolute(name))return;
  const rel=path.relative(home,name);
  const [sessions,y,m,d,base,...extra]=rel.split(path.sep);
  if(sessions!=='sessions'||!/^\d{4}$/.test(y)||!/^\d\d$/.test(m)||!/^\d\d$/.test(d)||
     extra.length||!base?.startsWith('rollout-')||!base.endsWith('-'+h.session_id+'.jsonl'))return;
  const target=path.join(await realpath(home),rel);
  if(await realpath(target)!==target)return;
  const f=await open(target,readFlags);
  try{
    const s=await f.stat();
    if(!s.isFile()||!owned(s.uid)||s.nlink!==1||s.size===0||await realpath(target)!==target)return;
    if((await read(f,s.size-1,1))[0]!==10)return;
    return await fn(f,{dev:s.dev,ino:s.ino,size:s.size});
  }finally{await f.close();}
}

async function before(home:string,h:Hook){
  return rollout(home,h,async(f,c)=>{
    // Read just enough to check the metadata line. Never scan older messages.
    const pieces:Buffer[]=[];
    const limit=Math.min(c.size,512*1024);
    for(let p=0;p<limit;p+=8192){
      const chunk=await read(f,p,Math.min(limit-p,8192));
      const end=chunk.indexOf(10);
      if(end===-1){pieces.push(chunk);continue;}
      const meta=JSON.parse(Buffer.concat([...pieces,chunk.subarray(0,end)]).toString('utf8'));
      if(meta?.type==='session_meta'&&meta.payload?.id===h.session_id)return c;
      return;
    }
  });
}

async function after(home:string,h:Hook,start:z.infer<typeof cursor>){
  // Some hosts flush the append just after PostCompact starts.
  for(const ms of [0,60,160,340]){
    if(ms)await delay(ms);
    const result=await rollout(home,h,async(f,c)=>{
      const length=c.size-start.size;
      if(c.dev!==start.dev||c.ino!==start.ino||length<0||length>maxAppend)return {};
      if(!length)return;
      if((await read(f,start.size-1,1))[0]!==10)return {};
      const bytes=await read(f,start.size,length);
      let found=false,text:string|undefined;
      let from=0;
      while(from<bytes.length){
        const end=bytes.indexOf(10,from);
        if(end<0)return {};
        const line=bytes.subarray(from,end);
        from=end+1;
        if(!line.length)continue;
        const entry=JSON.parse(line.toString('utf8'));
        if(entry.type!=='compacted')continue;
        if(found)return {};
        found=true;
        const message=entry.payload?.message;
        if(typeof message==='string'&&message.trim())text=message;
      }
      if(found)return {text};
    });
    if(result)return result.text;
  }
}

/** The private marker holds only a ticket and a file cursor, never a token,
 * transcript path, user text, or model output. One slot per thread/endpoint. */
export async function codexCompactEvent(config:CompactHost,input:unknown,
  home=process.env.CODEX_HOME||path.join(homedir(),'.codex'),
  sender:CompactSender=compactSender(config,'codex',signHostSession)){
  const parsed=event.safeParse(input);
  if(!parsed.success||!path.isAbsolute(home))return;
  const h=parsed.data,id=h.session_id;
  const key=digest(compactEndpoint(config),config.tokenEnv,id);
  const match=digest(h.turn_id,h.trigger,h.transcript_path??'');
  const dir=path.join(await realpath(home),'mindpond-compact'),file=path.join(dir,key+'.json');
  if(h.hook_event_name==='PreCompact'){
    const ticket=await sender.begin(id);
    if(!ticket)return;
    try{
      const start=await before(home,h).catch(()=>undefined);
      await mkdir(dir,{mode:0o700}).catch((e:NodeJS.ErrnoException)=>{if(e.code!=='EEXIST')throw e;});
      const stat=await lstat(dir);
      if(!stat.isDirectory()||!owned(stat.uid)||process.platform!=='win32'&&(stat.mode&0o077))throw Error('Unsafe marker directory');
      const temp=path.join(dir,randomUUID());
      const fd=await open(temp,'wx',0o600);
      try{
        try{await fd.writeFile(JSON.stringify({ticket,match,at:Date.now(),start}));}finally{await fd.close();}
        await rename(temp,file);
      }finally{await unlink(temp).catch(()=>{});}
    }catch{await sender.cancel(id,ticket);}
    return;
  }
  const stat=await lstat(dir).catch(()=>undefined);
  if(!stat?.isDirectory()||!owned(stat.uid)||process.platform!=='win32'&&(stat.mode&0o077))return;
  const fd=await open(file,readFlags).catch(()=>undefined);
  if(!fd)return;
  let pre;
  try{
    const s=await fd.stat();
    if(!s.isFile()||!owned(s.uid)||s.nlink!==1||s.size>1024)return;
    pre=marker.parse(JSON.parse((await read(fd,0,s.size)).toString('utf8')));
  }finally{await fd.close();}
  if(pre.match!==match)return;
  await unlink(file);
  const age=Date.now()-pre.at;
  if(age<0||age>30*60*1000)return;
  const text=pre.start?await after(home,h,pre.start).catch(()=>undefined):undefined;
  await sender.end(id,pre.ticket,text);
}

/** Best effort only. No stdin echo, error text or model-facing hook output. */
export async function runCodexCompact(config:CompactHost){
  try{
    if(!process.env[config.tokenEnv])return;
    const chunks:Buffer[]=[];
    let bytes=0;
    for await(const chunk of process.stdin){
      bytes+=chunk.length;
      if(bytes>32768)return;
      chunks.push(chunk);
    }
    await codexCompactEvent(config,JSON.parse(Buffer.concat(chunks).toString('utf8')));
  }catch{/* The user's turn must continue even when no handoff is possible. */}
}
