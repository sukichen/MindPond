import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod';
import type {Database} from 'sqlite';
import type {TrustedCallContext} from './trust.js';
import type {GraphMemory} from './graph-memory.js';
import {MindPondError} from './errors.js';
import {contextJoin,localText} from './usage-context.js';
import {memoryAccess} from './memory-access.js';
import {initKnowledge} from './insights-knowledge-schema.js';
import {visibleProjects} from './project-context.js';
import {cloneChanges} from './insights-knowledge-clones.js';
import {fieldObservation,policyFor,repeatThreshold} from './knowledge-policy.js';
import {endorse} from './knowledge-review-store.js';
import {selfProfile,profileShape} from './role-profile-review.js';
import {currentImpact,impactOptions} from './usage-impact.js';

const words=new Intl.Segmenter('und',{granularity:'word'});
const id=z.string().trim().min(1).max(180),rev=z.number().int().nonnegative();
const assetKind=z.enum(['memory','skill','knowledge','rule','prompt','case']);
export const knowledgeShape={
  action:z.enum(['spaces','list','get','save','withdraw','link','unlink','feedback','observe','policy','review_status','profile','propose_profile','withdraw_profile']),
  ...profileShape,
  observation:fieldObservation.optional(),general:z.boolean().optional(),
  space:id.optional(),id:id.optional(),kind:assetKind.optional(),version:rev.optional(),expectedRevision:rev.optional(),
  title:z.string().trim().min(1).max(160).optional(),body:z.string().max(131072).optional(),
  query:id.optional(),otherId:id.optional(),afterId:id.optional(),offset:rev.optional(),
  feedback:z.enum(['used','rejected','unassessed']).optional(),key:id.optional()
};
const input=z.object({...knowledgeShape,action:z.enum([...knowledgeShape.action.options,'create','grant','activity','effects','inventory','verify','preview','sync','promote']),
  roleId:z.string().uuid().optional(),level:z.enum(['read','contribute','maintain','none']).optional(),
  fingerprint:z.string().length(64).optional(),uid:id.optional(),runId:id.optional(),approved:z.literal(true).optional(),
  selected:z.array(z.string().uuid()).max(100).optional(),onClaim:z.boolean().optional()
}).strict();
type Input=z.infer<typeof input>;
type Row=Record<string,any>;
type Grant={space:string;title:string;level:string};
type Access=ReturnType<typeof memoryAccess>;
type Chat={access:Access;guard:()=>Promise<void>};
type Asset={id:string;version:number;space:string;kind:string;sha256:string};
export type KnowledgeSignal=Chat & {stage:'recalled'|'expanded'|'delivered'|'feedback'|'selected';
  ids:string[];key:string;bytes?:number;receiptRun?:string;
  versions?:Map<string,number>;binding?:string;hints?:{id:string;memoryId:string;hint:string}[]};
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
function bad(message:string):never{throw new MindPondError('invalid_input',message);}
function denied():never{throw new MindPondError('scope_denied','This scope or action is unavailable. Check the current role and space grant.');}
function missing():never{throw new MindPondError('not_found','No accessible publication at that version. Check the space, asset and current grant.');}
function stale():never{throw new MindPondError('stale_version','Reload this publication or permission before changing it.');}

export class KnowledgeInsights {
  constructor(private db:Database,private graph:GraphMemory,private write:<T>(fn:()=>Promise<T>)=>Promise<T>,private clock=Date.now){}
  async init(){await this.write(()=>initKnowledge(this.db));}

  private async offices(access:Access){
    if(access.owner.kind!=='agent')denied();
    return (await access.offices()).filter(o=>o.state==='active'||o.state==='paused');
  }

