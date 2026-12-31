/** These helpers inspect only turns in the outgoing request. No transcript or lookup
 * table is kept between requests, and no history is sent back to MindPond. */
type Row=Record<string,any>;

// Work only from complete snapshots still present in this model request.
// An identical observation says nothing about what happened between reads.
// Keep the latest original intact. Never change the calls or persisted parts.
function projectRoleReads(messages:Row[],prefixes:readonly string[],session:string){
  type Read={i:number;j:number;turn:number;part:Row;core:Row;tail:string;key:string};
  const kinds=['role_sync','memory_identity','memory_resume'];
  const groups=new Map<string,Read[]>(),calls=new Set<string>();
  let next=messages,turn=0,binding='';
  function finish(){
    for(const list of groups.values()){
      const latest=list[list.length-1];
      for(const {i,j,turn,part,core,tail} of list){
        if(turn===latest.turn)continue;
        const sameResultAs={tool:latest.part.tool,callID:latest.part.callID};
        const {observedAt,state,identity,owner,attention}=core;
        const output=JSON.stringify({sameResultAs,observedAt,state,identity,owner,attention})+tail;
        if(output.length>=part.state.output.length)continue;
        if(next===messages)next=messages.slice();
        if(next[i]===messages[i])next[i]={...messages[i],parts:messages[i].parts.slice()};
        next[i].parts[j]={...part,state:{...part.state,output}};
      }
    }
    groups.clear();
    binding='';
  }
  const empty=(v:unknown)=>Array.isArray(v)&&!v.length;
  const valid=(v:unknown)=>typeof v==='string'&&v.length>0;
  function snapshot(part:Row,kind:string){
    const {state,callID}=part;
    if(!valid(callID)||state?.status!=='completed'||state.metadata?.truncated||
       typeof state.output!=='string'||!state.input||Object.keys(state.input).some(k=>k!=='hostContext'))return;
    const blocks=state.output.split('\n\n');
    let core:Row,badge:Row|undefined,note:Row|undefined;
    try{
      core=JSON.parse(blocks[0]);
      if(blocks.length===2){note=JSON.parse(blocks[1]);badge=note?.mindpondIdentity;}
    }catch{return}
    if(!core||JSON.stringify(core)!==blocks[0]||core.error||core.isError||core.truncated||core.paged||core.pendingControl||
       core.nextCursor||core.nextPage||core.sameResultAs||core.clone||core.hostSummary||core.changedMemorySources||
       core.fieldAssignment||core.feedbackReview)return;
    const id=core.identity;
    if(!valid(core.pondId)||!valid(id?.bindingId)||!valid(id?.roleId)||!Number.isSafeInteger(id.bindingEpoch)||
       id.bindingEpoch<1||id.chat?.source!=='opencode'||id.chat.id!==session)return;
    const scope=JSON.stringify([core.pondId,id.roleId,id.bindingId,id.bindingEpoch]);
    if(kind==='memory_resume'){
      if(blocks.length!==1||core.protocol!=='mindpond.role-continuity.v1'||id.protocol!=='mindpond.chat-identity.v1'||
         id.mode!=='role'||core.role?.id!==id.roleId||!empty(core.attention?.controlRequests)||
         core.attention.controlsHasMore||core.taskEvidence||!Number.isSafeInteger(core.observedAt))return;
      // Keep the original observation time even when every other field agrees.
      const {observedAt,...rest}=core;
      return {core,tail:'',key:JSON.stringify(rest),scope};
    }
    if(kind==='memory_identity'){
      if(blocks.length!==1||id.protocol!=='mindpond.layered-memory.v2'||id.mode!=='role'||
         core.owner?.kind!=='agent'||core.owner.id!==id.roleId||core.role?.id!==id.roleId||core.role.state!=='active')return;
    }else{
      const d=core.discussions;
      if(core.state!=='active'||!empty(core.controlRequests)||!empty(core.waitRecovery)||core.guidedTaskAttention||
         core.guidedTaskInProgress||core.officesHasMore||core.contactsHasMore||core.processingHasMore||
         !core.guidance?.guidanceRevision||core.guidance.guidanceNextCall||d?.active!==null||
         d.activeUnavailable||d.hasMoreInvitations||!empty(d.invitations)||d.departures?.total!==0)return;
      if(blocks.length>1&&(blocks.length!==2||!badge||badge.roleId!==id.roleId||
         badge.bindingId!==id.bindingId||badge.bindingEpoch!==id.bindingEpoch))return;
      // Only an older sameResultAs snapshot uses this alternative tail.
      // Each value is also present in its own retained identity, even if
      // profileChanged or the notice differs from the newest observation.
      if(note&&badge){
        if(typeof note.profileChanged!=='boolean'||typeof note.notice!=='string'||
           Object.keys(note).length!==3||JSON.stringify(note)!==blocks[1])return;
        const {mindpondIdentity,...rest}=note;
        const keys=Object.keys(mindpondIdentity);
        if(!keys.every(k=>Object.hasOwn(id,k)&&mindpondIdentity[k]===id[k]))return;
        const body=JSON.stringify({mindpondIdentityKeys:keys,...rest});
        if(body.length<blocks[1].length)return {core,tail:'\n\n'+body,key:blocks[0],scope};
      }
    }
    return {core,tail:state.output.slice(blocks[0].length),key:blocks[0],scope};
  }
  function readOnly(part:Row){
    const {tool,state}=part;
    if(state?.status!=='completed'||state.metadata?.truncated||typeof state.output!=='string'||
       state.output.includes('"pendingControl":'))return false;
    const is=(name:string)=>prefixes.some(p=>tool===p+name);
    if(['memory_search','memory_brief','memory_get','memory_expand'].some(is))return true;
    if(!binding||!(is('office_receive')&&state.input?.action==='list'||is('office_message')&&state.input?.action==='get'))return false;
    // Keep a boundary around unknown responses, profile changes and reminders.
    try{
      const blocks=state.output.split('\n\n');
      if(blocks.length!==2)return false;
      const {mindpondIdentity:id,profileChanged}=JSON.parse(blocks[1]);
      const [,roleId,bindingId,epoch]=JSON.parse(binding);
      return profileChanged===false&&id?.roleId===roleId&&id.bindingId===bindingId&&id.bindingEpoch===epoch;
    }catch{return false}
  }
  for(let i=0;i<messages.length;i++){
    const {info,parts}=messages[i];
    if(!Array.isArray(parts)||info.role==='assistant'&&(info.summary||info.error)||
       parts.some((p:Row)=>!p||p.type==='compaction'||p.ignored||p.state?.time?.compacted||p.sessionID&&p.sessionID!==session)){
      finish();turn=0;continue;
    }
    if(info.role==='user'){turn++;continue}
    if(!turn||info.role!=='assistant'){finish();continue}
    for(let j=0;j<parts.length;j++){
      const part=parts[j];
      if(part.type!=='tool')continue;
      if(part.callID&&calls.has(part.callID)||typeof part.state?.output==='string'&&part.state.output.startsWith('{"sameResultAs":'))return messages;
      calls.add(part.callID);
      const kind=kinds.find(k=>prefixes.some(p=>part.tool===p+k));
      if(!kind){
        if(!readOnly(part))finish();
        continue;
      }
      const read=snapshot(part,kind);
      if(!read){finish();continue}
      const prior=groups.get(part.tool);
      if(binding!==read.scope||prior&&prior[0].key!==read.key)finish();
      binding=read.scope;
      const list=groups.get(part.tool)??[];
      list.push({i,j,turn,part,...read});
      groups.set(part.tool,list);
    }
  }
  finish();
  return next;
}

