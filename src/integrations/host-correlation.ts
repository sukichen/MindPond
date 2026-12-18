/** Authenticated per-call correlation for hosts that multiplex MCP across chats.
 * No secret enters prompts. Bind the proof to the exact tool and arguments. */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import {reminderHooks} from './opencode-reminders.js';
import { MindPondError } from '../core/errors.js';
/** Host-supplied per-call metadata. Codex emits threadId (not sessionId):
 * forked chats can share a session tree but must have separate role bindings.
 * Keep source namespaces distinct and reject malformed IDs instead of falling
 * back to a shared installation header or a previous character. */
export function hostChatIdentity(meta?: Record<string, unknown>) {
    let identity:{source:'opencode'|'codex';mode:'opencode_metadata'|'codex_metadata';id:string}|undefined;
    for (const [key, source, mode] of [
        ['mindpond/verifiedSessionID', 'opencode', 'opencode_metadata'],
        ['ai.opencode/sessionID', 'opencode', 'opencode_metadata'],
        ['threadId', 'codex', 'codex_metadata']
    ] as const) {
        if (meta?.[key] === undefined) continue;
        const id = meta[key];
        if (typeof id !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(id))
            throw new MindPondError('invalid_input', 'Invalid host chat identity; reconnect this chat instead of selecting another role');
        if(identity&&(identity.id!==id||identity.source!==source))throw new MindPondError('invalid_input','Conflicting host chat identities; reconnect the host integration.');
        identity={ source, mode, id };
    }
    return identity;
}
export function canonical(value: any): string { return JSON.stringify(value === null || typeof value !== 'object' ? value : Array.isArray(value) ? value.map(v => JSON.parse(canonical(v))) : Object.fromEntries(Object.keys(value).sort().filter(k => value[k] !== undefined).map(k => [k, JSON.parse(canonical(value[k]))]))); }
export function signHostSession(sessionId: string, tool: string, args: any, token: string, now = Date.now()) {
    const copy = { ...args };
    delete copy.hostContext;
    const payload = Buffer.from(JSON.stringify({ v: 1, sessionId, tool, digest: createHash('sha256').update(canonical(copy)).digest('hex'), at: now })).toString('base64url');
    return payload + '.' + createHmac('sha256', token).update(payload).digest('base64url');
}
export function verifyHostSession(proof: unknown, tool: string, args: any, token: string, now = Date.now()) {
    const bad = () => new MindPondError('scope_denied', 'Invalid or expired host session proof; reconnect using the host session plugin');
    if (typeof proof !== 'string' || proof.length > 4096)
        throw bad();
    const [body, signature, ...extra] = proof.split('.');
    if (!body || !signature || extra.length)
        throw bad();
    const expected = createHmac('sha256', token).update(body).digest(), actual = Buffer.from(signature, 'base64url');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
        throw bad();
    let p: any;
    try {
        p = JSON.parse(Buffer.from(body, 'base64url').toString());
    }
    catch {
        throw bad();
    }
    const copy = { ...args };
    delete copy.hostContext;
    if (p.v !== 1 || typeof p.sessionId !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(p.sessionId) || p.tool !== tool || !Number.isFinite(p.at) || p.at > now + 60000 || p.at < now - 300000 || p.digest !== createHash('sha256').update(canonical(copy)).digest('hex'))
        throw bad();
    return p.sessionId as string;
}
export function renderOpenCodeSessionPlugin(options: {
    tokenEnv?: string;
    prefixes?: string[];
} = {}) {
    if (options.tokenEnv && !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(options.tokenEnv) || options.prefixes?.some(p => !/^[A-Za-z0-9_.-]+_$/.test(p)))
        throw Error('Invalid host plugin configuration');
    return `import {createHash,createHmac} from 'node:crypto';
${canonical.toString()}
${signHostSession.toString()}
export default async function(host){
 const configured=${JSON.stringify(options)};let cached,last=0;
 async function config(){if(!cached||Date.now()-last>2000){const response=await host.client.config.get();if(response.error)throw Error('Cannot read host MCP configuration');cached=response.data;last=Date.now();}return cached;}
 return {"tool.execute.before":async(input,output)=>{
  let prefix=(configured.prefixes||[]).find(p=>input.tool.startsWith(p));
  let token=configured.tokenEnv&&process.env[configured.tokenEnv];
  if(host?.client?.config){prefix=undefined;token=undefined;}
  if(!prefix||!token){
   const c=await config(),servers=c.mcp?.servers||c.mcp||{};
   const name=Object.keys(servers).sort((a,b)=>b.length-a.length).find(n=>n.toLowerCase().includes('mindpond')&&input.tool.startsWith(n+'_'));
   if(!name)return;prefix=name+'_';if(servers[name]?.type==='local'||!servers[name]?.url)return;
   const authorization=servers[name]?.headers?.Authorization||servers[name]?.headers?.authorization;
   if(typeof authorization!=='string'||!authorization.startsWith('Bearer '))throw Error('MindPond requires a host-configured Bearer credential');
   token=authorization.slice(7).replace(/\{env:([^}]+)\}/g,(_m,name)=>process.env[name]||'');
  }
  if(!token)throw Error('MindPond host credential is missing; configure it outside chat');
  output.args.hostContext=signHostSession(input.sessionID,input.tool.slice(prefix.length),output.args,token);
 }};
}
`;
}