  private async spaces(access?:Access){
    const result=new Map<string,Grant>();
    const add=(space:string,title:string,level='maintain')=>result.set(space,{space,title,level});
    if(!access){
      for(const r of await this.db.all("SELECT id,name FROM character_roles WHERE state='active' ORDER BY name"))add('role:'+r.id,r.name);
      for(const r of await this.db.all("SELECT id,title FROM offices WHERE state IN ('active','paused') ORDER BY title"))add('office:'+r.id,r.title);
      for(const r of await this.db.all("SELECT id,title FROM office_projects WHERE enabled=1"))add('project:'+r.id,r.title);
      for(const r of await this.db.all("SELECT id,title FROM knowledge_shared"))add('shared:'+r.id,r.title);
    }else{
      const offices=await this.offices(access);
      const role=await this.graph.memoryOwners.role(access.owner.id);
      add('role:'+role.id,role.name);
      for(const o of offices)add('office:'+o.id,o.title,o.state==='active'?'contribute':'read');
      const shared=await this.db.all(`SELECT a.space,a.level,s.title FROM knowledge_acl a
        JOIN knowledge_shared s ON a.space='shared:'||s.id
        WHERE a.role_id=? AND a.level<>'none'`,[role.id]);
      const projects=await visibleProjects(this.db,role.id,offices.map(o=>o.id));
      for(const r of [...projects,...shared])add(r.space,r.title,r.level);
    }
    return result;
  }
  private async active(roleId:string){
    const rows=await this.db.all(`SELECT r.id,r.binding_id||':'||r.binding_epoch fence
      FROM task_runs r JOIN task_recording_policy t ON t.revision=r.policy_revision AND t.mode='deep'
      JOIN role_bindings b ON b.id=r.binding_id AND b.epoch=r.binding_epoch AND b.role_id=r.role_id AND b.state='active'
      WHERE r.state='active' AND r.role_id=? LIMIT 2`,[roleId]);
    return rows.length===1?rows[0]:null;
  }
  private async event(run:string,asset:Asset,stage:string,source:string,key:string,bytes?:number,expandedReceipt=false){
    const receipt=stage==='recalled'||expandedReceipt;
    await this.db.run('INSERT OR IGNORE INTO knowledge_events VALUES(?,?,?,?,?,?,?,?,?,?,?)',
      [run,asset.space,asset.kind,asset.id,asset.version,asset.sha256,stage,source,receipt?key:hash(key),bytes??null,this.clock()]);
  }

  /** Internal observations never accept client-selected actors, run IDs or domains. */
  async observe(signal:KnowledgeSignal){
    if(signal.access.owner.kind!=='agent')denied();
    const roleId=signal.access.owner.id;
    const observed=signal.ids.length?await this.active(roleId):null;
    if(!observed)return false;
    return this.write(async()=>{
      await signal.guard();
      const run=await this.active(roleId);
      if(!run||run.id!==observed.id||signal.binding&&run.fence!==signal.binding)return false;
      if(signal.receiptRun&&signal.receiptRun!==run.id)return false;
      const offices=await this.offices(signal.access);
      const rows=await this.db.all(`SELECT n.id,n.updated_at version,n.content,
          CASE WHEN r.role_id IS NOT NULL THEN 'role:'||r.role_id ELSE 'office:'||o.office_id END space
        FROM nodes n LEFT JOIN memory_role_namespaces r ON r.domain_id=n.domain_id
          LEFT JOIN memory_office_namespaces o ON o.domain_id=n.domain_id
        WHERE n.id IN (SELECT value FROM json_each(?)) AND n.domain_kind='personal'
        AND (r.role_id=? OR o.office_id IN (SELECT value FROM json_each(?)))`,
        [JSON.stringify(signal.ids.slice(0,500)),roleId,JSON.stringify(offices.map(o=>o.id))]);
      let count=0;
      for(const r of rows){
        if(signal.versions&&signal.versions.get(r.id)!==r.version)continue;
        const hint=signal.hints?.find(h=>h.memoryId===r.id);
        if(signal.stage==='selected'||signal.stage==='delivered'){
          if(!hint||!await this.db.get(`SELECT 1 FROM memory_anchor_hints h JOIN memory_anchors a ON a.id=h.anchor_id
            WHERE a.memory_id=? AND a.status='active' AND h.anchor_id=? AND h.approved=1 AND h.hint=?`,[r.id,hint.id,hint.hint]))continue;
        }
        const asset=hint?{space:r.space,kind:'hint',id:hint.id,version:r.version,sha256:hash(hint.hint)}:
          {space:r.space,kind:'native',id:r.id,version:r.version,sha256:hash(r.content)};
        if(signal.stage==='delivered'&&!await this.db.get(`SELECT 1 FROM knowledge_events WHERE run_id=? AND asset=?
          AND stage='selected' AND receipt=? AND revision=? AND fingerprint=?`,[run.id,asset.id,hash(signal.key),r.version,asset.sha256]))continue;
        await this.event(run.id,asset,signal.stage,signal.stage==='delivered'?'host_report':'memory',signal.key,
          hint?Buffer.byteLength(hint.hint):signal.bytes,signal.stage==='expanded'&&signal.receiptRun===run.id);
        count++;
      }
      return count>0;
    });
  }

