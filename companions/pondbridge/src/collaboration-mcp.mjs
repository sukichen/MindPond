import {createHash,randomBytes} from 'node:crypto';
import {workTool} from './collaboration.mjs';

const hash=s=>createHash('sha256').update(s).digest('hex');
const liveStates=new Set(['preparing','running']);
const externalTool={...workTool,description:workTool.description.replace('等待工作员提交后返回结果、实际改动与工具回执','立即返回受理状态，结束后通过 status/inspect 读取结果、实际改动与工具回执')+' 外部连接 dispatch 立即返回 preparing/running，表示已受理，不表示已完成。请自动用 status 查询该 jobId（建议间隔2秒），直至终态，再调用 inspect 验收真实改动；不要让主人手工查询或转述。连接中断不会丢弃已受理任务，重连后用相同 key 取回回执。'};
const publicGrant=g=>({id:g.id,officeRoleId:g.officeRoleId,name:g.name,supervisorRoleId:g.supervisorRoleId,bindingId:g.bindingId,created:g.created,expires:g.expires,revoked:g.revoked||null});

// This credential is a host execution delegation, not a MindPond login. It cannot
// switch the granted identity or call the Office / Pondbridge file APIs.
// Delegated workers inherit host grants; a worktree is not a security boundary.
export class CollaborationMcp{
  constructor({bridge,store}){
    Object.assign(this,{bridge,store});this.controllers=new Map();
    store.db.exec('CREATE TABLE IF NOT EXISTS collaboration_grants(id TEXT PRIMARY KEY,token_hash TEXT UNIQUE NOT NULL,data TEXT NOT NULL)');
  }
  save(g){this.store.db.prepare('INSERT INTO collaboration_grants VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(g.id,g.tokenHash,JSON.stringify(g));}
  get(id){const r=this.store.db.prepare('SELECT data FROM collaboration_grants WHERE id=?').get(id);return r?JSON.parse(r.data):null;}
  list(c){this.bridge.roles.require(c);return this.store.db.prepare("SELECT data FROM collaboration_grants ORDER BY (json_extract(data,'$.revoked') IS NULL AND json_extract(data,'$.expires')>?) DESC,rowid DESC LIMIT 50").all(Date.now()).map(r=>publicGrant(JSON.parse(r.data)));}
  async profiles(){
    const office=this.bridge.roles.office;if(!office)throw Error('MindPond Office 未配置');
    let state;const seen=new Set();let through;const roles=[];
    for(let n=0;n<20;n++){
      state=await office.admin('/api/office-admin/role/state',through?{directoryThrough:{roles:through}}:{});
      if(!Array.isArray(state.roles))throw Error('MindPond 没有返回角色目录');
      for(const r of state.roles)if(!roles.some(x=>x.id===r.id))roles.push(r);
      through=state.directory?.roles?.nextCursor;
      if(!through)return roles;
      if(seen.has(through))break;seen.add(through);
    }
    throw Error('Office 角色目录分页未完成，未授权派工');
  }
  active(p){return Boolean(p?.state==='active'&&p.connection?.hostState==='active'&&p.connection?.bindingId&&Number.isInteger(p.epoch)&&p.connection?.connectorId&&p.connection?.chatRef);}
  async choices(c){this.bridge.roles.require(c);return (await this.profiles()).filter(p=>this.active(p)).map(p=>({id:p.id,name:p.name,host:p.connection.host,bindingId:p.connection.bindingId}));}
  async issue(c,input){
    this.bridge.roles.require(c);
    if(!input||Object.keys(input).some(k=>!['officeRoleId','expectedRevision'].includes(k))||typeof input.officeRoleId!=='string')throw Error('请选择 Office 角色');
    const settings=this.bridge.collaboration.settings();
    if(input.expectedRevision!==settings.revision)throw Error('协作设置已更新，请刷新后重试');
    const supervisor=this.bridge.roles.get(settings.supervisorRoleId);
    if(!supervisor||supervisor.worker||supervisor.internal||supervisor.desktop||supervisor.status!=='active'||supervisor.executionMode!=='host'||!supervisor.permissions?.execute)throw Error('外部接入需要先保存一个主机模式的常驻主管角色（不支持默认管家）');
    const p=(await this.profiles()).find(p=>p.id===input.officeRoleId);
    if(!this.active(p))throw Error('Office 角色未激活或没有有效聊天绑定');
    if(this.bridge.collaboration.settings().revision!==settings.revision)throw Error('协作设置已更新，请刷新后重试');
    if(this.store.db.prepare("SELECT count(*) n FROM collaboration_grants WHERE json_extract(data,'$.revoked') IS NULL AND json_extract(data,'$.expires')>?").get(Date.now()).n>=16)throw Error('最多16个有效连接，请先撤销旧连接');
    const token=randomBytes(32).toString('hex'),now=Date.now(),g={id:'G'+randomBytes(12).toString('hex'),tokenHash:hash(token),officeRoleId:p.id,name:p.name,bindingId:p.connection.bindingId,bindingEpoch:p.epoch,connectorId:p.connection.connectorId,chatRef:p.connection.chatRef,supervisorRoleId:supervisor.id,requester:c,created:now,expires:now+7*86400000};
    this.save(g);return {...publicGrant(g),token,endpoint:'mcp/work'};
  }
  revoke(c,input){
    this.bridge.roles.require(c);if(!input||Object.keys(input).some(k=>k!=='id')||typeof input.id!=='string')throw Error('连接编号无效');
    const g=this.get(input.id);if(!g)throw Error('连接不存在');
    if(!g.revoked){g.revoked=Date.now();this.save(g);}
    this.stopGrant(g.id);return publicGrant(g);
  }
  stopGrant(id){for(const [jobId,item] of this.controllers)if(item.grantId===id){item.controller.abort(Error('Office 派工连接已撤销或失效'));this.bridge.collaboration.running.get(jobId)?.controller.abort();}}
  async validate(g){
    const current=this.get(g.id);if(!current||current.revoked||current.expires<=Date.now()||!this.bridge.roles.authorized(current.requester))throw Error('派工连接已撤销或过期');
    const p=(await this.profiles()).find(p=>p.id===g.officeRoleId);
    if(!this.active(p)||p.connection.bindingId!==g.bindingId||p.epoch!==g.bindingEpoch||p.connection.connectorId!==g.connectorId||p.connection.chatRef!==g.chatRef)throw Error('Office 角色或聊天绑定已变化，请由主人重新授权连接');
    // Check again after the remote read: revocation must not race a new dispatch.
    const after=this.get(g.id);if(!after||after.revoked||after.expires<=Date.now())throw Error('派工连接已撤销或过期');
    return this.bridge.roles.resolve(g.supervisorRoleId);
  }
  async authenticate(req){
    const token=/^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization||'')?.[1];
    const row=token?this.store.db.prepare('SELECT data FROM collaboration_grants WHERE token_hash=?').get(hash(token)):null;
    if(!row)throw Error('缺少有效的 Office 派工凭据');const g=JSON.parse(row.data);
    await this.validate(g);return g;
  }
  async call(g,args){
    const supervisor=await this.validate(g);
    const controller=new AbortController();
    const lease={requester:g.requester,runId:'office-'+g.id+'-'+hash(String(args?.key||args?.jobId||'')).slice(0,24),originGrantId:g.id,officeRoleId:g.officeRoleId,detached:true,signal:controller.signal,assertAuthority:()=>this.validate(g)};
    const result=await this.bridge.collaboration.call(supervisor,lease,args);
    const entry=this.bridge.collaboration.running.get(result.jobId);
    if(entry&&liveStates.has(result.status)&&!this.controllers.has(result.jobId)){
      const item={grantId:g.id,controller};this.controllers.set(result.jobId,item);let checking=false;
      const timer=setInterval(async()=>{
        if(checking)return;checking=true;
        try{await this.validate(g);}catch{controller.abort(Error('Office 角色授权已失效或无法核验'));}finally{checking=false;}
      },2000);timer.unref();
      entry.promise.finally(()=>{clearInterval(timer);this.controllers.delete(result.jobId);}).catch(()=>{});
    }
    return result;
  }
  async handle(req,res){
    const send=(data,status=200)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(data));};
    let grant;try{grant=await this.authenticate(req);}catch{return send({error:'Office 派工连接未授权或身份核验失败'},401);}
    if(req.method==='GET'||req.method==='DELETE'){res.writeHead(405,{Allow:'POST'}).end();return;}
    if(req.method!=='POST')return send({error:'method_not_allowed'},405);
    let body;try{let raw='';for await(const chunk of req){raw+=chunk;if(Buffer.byteLength(raw)>128000)return send({error:'请求过长'},413);}body=JSON.parse(raw);}catch{return send({error:'无效 JSON'},400);}
    if(!body||typeof body!=='object'||Array.isArray(body)||body.jsonrpc!=='2.0')return send({jsonrpc:'2.0',id:body?.id??null,error:{code:-32600,message:'Invalid Request'}},400);
    if(body.id===undefined){if(body.method!=='notifications/initialized'&&body.method!=='notifications/cancelled')return send({error:'不支持的通知'},400);res.writeHead(202).end();return;}
    let result;
    if(body.method==='initialize')result={protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'pondbridge-work',version:'0.2.0'},instructions:'只允许当前绑定 Office 角色派工。dispatch 为异步受理；请自动轮询 status 至终态，再用 inspect 核验实际成果。'};
    else if(body.method==='ping')result={};
    else if(body.method==='tools/list')result={tools:this.bridge.collaboration.enabled(this.bridge.roles.get(grant.supervisorRoleId))?[externalTool]:[]};
    else if(body.method==='tools/call'){
      try{if(body.params?.name!=='pond_work')throw Error('仅允许 pond_work');result={content:[{type:'text',text:JSON.stringify(await this.call(grant,body.params.arguments))}]};}
      catch(error){result={isError:true,content:[{type:'text',text:error.message}]};}
    }else return send({jsonrpc:'2.0',id:body.id,error:{code:-32601,message:'Method not found'}});
    send({jsonrpc:'2.0',id:body.id,result});
  }
}
