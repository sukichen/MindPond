/** No stored prompt or text cache. The OpenCode request transform edits only
 * the outgoing copy. Tool steps refresh authorized IDs only. */
export function reminderHooks(fetchHints:(session:string,query:string,signal:AbortSignal,refresh?:{stamp:string;refreshIds:string[]})=>Promise<any>){
  const chats=new Map<string,{id:string;started:boolean;seen:Set<string>;refresh?:{stamp:string;refreshIds:string[]}}>();
  return {
    'chat.message':async(input:{sessionID:string},output:any)=>{
      const id=output?.message?.id,session=input.sessionID;
      if(!id||!session)return;
      const seen=chats.get(session)?.seen??new Set<string>();
      chats.delete(session);
      if(chats.size>=128)chats.delete(chats.keys().next().value!);
      chats.set(session,{id,started:false,seen});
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
        for(const item of reply.hints.slice(0,3)){
          if(refresh?!refresh.refreshIds.includes(item.id):chat.seen.has(item.id))continue;
          const key=normalize(item.hint);
          if(key&&!pending.has(key))pending.set(key,item);
        }
        for(const message of output.messages){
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
              if(part.type==='tool'&&/(?:^|_)memory_get$/.test(part.tool??'')&&
                part.state.input?.nodeId===item.memoryId&&visible.includes(item.memoryId)&&visible.includes('"content"')){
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
        for(const id of ids)chat.seen.add(id);
        while(chat.seen.size>128)chat.seen.delete(chat.seen.values().next().value!);
      }catch{/* An unavailable pond never blocks the user's request. */}
      finally{clearTimeout(timer);}
    }
  };
}