  /** Give the normal task path an entrance to reviewed guidance. No inferred
   * project, body injection or implicit execution of text from the library. */
  async brief(chat:Chat,task:string,officeId?:string){
    await chat.guard();
    const space=officeId?'office:'+officeId:'role:'+chat.access.owner.id;
    if(!(await this.spaces(chat.access)).has(space))denied();
    const tokens=[...new Set(Array.from(words.segment(task.toLowerCase()))
      .filter(s=>s.isWordLike&&s.segment.length>=2).map(s=>s.segment))].slice(0,24);
    const available=await this.db.all(`SELECT a.id,a.kind,v.title,v.revision version,count(*) OVER() total,
      (SELECT count(*) FROM json_each(?) WHERE instr(lower(v.title),value)>0) matches
      FROM knowledge_endorsements e JOIN knowledge_assets a ON a.id=e.asset AND a.active=1 AND a.revision=e.revision
        JOIN knowledge_versions v ON v.asset=e.asset AND v.revision=e.revision
      WHERE a.space=? AND a.kind IN ('skill','knowledge','rule')
      ORDER BY matches DESC,a.kind='rule' DESC,e.at DESC,a.id LIMIT 12`,[JSON.stringify(tokens),space]);
    if(!available.length)return;
    const entries=[];
    for(const row of available){
      const {id,kind,title,version}=row;
      const entry={id,kind,title,version};
      if(Buffer.byteLength(JSON.stringify([...entries,entry]))>1200)break;
      entries.push(entry);
    }
    await chat.guard();
    return {space,entries,total:available[0].total,
      nextAction:'Use memory_action → memory_knowledge get with space, id, version. Check conditions, sources and exceptions. Use list with general:true for all reviewed entries.'};
  }

