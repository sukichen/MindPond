/** The online path selects reviewed sentences. Never send the prompt to a
 * completion service, create a summary or fall back to a fragment of a body. */
import type {Database} from 'sqlite';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {rankReminders} from './reminder-ranking.js';
import type {AnchorStore} from './anchors.js';
import {MindPondError} from './errors.js';

export const reminderOptions=z.object({
  roles:z.boolean(),offices:z.boolean(),human:z.boolean(),model:z.boolean(),
  limit:z.number().int().min(1).max(3),bytes:z.union([z.literal(384),z.literal(768),z.literal(1536)])
}).strict();
type Options=z.infer<typeof reminderOptions>;
const defaults:Options={roles:false,offices:false,human:false,model:false,limit:2,bytes:768};
const fromHints=` FROM memory_anchor_hints h
  JOIN memory_anchors a ON a.id=h.anchor_id JOIN nodes n ON n.id=a.memory_id
  WHERE n.domain_kind='personal' AND n.layer!='L0' AND n.dimension!='event' AND n.superseded_by IS NULL
  AND EXISTS(SELECT 1 FROM memory_memberships m WHERE m.memory_id=a.memory_id
    AND m.active=1 AND m.space_id=a.space_id AND m.memory_type=a.memory_type)`;
const live=fromHints+" AND h.approved=1 AND a.status='active'";
const stale=()=>new MindPondError('stale_version','设置或原文已变化，请刷新后重新核对。');
type Hit={id:string;memoryId:string;updatedAt:number;hint:string};
export class MemoryReminders {
  constructor(private db:Database,private anchors:AnchorStore,private write:<T>(work:()=>Promise<T>)=>Promise<T>){}
  async init(){
    await this.db.exec('CREATE TABLE IF NOT EXISTS memory_reminder_settings(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL,options TEXT NOT NULL)');
    await this.db.run('INSERT OR IGNORE INTO memory_reminder_settings VALUES(1,0,?)',[JSON.stringify(defaults)]);
  }
  async settings(){
    const row=(await this.db.get<{revision:number;options:string}>('SELECT * FROM memory_reminder_settings WHERE id=1'))!;
    return {revision:row.revision,options:reminderOptions.parse(JSON.parse(row.options))};
  }
  async configure(revision:number,settings:Options){
    return this.write(async()=>{
      const result=await this.db.run('UPDATE memory_reminder_settings SET options=?,revision=revision+1 WHERE revision=?',[JSON.stringify(reminderOptions.parse(settings)),revision]);
      if(!result.changes)throw stale();
      return this.settings();
    });
  }
  async page(filter:'pending'|'approved'|'stale',offset:number){
    const stats=await this.db.get(`SELECT COUNT(*) total,COUNT(CASE WHEN a.status!='active' THEN 1 END) stale,
      COUNT(CASE WHEN h.approved=1 AND a.status='active' THEN 1 END) approved,
      COUNT(CASE WHEN h.approved=0 AND a.status='active' THEN 1 END) pending`+fromHints);
    const rows=await this.db.all(`SELECT a.id,a.memory_id memoryId,a.text,a.basis,a.space_id spaceId,a.memory_type memoryType,
      h.hint,n.domain_id domainId`+fromHints+(filter==='stale'?" AND a.status!='active'":" AND a.status='active' AND h.approved="+(filter==='approved'?1:0))+
      ' ORDER BY a.rowid DESC LIMIT 12 OFFSET ?',[offset]);
    return {...await this.settings(),stats,rows};
  }
  async review(id:string,approved:boolean){
    await this.write(async()=>{
      const result=await this.db.run('UPDATE memory_anchor_hints SET approved=? WHERE anchor_id=? AND approved!=? AND anchor_id IN (SELECT a.id'+fromHints+" AND a.status='active')",[+approved,id,+approved]);
      if(!result.changes)throw stale();
      await this.db.run("INSERT INTO memory_action_log(ts,action,reason) VALUES(?,'reminder_review',?)",[Date.now(),JSON.stringify({id,approved})]);
    });
    return {approved};
  }
  // undefined = identified human. Role domains are supplied exclusively by
  // Memory access control; the first is the private namespace, followed by offices.
  async select(fence:string,domains:string[]|undefined,query?:string,expectedStamp?:string,refreshIds?:string[]) {
    const {revision,options:o}=await this.settings();
    const scopes=domains?.filter((_,i)=>i===0?o.roles:o.offices);
    const stamp=createHash('sha256').update(JSON.stringify([fence,scopes,revision])).digest('hex');
    const silent={enabled:false,hints:[]};
    if(!(scopes?scopes.length:o.human))return silent;
    const permitted=live+(scopes?' AND n.domain_id IN (SELECT value FROM json_each(?))':'');
    const args=scopes?[JSON.stringify(scopes)]:[];
    if(query===undefined&&!refreshIds){
      if(!await this.db.get('SELECT 1'+permitted+' LIMIT 1',args))return silent;
      return {enabled:true,stamp,bytes:o.bytes,hints:[]};
    }
    if(stamp!==expectedStamp)return silent;
    let ranked:string[];
    if(refreshIds){
      // Tool follow-up: never resend the user query or reuse cached hint text.
      if(query!==undefined||!refreshIds.length||refreshIds.length>o.limit)return silent;
      ranked=refreshIds;
    }else{
      if(!query||query.trim().length<4)return silent;
      const entries=await this.db.all<{id:string;text:string;hint:string}[]>('SELECT a.id,a.text,h.hint'+permitted,args);
      const allowed=new Set(entries.map(row=>row.id));
      const rows=(await this.anchors.candidates()).filter(x=>allowed.has(x.id));
      const hits=await this.anchors.search(query,rows,0.3);
      ranked=rankReminders(query,entries,hits);
    }
    if(!ranked.length)return silent;
    const current=await this.db.all<Hit[]>('SELECT a.id,a.memory_id memoryId,n.updated_at updatedAt,h.hint'+permitted+
      ' AND a.id IN (SELECT value FROM json_each(?))',[...args,JSON.stringify(ranked)]);
    if((await this.settings()).revision!==revision)return silent;
    const hints:Hit[]=[];
    for(const id of ranked){
      const row=current.find(r=>r.id===id);
      if(!row||hints.some(h=>h.memoryId===row.memoryId||h.hint===row.hint))continue;
      hints.push(row);
      if(hints.length===o.limit)break;
    }
    return {enabled:true,stamp,bytes:o.bytes,hints};
  }
}
