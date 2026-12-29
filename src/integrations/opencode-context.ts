/** These helpers inspect only turns in the outgoing request. No transcript or lookup
 * table is kept between requests, and no history is sent back to MindPond. */
type Row=Record<string,any>;

// Self-contained for the standalone per-chat plugin, which embeds the
// function. Only the host's outgoing message array may be changed.
export function compactMemoryTurn(messages:Row[],prefixes:readonly string[]=['']){
  const complete=(row:Row)=>typeof row?.content==='string'&&row.content.length>0&&
    (row.representation===undefined||row.representation==='full')&&!row.truncated&&!row.contentTruncated;

  type Copy={content:string;updatedAt:number;tool:string;recallId:string};
  const scans=new Set(['memory_brief','memory_search']);
  // memory_action can wrap identity or delegated operations in a native or
  // core catalog. Never infer a stable scope across an opaque dispatcher.
  const barriers=['memory_identity','role_sync','memory_role_action','memory_action','role_application',
    'memory_resume','memory_task_create','memory_task_claim','memory_task_execution','memory_continuity_task',
    'memory_continuity_checkpoint','office_guided_task','office_task_execution'];
  const tools=new Set([...scans,'memory_get']);
  const named=(label:string,name:string)=>label===name||label.endsWith('_'+name);
  // An explicit metadata read may refer back to an earlier visible original.
  // Protect that exact target, including when replaying it in a later turn.
  // Keep both sets local to this transform. Never follow a reference chain.
  const pinned=new Set<string>(),metadata=new Set<Row>();
  const target=(id:string,receipt:string)=>JSON.stringify([id,receipt]);
  function protect(part:Row){
    const state=part?.state;
    if(part?.type!=='tool'||typeof state?.output!=='string'||!state.output.includes('"contentRef":'))return;
    const input=state.input?.tool==='memory_get'?state.input.arguments:state.input;
    if(typeof input?.reuseRecallId!=='string'||!input.reuseRecallId||typeof input.nodeId!=='string')return;
    pinned.add(target(input.nodeId,input.reuseRecallId));
    if(!prefixes.some(p=>part.tool===p+'memory_get'))return;
    try{
      const reply=JSON.parse(state.output);
      if(reply?.id===input.nodeId&&reply.contentRef?.recallId===input.reuseRecallId&&
         scans.has(reply.contentRef.tool)&&!reply.recallId&&reply.content===undefined)
        metadata.add(part);
    }catch{/* Unrecognized reference. Leave the turn alone. */}
  }

  // Retain the newest complete body. The only editable fields are older
  // native search/brief bodies. Never change an explicit open or diagnostic,
  // fabricate a delivery receipt, match on normalized text or collapse quotes.
  function project(part:Row,session:string,seen:Map<string,Copy>){
    const {tool:label,state}=part;
    if(part.type!=='tool'||typeof label!=='string')return part;
    // An Office call can use a different MCP prefix from the Memory
    // connection. It can end a scope, but never supply a replacement body.
    if(barriers.some(b=>named(label,b)||prefixes.some(p=>label===p+b))){
      seen.clear();
      return part;
    }
    const name=prefixes.find(p=>label.startsWith(p)&&tools.has(label.slice(p.length)));
    if(name===undefined)return part;
    const tool=label.slice(name.length);
    if(part.ignored||state?.status!=='completed'||state.time?.compacted||
       state.metadata?.truncated||part.sessionID&&part.sessionID!==session)return part;
    if(tool!=='memory_get'&&!scans.has(tool))return part;
    if(typeof state.output!=='string'||state.input?.diagnostics)return part;
    let data:Row;
    try{data=JSON.parse(state.output);}catch{return part;}
    if(!data||data.error||data.isError||typeof data.recallId!=='string'||!data.recallId||
       data.truncated||data.paged||JSON.stringify(data)!==state.output)return part;
    const opened=tool==='memory_get';
    if(opened&&state.input?.nodeId!==data.id)return part;
    const rows=opened?[data]:data.results;
    if(!Array.isArray(rows))return part;
    let changed=false;
    const results=rows.map((row:Row)=>{
      if(!complete(row)||row.contentRef||typeof row.id!=='string'||!row.id||
         !Number.isSafeInteger(row.updatedAt))return row;
      const key=name+'\0'+row.id;
      const previous=seen.get(key);
      if(!opened&&state.input?.view!=='full'&&previous&&previous.updatedAt===row.updatedAt&&
         previous.content===row.content&&previous.recallId!==data.recallId&&!pinned.has(target(row.id,data.recallId))){
        const contentRef={tool:previous.tool,recallId:previous.recallId};
        // A handle can be more expensive than a short fact. Keep small bodies.
        if(Buffer.byteLength(row.content)>2*Buffer.byteLength(JSON.stringify(contentRef))){
          const {content,...rest}=row;
          changed=true;
          return {...rest,contentRef};
        }
      }
      seen.set(key,{updatedAt:row.updatedAt,content:row.content,tool:label,recallId:data.recallId});
      return row;
    });
    return changed?{...part,state:{...state,output:JSON.stringify({...data,results})}}:part;
  }
  if(!Array.isArray(messages)||!prefixes.length)return messages;
  const session=messages.at(-1)?.info?.sessionID;
  if(!session)return messages;
  if(messages.some(m=>m?.info?.sessionID!==session))return messages;
  for(const m of messages)if(Array.isArray(m.parts))m.parts.forEach(protect);
  // Reapply independently to intact prior turns when the host replays the
  // transcript. Never point into a different turn or through compaction.
  let next=messages;
  let start=-1;
  for(let end=0;end<=messages.length;end++){
    const m=messages[end];
    if(m&&m.info.role!=='user'){
      if(m.info.role!=='assistant'||m.info.summary||!Array.isArray(m.parts)||
         m.parts.some((p:Row)=>!p||p.type==='compaction'||p.state?.time?.compacted||
           p.sessionID&&p.sessionID!==session||
           // Replayed projected data must not turn an existing ref into a chain.
           typeof p.state?.output==='string'&&p.state.output.includes('"contentRef":')&&!metadata.has(p)))start=-1;
      continue;
    }
    if(start>=0&&end>start+1){
      const seen=new Map<string,Copy>();
      for(let i=end-1;i>start;i--){
        const message=messages[i];
        let parts=message.parts;
        for(let j=parts.length-1;j>=0;j--){
          const part=parts[j];
          const replacement=project(part,session,seen);
          // Scan backwards. A fresh brief belongs to the work *after*
          // the boundary. Its own body may still have a later copy.
          if(part.type==='tool'&&typeof part.tool==='string'&&!part.state?.input?.cursor&&
             (named(part.tool,'memory_brief')||prefixes.some(p=>part.tool===p+'memory_brief')))seen.clear();
          if(parts[j]===replacement)continue;
          if(parts===message.parts)parts=parts.slice();
          parts[j]=replacement;
        }
        if(parts===message.parts)continue;
        if(next===messages)next=messages.slice();
        next[i]={...message,parts};
      }
    }
    start=m&&Array.isArray(m.parts)&&!m.parts.some((p:Row)=>!p||p.type==='compaction')?end:-1;
  }
  // OpenCode may ignore a replacement array. Replace entries on its
  // working copy, never the parts/state objects kept by the session store.
  if(next!==messages)for(let i=0;i<messages.length;i++)if(messages[i]!==next[i])messages[i]=next[i];
  return messages;
}

/** A shared connection needs no identity plugin. Optional rendering only:
 * no token, host callback, session tracking, model hook or network request. */
export function renderOpenCodeContextPlugin(prefixes:readonly string[]){
  return `// Optional MindPond display filter. Remove this file to turn it off.
${compactMemoryTurn.toString().includes('__name(')?'const __name=fn=>fn;':''}
${compactMemoryTurn.toString()}
export default async function(){
  return {'experimental.chat.messages.transform':async(_input,output)=>{
    try{compactMemoryTurn(output?.messages,${JSON.stringify(prefixes)});}
    catch{/* Keep the original host output. */}
  }};
}
`;
}
