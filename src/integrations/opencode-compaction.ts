import type {CompactSender} from './compact-host.js';

type Turn={
  marker:string;
  message?:string;
  begin?:Promise<string|undefined>;
};

/** OpenCode 1. The success event names only a session. Pin the parent, then
 * look up one matching terminal summary by ID. Never scan a chat for "last". */
export function openCodeCompaction(host:any,sender:CompactSender){
  const pending=new Map<string,Turn>();
  return {
    async start(input:{sessionID:string}){
      const item=pending.get(input.sessionID);
      if(item&&!item.begin)item.begin=sender.begin(input.sessionID);
    },
    async event(event:any){
      const {part,info,sessionID}=event?.properties??{};
      if(event.type==='message.part.updated'&&part?.type==='compaction'&&part.sessionID&&part.messageID){
        if(pending.get(part.sessionID)?.marker===part.messageID)return;
        if(pending.size>=128)pending.delete(pending.keys().next().value!);
        pending.set(part.sessionID,{marker:part.messageID});
      }
      if(event.type==='message.updated'&&info?.role==='assistant'&&info.summary){
        const turn=pending.get(info.sessionID);
        if(!turn||turn.marker!==info.parentID)return;
        if(info.error||info.finish==='error'){
          pending.delete(info.sessionID);
          const ticket=await turn.begin;
          if(ticket)await sender.cancel(info.sessionID,ticket);
        }else if(info.finish)turn.message=info.id;
      }
      if(event.type!=='session.compacted')return;
      const turn=pending.get(sessionID);
      if(!turn?.begin||!turn.message)return;
      pending.delete(sessionID);
      const ticket=await turn.begin;
      if(!ticket)return;
      let text:string|undefined;
      try{
        const res=await host.client.session.message({path:{id:sessionID,messageID:turn.message},signal:AbortSignal.timeout(2400)});
        const message=res.data,m=message?.info;
        if(m?.id===turn.message&&m.sessionID===sessionID&&m.parentID===turn.marker&&
           m.role==='assistant'&&m.summary===true&&m.finish&&m.finish!=='error'&&!m.error){
          text=message.parts.filter((p:any)=>p.type==='text'&&!p.ignored&&!p.synthetic&&typeof p.text==='string'&&
            (!p.messageID||p.messageID===m.id)&&(!p.sessionID||p.sessionID===sessionID))
            .map((p:any)=>p.text).join('\n');
        }
      }catch{/* The message is inaccessible. Do not substitute earlier text. */}
      await sender.end(sessionID,ticket,text);
    }
  };
}

/** OpenCode 2. A public event subscription may span projects. Resolve the
 * owning location before beginning a capture, even with a global plugin. */
export function subscribeCompactions(ctx:any,sender:CompactSender){
  const controller=new AbortController();
  const types=['session.compaction.started','session.compaction.ended','session.compaction.failed'];
  const pending=new Map<string,{ticket:Promise<string|undefined>;at:number;reason?:string;input?:string;ambiguous?:boolean}>();
  async function start(id:string){
    try{
      const s=await ctx.session.get({sessionID:id});
      if(!ctx.location?.directory||s.id!==id||s.location?.directory!==ctx.location.directory||
        s.location.workspaceID!==ctx.location.workspaceID||controller.signal.aborted)return;
      return await sender.begin(id);
    }catch{return;}
  }
  void (async()=>{
    for await(const event of ctx.event.subscribe({types,signal:controller.signal})){
      const id=event?.data?.sessionID;
      if(typeof id!=='string'||!id)continue;
      const request=pending.get(id);
      if(event.type===types[0]){
        // The terminal event has no input ID. Never guess which of two
        // overlapping starts it belongs to, or accept one from a replay.
        if(request&&Date.now()-request.at<30*60*1000){
          if(!request.input||request.input!==event.data.inputID)request.ambiguous=true;
          continue;
        }
        if(pending.size>=128)pending.delete(pending.keys().next().value!);
        pending.set(id,{ticket:start(id),at:Date.now(),input:event.data.inputID,reason:event.data.reason});continue;
      }
      if(!request)continue;
      pending.delete(id);
      const ticket=await request.ticket;
      if(!ticket||controller.signal.aborted)continue;
      if(event.type===types[1]&&!request.ambiguous&&request.reason===event.data.reason)
        await sender.end(id,ticket,event.data.native?undefined:event.data.text);
      else await sender.cancel(id,ticket);
    }
  })().catch(()=>{}); // Optional observation cannot abort a user turn.
  return ()=>{controller.abort();pending.clear();};
}
