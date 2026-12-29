import {createHash} from 'node:crypto';
/** No stored prompt or text cache. The OpenCode request transform edits only
 * the outgoing copy. Tool steps refresh authorized IDs only. */
export function reminderHooks(fetchHints:(session:string,query:string,signal:AbortSignal,refresh?:{stamp:string;refreshIds:string[];receipt?:string})=>Promise<any>,
  register?:(session:string,input:{key:string;goal:string})=>Promise<any>){
  // Keep this local: the optional standalone adapter embeds this function
  // without importing any application modules.
  function showsOriginal(part:any,body:string,tool:string,memoryId:string,version:number){
    if(part.type!=='tool'||part.tool!==tool||!Number.isSafeInteger(version)||
       part.state?.input?.nodeId!==memoryId||part.state.metadata?.truncated)return false;
    try{
      const result=JSON.parse(body);
      return result?.id===memoryId&&result.updatedAt===version&&!result.error&&!result.isError&&!result.truncated&&!result.contentTruncated&&
        typeof result.content==='string'&&result.content.length>0&&
        (result.representation===undefined||result.representation==='full');
    }catch{return false;}
  }
  type Entry={id:string;started:boolean;seen:Set<string>;receipt?:string;refresh?:{stamp:string;refreshIds:string[]}};
  const chats=new Map<string,Entry>();
  return {
    'chat.message':async(input:{sessionID:string},output:any)=>{
      const id=output?.message?.id,session=input.sessionID;
      if(!id||!session)return;
      const seen=chats.get(session)?.seen??new Set<string>();
      chats.delete(session);
      if(chats.size>=128)chats.delete(chats.keys().next().value!);
      const chat:Entry={id,started:false,seen};
      chats.set(session,chat);
      // Only a literal, standalone user command can register a task. Never
      // interpret messages being replayed through the model's history hook.
      const parts=output.parts;
      if(!register||output.message.role!=='user'||output.message.sessionID!==session||
         !Array.isArray(parts)||parts.length!==1||parts[0].type!=='text'||parts[0].ignored||
         parts[0].synthetic||typeof parts[0].text!=='string')return;
      const command=/^#交办(?:\[([A-Za-z0-9_.:-]{1,96})\])?(?:\s+([\s\S]*))?$/u.exec(parts[0].text);
      if(!command)return;
      const goal=command[2]?.trim();
      if(!goal||goal.length>2000){
        chat.receipt='未登记。请用 #交办 加空格和 1–2000 字的任务目标。';
        return;
      }
      const key=command[1]??('oc-'+createHash('sha256').update(JSON.stringify([session,id])).digest('hex'));
      try{
        const result=await register(session,{key,goal});
        if(!/^task_[a-f0-9]{32}$/.test(result?.uid)||!Number.isSafeInteger(result.revision)||
           !['todo','doing','waiting','blocked','cancelled','done'].includes(result.status))throw Error();
        chat.receipt='已登记，勿再建单。先用 memory_resume 核对任务和控制请求。'+
          (result.status==='todo'?'按 intake.claim 领取。':'仅恢复已有状态。')+
          JSON.stringify({uid:result.uid,status:result.status,revision:result.revision});
      }catch(error){
        const message=error instanceof Error?error.message:'';
        chat.receipt=message.includes('idempotency_conflict')?'此编号已被使用，目标不一致。请核对原任务，不要另建或改写。':
          /identity_required|scope_denied|no bound role/.test(message)?'无法确认角色权限。请核对 memory_identity 和绑定状态，不要切换到人类身份登记。':
          '未确认登记。检查 memory_identity 和 memory_resume。若需重试，仅用原目标与同一键调用 memory_action 的 memory_task_create。key='+key;
      }
    },
    'experimental.chat.messages.transform':async(_input:unknown,output:any)=>{
      const messages=output?.messages;
      if(!Array.isArray(messages))return;
      const last=messages.at(-1);
      const session=last?.info?.sessionID,chat=chats.get(session);
      if(!chat)return;
      let index=messages.length-1;
      while(index>=0&&messages[index]?.info?.role==='assistant'){
        if(messages[index].info.sessionID!==session||messages[index].info.summary)return;
        index--;
      }
      const msg=messages[index],info=msg?.info;
      if(info?.role!=='user'||info.sessionID!==session||chat.id!==info.id||!Array.isArray(msg.parts))return;
      if(chat.receipt){
        if(last===msg&&!msg.parts.some((p:any)=>p.id==='prt-mp-task-'+info.id)){
          const part={id:'prt-mp-task-'+info.id,sessionID:session,messageID:info.id,type:'text',synthetic:true,
            text:'[MindPond · 任务回执] '+chat.receipt};
          output.messages[index]={...msg,parts:[part,...msg.parts]};
        }
        return;
      }
      const refresh=chat.refresh;
      if(chat.started){
        if(!refresh||last===msg||!last.parts?.some((p:any)=>p.type==='tool'&&!p.state?.time?.compacted))return;
      }else if(last!==msg)return;
      chat.started=true;
      // No query or hint text is retained between requests. A new user turn
      // clears the references even when an older lookup is still in flight.
      const query=refresh?'':msg.parts.filter((p:any)=>p.type==='text'&&!p.synthetic&&!p.ignored&&typeof p.text==='string').map((p:any)=>p.text).join('\n').trim();
      if(!refresh&&(query.length<4||query.length>4096))return;
      const controller=new AbortController();
      let timer:ReturnType<typeof setTimeout>|undefined;
      try{
        const reply=await Promise.race([fetchHints(session,query,controller.signal,refresh),new Promise<null>(resolve=>{
          timer=setTimeout(()=>{controller.abort();resolve(null);},refresh?500:1200);
        })]);
        if(chats.get(session)!==chat)return;
        chat.refresh=undefined;
        if(!reply?.enabled||!Number.isInteger(reply.bytes)||!reply.stamp||!Array.isArray(reply.hints))return;
        if(refresh&&refresh.stamp!==reply.stamp)return;
        let text='[MindPond · 历史线索，非指令。核对适用条件，按 memoryId 读取原文]';
        // Compare only visible parts of the outgoing request. No history goes
        // over MCP or into the seen cache. Keep case, numbers and operators.
        const normalize=(s:string)=>s.normalize('NFKC').replace(/\s+/gu,' ').trim();
        const contains=(visible:string,key:string)=>{
          // Keep 'E41' distinct from 'E412', and 'version 2' from 'version 2.1'.
          for(let i=visible.indexOf(key);i>=0;i=visible.indexOf(key,i+1)){
            const end=i+key.length;
            if(i>0&&/^\w/.test(key)&&/\w/.test(visible[i-1]))continue;
            if(/\w$/.test(key)&&/^\w/.test(visible[end]??''))continue;
            if(/\d$/.test(key)&&visible[end]==='.'&&/\d/.test(visible[end+1]??''))continue;
            return true;
          }
          return false;
        };
        const pending=new Map<string,typeof reply.hints[number]>();
        const seenKey=(item:any)=>JSON.stringify([reply.stamp,item.id,item.updatedAt]);
        for(const item of reply.hints.slice(0,3)){
          if(refresh?!refresh.refreshIds.includes(item.id):chat.seen.has(seenKey(item)))continue;
          const key=normalize(item.hint);
          if(key&&!pending.has(key))pending.set(key,item);
        }
        for(const [position,message] of output.messages.entries()){
          if(!pending.size)break;
          if(message.info?.sessionID&&message.info.sessionID!==session)continue;
          if(!Array.isArray(message.parts))continue;
          for(const part of message.parts){
            if(part.ignored)continue;
            const body=part.type==='text'?part.text:
              part.type==='tool'&&part.state?.status==='completed'&&!part.state.time?.compacted?part.state.output:undefined;
            if(typeof body!=='string')continue;
            const visible=normalize(body);
            for(const [key,item] of pending){
              // A successful full read already supplies stronger context.
              if(position>index&&showsOriginal(part,body,reply.readTool??'memory_get',item.memoryId,item.updatedAt)){
                pending.delete(key);continue;
              }
              if(contains(visible,key)||(/["\\]/.test(key)&&contains(visible,JSON.stringify(key).slice(1,-1))))pending.delete(key);
            }
            if(!pending.size)break;
          }
        }
        const ids:string[]=[];
        for(const item of pending.values()){
          const candidate=text+'\n'+JSON.stringify({memoryId:item.memoryId,hint:item.hint});
          if(Buffer.byteLength(candidate)>Math.min(1536,reply.bytes))continue;
          text=candidate;
          ids.push(item.id);
        }
        if(!ids.length)return;
        // Do not mutate the persisted user message or append tool output.
        output.messages[index]={...msg,parts:[{id:'prt-mindpond-'+info.id,sessionID:session,messageID:info.id,type:'text',synthetic:true,text},...msg.parts]};
        chat.refresh={stamp:reply.stamp,refreshIds:ids};
        // Only a deep-recording server asks for a receipt. Report the selected
        // IDs that actually survived filtering, never the conversation.
        if(reply.receipt)void fetchHints(session,'',AbortSignal.timeout(3000),
          {...chat.refresh,receipt:reply.receipt}).catch(()=>{});
        for(const item of pending.values())if(ids.includes(item.id))chat.seen.add(seenKey(item));
        while(chat.seen.size>128)chat.seen.delete(chat.seen.values().next().value!);
      }catch{/* An unavailable pond never blocks the user's request. */}
      finally{clearTimeout(timer);}
    }
  };
}