  /** No role identity is parsed from an MCP argument. The web caller supplies
   * only its authenticated management context. */
  async run(value:unknown,ctx?:TrustedCallContext,chat?:Chat):Promise<Row>{
    const i=input.parse(value);
    return this.write(async()=>{
      // Only an internal review decision supplies both the operator context
      // and the original submitter. Neither can be selected by an MCP argument.
      const human=ctx?.operator===true&&ctx.expiresAt>this.clock();
      if(ctx&&!human)denied();
      if(chat){await chat.guard();z.object(knowledgeShape).strict().parse(value);}
      else if(!ctx?.operator||!(ctx.expiresAt>this.clock()))denied();
      if(['profile','propose_profile','withdraw_profile'].includes(i.action)){
        if(!chat||human)denied();
        return selfProfile(this.db,this.graph,chat,i,this.clock());
      }
      if(i.base!==undefined||i.profile!==undefined)bad('Profile fields belong to a self-profile request.');
      const spaces=await this.spaces(chat?.access);
      const actor=chat?.access.owner.id??'human';
      if(i.action==='spaces'){
        const all=[...spaces.values()];
        if(!chat)return {spaces:all,grants:await this.db.all('SELECT space,role_id roleId,level,revision FROM knowledge_acl'),
          clones:await this.db.all(`SELECT c.role_id roleId,c.parent_id parentId,c.revision,r.name,f.returned_at returnedAt
            FROM role_clones c JOIN character_roles r ON r.id=c.role_id LEFT JOIN role_clone_returns f ON f.role_id=c.role_id
            WHERE f.archived_at IS NULL AND (c.state='active' OR (c.state='revoked' AND f.report_id IS NOT NULL))`)};
        const page=all.filter(s=>s.space>(i.afterId??'')).sort((a,b)=>a.space<b.space?-1:1);
        return {spaces:page.slice(0,30),nextAfterId:page.length>30?page[29].space:null};
      }
      if(!chat&&i.action==='create'){
        if(!i.title)bad('Supply a title for this shared space.');
        const id=randomUUID();
        await this.db.run('INSERT INTO knowledge_shared VALUES(?,?)',[id,i.title]);
        return {space:'shared:'+id};
      }
      if(!chat&&['preview','sync','promote'].includes(i.action)){
        if(!i.roleId)bad('Select an active clone.');
        return cloneChanges(this.db,this.graph,{...i,roleId:i.roleId},this.clock());
      }
      if(!chat&&i.action==='activity'){
        if(i.space&&!spaces.has(i.space))denied();
        return this.effects(i,i.space,ctx!,spaces);
      }
      const space=i.space??'role:'+actor,scope=spaces.get(space);
      if(!scope)denied();
      if(i.action==='policy')return policyFor(space);
      if(i.action==='observe'){
        if(!chat||scope.level==='read')denied();
        if(!i.observation||!i.key)bad('Provide an observation and a stable key.');
        return this.graph.knowledgeReview.observe(space,i.observation,i.key,chat);
      }
      if(i.action==='review_status'){
        if(!chat||!i.id)denied();
        return this.graph.knowledgeReview.status(space,i.id,chat);
      }
      if(!chat&&i.action==='grant'){
        if(!/^(shared|project):/.test(space)||!i.roleId||!i.level||!spaces.has('role:'+i.roleId))
          bad('Choose an active role and an explicit project or shared grant.');
        const row=await this.db.get('SELECT revision FROM knowledge_acl WHERE space=? AND role_id=?',[space,i.roleId]);
        if((row?.revision??0)!==i.expectedRevision)stale();
        const revision=(row?.revision??0)+1;
        await this.db.run(`INSERT INTO knowledge_acl VALUES(?,?,?,?) ON CONFLICT(space,role_id)
          DO UPDATE SET level=excluded.level,revision=excluded.revision`,[space,i.roleId,i.level,revision]);
        return {space,roleId:i.roleId,level:i.level,revision};
      }
      if(i.action==='inventory')return this.inventory(i,space);
      if(i.action==='effects'||i.action==='verify')return this.effects(i,space,ctx!,spaces);
      if(i.action==='list'){
        const rows=await this.db.all(`SELECT a.id,a.kind,v.title,v.revision version,v.sha256,v.created_at at
          FROM knowledge_assets a JOIN knowledge_versions v ON v.asset=a.id AND v.revision=a.revision
          WHERE a.active=1 AND a.space=? AND a.id>? AND (? IS NULL OR a.kind=?)
          AND instr(lower(v.title||char(10)||v.body),lower(?))>0
          AND (?=0 OR EXISTS(SELECT 1 FROM knowledge_endorsements e WHERE e.asset=a.id AND e.revision=v.revision))
          ORDER BY a.id LIMIT 21`,[space,i.afterId??'',i.kind??null,i.kind??null,i.query??'',i.general?1:0]);
        const pins=chat&&!i.general&&space==='role:'+actor&&!i.afterId?await this.db.all(`SELECT a.id,a.kind,v.title,v.revision version,v.sha256
          FROM knowledge_pins p JOIN knowledge_assets a ON a.id=p.asset AND a.active=1
          JOIN knowledge_versions v ON v.asset=a.id AND v.revision=p.revision
          JOIN role_clones c ON c.role_id=p.role_id AND c.state='active' AND a.space='role:'||c.parent_id
          JOIN character_roles parent ON parent.id=c.parent_id AND parent.state='active'
          WHERE p.role_id=? AND (? IS NULL OR a.kind=?) AND instr(lower(v.title||char(10)||v.body),lower(?))>0
          ORDER BY a.id LIMIT 100`,[actor,i.kind??null,i.kind??null,i.query??'']):[];
        // Only an unfiltered first page can establish an empty library.
        // Do not infer that graph memory, drafts or other spaces are empty.
        const empty=chat&&!rows.length&&!pins.length&&!i.afterId&&!i.query&&!i.kind&&!i.general;
        const result={space,assets:rows.slice(0,20),nextAfterId:rows.length>20?rows[19].id:null,...(pins.length?{readOnlyPins:pins}:{})};
        if(!empty)return result;
        let coverage='No published items of any kind in this space. Graph memory, duties and drafts are separate.';
        if(scope.level!=='read'){
          coverage+=' For a requested publication use save with kind, title, body, expectedRevision=0.';
          if(!space.startsWith('shared:'))coverage+=' Use observe for unpublished notes.';
        }
        return {...result,coverage};
      }
      const current=i.id?await this.db.get('SELECT * FROM knowledge_assets WHERE id=? AND space=? AND active=1',[i.id,space]):null;
      // Authority follows the stored asset, including for withdraw/unlink.
      // A caller cannot downgrade an existing rule by naming a different kind.
      const governed=!!chat&&(i.general||await this.governed(space,current?.kind??i.kind,current));
      if(i.action==='save'){
        if(scope.level==='read'||current&&scope.level!=='maintain'&&current.creator!==actor)denied();
        if(i.id&&!current)missing();
        if(!i.kind||!i.title||!i.body?.trim()||Buffer.byteLength(i.body)>131072||i.body.includes('\0'))
          bad('Supply kind, title and up to 128 KiB of plain text or Markdown.');
        if(current&&current.kind!==i.kind)bad('The asset kind is immutable.');
        if(i.kind==='memory'&&!/^(project|shared):/.test(space))bad('Use memory_save for private and office graph memories.');
        if(chat&&!human&&governed){
          if(i.kind==='rule'&&space.startsWith('role:'))bad('Use the assigned memory_curator to cite repeated positive outcomes for a role rule. Save a conditional private skill first.');
          const {id,kind,title,body,expectedRevision,general,key}=i;
          return this.graph.knowledgeReview.propose(space,{action:'save',space,id,kind,title,body,expectedRevision,general,key},chat,current?.revision??0);
        }
        if((current?.revision??0)!==i.expectedRevision)stale();
        const version=(current?.revision??0)+1,asset=i.id??randomUUID(),sha256=hash(i.body);
        await this.db.run(`INSERT INTO knowledge_assets VALUES(?,?,?,?,?,1) ON CONFLICT(id)
          DO UPDATE SET revision=excluded.revision`,[asset,space,i.kind,actor,version]);
        await this.db.run('INSERT INTO knowledge_versions VALUES(?,?,?,?,?,?,?)',[asset,version,i.title,i.body,sha256,actor,this.clock()]);
        if(human&&!chat&&!space.startsWith('shared:'))await endorse(this.db,asset,version,this.clock(),null);
        return {space,id:asset,version,sha256};
      }
      if(i.action==='get'||i.action==='feedback'){
        const pin=!current&&chat&&space==='role:'+actor?await this.db.get(`SELECT p.revision,a.kind FROM knowledge_pins p
          JOIN knowledge_assets a ON a.id=p.asset AND a.active=1
          JOIN role_clones c ON c.role_id=p.role_id AND c.state='active' AND a.space='role:'||c.parent_id
          JOIN character_roles parent ON parent.id=c.parent_id AND parent.state='active'
          WHERE p.role_id=? AND p.asset=?`,[actor,i.id??'']):null;
        if(!current&&!pin||pin&&i.version!==undefined&&i.version!==pin.revision)missing();
        if(i.offset&&!i.version)bad('Pin the version before reading another page.');
        const version=i.version??(current??pin).revision;
        const row=await this.db.get(`SELECT v.*,e.at reviewedAt FROM knowledge_versions v
          LEFT JOIN knowledge_endorsements e ON e.asset=v.asset AND e.revision=v.revision
          WHERE v.asset=? AND v.revision=?`,[i.id,version]);
        if(!row)missing();
        const asset={space,id:row.asset,kind:(current??pin).kind,sha256:row.sha256,version:row.revision};
        const run=chat?await this.active(actor):null;
        if(i.action==='feedback'){
          if(!run||!i.feedback||!i.key||!i.version)bad('Feedback needs deep recording, one active task, version, feedback and key.');
          await this.event(run.id,asset,i.feedback,'role_report',i.key);
          return {recorded:true};
        }
        const offset=i.offset??0;
        if(offset>row.body.length)bad('Offset exceeds content length.');
        let end=offset+6000;
        if(end<row.body.length&&/[\uD800-\uDBFF]/.test(row.body[end-1]))end--;
        const body=row.body.slice(offset,end);
        if(run&&!offset)await this.event(run.id,asset,'expanded','library',randomUUID(),Buffer.byteLength(body));
        return {...asset,title:row.title,body,nextOffset:end<row.body.length?end:null,
          ...(row.reviewedAt!=null?{reviewedAt:row.reviewedAt}:{}),
          ...(pin?{readOnly:true}:{links:await this.links(row.asset,spaces)})};
      }
      if(!current)missing();
      if(scope.level!=='maintain'||governed)denied();
      if(i.expectedRevision!==current.revision)stale();
      if(i.action==='withdraw'){
        // Withdrawal also removes incident links. Protect their other ends.
        if(chat){
          const peers=await this.db.all(`SELECT a.id,a.space,a.kind,a.revision FROM knowledge_links l JOIN knowledge_assets a
            ON a.id=CASE WHEN l.a=? THEN l.b ELSE l.a END WHERE l.a=? OR l.b=?`,[i.id,i.id,i.id]);
          for(const peer of peers)if(await this.governed(peer.space,peer.kind,peer))denied();
        }
        await this.db.run('UPDATE knowledge_assets SET active=0 WHERE id=?',[i.id]);
        await this.db.run('DELETE FROM knowledge_links WHERE a=? OR b=?',[i.id,i.id]);
        return {withdrawn:true};
      }
      if(!i.otherId||i.id===i.otherId)bad('Select two different publications.');
      const target=await this.db.get('SELECT id,space,kind,revision FROM knowledge_assets WHERE id=? AND active=1',[i.otherId]);
      if(!target||spaces.get(target.space)?.level!=='maintain')missing();
      if(chat&&space!==target.space)denied();
      if(chat&&await this.governed(target.space,target.kind,target))denied();
      const [a,b]=[i.id!,i.otherId].sort();
      if(i.action==='unlink')await this.db.run('DELETE FROM knowledge_links WHERE a=? AND b=?',[a,b]);
      else if(i.action==='link'){
        if(!await this.db.get('SELECT 1 FROM knowledge_links WHERE a=? AND b=?',[a,b])){
          for(const node of [a,b])if((await this.db.get('SELECT count(*) n FROM knowledge_links WHERE a=? OR b=?',[node,node])).n>=6)
            bad('No link slot available. Revise existing publication links first.');
          await this.db.run('INSERT INTO knowledge_links VALUES(?,?,?,?)',[a,b,actor,this.clock()]);
        }
      }else bad('Unsupported knowledge action.');
      return {links:await this.links(i.id!,spaces)};
    });
  }

