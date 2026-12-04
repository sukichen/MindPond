import net from 'node:net';
import path from 'node:path';
import {lstatSync,readdirSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';

// Same framed local transport used by the bundled codex-app-tools MCP. It
// talks to the desktop owner of the live thread, never to a second app-server.
export class AppPipe {
  constructor(socketPath){this.path=socketPath;this.pending=new Map();this.counter=0;this.buffer=Buffer.alloc(0);}
  async connect(){
    if(this.socket&&!this.socket.destroyed)return;
    const socket=this.socket=net.createConnection(this.path);this.buffer=Buffer.alloc(0);
    socket.on('data',chunk=>{this.buffer=Buffer.concat([this.buffer,chunk]);while(this.buffer.length>=4){const n=this.buffer.readUInt32LE(0);if(n>8*1024*1024){this.fail(Error('桌面响应过大'));return;}if(this.buffer.length<n+4)return;let value;try{value=JSON.parse(this.buffer.subarray(4,n+4));}catch{this.fail(Error('桌面响应无效'));return;}this.buffer=this.buffer.subarray(n+4);const p=this.pending.get(String(value.id));if(!p)continue;this.pending.delete(String(value.id));clearTimeout(p.timer);value.error?p.reject(Error(value.error.message)):p.resolve(value.result);}});
    socket.on('error',()=>this.fail(Error('Codex 桌面连接断开')));socket.on('close',()=>this.fail(Error('Codex 桌面连接已关闭')));
    await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{socket.destroy();reject(Error('Codex 桌面连接超时'));},3000);socket.once('connect',()=>{clearTimeout(timer);resolve();});socket.once('error',()=>{clearTimeout(timer);reject(Error('无法连接 Codex 桌面'));});});
  }
  async request(method,params){await this.connect();return new Promise((resolve,reject)=>{const id=String(++this.counter),payload=Buffer.from(JSON.stringify({jsonrpc:'2.0',id,method,params})),header=Buffer.alloc(4);header.writeUInt32LE(payload.length);const timer=setTimeout(()=>{this.pending.delete(id);reject(Error('Codex 桌面请求超时；不会重复发送消息'));},20000);this.pending.set(id,{resolve,reject,timer});this.socket.write(Buffer.concat([header,payload]));});}
  fail(error){for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(error);}this.pending.clear();this.socket?.destroy();this.socket=null;}
  close(){this.fail(Error('桌面连接关闭'));}
}
export class DesktopApp {
  constructor({pipePath,allowedThreads=[]}){this.pipePath=pipePath;this.allowed=new Set(allowedThreads);}
  require(thread){if(!this.allowed.has(thread))throw Error('未获准接续这个桌面会话');}
  async ready(){
    if(this.pipe?.socket&&!this.pipe.socket.destroyed)return;
    if(!this.connecting)this.connecting=this.open().finally(()=>{this.connecting=null;});
    await this.connecting;
  }
  async open(){
    const directory=path.dirname(this.pipePath),candidates=[this.pipePath];
    try{candidates.push(...readdirSync(directory).filter(n=>n.endsWith('.sock')).map(n=>path.join(directory,n)).filter(p=>p!==this.pipePath).sort((a,b)=>lstatSync(b).mtimeMs-lstatSync(a).mtimeMs).slice(0,4));}catch{}
    for(const candidate of candidates){let pipe;try{const st=lstatSync(candidate);if(!st.isSocket()||st.uid!==process.getuid())continue;pipe=new AppPipe(candidate);const catalog=await pipe.request('tools/list',{threadStartKind:'all'});const tools=new Map(catalog.tools.filter(t=>['read_thread','send_message_to_thread'].includes(t.name)).map(t=>[t.name,t]));if(tools.size!==2)throw Error('桌面不支持会话接续');this.pipe=pipe;this.tools=tools;return;}catch{pipe?.close();}}
    throw Error('Codex 桌面未连接，请在这台电脑上打开 Codex 后重试；不会创建替代会话');
  }
  async call(thread,name,args,runId='read-only'){
    this.require(thread);if(!['read_thread','send_message_to_thread'].includes(name)||args.threadId!==thread)throw Error('桌面会话操作范围不符');
    await this.ready();const tool=this.tools.get(name);
    const response=await this.pipe.request('tools/call',{arguments:args,callerSource:'codex',callId:'pondbridge-'+randomUUID(),namespace:tool.namespace,threadId:thread,tool:name,turnId:'pondbridge-'+runId});
    const raw=(response.contentItems||[]).filter(i=>i.type==='inputText').map(i=>i.text).join('\n');if(!response.success)throw Error(raw||'桌面请求未成功');
    try{return JSON.parse(raw);}catch{return {text:raw};}
  }
  close(){this.pipe?.close();}
}
export class DesktopEngine {
  constructor(options){this.app=options.app||new DesktopApp(options);this.pollMs=options.pollMs||1500;this.inFlight=new Set();this.recentCache=new Map();}
  async inspect(session){const data=await this.app.call(session,'read_thread',{threadId:session,turnLimit:1,includeOutputs:false,maxOutputCharsPerItem:100});if(data.thread?.id!==session||data.thread.kind!=='codex')throw Error('桌面返回的会话身份不匹配');return data;}
  async assertAvailable(session){const before=await this.inspect(session);if(before.thread.status?.type==='active')throw Object.assign(Error('当前 Codex 会话正在处理桌面消息；本条未发送'),{desktopNotSent:true,desktopBusy:true});return before;}
  recent(session){
    // Never hold ordinary chat/history synchronization behind a desktop read.
    // Coalesce reads per allowlisted session, and retain a visible offline state.
    let entry=this.recentCache.get(session);
    if(!entry){entry={at:0,pending:null,value:{status:'connecting',turns:[],notice:'正在读取桌面最近 6 轮对话节选…'}};this.recentCache.set(session,entry);}
    if(!entry.pending&&Date.now()-entry.at>=5000){
      entry.at=Date.now();entry.pending=(async()=>{try{
        const data=await this.app.call(session,'read_thread',{threadId:session,turnLimit:6,includeOutputs:false,maxOutputCharsPerItem:8000});
        if(data.thread?.id!==session||data.thread.kind!=='codex')throw Error('会话身份不匹配');
        const turns=[];
        for(const turn of data.turns||[]){
          const users=(turn.items||[]).filter(i=>i.type==='userMessage').map(i=>typeof i.content==='string'?i.content:(i.content||[]).filter(c=>['text','input_text'].includes(c.type)).map(c=>c.text||'').join('\n')).filter(Boolean);
          if(users.some(text=>text.includes('【Pondbridge 接续 ')))continue;
          const agents=(turn.items||[]).filter(i=>i.type==='agentMessage'),finals=agents.filter(i=>i.phase==='final');
          const answer=(finals.length?finals:agents.filter(i=>!i.phase).slice(-1)).map(i=>i.text||'').join('\n');
          if(!users.length&&!answer)continue;
          turns.push({id:turn.id||turn.turnId||String(turns.length),status:turn.status||'unknown',prompt:users.join('\n').slice(0,8000),text:answer.slice(0,8000)});
        }
        entry.value={status:data.thread.status?.type==='active'?'busy':'connected',turns,notice:'桌面最近 6 轮节选；QQ 和网页转交的轮次显示在正常聊天中。工具输出不在这里展示。'};
      }catch{entry.value={status:'unavailable',turns:entry.value.turns,notice:'暂时无法读取 Codex 桌面；以下保留上次同步的节选，不代表最新状态。不会重发消息。'};}finally{entry.pending=null;}})();
    }
    return entry.value;
  }
  async supportsImages(){return true;}
  async run({session,text,model,runId= 'QQ-'+randomUUID(),memoryContext='',attachmentContext='',images=[],signal,onDelta}){
    if(this.inFlight.has(session))throw Error('这个桌面会话已有 QQ 请求，请等待完成');this.inFlight.add(session);let accepted=false;
    try{
      await this.assertAvailable(session);
      if(signal.aborted)throw Error('QQ 等待已停止');
      const marker=`【Pondbridge 接续 ${runId}】`,prompt=[marker,'以下是主人从 QQ/私人网页发到本会话的消息。继续当前会话，保留已有上下文、工具和权限；模型由宿主本次选择。',...(memoryContext?['【本轮已核验的角色记忆证据】',memoryContext]:[]),...(attachmentContext?['【实际收到的附件证据】',attachmentContext]:[]),...images.map(i=>'附件原图本地路径：'+i.path),'【主人的消息】',text].join('\n');
      try{await this.app.call(session,'send_message_to_thread',{threadId:session,hostId:'local',prompt,...(model?{model}:{})},runId);accepted=true;}catch(e){throw Error('桌面消息接收未确认，不会重复发送；请在原会话查看。'+e.message);}
      while(!signal.aborted){
        const data=await this.app.call(session,'read_thread',{threadId:session,turnLimit:3,includeOutputs:false,maxOutputCharsPerItem:20000},runId);
        const turn=data.turns?.find(t=>t.items?.some(i=>i.type==='userMessage'&&JSON.stringify(i.content).includes(marker)));
        if(turn&&turn.status!=='inProgress'){
          if(turn.status!=='completed')throw Error(`桌面会话${turn.status==='interrupted'?'已中断':'未完成'}；未自动重发`);
          const messages=(turn.items||[]).filter(i=>i.type==='agentMessage'),finals=messages.filter(i=>i.phase==='final');
          let answer=(finals.length?finals:messages.filter(i=>!i.phase).slice(-1)).map(i=>i.text||'').join('\n');if(!answer.trim())throw Error('桌面任务结束但没有最终正文，请查看原会话');
          if(answer.length>=19900)answer+='\n（长正文请在桌面原会话查看完整内容。）';onDelta(answer);return answer;
        }
        await delay(this.pollMs,undefined,{signal});
      }
      throw Error('QQ 等待已停止');
    }catch(e){if(signal.aborted&&accepted)throw Error('已停止 QQ 等待；桌面任务可能仍在运行，请在 Codex 桌面查看或停止。不会重发消息');throw e;}
    finally{this.inFlight.delete(session);}
  }
  close(){this.app.close();}
}
