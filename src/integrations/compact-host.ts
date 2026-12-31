/** Transport shared by the installed plugins and the local Codex hook.
 * Keep these functions self-contained: OpenCode runs a generated copy. */
import {localText} from '../core/usage-context.js';

export interface CompactHost {url:string;tokenEnv:string}
type Sign=(session:string,tool:string,body:unknown,token:string)=>string;
export type CompactSender=ReturnType<typeof compactSender>;

export function compactEndpoint(config:CompactHost){
  const u=new URL(config.url);
  if(!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(config.tokenEnv)||u.username||u.password||u.search||u.hash||
    !/\/mcp\/?$/.test(u.pathname)||/\/memory\/mcp\/?$/.test(u.pathname)||
    !(u.protocol==='https:'||u.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(u.hostname)))
    throw Error('Use a per-chat Office MCP address with HTTPS or loopback HTTP for compaction.');
  u.pathname=u.pathname.replace(/\/mcp\/?$/,'/role-compaction');
  return u.href;
}

export function compactSender(config:CompactHost,source:'opencode'|'codex',sign:Sign){
  const url=compactEndpoint(config);
  const token=process.env[config.tokenEnv];
  const send=async(session:string,payload:object)=>{
    if(!token||typeof session!=='string'||!/^[A-Za-z0-9_.:-]{1,128}$/.test(session))return;
    const body={source,...payload};
    try{
      const r=await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(2400),
        headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,
          'X-MindPond-Host-Context':sign(session,'role_compaction',body,token)},body:JSON.stringify(body)});
      if(!r.ok){await r.body?.cancel();return;}
      return await r.json() as {ticket?:unknown;status?:string};
    }catch{return;} // Compaction and the user's next turn must keep working.
  };
  return {
    async begin(session:string){
      const ticket=(await send(session,{phase:'begin'}))?.ticket;
      if(typeof ticket==='string'&&/^[\da-f-]{36}$/i.test(ticket))return ticket;
    },
    async end(session:string,ticket:string,text?:string){
      const value=token&&typeof text==='string'&&text.includes(token)?{filtered:true}:compactText(text);
      await send(session,{phase:'complete',ticket,...value});
    },
    async cancel(session:string,ticket:string){await send(session,{phase:'cancel',ticket});}
  };
}

/** Filter before the network boundary. Preserve both the start and next steps
 * of long summaries, never a raw transcript or an opaque replacement window. */
export function compactText(input:unknown){
  if(typeof input!=='string')return;
  const text=input.trim();
  if(!text)return;
  if(text==='〔已隐藏疑似凭据〕'||localText(text,text.length)!==text)return {filtered:true};
  if(Buffer.byteLength(JSON.stringify(text))<=24000)return {text};
  const take=(s:string,tail:boolean)=>{
    let lo=0,hi=Math.min(11900,s.length);
    while(lo<hi){
      const n=Math.ceil((lo+hi)/2),v=tail?s.slice(-n):s.slice(0,n);
      if(Buffer.byteLength(JSON.stringify(v))<=11900)lo=n;else hi=n-1;
    }
    return tail?s.slice(-lo).replace(/^[\uDC00-\uDFFF]/,''):s.slice(0,lo).replace(/[\uD800-\uDBFF]$/,'');
  };
  return {text:take(text,false)+'\n[…]\n'+take(text,true),excerpt:true};
}

export function compactTransportSource(){
  return [localText,compactText,compactEndpoint,compactSender].map(f=>f.toString()).join('\n');
}

export function codexCompactHooks(config:CompactHost){
  compactEndpoint(config);
  // Literal public arguments only. No shell expansion, secrets or chat fields.
  const url=new URL(config.url).href;
  if(!/^[A-Za-z0-9_:./\[\]~-]+$/.test(url))throw Error('Use a simple Office URL without shell metacharacters.');
  const command=`mindpond-connect codex-compact --remote-url ${url} --token-env ${config.tokenEnv}`;
  const events=['PreCompact','PostCompact'];
  return JSON.stringify({hooks:Object.fromEntries(events.map(k=>[k,[{hooks:[{type:'command',command,timeout:8}]}]]))},null,2)+'\n';
}
