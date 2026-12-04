import {mkdirSync,existsSync,readFileSync,writeFileSync,chmodSync} from 'node:fs';
import path from 'node:path';
// Private host-only owner connection. The QQ/web authorization gate stays in
// PersonalMemory. Never reuse a worker's role credential or spoof a native chat.
export class OwnerMemoryConnection{
  constructor({office,runtime}){Object.assign(this,{office,runtime});this.agentId='pondbridge-human-owner';this.counter=0;this.closed=false;this.headers={'X-MindPond-Identity':'connection'};}
  async credential(){
    const dir=path.join(this.runtime,'office-credentials'),file=path.join(dir,'owner-memory.json');mkdirSync(dir,{recursive:true,mode:0o700});
    let state=await this.office.admin('/api/office-admin/state'),agent=state.agents?.find(x=>x.id===this.agentId);
    if(agent&&(agent.principal!=='pondbridge-owner'||agent.host!=='pondbridge'))throw Error('主人记忆连接标识已被其他宿主使用');
    if(existsSync(file)){
      const saved=JSON.parse(readFileSync(file,'utf8'));if(saved.agentId!==this.agentId||!agent||agent.state!=='active')throw Error('主人记忆连接已失效，不会自动更换凭据');chmodSync(file,0o600);return saved.token;
    }
    if(agent)throw Error('主人记忆凭据文件缺失，请在 MindPond 检查；不会自动轮换');
    await this.office.admin('/api/office-admin/agent',{id:this.agentId,principal:'pondbridge-owner',name:'Pondbridge 主人记忆',host:'pondbridge',state:'pending',expectedRevision:0});
    state=await this.office.admin('/api/office-admin/state');agent=state.agents.find(x=>x.id===this.agentId);
    const issued=await this.office.admin('/api/office-admin/credential',{id:this.agentId,expectedRevision:agent.revision,personalId:'default'});if(!issued.token)throw Error('MindPond 未返回主人记忆连接回执');
    writeFileSync(file,JSON.stringify({agentId:this.agentId,token:issued.token}),{mode:0o600,flag:'wx'});return issued.token;
  }
  async ready(){
    if(this.closed)throw Error('主人记忆连接已关闭');if(this.starting)return this.starting;
    this.starting=(async()=>{
      this.token=await this.credential();this.url=this.office.mcpURL.replace(/\/$/,'')+'/memory/mcp';
      const init=await this.office.rpc(this.url,this.token,{jsonrpc:'2.0',id:++this.counter,method:'initialize',params:{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'pondbridge-owner-memory',version:'1'}}},undefined,this.headers);this.session=init.session;
      await this.office.rpc(this.url,this.token,{jsonrpc:'2.0',method:'notifications/initialized'},this.session,this.headers);
    })().catch(e=>{this.starting=null;throw e;});return this.starting;
  }
  async post(name,args){
    const r=await this.office.rpc(this.url,this.token,{jsonrpc:'2.0',id:++this.counter,method:'tools/call',params:{name,arguments:args}},this.session,this.headers);
    const raw=r.data?.content?.find(c=>c.type==='text')?.text;let value;try{value=JSON.parse(raw);}catch{throw Error('MindPond 主人记忆返回无效回执');}
    if(r.data.isError||value.error)throw Object.assign(Error('MindPond '+(value.error?.code||value.code||'operation_failed')),{code:value.error?.code||value.code});return value;
  }
  async identity(){
    const result=await this.post('memory_identity',{});
    if(result.owner?.kind!=='user'||result.owner?.id!=='default'||result.identity?.hostId!==this.agentId||result.identity?.bindingId!==null||result.identity?.mode!=='unbound_connection')throw Object.assign(Error('主人记忆连接已绑定角色或身份不匹配，拒绝读取'),{identityMismatch:true});
    return result;
  }
  async call(name,args={},retry=true){
    if(!/^memory_[a-z_]+$/.test(name))throw Error('主人连接仅用于记忆操作');
    try{
      await this.ready();const identity=await this.identity();if(name==='memory_identity')return identity;
      const result=await this.post(name,args);await this.identity();return result;
    }catch(e){if(e.status===404&&retry){this.starting=null;this.session=null;return this.call(name,args,false);}throw e;}
  }
  close(){this.closed=true;const session=this.session;this.starting=null;this.session=null;if(session&&this.token)void fetch(this.url,{method:'DELETE',headers:{Authorization:'Bearer '+this.token,'Mcp-Session-Id':session,'MCP-Protocol-Version':'2025-03-26',...this.headers},redirect:'error',signal:AbortSignal.timeout(3000)}).catch(()=>{});}
}
