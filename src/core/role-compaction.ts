/** Latest host handoff only. Host text is untrusted role-private working state.
 * Never put it in the memory graph, a task, checkpoint history or an MCP receipt. */
import {randomUUID} from 'node:crypto';
import type {Database} from 'sqlite';
import {z} from 'zod';
import type {GraphMemory} from './graph-memory.js';
import type {TrustedCallContext} from './trust.js';
import {MindPondError} from './errors.js';
import {digest} from './growth.js';
import {localText} from './usage-context.js';
import {recordingPolicy} from './task-recording.js';
import {projectNote,projectStamp} from './project-context.js';
import {memoryAccess,type MemoryAuthority} from './memory-access.js';

const source=z.enum(['opencode','codex']);
export const hostCompactionSchema=z.discriminatedUnion('phase',[
  z.object({phase:z.literal('begin'),source}).strict(),
  z.object({phase:z.literal('complete'),source,ticket:z.string().uuid(),
    text:z.string().max(24000).optional(),excerpt:z.literal(true).optional(),filtered:z.literal(true).optional()}).strict(),
  z.object({phase:z.literal('cancel'),source,ticket:z.string().uuid()}).strict()
]);
type Request=z.infer<typeof hostCompactionSchema>;
type Host=Request['source'];
type Room={id:string;state:string;seats?:{id:string;revision:number}[]};
type CurrentTask={uid:string;scope:string;revision:number;definition:number};
type Binding={id:string;epoch:number};
type Run={uid:string;id:string;revision:number;segment:number;state:string};
const sequence=z.number().int().nonnegative().safe();
const pendingFence=z.object({guard:z.string(),mail:sequence,office:sequence,projects:z.string().optional()});
type Anchor=Pick<z.infer<typeof pendingFence>,'mail'|'office'>;
type Pointer={seq:number;id:string};
type Check={tool:string;arguments:Record<string,string>};
export type CompactUpdates={check:Check[];more?:{tool:'memory_resume';arguments:{cursor:string}}};
type Saved={
  source:Host;recordedAt:number;text:string;excerpt?:true;
  binding:string;epoch:number;access:string;task:CurrentTask|null;
  anchor?:Anchor;projects?:string;
};
interface State {
  version:string;status:string;updated_at:number;source:Host;saved:string|null;
  ticket:string|null;fence:string|null;
}
const pendingMs=30*60*1000;
const refused=()=>new MindPondError('scope_denied','Host compaction requires a current native role binding.');
const conflict=()=>new MindPondError('stale_version','Compaction superseded. Keep the current working state.');

export const compactionTables=`
CREATE TABLE IF NOT EXISTS role_compaction(
 role_id TEXT PRIMARY KEY REFERENCES character_roles(id) ON DELETE CASCADE,
 version TEXT NOT NULL, source TEXT NOT NULL, status TEXT NOT NULL, updated_at INTEGER NOT NULL,
 ticket TEXT, fence TEXT, saved TEXT
);
CREATE TRIGGER IF NOT EXISTS compact_forget_transfer AFTER UPDATE OF principal,state ON character_roles
WHEN OLD.principal<>NEW.principal OR NEW.state<>'active' BEGIN
 DELETE FROM role_compaction WHERE role_id=OLD.id;
END;
`;

