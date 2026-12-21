/** An ephemeral, per-chat aid to explicit association decisions. No model
 * arguments, prompts, bodies or inferred judgements are retained. */
export type ReadSignal = 'reported_used' | 'opened' | 'presented';
export type WorkingRead = {id:string;updatedAt:number;signal:ReadSignal};
type Version = Pick<WorkingRead,'id'|'updatedAt'>;
type Entry = Version & {at:number;signal:ReadSignal|'summary'|'rejected';prompted?:boolean};
const priority={reported_used:3,opened:2,presented:1,summary:0,rejected:0};
const lifetime=30*60_000;
const maxEntries=48;

export class ReadWindow {
  private entries=new Map<string,Entry>();
  private receipts=new Map<string,Map<string,number>>();
  constructor(private now:()=>number){}
  private note(row:Version,signal:Entry['signal']){
    if(!row.id||!Number.isSafeInteger(row.updatedAt))return;
    const existing=this.entries.get(row.id);
    const at=this.now();
    if(existing&&existing.at>at-lifetime){
      if(existing.updatedAt>row.updatedAt)return;
      if(existing.updatedAt===row.updatedAt && (existing.signal==='rejected'||
        signal!=='rejected'&&priority[existing.signal]>priority[signal]))return;
    }
    this.entries.delete(row.id);
    this.entries.set(row.id,{id:row.id,updatedAt:row.updatedAt,at,signal});
    if(this.entries.size>maxEntries)this.entries.delete(this.entries.keys().next().value!);
  }
  recalled(receipt:string,rows:readonly (Version & {representation?:string})[]){
    this.receipts.set(receipt,new Map(rows.map(r=>[r.id,r.updatedAt])));
    if(this.receipts.size>8)this.receipts.delete(this.receipts.keys().next().value!);
    // Rank order is not a use decision. Partial material is not a full read.
    for(const row of [...rows].reverse())this.note(row,row.representation?'summary':'presented');
  }
  opened(row:Version){this.note(row,'opened');}
  reported(receipt:string,observations:readonly {memoryId:string;disposition:string;issue?:string}[]){
    const recorded=this.receipts.get(receipt);
    for(const item of observations){
      const row=this.entries.get(item.memoryId);
      if(!row||row.at<=this.now()-lifetime||recorded?.get(row.id)!==row.updatedAt)continue;
      if(item.disposition==='rejected'||item.issue)this.note(row,'rejected');
      else if(item.disposition==='used'&&row.signal!=='summary')this.note(row,'reported_used');
    }
  }
  /** A passive reminder is offered once per intentional read. An explicit
   * preview may still inspect the whole task, including an earlier reminder. */
  prompted(id:string,version:number){
    const row=this.entries.get(id);
    if(row?.updatedAt===version)row.prompted=true;
  }
  snapshot(forReceipt=false){
    const current=[...this.entries.values()].reverse().filter(row=>row.at>this.now()-lifetime&&
      !(forReceipt&&row.prompted&&row.signal!=='reported_used'));
    const reads:WorkingRead[]=[];
    const rejected:string[]=[];
    for(const {id,updatedAt,signal} of current.sort((a,b)=>priority[b.signal]-priority[a.signal])){
      if(signal==='rejected')rejected.push(id);
      else if(signal!=='summary')reads.push({id,updatedAt,signal});
    }
    return {reads,rejected};
  }
}

export type WorkingReads=ReturnType<ReadWindow['snapshot']>;

/** Only reliable native chat identities get implicit history. Starting a new
 * task replaces the window so late reads cannot spill into the new task. */
export class ChatReads {
  private windows=new Map<string,{at:number;window:ReadWindow}>();
  constructor(private now:()=>number=Date.now){}
  window(fence:string|undefined,start=false){
    if(!fence)return undefined;
    const now=this.now();
    const old=this.windows.get(fence);
    const window=!start&&old&&old.at>now-lifetime?old.window:new ReadWindow(this.now);
    this.windows.delete(fence);
    this.windows.set(fence,{at:now,window});
    if(this.windows.size>128)this.windows.delete(this.windows.keys().next().value!);
    return window;
  }
}

export const WORK_LINK_HINT='When saving a distinct lesson informed by an original you read, consider related[] with its memoryId, expectedUpdatedAt, score, reason and applicable context. Skip uncertain links.';
