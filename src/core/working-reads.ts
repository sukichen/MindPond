import {createHash} from 'node:crypto';

/** An ephemeral, per-chat aid to explicit association decisions. No model
 * arguments, prompts, bodies or inferred judgements are retained. */
export type ReadSignal = 'reported_used' | 'opened' | 'presented';
export type WorkingRead = {id:string;updatedAt:number;signal:ReadSignal;receipt?:string};
type Version = Pick<WorkingRead,'id'|'updatedAt'>;
type Origin='memory_brief'|'memory_search';
type Shown=Version & {representation?:string;content?:unknown;truncated?:unknown;contentTruncated?:unknown};
type Proof={version:number;full:boolean;body?:{tool?:Origin;digest:string;at:number}};
// Match JS text exactly, including any unpaired surrogate code units.
const fingerprint=(text:string)=>createHash('sha256').update(text,'utf16le').digest('hex');
type Entry = Version & {at:number;signal:ReadSignal|'summary'|'rejected';prompted?:boolean;receipt?:string};
const priority={reported_used:3,opened:2,presented:1,summary:0,rejected:0};
const lifetime=30*60_000;
const maxEntries=48;

export class ReadWindow {
  private entries=new Map<string,Entry>();
  private receipts=new Map<string,Map<string,Proof>>();
  constructor(private now:()=>number){}
  private note(row:Version,signal:Entry['signal'],receipt?:string){
    if(!row.id||!Number.isSafeInteger(row.updatedAt))return;
    const existing=this.entries.get(row.id);
    const at=this.now();
    if(existing&&existing.at>at-lifetime){
      if(existing.updatedAt>row.updatedAt)return;
      if(existing.updatedAt===row.updatedAt && (existing.signal==='rejected'||
        signal!=='rejected'&&priority[existing.signal]>priority[signal]))return;
    }
    this.entries.delete(row.id);
    this.entries.set(row.id,{id:row.id,updatedAt:row.updatedAt,at,signal,receipt});
    if(this.entries.size>maxEntries){
      const first=this.entries.keys().next().value!;
      this.entries.delete(first);
    }
  }
  private seen(row:Version,body:NonNullable<Proof['body']>){
    const live=this.entries.get(row.id);
    if(!live||live.updatedAt!==row.updatedAt||live.signal==='rejected'||live.at<=body.at-lifetime)return false;
    for(const batch of this.receipts.values()){
      const proof=batch.get(row.id);
      if(proof?.version===row.updatedAt&&proof.body&&proof.body.at>body.at-lifetime&&proof.body.digest===body.digest)return true;
    }
    return false;
  }
  // Compare the whole page before registering it. This can only describe
  // delivery, never visibility in the host, attribution or usefulness.
  recalled(receipt:string,rows:readonly Shown[],tool?:Origin){
    let repeated=!!tool&&rows.length>0;
    const full=(row:typeof rows[number])=>!row.representation||row.representation==='full';
    this.receipts.set(receipt,new Map(rows.map(r=>{
      const proof:Proof={version:r.updatedAt,full:full(r)};
      // A short or supplemental text may count as a repeat. It is never
      // eligible for replacing content with a reference on memory_get.
      if(proof.full&&!r.truncated&&!r.contentTruncated&&typeof r.content==='string'&&r.content)
        proof.body={tool:tool&&Buffer.byteLength(r.content)>512?tool:undefined,digest:fingerprint(r.content),at:this.now()};
      if(repeated&&(!proof.body||!this.seen(r,proof.body)))repeated=false;
      return [r.id,proof];
    })));
    if(this.receipts.size>8)this.receipts.delete(this.receipts.keys().next().value!);
    // Rank order is not a use decision. Partial material is not a full read.
    for(const row of [...rows].reverse())this.note(row,full(row)?'presented':'summary',receipt);
    return repeated;
  }
  // Only the caller can say whether the earlier body is still visible.
  // Authorization and a fresh lookup are required independently on every get.
  reference(receipt:string,row:Version & {content:string}){
    const proof=this.receipts.get(receipt)?.get(row.id),current=this.entries.get(row.id);
    if(!proof?.body?.tool||proof.version!==row.updatedAt||proof.body.at<=this.now()-lifetime||
       current?.updatedAt!==row.updatedAt||current.signal==='rejected'||proof.body.digest!==fingerprint(row.content))return;
    return {tool:proof.body.tool,recallId:receipt,read:'Omit reuseRecallId to read the original.'};
  }
  // Follow an explicit open back to the same version, even if the brief only
  // showed a summary. A later passive listing cannot overwrite a stronger read.
  source(row:Version){
    const previous=this.entries.get(row.id);
    if(previous?.updatedAt===row.updatedAt&&previous.at>this.now()-lifetime&&previous.signal!=='rejected')
      return previous.receipt;
  }
  opened(row:Version,receipt?:string){this.note(row,'opened',receipt);}
  reported(receipt:string,observations:readonly {memoryId:string;disposition:string;issue?:string}[]){
    const recorded=this.receipts.get(receipt);
    for(const item of observations){
      const row=this.entries.get(item.memoryId);
      const proof=recorded?.get(item.memoryId);
      if(!row||row.at<=this.now()-lifetime||proof?.version!==row.updatedAt)continue;
      if(item.disposition==='rejected'||item.issue)this.note(row,'rejected');
      else if(item.disposition==='used'&&proof.full)this.note(row,'reported_used',receipt);
    }
  }
  /** A passive reminder is offered once per intentional read. An explicit
   * preview may still inspect the whole task, including an earlier reminder. */
  prompted(id:string,version:number){
    const row=this.entries.get(id);
    if(row?.updatedAt===version)row.prompted=true;
  }
  snapshot(forReceipt=false,includeWitness=false){
    const current=[...this.entries.values()].reverse().filter(row=>row.at>this.now()-lifetime&&
      !(forReceipt&&row.prompted&&row.signal!=='reported_used'));
    const reads:WorkingRead[]=[];
    const rejected:string[]=[];
    for(const {id,updatedAt,signal,receipt} of current.sort((a,b)=>priority[b.signal]-priority[a.signal])){
      if(signal==='rejected')rejected.push(id);
      else if(signal!=='summary'){
        reads.push({id,updatedAt,signal,...(includeWitness&&receipt?{receipt}:{})});
      }
    }
    return {reads,rejected};
  }
}

export type WorkingReads=ReturnType<ReadWindow['snapshot']>;

/** Only reliable native chat identities get implicit history. Starting a new
 * task replaces the window so late reads cannot spill into the new task. */
export class ChatReads {
  private windows=new Map<string,{at:number;scope:string;window:ReadWindow}>();
  constructor(private now:()=>number=Date.now){}
  window(fence:string|undefined,start=false,scope:string|null=''){
    if(!fence)return undefined;
    // Concurrent active tasks have no unique attribution. Forget the old
    // window as well, so ending one task cannot resurrect a stale proof.
    if(scope===null){this.windows.delete(fence);return undefined;}
    const now=this.now();
    const old=this.windows.get(fence);
    const window=!start&&old&&old.scope===scope&&old.at>now-lifetime?old.window:new ReadWindow(this.now);
    this.windows.delete(fence);
    this.windows.set(fence,{at:now,scope,window});
    if(this.windows.size>128)this.windows.delete(this.windows.keys().next().value!);
    return window;
  }
}

export const WORK_LINK_HINT='When saving a distinct lesson informed by an original you read, consider related[] with its memoryId, expectedUpdatedAt, score, reason and applicable context. Skip uncertain links.';