  private async governed(space:string,kind:string|undefined,current?:{id:string;revision:number}){
    if(space.startsWith('office:')||space.startsWith('project:'))return true;
    if(kind==='rule'||kind==='prompt'||space.startsWith('shared:')&&(kind==='skill'||kind==='knowledge'))return true;
    return !!current&&this.requiresReview(space,current.id,current.revision);
  }

  private async requiresReview(space:string,id:string,version:number){
    return !!(await this.db.get('SELECT 1 FROM knowledge_endorsements WHERE asset=?',[id]))||
      (await this.db.get(`SELECT count(DISTINCT r.uid) n FROM knowledge_events e JOIN task_runs r ON r.id=e.run_id
        WHERE e.asset=? AND e.space=? AND e.revision=? AND e.stage='used' AND e.source='role_report'
        AND 'role:'||r.role_id=e.space`,[id,space,version])).n>=repeatThreshold;
  }

  private async links(id:string,spaces:Map<string,Grant>){
    const rows=await this.db.all(`SELECT a.id,a.space,a.kind,v.title,v.revision version,v.sha256 FROM knowledge_links l
      JOIN knowledge_assets a ON a.id=CASE WHEN l.a=? THEN l.b ELSE l.a END
      JOIN knowledge_versions v ON v.asset=a.id AND v.revision=a.revision WHERE a.active=1 AND (l.a=? OR l.b=?)`,[id,id,id]);
    return rows.filter(r=>spaces.has(r.space));
  }