export class RoleCompaction {
  constructor(private db:Database,private graph:GraphMemory,private clock:()=>number){}
  private read(role:string){
    return this.db.get<State>('SELECT * FROM role_compaction WHERE role_id=?',[role]);
  }
  // A rebind closes runs. Recover by the stable task identity, never by the old
  // connection or the newest task's title. Ambiguous work isn't safe to attach.
  private async tasks(role:string){
    return this.db.all<CurrentTask[]>(`
      SELECT r.uid,t.scope,t.revision,r.revision definition FROM role_continuity_tasks t
      JOIN task_registry r ON r.role_id=t.role_id AND r.task_id=t.id
      WHERE t.role_id=? AND t.status='doing' AND t.archived_at IS NULL
      UNION ALL
      SELECT r.uid,g.office_id,g.revision,r.revision FROM office_guided_tasks g JOIN task_registry r ON r.guided_id=g.id
      WHERE g.owner_id=? AND g.status='working' LIMIT 2`,[role,role]);
  }
  private async scope(role:string,rooms:Room[],origin:Binding){
    const policy=await recordingPolicy(this.db);
    if(policy.mode==='off')return {skip:'disabled'} as const;
    if(await this.db.get("SELECT 1 FROM office_control_requests WHERE role_id=? AND state='requested'",[role]))
      return {skip:'paused'} as const;
    const tasks=await this.tasks(role);
    const task=tasks.length?tasks[0]:null;
    if(tasks.length>1)return {skip:'ambiguous'} as const;
    if(task?.scope&&!rooms.some(o=>o.id===task.scope&&o.state==='active'))return {skip:'restricted'} as const;
    // A human handoff or one made during the originating binding takes
    // precedence. Older chats' checkpoints remain intact as the formal record.
    // Don't infer absence from a page that filtered out hidden evidence.
    const checkpoints=await this.db.all(`SELECT scope,revision,binding_id,binding_epoch FROM role_continuity_checkpoints
      WHERE role_id=? AND (? IS NULL OR scope IN ('',?)) ORDER BY scope`,[role,task?.scope??null,task?.scope??null]);
    if(checkpoints.some(c=>!c.binding_id||c.binding_id===origin.id&&c.binding_epoch===origin.epoch))
      return {skip:'explicit'} as const;
    const runs=await this.db.all<Run[]>(`SELECT uid,id,revision,segment,state FROM task_runs
      WHERE role_id=? AND state<>'closed' LIMIT 2`,[role]);
    if(runs.some(r=>r.state==='paused'))return {skip:'paused'} as const;
    if(runs.length>1||runs.length&&runs[0].uid!==task?.uid)return {skip:'ambiguous'} as const;
    // Unbinding closes the run but does not start a new attempt. A retry does.
    // Without a focused task, invalidate a handoff when work starts and ends
    // between reads, even if the role appears idle again.
    const activity=task?await this.db.get('SELECT id,segment FROM task_runs WHERE uid=? ORDER BY attempt DESC LIMIT 1',[task.uid])
      :await this.db.get(`SELECT (SELECT SUM(revision) FROM role_continuity_tasks WHERE role_id=?) private,
        (SELECT SUM(revision) FROM office_guided_tasks WHERE owner_id=?) guided`,[role,role]);
    const seats=rooms.map(o=>[o.id,o.state,o.seats?.map(s=>s.id)]);
    return {task,runs,access:digest([seats,policy.revision,checkpoints,activity??null])};
  }
  /** Called inside the same serialized write as validation and ticket consumption. */
  async receive(actor:TrustedCallContext,role:string,input:Request){
    const binding=await this.graph.memoryOwners.roleBinding(role);
    if(!binding||actor.runtimeMode!==input.source+'_metadata'||!actor.nativeChatId||
       binding.principal!==actor.principal||binding.connector_id!==actor.agentId||binding.runtime_id!==actor.runtimeId||
       binding.id!==actor.roleBindingId||binding.epoch!==actor.roleBindingEpoch||
       !await this.graph.offices.agentAuthority(actor)||
       !await this.db.get('SELECT 1 FROM office_agents WHERE id=? AND host=?',[actor.agentId,input.source]))throw refused();
    const now=this.clock(),prev=await this.read(role);
    if(input.phase!=='begin'&&(prev?.ticket!==input.ticket||prev.source!==input.source))throw conflict();
    const persist=async(status:string,ticket?:string,fence?:string,saved?:Saved)=>{
      await this.db.run(`INSERT INTO role_compaction(role_id,version,source,status,updated_at,ticket,fence,saved)
        VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(role_id) DO UPDATE SET version=excluded.version,source=excluded.source,
        status=excluded.status,updated_at=excluded.updated_at,ticket=excluded.ticket,fence=excluded.fence,saved=excluded.saved`,
        [role,randomUUID(),input.source,status,now,ticket??null,fence??null,saved?JSON.stringify(saved):prev?.saved??null]);
      return {status,...(ticket?{ticket}:{})};
    };
    if(input.phase==='cancel')return persist('cancelled');
    const rooms=await memoryAccess(this.graph,{kind:'agent',id:role},actor).offices();
    const scope=await this.scope(role,rooms,binding);
    if(scope.skip)return persist(scope.skip);
    const guard=digest([binding.id,binding.epoch,actor.credentialId,scope,rooms]);
    if(input.phase==='begin'){
      // Capture durable positions before the host starts summarising. Events can
      // arrive while it is working, even within the same clock tick.
      const anchor=await this.db.get<Anchor>(`SELECT
        COALESCE((SELECT MAX(seq) FROM role_messages WHERE recipient=?),0) mail,
        COALESCE((SELECT MAX(seq) FROM office_events WHERE office_id=?),0) office`,[role,scope.task?.scope||null]);
      const projects=await projectStamp(this.db,role,rooms.map(o=>o.id));
      return persist('pending',randomUUID(),JSON.stringify({guard,...anchor,projects}));
    }
    if(!prev||!prev.fence||now<prev.updated_at||now-prev.updated_at>pendingMs)return persist('changed');
    // An older in-flight ticket has no reliable positions. Don't guess them.
    const fence=prev.fence.startsWith('{')?pendingFence.parse(JSON.parse(prev.fence)):undefined;
    if((fence?.guard??prev.fence)!==guard)return persist('changed');
    const text=input.text?.trim();
    if(input.filtered)return persist('filtered');
    if(!text)return persist('unavailable');
    if(text==='〔已隐藏疑似凭据〕'||localText(text,24000)!==text||Buffer.byteLength(text)>24000)return persist('filtered');
    return persist('saved',undefined,undefined,{access:scope.access,task:scope.task,binding:binding.id,epoch:binding.epoch,recordedAt:now,source:input.source,text,
      ...(fence?{anchor:{mail:fence.mail,office:fence.office},projects:fence.projects}:{}),...(input.excerpt?{excerpt:true}:{})});
  }
  async clear(role:string,version:string){
    const changed=await this.db.run('DELETE FROM role_compaction WHERE role_id=? AND version=?',[role,version]);
    if(!changed.changes)throw conflict();
    return {cleared:true};
  }
  /** Navigation only. Never copy a message, material or arbitrary event text
   * into the role summary. Reading an original requires its own Office grant.
   * The three feeds are independently bounded so a busy room cannot hide mail. */
  private async updates(role:string,saved:Saved,version:string,binding:Binding,cursor?:string,budget=2048):Promise<CompactUpdates|undefined>{
    if(!saved.anchor)return;
    const room=saved.task?.scope||'';
    const encode=(before:number[])=>'changes.'+before.join('.')+'.'+digest([role,version,binding.id,binding.epoch,before]);
    let upper=[Number.MAX_SAFE_INTEGER,Number.MAX_SAFE_INTEGER,Number.MAX_SAFE_INTEGER];
    if(cursor){
      upper=cursor.split('.').slice(1,4).map(Number);
      if(upper.length!==3||upper.some(n=>!Number.isSafeInteger(n)||n<0)||encode(upper)!==cursor)throw conflict();
    }
    // One pointer per source on activation. When a reader explicitly continues,
    // fit several more pointers in one page without repeating the old summary.
    const limit=cursor?16:1;
    const feeds:{rows:Pointer[];pointers:Check[];position:number}[]=[];
    const take=(feed:number,rows:Pointer[],tool:string,args:(id:string)=>Record<string,string>)=>{
      feeds[feed]={rows,pointers:rows.map(row=>({tool,arguments:args(row.id)})),position:0};
    };
    // A message already archived by the previous chat can still contradict
    // the summary. Never take, acknowledge, or move a mailbox cursor here.
    if(upper[0])take(0,await this.db.all<Pointer[]>(`SELECT id,seq FROM role_messages
      WHERE recipient=? AND COALESCE(office_id,'')=? AND seq>? AND seq<? ORDER BY seq DESC LIMIT ?`,
      [role,room,saved.anchor.mail,upper[0],limit+1]),'office_message',messageId=>({action:'get',messageId}));
    if(room&&upper[1])take(1,await this.db.all<Pointer[]>(`SELECT e.seq,m.id FROM office_events e
      JOIN office_materials m ON m.id=json_extract(e.body,'$.materialId') AND m.office_id=e.office_id
      WHERE e.office_id=? AND e.seq>? AND e.seq<? AND e.kind='material_published' AND m.state='published'
      ORDER BY e.seq DESC LIMIT ?`,[room,saved.anchor.office,upper[1],limit+1]),
      'office_context',id=>({action:'materials',officeId:room,id}));
    if(room&&upper[2])take(2,await this.db.all<Pointer[]>(`SELECT e.seq,r.id FROM office_events e
      JOIN office_collaboration_records r ON r.id=json_extract(e.body,'$.recordId') AND r.office_id=e.office_id AND r.kind=e.kind
      WHERE e.office_id=? AND e.seq>? AND e.seq<? AND e.kind IN ('progress','handoff')
      ORDER BY e.seq DESC LIMIT ?`,[room,saved.anchor.office,upper[2],limit+1]),
      'office_context',id=>({action:'records',officeId:room,id}));
    const check:Check[]=[],next=[0,0,0];
    // Leave room for the response envelope and continuation token. The
    // continuity layer independently measures the exact final response.
    let remaining=Math.min(budget,4096)-384;
    for(let i=0;i<limit;i++)for(const [feed,items] of feeds.entries()){
      if(!items || i>=items.rows.length || items.position!==i)continue;
      const size=Buffer.byteLength(JSON.stringify(items.pointers[i]))+1;
      if(i>0&&size>remaining)continue;
      check.push(items.pointers[i]);
      items.position++;
      remaining-=size;
      next[feed]=items.rows[i+1]?items.rows[i].seq:0;
    }
    if(!check.length)return;
    const updates:CompactUpdates={check};
    if(next.some(Boolean))updates.more={tool:'memory_resume',arguments:{cursor:encode(next)}};
    return updates;
  }
  async fallback(role:string,authority:MemoryAuthority|undefined,human:boolean,options:{
    includeCompact?:boolean;projectHints?:boolean;cursor?:string;contextBudgetBytes?:number
  }={}){
    const {includeCompact:include,cursor,contextBudgetBytes:budget}=options;
    const state=await this.read(role);
    if(!state)return;
    const status=state.status==='pending'&&this.clock()-state.updated_at>pendingMs?'expired':state.status;
    const details=human?{version:state.version,status,lastEvent:state.updated_at,lastSource:state.source}:undefined;
    if(!state.saved)return details;
    const saved:Saved=JSON.parse(state.saved);
    const info={source:saved.source,recordedAt:saved.recordedAt,unverified:true,...(saved.excerpt?{excerpt:true}:{})};
    if(!human){
      const rooms=await memoryAccess(this.graph,{kind:'agent',id:role},authority).offices();
      const scope=await this.scope(role,rooms,{id:saved.binding,epoch:saved.epoch});
      if(scope.skip||scope.access!==saved.access||digest(scope.task)!==digest(saved.task))return;
      const binding=await this.graph.memoryOwners.roleBinding(role);
      if(!binding)return;
      const updates=await this.updates(role,saved,state.version,binding,cursor,budget);
      if(cursor)return updates?{updates}:undefined;
      // A project publication may be unrelated. Only inspect the prior
      // reads when the caller explicitly asks for project references.
      const change=options.projectHints?await projectNote(this.db,role,rooms.map(o=>o.id),saved):{};
      // The originating chat already has the host text, not necessarily
      // corrections that arrived while the host was summarising or later.
      if(binding.id===saved.binding&&!include)return {...info,...change,sameChat:true,
        read:'memory_resume(includeCompact=true)',...(updates?{updates}:{})};
      // A chat ID is local to its host. Only the native chat recorded for the
      // active binding can establish a switch, never a tool argument or label.
      const target=binding.id!==saved.binding&&await this.db.get<{source:Host}>(`SELECT source FROM role_chat_sessions
        WHERE runtime_id=? AND connector_id=? AND principal=? AND source IN ('codex','opencode')`,
        [binding.runtime_id,binding.connector_id,binding.principal]);
      return {...info,...change,...(target&&target.source!==saved.source?{crossHost:true}:{}),
        ...(updates?{updates}:{}),text:saved.text};
    }
    return {...details,...info,text:saved.text};
  }
}
