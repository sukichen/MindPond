import {createHash,createHmac} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync,existsSync,chmodSync} from 'node:fs';
import path from 'node:path';
import {probeMindPond} from './dependencies.mjs';
// This proof matches MindPond's host-correlation protocol. Only the host supplies
// native session IDs; neither a model nor the browser can choose credentials.
function canonical(v){return JSON.stringify(v===null||typeof v!=='object'?v:Array.isArray(v)?v.map(x=>JSON.parse(canonical(x))):Object.fromEntries(Object.keys(v).sort().filter(k=>v[k]!==undefined).map(k=>[k,JSON.parse(canonical(v[k]))])));}
async function officeFetch(interfaceName,url,options){
  try{return await fetch(url,options);}
  catch(error){
    if(error.name==='AbortError')throw error;
    if(error.name!=='TimeoutError'&&!(error instanceof TypeError))throw error;
    const timedOut=error.name==='TimeoutError';
    console.error(JSON.stringify({event:'mindpond_connection_failed',interface:interfaceName,reason:timedOut?'timeout':error.cause?.code||'network_error'}));
    const reported=new Error(`MindPond ${interfaceName}${timedOut?'响应超时':'暂时无法连接'}。本次请求未确认，请稍后查看状态。`,{cause:error});
    reported.code='MINDPOND_UNAVAILABLE';
    if(timedOut)reported.name=error.name;
    throw reported;
  }
}
export class Office {
  constructor({runtime,adminURL='http://127.0.0.1:7903',mcpURL='http://127.0.0.1:7904',operatorKey='',apiKey=''}){Object.assign(this,{runtime,adminURL,mcpURL,operatorKey,apiKey});this.sessions=new Map();this.connectors=new Map();this.budgetTools=new Map();this.requestId=0;}
  async ensureAvailable(){
    const state=await probeMindPond(this.adminURL,this.mcpURL);
    if(!state.online)throw Object.assign(new Error(state.checks.filter(x=>!x.online).map(x=>x.name).join('、')+'暂时不可用。未开始创建会话；请待服务恢复后重试。'),{code:'MINDPOND_UNAVAILABLE'});
  }
  async admin(route,body={},retry=true){
    if(!this.cookie){const r=await officeFetch('管理接口',this.adminURL+'/api/office-admin/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...(this.operatorKey?{operatorKey:this.operatorKey}:{}),...(this.apiKey?{apiKey:this.apiKey}:{})}),signal:AbortSignal.timeout(15000)});if(!r.ok)throw new Error('MindPond 管理登录失败；请检查本机管理配置');this.cookie=r.headers.get('set-cookie')?.split(';')[0];if(!this.cookie)throw new Error('MindPond 未返回管理会话');}
    const r=await officeFetch('管理接口',this.adminURL+route,{method:'POST',headers:{'Content-Type':'application/json',Cookie:this.cookie,...(this.operatorKey?{'x-operator-key':this.operatorKey}:{}),...(this.apiKey?{'x-api-key':this.apiKey}:{})},body:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
    if(r.status===401&&retry){this.cookie=null;return this.admin(route,body,false);}
    const data=await r.json();if(!r.ok||data.ok===false||data.error)throw new Error('MindPond 管理操作失败：'+(data.error?.code||data.code||r.status));return data;
  }
  async connector(engine){
    if(!this.connectors.has(engine))this.connectors.set(engine,this.openConnector(engine).catch(e=>{this.connectors.delete(engine);throw e;}));return this.connectors.get(engine);
  }
  async openConnector(engine){
    if(!['opencode','codex'].includes(engine))throw new Error('角色引擎只支持 opencode 或 codex');
    const id='pondbridge-'+engine,dir=path.join(this.runtime,'office-credentials'),file=path.join(dir,engine+'.json');mkdirSync(dir,{recursive:true,mode:0o700});
    const state=await this.admin('/api/office-admin/state'),agent=state.agents?.find(x=>x.id===id);
    if(agent&&(agent.principal!=='pondbridge-owner'||agent.host!==engine))throw new Error('MindPond 中已有同名的其他连接，请人工检查');
    if(existsSync(file)){const saved=JSON.parse(readFileSync(file,'utf8'));if(!agent||agent.state!=='active'||saved.agentId!==id)throw new Error('角色连接已失效，请在 MindPond 检查；不会自动轮换凭据');chmodSync(file,0o600);return saved.token;}
    if(agent)throw new Error('角色连接凭据文件缺失；为保护现有角色，不会自动轮换');
    await this.admin('/api/office-admin/agent',{id,principal:'pondbridge-owner',name:'Pondbridge '+engine,host:engine,state:'pending',expectedRevision:0});
    const current=(await this.admin('/api/office-admin/state')).agents.find(x=>x.id===id);
    const issued=await this.admin('/api/office-admin/credential',{id,expectedRevision:current.revision,personalId:'pondbridge-isolated'});
    if(!issued.token)throw new Error('MindPond 未返回连接凭据');
    writeFileSync(file,JSON.stringify({agentId:id,token:issued.token}),{mode:0o600,flag:'wx'});return issued.token;
  }
  async rpc(url,token,body,session,extraHeaders={},signal,timeoutMs=20000){
    const r=await officeFetch('角色与记忆接口',url,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json',Accept:'application/json, text/event-stream','MCP-Protocol-Version':'2025-03-26',...(session?{'Mcp-Session-Id':session}:{}),...extraHeaders},body:JSON.stringify(body),signal:signal?AbortSignal.any([signal,AbortSignal.timeout(timeoutMs)]):AbortSignal.timeout(timeoutMs)});
    if(!r.ok)throw Object.assign(new Error('MindPond MCP HTTP '+r.status),{status:r.status});
    const raw=await r.text();if(!raw)return {data:null,session:r.headers.get('mcp-session-id')};
    let data;if(r.headers.get('content-type')?.includes('text/event-stream')){for(const block of raw.split(/\r?\n\r?\n/)){const s=block.split(/\r?\n/).filter(x=>x.startsWith('data:')).map(x=>x.slice(5).trim()).join('\n');if(s){const value=JSON.parse(s);if(value.id===body.id)data=value;}}}else data=JSON.parse(raw);
    if(!data||data.error)throw new Error('MindPond MCP 协议失败');return {data:data.result,session:r.headers.get('mcp-session-id')};
  }
  async call(role,name,args={},kind='office',retry=true,{signal}={}){
    signal?.throwIfAborted();
    const token=await this.connector(role.engine),url=this.mcpURL+(kind==='memory'?'/memory/mcp':'/mcp'),key=role.engine+':'+role.session+':'+kind;
    signal?.throwIfAborted();
    if(!this.sessions.has(key))this.sessions.set(key,(async()=>{
      const r=await this.rpc(url,token,{jsonrpc:'2.0',id:++this.requestId,method:'initialize',params:{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'pondbridge-role-host',version:'0.3.0'}}});
      await this.rpc(url,token,{jsonrpc:'2.0',method:'notifications/initialized'},r.session);
      if(kind==='office'){
        const supported=new Set(),seen=new Set();let cursor;
        for(let page=0;page<10;page++){
          const list=await this.rpc(url,token,{jsonrpc:'2.0',id:++this.requestId,method:'tools/list',params:cursor?{cursor}:{}},r.session);
          if(!Array.isArray(list.data?.tools))throw Error('MindPond 未返回工具目录');
          for(const tool of list.data.tools)if(tool.inputSchema?.properties?.responseBudgetBytes)supported.add(tool.name);
          cursor=list.data.nextCursor;
          if(!cursor)break;
          if(seen.has(cursor)||page===9)throw Error('MindPond 工具目录分页未完成');
          seen.add(cursor);
        }
        this.budgetTools.set(key,supported);
      }
      return r.session;
    })().catch(e=>{this.sessions.delete(key);this.budgetTools.delete(key);throw e;}));
    const opening=this.sessions.get(key),sid=await opening,input={...args,...(this.budgetTools.get(key)?.has(name)?{responseBudgetBytes:65536}:{})};let meta;
    signal?.throwIfAborted();
    if(role.engine==='opencode'){const payload=Buffer.from(JSON.stringify({v:1,sessionId:role.session,tool:name,digest:createHash('sha256').update(canonical(input)).digest('hex'),at:Date.now()})).toString('base64url');input.hostContext=payload+'.'+createHmac('sha256',token).update(payload).digest('base64url');}else meta={threadId:role.session};
    // Reply waiting may be raised by the human policy, up to five minutes.
    // Other long calls use their requested wait plus transport overhead.
    let waitMs=0;
    if(name==='office_wait'||name==='office_discussion'&&args.action==='wait')waitMs=args.waitMs??300000;
    if(name==='office_host'&&args.action==='probe')waitMs=args.waitMs??0;
    if(name==='office_message'&&args.action==='send'&&args.waitForReply===true)waitMs=300000;
    const timeoutMs=Number.isFinite(waitMs)?Math.max(20000,Math.min(300000,Math.max(0,waitMs))+10000):20000;
    let response;try{response=await this.rpc(url,token,{jsonrpc:'2.0',id:++this.requestId,method:'tools/call',params:{name,arguments:input,...(meta?{_meta:meta}:{})}},sid,{},signal,timeoutMs);}catch(e){if(e.status===404&&retry&&!signal?.aborted){if(this.sessions.get(key)===opening){this.sessions.delete(key);this.budgetTools.delete(key);}return this.call(role,name,args,kind,false,{signal});}throw e;}
    const {data}=response;return this.unpack(role,data,kind);
  }
  async unpack(role,data,kind){
    const raw=(data?.content||[]).find(x=>x.type==='text')?.text||'';let result;try{result=JSON.parse(raw);}catch{throw new Error('MindPond 返回无效工具回执');}
    if(result.paged){if(kind!=='office'||!result.id)throw new Error('MindPond 返回无效分页回执');let joined='',offset=0,complete=false;for(let n=0;n<1024;n++){const page=await this.call(role,'office_context',{action:'page',id:result.id,offset,characters:1024});joined+=page.text||'';if(page.nextOffset===null){complete=true;break;}if(!Number.isInteger(page.nextOffset)||page.nextOffset<=offset)throw new Error('MindPond 回执分页无进展');offset=page.nextOffset;}if(!complete)throw new Error('MindPond 回执超出分页上限，未重复执行操作');return this.unpack(role,JSON.parse(joined),kind);}
    if(data.isError||result.error)throw Object.assign(new Error('MindPond '+(result.error?.code||result.code||'操作失败')),{code:result.error?.code||result.code});
    return result;
  }
  async provision(role,save){
    role.provisionStage='native_session';save();
    if(!role.session){role.session=role.engine==='codex'&&role.engineAdapter.prepareRoleSwitch?await role.engineAdapter.prepareRoleSwitch({model:role.model}):await role.engineAdapter.create({roleId:role.id});save();}
    role.provisionStage='mindpond_application';save();
    if(!role.applicationId){const a=await this.call(role,'role_application',{action:'submit',name:role.name,introduction:role.introduction,reason:'主人通过 Pondbridge 明确创建角色',key:'pondbridge-create:'+role.id});role.applicationId=a.applicationId;save();}
    role.provisionStage='mindpond_identity';save();
    if(!role.mindpondId){
      const sync=await this.call(role,'role_sync');
      if(sync.identity?.roleId)role.mindpondId=sync.identity.roleId;
      else {
        const application=sync.application;
        if(!application||application.id!==role.applicationId||application.state!=='pending'||!Number.isSafeInteger(application.revision))
          throw Error('未找到这次申请的待审核版本，请在 MindPond 核对申请状态。');
        const approved=await this.admin('/api/office-admin/role/review',{applicationId:role.applicationId,expectedRevision:application.revision,action:'approve'});
        role.mindpondId=approved.roleId;
      }
      save();
    }
    const identity=await this.call(role,'role_sync');if(identity.identity?.roleId!==role.mindpondId)throw new Error('角色会话身份不匹配');
    role.provisionStage='memory_identity';save();
    const memory=await this.call(role,'memory_identity',{},'memory');if(memory.owner?.kind!=='agent'||memory.owner?.id!==role.mindpondId)throw new Error('角色记忆身份不匹配');
    if(role.memoryIds?.length){role.provisionStage='memory_inheritance';save();await this.admin('/api/memory/assign',{memoryIds:role.memoryIds,roleId:role.mindpondId});}
    role.provisionStage='ready';save();
  }
}