  private async inventory(i:Input,space:string){
    const role=space.startsWith('role:'),id=space.slice(space.indexOf(':')+1);
    if(!role&&!space.startsWith('office:'))return {assets:[]};
    const rows=await this.db.all(`SELECT 'native:'||n.id cursor,n.id,'memory' kind,n.updated_at version,n.content,
          substr(n.content,1,64) title FROM nodes n JOIN ${role?'memory_role_namespaces':'memory_office_namespaces'} ns
          ON n.domain_id=ns.domain_id WHERE ns.${role?'role_id':'office_id'}=? AND n.domain_kind='personal'
          AND 'native:'||n.id>?
        UNION ALL SELECT 'script:'||id,id,'script',revision,content,filename FROM office_scripts
          WHERE ${role?'role_id':'office_id'}=? AND 'script:'||id>?
        ORDER BY cursor LIMIT 21`,[id,i.afterId??'',id,i.afterId??'']);
    const policy=!i.afterId?await this.db.get(role?
      'SELECT g.text content,r.revision version FROM role_working_guidance g JOIN character_roles r ON r.id=g.role_id WHERE g.role_id=?':
      'SELECT rules content,revision version FROM office_rule_policies WHERE office_id=?',[id]):null;
    const assets=rows.slice(0,20).map(({content,...meta})=>({...meta,sha256:hash(content),space}));
    if(policy)assets.unshift({kind:role?'prompt':'rule',id,version:policy.version,title:role?'角色提示':'办公室守则',sha256:hash(policy.content),space});
    return {assets,nextAfterId:rows.length>20?rows[19].cursor:null};
  }

