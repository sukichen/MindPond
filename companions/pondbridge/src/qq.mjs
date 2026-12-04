import {uploadQQFile,qqPost,QQRequestError,plainMarkdown} from './qq-media.mjs';
import {setTimeout as delay} from 'node:timers/promises';
const replyValid=m=>Date.now()-m.at<(m.kind==='group'?5:60)*60000;
export function parseQQ(event) {
  const d=event.d||{},group=event.t==='GROUP_AT_MESSAGE_CREATE';
  if(!group&&event.t!=='C2C_MESSAGE_CREATE')return null;
  const sender=group?d.author?.member_openid:d.author?.user_openid;
  const target=group?d.group_openid:sender;
  if(!sender||!target||!d.id)return null;
  return {id:d.id,sender,target,kind:group?'group':'c2c',conversation:group?`qq:group:${target}:${sender}`:`qq:c2c:${sender}`,text:(d.content||'').replace(/<@!?\d+>/g,'').trim(),attachments:Array.isArray(d.attachments)?d.attachments:[],at:Date.now()};
}
export class QQ {
  constructor({bridge,store,env=process.env,fetcher=fetch}) {
    Object.assign(this,{bridge,store,fetcher});this.markdown=env.QQ_MARKDOWN!=='0';this.appId=env.QQ_APP_ID;this.secret=env.QQ_CLIENT_SECRET;
    this.allowed=new Set((env.QQ_ALLOWED_USERS||'').split(',').map(x=>x.trim()).filter(Boolean));
    this.state='off';this.retry=0;this.closed=false;this.seq=null;this.roleQueues=new Map();this.shutdown=new AbortController();
  }
  async token() {
    if(this.cached&&Date.now()<this.cached.until)return this.cached.value;
    if(this.fetching)return this.fetching;
    this.fetching=(async()=>{
      const r=await fetch('https://bots.qq.com/app/getAppAccessToken',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({appId:this.appId,clientSecret:this.secret}),signal:AbortSignal.timeout(10000)});
      if(!r.ok)throw new Error(`QQ token HTTP ${r.status}`);
      const d=await r.json();if(!d.access_token)throw new Error('QQ 凭据未获得 access_token');
      this.cached={value:d.access_token,until:Date.now()+Math.max(10,Number(d.expires_in)-120)*1000};return d.access_token;
    })().finally(()=>{this.fetching=null;});return this.fetching;
  }
  async connect() {
    if(!this.appId||!this.secret)throw new Error('启用 QQ 需要 QQ_APP_ID / QQ_CLIENT_SECRET');
    this.state='connecting';
    const token=await this.token();
    const r=await fetch('https://api.sgroup.qq.com/gateway',{headers:{Authorization:`QQBot ${token}`},signal:AbortSignal.timeout(10000)});
    if(!r.ok)throw new Error(`QQ gateway HTTP ${r.status}`);
    const {url}=await r.json();
    if(new URL(url).protocol!=='wss:')throw new Error('QQ gateway 必须使用 wss');
    const ws=this.ws=new WebSocket(url);
    this.handshake=setTimeout(()=>ws.close(),15000);
    ws.addEventListener('message',async e=>{
      try{
        const event=JSON.parse(typeof e.data==='string'?e.data:await e.data.text());
        if(event.s!==null&&event.s!==undefined)this.seq=event.s;
        if(event.op===10){
          this.ack=true;clearInterval(this.heartbeat);
          this.heartbeat=setInterval(()=>{
            if(!this.ack){ws.close();return;}this.ack=false;
            if(ws.readyState===1)ws.send(JSON.stringify({op:1,d:this.seq}));
          },event.d.heartbeat_interval);
          ws.send(JSON.stringify(this.session&&this.seq!==null?{op:6,d:{token:`QQBot ${token}`,session_id:this.session,seq:this.seq}}:{op:2,d:{token:`QQBot ${token}`,intents:1<<25,shard:[0,1],properties:{$os:'linux',$browser:'pondbridge',$device:'pondbridge'}}}));
        }else if(event.op===11)this.ack=true;
        else if(event.op===7)ws.close();
        else if(event.op===9){this.session=null;this.seq=null;ws.close();}
        else if(event.op===0){
          if(event.t==='READY'||event.t==='RESUMED'){clearTimeout(this.handshake);if(event.d.session_id)this.session=event.d.session_id;this.state='ready';this.retry=0;console.log(JSON.stringify({event:'qq_ready',appId:this.appId}));this.restoreQueue();}
          const message=parseQQ(event);if(message)void this.receive(message).catch(()=>{this.state='message_error';console.error('QQ message processing failed; see persisted run status.');});
        }
      }catch{console.error('QQ gateway event rejected');}
    });
    ws.addEventListener('error',()=>{this.state='connection_error';});
    ws.addEventListener('close',()=>{clearTimeout(this.handshake);clearInterval(this.heartbeat);this.reconnect();});
  }
  reconnect(){
    if(this.closed)return;this.state='reconnecting';
    this.retryTimer=setTimeout(()=>this.connect().catch(()=>this.reconnect()),Math.min(30000,1000*2**Math.min(this.retry++,5)));
  }
  async receive(m) {
    if(this.closed||this.allowed.size&&!this.allowed.has(m.sender))return;
    // Reserve BEFORE awaiting inference: platform redeliveries cannot start another turn.
    if(this.store.delivery(m.id))return;
    const roleId=this.messageRole(m);
    const laneKey=roleId||(!m.text.startsWith('/')||/^\/ask(?:\s|$)/.test(m.text)?m.conversation:null);
    if(!laneKey){
      this.store.putDelivery({input_id:m.id,conversation:m.conversation,target:m.target,kind:m.kind,content:'',status:'processing'});
      return this.process(m);
    }
    const queued={...m,roleId:roleId||null,laneKey};
    this.store.queueQQ(queued);
    return this.enqueue(queued);
  }

  restoreQueue(){
    if(this.restoredQueue)return;
    this.restoredQueue=true;
    for(const message of this.store.waitingQQ()){
      if(this.allowed.size&&!this.allowed.has(message.sender)){this.store.finishQQWait(message.id,'interrupted');continue;}
      void this.enqueue(message).catch(()=>console.error('QQ queue recovery failed; see delivery status.'));
    }
  }
  async enqueue(m){
    const {laneKey}=m,queue=this.roleQueues.get(laneKey);
    const lane=queue||{count:0,tail:Promise.resolve()};
    lane.count++;this.roleQueues.set(laneKey,lane);
    this.bridge.pendingTurns=(this.bridge.pendingTurns||0)+1;
    const work=lane.tail.then(()=>{
      if(this.closed)return;
      if(!replyValid(m)){this.store.finishQQWait(m.id,'expired');console.error(JSON.stringify({event:'qq_queue_expired',kind:m.kind,waitMs:Date.now()-m.at}));return;}
      lane.waitingForRole=false;
      this.store.finishQQWait(m.id,'processing');
      return this.process(m);
    });
    lane.tail=work.catch(()=>{});
    try{await work;}finally{
      this.bridge.pendingTurns--;
      if(!--lane.count)this.roleQueues.delete(laneKey);
    }
  }
  messageRole(m){
    const roles=this.bridge.roles;if(!roles?.authorized(m.conversation))return;
    if(!m.text.startsWith('/'))return (m.text||m.attachments.length)?roles.selected(m.conversation)?.id:undefined;
    if(m.attachments.length)return;
    const ask=/^\/askrole\s+(\S+)\s+\S/.exec(m.text);
    if(ask){try{return roles.resolve(ask[1]).id;}catch{return;}}
    if(/^\/file\s+ask\s+F[a-f0-9]{24}(?:\s|$)/.test(m.text))return roles.selected(m.conversation)?.id;
    if(/^\/tts(?:\s|$)/.test(m.text))return roles.selected(m.conversation)?.id;
    if(/^\/(?:vps|host)\s+apply\s+[0-9a-f]{12}$/i.test(m.text))return roles.selected(m.conversation)?.id;
  }
  async process(m){
    let content='',runId,receipt='',files=[],outputs=[],plans=[];
    if(m.attachments.length){
      try{
        if(!this.bridge.attachments)throw new Error('附件接收尚未配置');
        const received=await this.bridge.attachments.collect(m);receipt=received.receipt;files=received.files;
        if(received.cancelled){content='已按要求停止附件处理；已保存的原件保留，未启动后续模型读取。';files=[];}
        else if(m.text.startsWith('/')){content='附件已记录；请先单独发送切换命令，再发附件与普通文字问题。已保存的附件可用 /file ask 编号 问题 重新读取。';files=[];}
        else if(this.bridge.attachments.target(m.conversation,m.roleId).fingerprint!==received.target.fingerprint){content='接收期间当前角色、引擎或会话发生变化，未自动交给新的会话。请切回接收它的角色，用 /file ask 编号 问题 继续。';files=[];}
        else if(!this.bridge.attachments.usable(files).length)content='本次没有可供模型读取的附件内容；原件是否保存成功见上方接收记录。';
      }catch(e){content=e.message||'附件接收失败；未确认收到原件。';}
    }
    if(!content&&!m.text&&!files.length)content='请输入文字、发送附件，或 /help。';
    if(!content) {
      try{await this.bridge.handle({conversation:m.conversation,inputId:m.id,roleId:m.roleId,signal:this.shutdown.signal,receivedAt:m.at||Date.now(),text:m.text||'请查看这次实际收到的附件，简要概括内容，并说明未读取的范围。',attachments:files,emit:event=>{
        const lane=this.roleQueues.get(m.laneKey);
        if(lane&&event.type==='queued'){lane.waitingForRole=true;this.store.deliveryStatus(m.id,'queued');}
        if(lane?.waitingForRole&&event.type==='progress'){lane.waitingForRole=false;this.store.deliveryStatus(m.id,'processing');}
        if(event.type==='done'||event.type==='reply'){content=event.text;outputs=event.files||[];plans=event.plans||[];}if(event.type==='done')runId=event.id;
        if(event.type==='error')content=`${event.id?'['+event.id+'] ':''}${event.text}`;
      }});}catch(e){content=(m.roleId||/^\/(roles|role|askrole)(?:\s|$)/.test(m.text)||this.bridge.roles?.selected(m.conversation)||files.length)?e.message:'请求失败；可以用 /status 查看运行记录。';}
    }
    if(this.closed){this.store.deliveryStatus(m.id,'interrupted');return;}
    if(!content)content='暂无可用回答，请用 /status 查询。';
    if(m.text==='/status'){
      const selected=this.bridge.roles?.selected(m.conversation),lane=this.roleQueues.get(selected?.id||m.conversation),count=lane?lane.count-(lane.waitingForRole?0:1):0;
      if(count>0)content+=`\n另有 ${count} 条 QQ 消息排队，轮到后会自动处理。`;
    }
    if(receipt)content=receipt+'\n\n'+content;
    const previews=plans.map(plan=>plan.text).join('\n\n');
    const suffix=previews?(Array.from(previews).length<=1450?'\n\n'+previews:'\n\n核对实际命令：\n'+plans.map(plan=>plan.lookup).join('\n')):'';
    const points=Array.from(content);
    const budget=1800-Array.from(suffix).length;
    if(points.length>budget){const run=this.store.latest(m.conversation);content=points.slice(0,Math.max(160,budget-100)).join('')+`\n…${runId||run?`完整结果：/result ${runId||run.id}`:'请缩小查询范围。'}`;}
    content+=suffix;
    this.store.putDelivery({input_id:m.id,conversation:m.conversation,target:m.target,kind:m.kind,content,status:'pending'});
    await this.send(m,content,outputs);
  }
  async send(m,content,files=[]) {
    const valid=()=>replyValid(m);
    if(!valid()){this.store.deliveryStatus(m.id,'expired');return;}
    let token;
    for(let attempt=0;attempt<3&&valid();attempt++){
      try{token=await this.token();break;}catch{if(attempt<2)await delay(500*(attempt+1));}
    }
    if(!token){this.store.deliveryStatus(m.id,valid()?'rejected':'expired');console.error(JSON.stringify({event:'qq_token_unavailable',kind:m.kind}));return;}
    const base=`https://api.sgroup.qq.com/v2/${m.kind==='group'?'groups':'users'}/${encodeURIComponent(m.target)}`;
    const results=[];
    // A passive C2C reply has four slots: up to three files, then one receipt.
    for(const descriptor of files.slice(0,3)){
      const artifacts=this.bridge.artifacts,old=artifacts?.delivery(m.id,descriptor.id);
      if(old){results.push(`${descriptor.name}：${old.status==='accepted'?'QQ 已接收':old.status==='unknown'?'发送结果未确认，不自动重发':'未发送成功'}`);continue;}
      try{
        if(!artifacts)throw Error('文件交付未配置');
        const file=artifacts.get(descriptor.id);if(!file)throw Error('文件交付记录不存在');
        // Files came from the authenticated run event, never a model-supplied URL/path.
        const selected=this.bridge.roles?.selected(m.conversation);
        const asked=/^\/askrole\s+(\S+)\s/.exec(m.text),expectedRole=m.roleId?this.bridge.roles.get(m.roleId):asked?this.bridge.roles.resolve(asked[1]):selected;
        if(!this.bridge.roles?.authorized(m.conversation)||expectedRole?.id!==file.roleId)throw Error('当前角色已变化，文件保留，未自动转交');
        const canDeliver=()=>{const role=this.bridge.roles.get(file.roleId);if(!role||role.status!=='active'||!role.permissions?.read)throw Error('角色文件读取权限已关闭，未发送');};
        canDeliver();artifacts.status(m.id,file.id,'uploading');
        const info=await uploadQQFile({base,token,file,data:await artifacts.bytes(file.id),fetcher:this.fetcher});
        canDeliver();if(!valid())throw Error('QQ 回复窗口已过期');
        const seq=this.store.sequence(m.id);artifacts.status(m.id,file.id,'sending');
        const receipt=await qqPost(base,'messages',{msg_type:7,media:{file_info:info},...(m.kind==='group'?{content:' '}:{ }),msg_id:m.id,msg_seq:seq},token,this.fetcher);
        if(!receipt?.id)throw Error('QQ 未返回文件消息编号');
        artifacts.status(m.id,file.id,'accepted',receipt.id);results.push(`${file.name}：QQ 已接收`);
      }catch(e){
        const current=artifacts?.delivery(m.id,descriptor.id),unknown=current?.status==='sending'&&(!(e instanceof QQRequestError)||e.status>=500);
        artifacts?.status(m.id,descriptor.id,unknown?'unknown':'rejected',e.message);
        results.push(`${descriptor.name}：${unknown?'发送结果未确认，不自动重发':'未发送成功（'+e.message+'）'}；网页可下载，或新发 /sendfile 相对路径 重试`);
      }
    }
    if(files.length>3)results.push('本次最多发送 3 个文件，其余请分批。');
    if(results.length)content+='\n\n文件交付：\n'+results.join('\n');
    this.store.putDelivery({input_id:m.id,conversation:m.conversation,target:m.target,kind:m.kind,content,status:'pending'});
    if(!valid()){this.store.deliveryStatus(m.id,'expired');return;}
    const seq=this.store.sequence(m.id),reply={msg_id:m.id,msg_seq:seq};this.store.deliveryStatus(m.id,'sending');
    try{
      let result;
      if(this.markdown){
        try{result=await qqPost(base,'messages',{...reply,msg_type:2,markdown:{content}},token,this.fetcher);}
        catch(e){
          // Fall back only after explicit format/permission rejection. A timeout or
          // 5xx may have accepted the message, so never send a duplicate.
          if(!(e instanceof QQRequestError)||e.status>=500||![22006,304061,40034008,40034009,40034010,40034011,40034124,40034127].includes(e.code))throw e;
          result=await qqPost(base,'messages',{...reply,msg_type:0,content:plainMarkdown(content)},token,this.fetcher);
        }
      }else result=await qqPost(base,'messages',{...reply,msg_type:0,content:plainMarkdown(content)},token,this.fetcher);
      if(!result?.id)throw Error('QQ 未返回消息编号');
      this.store.deliveryStatus(m.id,'accepted',result.id);
      console.log(JSON.stringify({event:'qq_reply_accepted',totalMs:Date.now()-m.at,kind:m.kind,files:results.length}));
    }catch(e){this.store.deliveryStatus(m.id,e instanceof QQRequestError&&e.status<500?'rejected':'unknown');console.error(JSON.stringify({event:'qq_send_failed',status:e.status||'unknown',code:e.code||0}));}
  }
  close(){this.closed=true;this.shutdown.abort();clearTimeout(this.retryTimer);clearTimeout(this.handshake);clearInterval(this.heartbeat);this.ws?.close();}
}