/** Standalone optional companion for the existing per-chat OpenCode connection.
 * Probe before transmitting any text. Close every short-lived transport. */
export function renderReminderPlugin(){
  return `import {createHash,createHmac} from 'node:crypto';
${canonical.toString()}
${signHostSession.toString()}
${reminderHooks.toString().includes('__name(')?'const __name=fn=>fn;':''}
${reminderHooks.toString()}
export default async function(host){
 return reminderHooks(async(session,query,signal,refresh)=>{
  const {data}=await host.client.config.get();
  const matches=Object.entries(data?.mcp?.servers||data?.mcp||{}).filter(([name,c])=>
    /^mindpond_memory(?:_|$)/.test(name)&&c.enabled!==false&&c.type==='remote'&&c.url&&
    !Object.keys(c.headers||{}).some(k=>k.toLowerCase()==='x-mindpond-identity'));
  if(matches.length!==1)return;
  const server=matches[0][1],url=new URL(server.url);
  if(!url.pathname.replace(/\\/$/,'').endsWith('/memory/mcp')||url.username||url.password||url.search||url.hash)return;
  const authorization=(server.headers?.Authorization||server.headers?.authorization||'').replace(/\\{env:([^}]+)\\}/g,(_,name)=>process.env[name]||'');
  if(!authorization.startsWith('Bearer ')||!authorization.slice(7))return;
  const headers={'Content-Type':'application/json',Accept:'application/json, text/event-stream',Authorization:authorization};
  let id=0;
  async function send(method,params){
   const response=await fetch(url,{method:'POST',headers,redirect:'error',signal,body:JSON.stringify({jsonrpc:'2.0',...(method.startsWith('notifications/')?{}:{id:++id}),method,params})});
   if(!response.ok)throw Error('MindPond unavailable');
   if(method==='initialize')headers['Mcp-Session-Id']=response.headers.get('mcp-session-id');
   if(response.status===202)return;
   const data=await response.json();
   if(data.error)throw Error('MindPond unavailable');
   return data.result;
  }
  async function select(input){
   const args={tool:'memory_prompt_hints',arguments:input};
   args.hostContext=signHostSession(session,'memory_action',args,authorization.slice(7));
   const result=await send('tools/call',{name:'memory_action',arguments:args});
   return result.isError?null:JSON.parse(result.content[0].text);
  }
  try{
    const hello=await send('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'mindpond-reminders',version:'1'}});
    if(!headers['Mcp-Session-Id'])return;
    headers['MCP-Protocol-Version']=hello.protocolVersion;
    await send('notifications/initialized',{});
    if(refresh)return await select(refresh);
    const probe=await select({});
    if(probe?.enabled)return await select({query,stamp:probe.stamp});
  }finally{
    if(headers['Mcp-Session-Id'])await fetch(url,{method:'DELETE',headers,redirect:'error',signal:AbortSignal.timeout(2000)}).catch(()=>{});
  }
 });
}
`;
}
