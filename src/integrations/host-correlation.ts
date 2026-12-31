/** Authenticated per-call correlation for hosts that multiplex MCP across chats.
 * No secret enters prompts. Bind the proof to the exact tool and arguments. */
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import {modelLabel} from '../core/run-environment.js';
import {reminderHooks} from './opencode-reminders.js';
import {openCodeContextSource} from './opencode-context.js';
import {compactEndpoint,compactTransportSource,type CompactHost} from './compact-host.js';
import {openCodeCompaction,subscribeCompactions} from './opencode-compaction.js';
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
export function signHostSession(sessionId: string, tool: string, args: any, token: string, now = Date.now(), model?:unknown,workspace?:string) {
    const copy = { ...args };
    delete copy.hostContext;
    const payload = Buffer.from(JSON.stringify({ v: 1, sessionId, tool, model, workspace, digest: createHash('sha256').update(canonical(copy)).digest('hex'), at: now })).toString('base64url');
    return payload + '.' + createHmac('sha256', token).update(payload).digest('base64url');
}
export function verifiedHostCall(proof: unknown, tool: string, args: any, token: string, now = Date.now()) {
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
    const workspace=workspaceMark(p.workspace);
    return {sessionId:p.sessionId as string,model:p.model as unknown,...(workspace?{workspace}:{})};
}
export function workspaceMark(raw:unknown){
    return typeof raw==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(raw)?raw:undefined;
}

// This function also ships in the standalone plugin. Only an opaque,
// per-chat random marker leaves this process. It can veto a stale hint,
// never supply conditions, identify an actor or establish permissions.
export function searchWorkspaces(host?:{directory?:string;worktree?:string;project?:{id?:string}}){
    const active=new Map<string,{location:string;mark:string}>();
    return (id:string,tool:string,args:any,context?:{directory?:string;worktree?:string})=>{
        if(tool==='memory_action'){if(args?.describe)return;tool=args?.tool;args=args?.arguments;}
        if(tool!=='memory_brief'&&tool!=='memory_search'&&tool!=='memory_expand')return;
        // Some OpenCode releases expose the current working directory on
        // execution. Use only host context, never the tool's arguments.
        const directory=context?.directory??host?.directory;
        const worktree=context?.worktree??host?.worktree;
        if(!id||typeof directory!=='string'||!directory){active.delete(id);return;}
        const prior=active.get(id);
        if(!prior&&(tool==='memory_expand'||args?.env!=='remember'))return;
        const location=JSON.stringify([directory,worktree,host?.project?.id]);
        if(prior?.location===location)return prior.mark;
        if(!prior&&active.size>=128)active.delete(active.keys().next().value!);
        const mark=randomUUID();
        active.set(id,{mark,location});
        return mark;
    };
}
export function verifyHostSession(proof:unknown,tool:string,args:any,token:string,now=Date.now()){
    return verifiedHostCall(proof,tool,args,token,now).sessionId;
}

// This function is also embedded in the standalone plugin. The selected model
// comes from the host request hook. No transcript or provider options are read.
export function openCodeModels(){
    const sessions=new Map<string,{id:string;provider:string;version?:string}>();
    function clear(id:string){sessions.delete(id);}
    function select(input:any){
        const id=input.sessionID,m=input.model;
        clear(id);
        if(!id||!modelLabel(m?.id)||!modelLabel(m.providerID))return;
        if(sessions.size>=128)sessions.delete(sessions.keys().next().value!);
        sessions.set(id,{id:m.id,provider:m.providerID,...(modelLabel(m.version)?{version:m.version}:{})});
    }
    return {select,clear,get:(id:string)=>sessions.get(id)};
}