  private async effects(i:Input,space:string|undefined,manager:TrustedCallContext,scopes:Map<string,Grant>){
    // Live management projection. Neither task titles, lookup handles nor
    // reasons enter stored performance reports, events or the MCP catalog.
    const recording=await this.db.get('SELECT mode,revision FROM task_recording_policy WHERE id=1');
    const rows=await this.db.all(`SELECT e.asset id,e.kind,e.revision version,e.fingerprint sha256,e.stage,e.source,e.bytes,e.run_id runId,
        e.space,r.uid,r.role_id roleId,e.created_at at,d.classification,
        t.title taskTitle,t.task_id taskId,t.guided_id guidedId,t.office_id officeId,t.status taskStatus,paired.version delivery,
        (SELECT max(last.version) FROM task_deliveries last WHERE last.uid=t.uid) latestVersion,
        (SELECT a.verdict FROM task_assessments a WHERE a.uid=r.uid AND a.version=paired.version
          ORDER BY a.revision DESC LIMIT 1) deliveryVerdict,
        CASE WHEN x.focus->>'uid'=r.uid AND x.focus->>'runId'=e.run_id THEN c.recall_id END recallId,
        fback.reason usageReason,u.marks usageMarks,
        CASE WHEN fback.memory_id IS NOT NULL AND x.seq IS NOT NULL THEN (
          SELECT o.value->>'context' FROM memory_use_reports mr,json_each(mr.payload,'$.observations') o
          WHERE mr.recall_id=m.id AND o.value->>'memoryId'=fback.memory_id
            AND o.value->>'disposition'=fback.disposition AND o.value->>'context' IS NOT NULL
          ORDER BY mr.created_at DESC,mr.rowid DESC LIMIT 1) END usageSituation,
        (SELECT a.verdict FROM task_deliveries t LEFT JOIN task_assessments a USING(uid,version)
          WHERE t.uid=r.uid ORDER BY t.version DESC,a.revision DESC LIMIT 1) verdict,
        coalesce(v.title,h.hint,substr(n.content,1,64),s.filename,
          CASE WHEN g.role_id IS NOT NULL THEN '角色提示' WHEN f.office_id IS NOT NULL THEN '办公室守则' END) title,
        coalesce(v.sha256,CASE WHEN n.updated_at=e.revision THEN coalesce(h.hint,n.content) END,
          CASE WHEN s.revision=e.revision THEN s.sha256 ELSE json_extract(sv.record,'$.sha256') END,
          CASE WHEN g.role_id IS NOT NULL THEN g.text WHEN f.revision=e.revision THEN f.rules END) original
      FROM knowledge_events e JOIN task_runs r ON r.id=e.run_id
      JOIN task_recording_policy p ON p.mode='deep' AND p.revision=r.policy_revision
      JOIN task_current t ON t.uid=r.uid AND t.role_id=r.role_id
      LEFT JOIN task_definitions d ON d.uid=r.uid AND d.revision=t.revision
      LEFT JOIN knowledge_run_delivery pin ON pin.run_id=r.id
      LEFT JOIN task_deliveries paired ON paired.uid=r.uid AND paired.version=pin.version AND r.state='closed' AND r.event='submit'
      LEFT JOIN memory_recalls m ON e.kind='native' AND m.id=e.receipt AND m.host_id='agent:'||r.role_id
      LEFT JOIN memory_usage_items c ON c.recall_id=m.id
      ${contextJoin}
      LEFT JOIN memory_recall_feedback fback ON fback.recall_id=m.id AND fback.memory_id=e.asset
        AND fback.host_id=m.host_id AND fback.disposition=e.stage AND e.source='role_report'
      LEFT JOIN knowledge_assets k ON k.id=e.asset AND k.active=1 AND k.space=e.space
      LEFT JOIN knowledge_versions v ON v.asset=k.id AND v.revision=e.revision
      LEFT JOIN office_scripts s ON e.kind='script' AND s.id=e.asset
        AND (e.space='role:'||s.role_id OR e.space='office:'||s.office_id)
      LEFT JOIN knowledge_script_versions sv ON sv.script=s.id AND sv.revision=e.revision
      LEFT JOIN role_working_guidance g ON e.kind='guidance' AND g.role_id=e.asset AND e.space='role:'||g.role_id
      LEFT JOIN office_rule_policies f ON e.kind='policy' AND f.office_id=e.asset AND e.space='office:'||f.office_id
      LEFT JOIN memory_anchors a ON e.kind='hint' AND a.id=e.asset AND a.status='active'
      LEFT JOIN memory_anchor_hints h ON h.anchor_id=a.id AND h.approved=1
      LEFT JOIN nodes n ON ((e.kind='native' AND n.id=e.asset) OR (h.anchor_id IS NOT NULL AND n.id=a.memory_id))
        AND n.domain_kind='personal'
        AND n.domain_id IN (SELECT domain_id FROM memory_role_namespaces WHERE 'role:'||role_id=e.space
          UNION ALL SELECT domain_id FROM memory_office_namespaces WHERE 'office:'||office_id=e.space)
      LEFT JOIN memory_usage_impacts u ON u.seq=x.seq AND u.memory_id=n.id AND u.version=e.revision
        AND u.version=n.updated_at AND u.marks<>'{}' AND ${currentImpact}
      WHERE e.space IN (SELECT value FROM json_each(?)) AND (v.asset IS NOT NULL OR n.id IS NOT NULL OR s.id IS NOT NULL OR g.role_id IS NOT NULL OR f.office_id IS NOT NULL)
        AND (? IS NULL OR e.asset=?) AND (? IS NULL OR r.role_id=?) AND (? IS NULL OR r.uid=?)
      ORDER BY e.created_at DESC,e.rowid DESC LIMIT 201`,[JSON.stringify(space?[space]:[...scopes.keys()]),
      i.id??null,i.id??null,i.roleId??null,i.roleId??null,i.uid??null,i.uid??null]);
    const visible=[];
    const grants=new Map<string,Map<string,Grant>>();
    for(const row of rows){
      if(!grants.has(row.roleId)){
        const role=await this.db.get("SELECT 1 FROM character_roles WHERE id=? AND state='active'",[row.roleId]);
        grants.set(row.roleId,role?await this.spaces(memoryAccess(this.graph,{kind:'agent',id:row.roleId},manager)):new Map());
      }
      if(!grants.get(row.roleId)?.has(row.space))continue;
      const {original,taskId,guidedId,officeId,usageReason,usageSituation,usageMarks,recallId,...item}=row;
      item.taskTitle=localText(item.taskTitle,200);
      item.taskSource={kind:guidedId?'guided':'role',taskId:guidedId??taskId,officeId,roleId:item.roleId,expectedUid:item.uid};
      item.reproducible=!!original&&(['native','hint','guidance','policy'].includes(item.kind)?hash(original):original)===item.sha256;
      if(!item.reproducible)item.title=null;
      else if(recallId){
        item.recallId=recallId;
        item.reason=localText(usageReason,200);
        item.situation=localText(usageSituation,200);
        if(usageMarks)item.impacts=JSON.parse(usageMarks);
      }
      visible.push(item);
    }
    if(i.action==='verify'){
      const matching=visible.filter(r=>r.id===i.id&&r.uid===i.uid&&r.version===i.version&&r.roleId===i.roleId&&r.sha256===i.fingerprint);
      if(!i.runId&&new Set(matching.map(r=>r.runId)).size>1)stale();
      const row=matching.find(r=>!i.runId||r.runId===i.runId);
      if(!row||!row.reproducible)missing();
      await this.event(row.runId,{...row,space:row.space},'verified','manager',row.sha256);
      return {recorded:true};
    }
    return {records:visible.slice(0,200),hasMore:rows.length>200,recording,impactOptions};
  }
}
