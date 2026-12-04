import {readFileSync} from 'node:fs';
export class MindPond {
  constructor(env=process.env) {this.urls={memory:env.MINDPOND_MEMORY_URL,office:env.MINDPOND_OFFICE_URL};this.tokenFile=env.MINDPOND_TOKEN_FILE;this.sessions=new Map();this.next=0;}
  get configured(){return Boolean(this.urls.memory&&this.tokenFile);}
  async post(kind,message,notify=false) {
    const url=this.urls[kind];if(!url||!this.tokenFile)throw new Error('MindPond 尚未配置。填写独立角色的 MCP URL 和 token 文件后重启；不会借用当前聊天或人类身份。');
    const token=readFileSync(this.tokenFile,'utf8').trim();
    const headers={'Content-Type':'application/json',Accept:'application/json, text/event-stream',Authorization:`Bearer ${token}`,'MCP-Protocol-Version':'2025-03-26'};
    if(this.sessions.has(kind))headers['Mcp-Session-Id']=this.sessions.get(kind);
    const r=await fetch(url,{method:'POST',headers,body:JSON.stringify(message),signal:AbortSignal.timeout(10000)});
    if(!r.ok)throw new Error(`MindPond HTTP ${r.status}`);
    if(r.headers.get('mcp-session-id'))this.sessions.set(kind,r.headers.get('mcp-session-id'));
    if(notify||r.status===202||r.status===204){await r.body?.cancel();return;}
    const text=await r.text();let data;
    if(r.headers.get('content-type')?.includes('text/event-stream')){
      for(const block of text.split(/\r?\n\r?\n/)){
        const raw=block.split(/\r?\n/).filter(x=>x.startsWith('data:')).map(x=>x.slice(5).trim()).join('\n');
        if(raw){try{const parsed=JSON.parse(raw);if(parsed.id===message.id)data=parsed;}catch{}}
      }
    }else data=JSON.parse(text);
    if(!data)throw new Error('MindPond 未返回对应 RPC 回执');
    if(data.error)throw new Error(`MindPond: ${data.error.message}`);
    return data.result;
  }
  async call(name,args={}) {
    const kind=name.startsWith('office_')||name==='role_sync'?'office':'memory';
    if(!this.sessions.has(kind)){
      await this.post(kind,{jsonrpc:'2.0',id:++this.next,method:'initialize',params:{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'pondbridge',version:'0.1.0'}}});
      await this.post(kind,{jsonrpc:'2.0',method:'notifications/initialized'},true);
    }
    const result=await this.post(kind,{jsonrpc:'2.0',id:++this.next,method:'tools/call',params:{name,arguments:args}});
    const content=(result.content||[]).filter(c=>c.type==='text').map(c=>c.text).join('\n');
    if(result.isError)throw new Error(content.slice(0,1200));return content;
  }
}