// Only the display of this one read-only page changes. All values are
// reconstructible without another call. Leave takes and individual gets alone.
function projectMailPage(part:Row,prefixes:readonly string[],session:string){
  const state=part?.state;
  if(part?.type!=='tool'||!prefixes.some(p=>part.tool===p+'office_receive')||
     part.ignored||part.sessionID&&part.sessionID!==session||state?.input?.action!=='list'||
     state.status!=='completed'||state.time?.compacted||state.metadata?.truncated||
     typeof state.output!=='string'||state.input.diagnostics||state.input.diagnosticId)return part;
  const [first]=state.output.split('\n\n',1);
  let data:Row;
  try{data=JSON.parse(first)}catch{return part}
  const rows:Row[]=data?.messages;
  if(!data?.identity?.roleId||data.error||data.isError||data.pendingControl||data.paged||data.truncated||
     Object.hasOwn(data,'messageAliases')||Object.hasOwn(data,'sameForEachMessage')||JSON.stringify(data)!==first||
     !Array.isArray(rows)||rows.length<2||rows.some(m=>!m?.id||!m.state||typeof m.body!=='string'))return part;
  const messageAliases:Row={},sameForEachMessage:Row={};
  for(const [alias,key]of [['messageId','id'],['messageSeq','seq']]){
    if(rows.every(m=>m[alias]!==undefined&&m[alias]===m[key]))messageAliases[alias]=key;
  }
  for(const k of ['recipient','recipientName','sender','senderName','officeId','kind','replyTo','takenAt','completedAt','result']){
    const value=rows[0][k];
    if(value!==null&&['takenAt','completedAt','result','replyTo'].includes(k))continue;
    if(value!==undefined&&rows.every(m=>m[k]===value))sameForEachMessage[k]=value;
  }
  const messages=rows.map(m=>{
    const row={...m};
    for(const k of Object.keys(messageAliases))delete row[k];
    for(const k of Object.keys(sameForEachMessage))delete row[k];
    return row;
  });
  const output=JSON.stringify({messageAliases,sameForEachMessage,...data,messages})+state.output.slice(first.length);
  return output.length<state.output.length?{...part,state:{...state,output}}:part;
}

// All three functions run in the installed plugin without imports.
// Only the host's outgoing message array may be changed.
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
    if(barriers.some(b=>named(label,b)||prefixes.some(p=>label===p+b))||
       typeof state?.output==='string'&&state.output.includes('"pendingControl":')){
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
          const replacement=projectMailPage(project(part,session,seen),prefixes,session);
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
  next=projectRoleReads(next,prefixes,session);
  // OpenCode may ignore a replacement array. Replace entries on its
  // working copy, never the parts/state objects kept by the session store.
  if(next!==messages)for(let i=0;i<messages.length;i++)if(messages[i]!==next[i])messages[i]=next[i];
  return messages;
}

/** A shared connection needs no identity plugin. Optional rendering only:
 * no token, host callback, session tracking, model hook or network request. */
export function renderOpenCodeContextPlugin(prefixes:readonly string[]){
  const context=openCodeContextSource();
  return `// Optional MindPond display filter. Remove this file to turn it off.
${context.includes('__name(')?'const __name=fn=>fn;':''}
${context}
export default async function(){
  return {'experimental.chat.messages.transform':async(_input,output)=>{
    try{compactMemoryTurn(output?.messages,${JSON.stringify(prefixes)});}
    catch{/* Keep the original host output. */}
  }};
}
`;
}

/** Keep signed and standalone clients on the same display transform. */
export function openCodeContextSource(){
  return [projectMailPage,projectRoleReads,compactMemoryTurn].map(fn=>fn.toString()).join('\n');
}