// Standalone hook. Explicitly select the configured Office MCP by name.
// Only a completed assistant response with a matching start may be reported.
function usageHook(config:()=>Promise<any>){
    const name=process.env.MINDPOND_USAGE_SERVER;
    const pending=new Map<string,Promise<any>>();
    async function focus(session:string){
        const c=await config(),server=(c.mcp?.servers||c.mcp)?.[name!];
        if(!server||server.type!=='remote'||Object.keys(server.headers??{}).some(k=>k.toLowerCase()==='x-mindpond-identity'))return;
        const url=new URL(server.url);
        if(!['https:','http:'].includes(url.protocol)||!url.pathname.endsWith('/mcp')||url.pathname.endsWith('/memory/mcp')||url.search||url.hash)return;
        url.pathname=url.pathname.slice(0,-3)+'task-usage';
        const auth=server.headers?.Authorization??server.headers?.authorization;
        if(typeof auth!=='string'||!auth.startsWith('Bearer '))return;
        const token=auth.slice(7).replace(/\{env:([^}]+)\}/g,(_m:string,key:string)=>process.env[key]||'');
        if(!token)return;
        async function send(body:object){
            const response=await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(2000),
                headers:{Authorization:'Bearer '+token,'Content-Type':'application/json',
                  'X-MindPond-Host-Context':signHostSession(session,'task_usage',body,token)},body:JSON.stringify(body)});
            if(!response.ok){await response.body?.cancel();return;}
            return response.json();
        }
        const result:any=await send({action:'focus'});
        if(result?.run)return {run:result.run,revision:result.revision,send};
    }
    return async(event:any)=>{
        if(!name||event.type!=='message.updated')return;
        const m=event.properties?.info;
        if(m?.role!=='assistant'||!modelLabel(m.id)||!modelLabel(m.sessionID))return;
        const key=JSON.stringify([m.sessionID,m.id]);
        if(!m.time?.completed){
            if(!pending.has(key)){
                if(pending.size>=128)pending.delete(pending.keys().next().value!);
                pending.set(key,focus(m.sessionID).catch(()=>undefined));
            }
            return;
        }
        const start=pending.get(key);
        pending.delete(key);
        if(!start||!modelLabel(m.modelID))return;
        const ctx=await start;
        if(!ctx)return;
        const n=m.tokens?.total;
        await ctx.send({action:'report',run:ctx.run,revision:ctx.revision,model:m.modelID,callId:m.id,
          ...(Number.isSafeInteger(n)&&n>0?{totalTokens:n}:{})}).catch(()=>undefined);
    };
}
export function renderOpenCodeSessionPlugin(options: {
    tokenEnv?: string;
    prefixes?: string[];
    compactContext?: boolean;
    compactResume?:CompactHost;
} = {}) {
    if(options.compactResume)compactEndpoint(options.compactResume);
    if (options.tokenEnv && !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(options.tokenEnv) || options.prefixes?.some(p => !/^[A-Za-z0-9_.-]+_$/.test(p)))
        throw Error('Invalid host plugin configuration');
    const context=openCodeContextSource();
    return `import {createHash,createHmac,randomUUID} from 'node:crypto';
${canonical.toString()}
${signHostSession.toString()}
${options.compactResume||openCodeModels.toString().includes('__name(')||context.includes('__name(')?'const __name=fn=>fn;':''}
${modelLabel.toString()}
${openCodeModels.toString()}
${searchWorkspaces.toString()}
${usageHook.toString()}
${context}
${options.compactResume?compactTransportSource()+'\n'+openCodeCompaction.toString():''}
export default async function(host){
 const models=openCodeModels(),usage=usageHook(config),workspace=searchWorkspaces(host);
 const configured=${JSON.stringify(options)};let cached,last=0;
 ${options.compactResume?"const compact=openCodeCompaction(host,compactSender(configured.compactResume,'opencode',signHostSession));":''}
 async function config(){if(!cached||Date.now()-last>2000){const response=await host.client.config.get();if(response.error)throw Error('Cannot read host MCP configuration');cached=response.data;last=Date.now();}return cached;}
 return {
 "chat.message":async input=>models.clear(input.sessionID),
 "experimental.chat.messages.transform":async(_input,output)=>{
   // Only configured servers. No extra configuration or network call.
   if(configured.compactContext===false||!Array.isArray(output?.messages))return;
   try{
     const servers=cached?.mcp?.servers||cached?.mcp||{};
     const prefixes=configured.prefixes??Object.keys(servers).filter(n=>n.toLowerCase().includes('mindpond')&&servers[n]?.url).map(n=>n+'_');
     compactMemoryTurn(output.messages,prefixes);
   }catch{/* Keep unrecognized host output intact. */}
 },
 "chat.params":async input=>models.select(input),
 ${options.compactResume?'"experimental.session.compacting":compact.start,':''}
 "event":async({event})=>{if(event.type==='session.idle')models.clear(event.properties.sessionID);${options.compactResume?'await Promise.all([compact.event(event).catch(()=>{}),usage(event)]);':'await usage(event);'}},
 "tool.execute.before":async(input,output)=>{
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
  const tool=input.tool.slice(prefix.length);
  output.args.hostContext=signHostSession(input.sessionID,tool,output.args,token,Date.now(),models.get(input.sessionID),workspace(input.sessionID,tool,output.args,input));
 }};
}
`;
}

/** Version 2 supplies the native session ID on MCP calls. Only the event
 * subscription is needed. This plugin does not replace its summary prompt. */
export function renderOpenCode2Compaction(config:CompactHost){
  compactEndpoint(config);
  return `import {createHash,createHmac} from 'node:crypto';
const __name=fn=>fn;
${canonical.toString()}
${signHostSession.toString()}
${compactTransportSource()}
${subscribeCompactions.toString()}
export default {id:'mindpond-compact-${createHash('sha256').update(config.url+config.tokenEnv).digest('hex').slice(0,12)}',
  setup(ctx){return subscribeCompactions(ctx,compactSender(${JSON.stringify(config)},'opencode',signHostSession));}
};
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
 async function request(session,query,signal,refresh,assignment){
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
   const args={tool:assignment?'memory_task_create':'memory_prompt_hints',arguments:input};
   args.hostContext=signHostSession(session,'memory_action',args,authorization.slice(7));
   const result=await send('tools/call',{name:'memory_action',arguments:args});
   if(result.isError&&assignment)throw Error(result.content[0].text);
   return result.isError?null:JSON.parse(result.content[0].text);
  }
  try{
    const hello=await send('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'mindpond-reminders',version:'1'}});
    if(!headers['Mcp-Session-Id'])return;
    headers['MCP-Protocol-Version']=hello.protocolVersion;
    await send('notifications/initialized',{});
    if(assignment)return await select(assignment);
   // Match reads from this exact configured server, never a suffix match.
   const withTool=result=>result&&({...result,readTool:matches[0][0]+'_memory_get'});
   if(refresh)return withTool(await select(refresh));
    const probe=await select({});
   if(probe?.enabled)return withTool(await select({query,stamp:probe.stamp}));
  }finally{
    if(headers['Mcp-Session-Id'])await fetch(url,{method:'DELETE',headers,redirect:'error',signal:AbortSignal.timeout(2000)}).catch(()=>{});
  }
 }
 return reminderHooks(request,(session,input)=>request(session,null,AbortSignal.timeout(10000),null,input));
}
`;
}
