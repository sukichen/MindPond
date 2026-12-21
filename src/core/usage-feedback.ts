import type { Database } from 'sqlite';
import { z } from 'zod';
import { OPEN_SESSION_SQL } from './domain.js';
import type { GraphMemory } from './graph-memory.js';
import { usageScope } from './usage-receipt.js';
import { MindPondError } from './errors.js';
import { releaseInfo } from './release-info.js';
import { buildFilter, changes, checks, gaps, ratings, usageReport, windowDays } from './usage-report.js';

const id = z.string().uuid();
const cursor = z.number().int().positive();
const page = {before:cursor.optional(),limit:z.number().int().min(1).max(50).default(15)};
const gapId = z.string().regex(/^gap-[0-9a-f]{32}$/);
const itemId = z.union([id,gapId]);
const edit = {rootId:itemId, expected:cursor};
const note = z.string().trim().max(240).default('');
const request = z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('attention'),recallId:id.optional()}),
  z.strictObject({action:z.literal('overview'),days:windowDays.default(30),build:buildFilter.default('all')}),
  z.strictObject({action:z.literal('list'),...page,
    filter:z.enum(['recent','unrated','empty','suggested','open','waiting','ready','verified','dismissed','rated']).default('recent')}),
  z.strictObject({action:z.literal('detail'),itemId}),
  z.strictObject({action:z.literal('gap'),rootId:gapId,value:z.enum(gaps),note,owner:z.union([
    z.literal('all'),z.strictObject({kind:z.literal('agent'),id}),
    z.strictObject({kind:z.literal('office'),id:z.string().min(1).max(160)})
  ])}),
  z.strictObject({action:z.literal('resolve'),recallId:id,signalId:id,status:z.enum(['reviewed','deferred','dismissed']),
    reason:z.string().trim().min(1).max(240)}),
  z.strictObject({action:z.literal('candidates'),...edit,...page}),
  z.strictObject({action:z.literal('rate'),rootId:id,value:z.enum(ratings),note}),
  z.strictObject({action:z.literal('change'),...edit,value:z.enum(changes),applied:z.literal(true),note}),
  z.strictObject({action:z.literal('verify'),...edit,recallId:id,value:z.enum(checks),sameTask:z.literal(true),note}),
  z.strictObject({action:z.literal('dismiss'),...edit,note}),
  z.strictObject({action:z.literal('forget'),...edit,confirmed:z.literal(true)}),
]);
type Request = z.infer<typeof request>;
type Phase = 'rated'|'open'|'waiting'|'verified'|'dismissed';
type Event = {id:number;action:'rate'|'gap'|'change'|'verify'|'dismiss';value:string;note:string;receiptId:string|null;
  buildId:string;afterSeq:number;createdAt:number};
type Receipt = {seq:number;recallId:string|null;createdAt:number;returned:number|null;buildId:string;channel:string;
  continuation:number;used:number;rejected:number;unassessed:number;suggestions:number;rootId:string|null;verdict:string|null};
const eventColumns = `id,action,value,note,item_id receiptId,after_seq afterSeq,build_id buildId,created_at createdAt`;
const invalid = (message:string) => new MindPondError('invalid_input',message);
const stale = () => new MindPondError('stale_version','这条反馈已经变化，请刷新后核对。');
const phase = (e:Pick<Event,'action'|'value'>):Phase => {
  if(e.action==='dismiss')return 'dismissed';
  if(e.action==='change')return 'waiting';
  if(e.action==='verify')return e.value==='helped'?'verified':'open';
  return e.value==='helpful'||e.value==='neutral'?'rated':'open';
};
// Keep aggregate history, but only offer suggestions whose originals the
// operator can still open. Use exactly this predicate for list and detail.
const activeSignal = `${OPEN_SESSION_SQL}
  AND EXISTS(SELECT 1 FROM nodes a WHERE a.id=n.memory_a_id AND a.domain_kind=n.domain_kind AND a.domain_id=n.domain_id)
  AND (n.memory_b_id IS NULL OR EXISTS(SELECT 1 FROM nodes b WHERE b.id=n.memory_b_id
    AND b.domain_kind=n.domain_kind AND b.domain_id=n.domain_id))`;
const pending = `(SELECT COUNT(*) FROM memory_use_reports p JOIN memory_improvement_signals n ON n.report_id=p.id
  WHERE p.recall_id=r.id AND n.status='pending' AND ${activeSignal})`;
const receiptColumns = `c.seq,r.id recallId,COALESCE(r.created_at,e.created_at) createdAt,c.build_id buildId,c.channel,c.continuation,
  json_array_length(r.result_ids) returned,e.root_id rootId,e.value verdict,${pending} suggestions,
  (SELECT COUNT(*) FROM memory_recall_feedback f WHERE f.recall_id=r.id AND disposition='used') used,
  (SELECT COUNT(*) FROM memory_recall_feedback f WHERE f.recall_id=r.id AND disposition='rejected') rejected,
  (SELECT COUNT(*) FROM memory_recall_feedback f WHERE f.recall_id=r.id AND disposition='unassessed') unassessed`;
const receipts = `FROM memory_usage_items c LEFT JOIN memory_recalls r ON r.id=c.recall_id
  LEFT JOIN memory_usage_events e ON e.item_id=c.id`;
const latest = `JOIN memory_usage_events last ON last.id=(
  SELECT MAX(t.id) FROM memory_usage_events t WHERE t.root_id=e.root_id)`;
// An operator hint is shown only when a fresh, unused delivery exists. It
// never claims a semantic match and is never included in a model response.
const ready = (specific=false) => `SELECT change.root_id FROM memory_usage_events change
  JOIN memory_usage_items original ON original.id=change.root_id
  WHERE change.action='change' AND NOT EXISTS(SELECT 1 FROM memory_usage_events next
    WHERE next.root_id=change.root_id AND next.previous=change.id)
  AND EXISTS(SELECT 1 ${receipts} WHERE c.scope_hash=original.scope_hash AND c.seq>change.after_seq
    AND r.created_at>=change.created_at AND c.continuation=0 AND e.id IS NULL
    AND (change.value<>'upgrade' OR c.build_id=change.build_id) ${specific?'AND c.recall_id=?':''})`;
// Reuse the same conditions for the chooser and the commit inside its write
// transaction. Neither a stale browser nor a caller-supplied time is evidence.
function candidateFilter(rootId:string,last:Event) {
  const state=phase(last);
  if(state!=='waiting'&&state!=='verified')throw invalid('请先登记已经实施的改动。');
  return {
    where:`r.id IS NOT NULL AND c.scope_hash=(SELECT scope_hash FROM memory_usage_items WHERE id=?)
      AND c.seq>? AND r.created_at>=? AND c.continuation=0 AND e.id IS NULL
      ${last.value==='upgrade'?'AND c.build_id=?':''}`,
    params:[rootId,last.afterSeq,last.createdAt,...(last.value==='upgrade'?[last.buildId]:[])]
  };
}

/** Human management only. Nothing here calls a model or edits a memory. */
export class UsageFeedback {
  constructor(private readonly db:Database,private readonly graph:Pick<GraphMemory,'memoryOwners'|'resolveImprovementSignal'>,
    private readonly read:<T>(fn:()=>Promise<T>)=>Promise<T>,
    private readonly write:<T>(fn:()=>Promise<T>)=>Promise<T>) {}

  async run(input:unknown) {
    const parsed = request.safeParse(input);
    if(!parsed.success)throw invalid('反馈参数不完整或格式不正确。');
    const q = parsed.data;
    switch(q.action){
      case 'attention':return this.read(()=>this.attention(q.recallId));
      case 'overview':return this.read(()=>this.overview(q));
      case 'list':case 'candidates':return this.read(()=>this.page(q));
      case 'detail':return this.read(()=>this.detail(q.itemId));
      case 'gap':return this.write(()=>this.gap(q));
      case 'resolve':return this.write(async()=>{
        const exists=await this.db.get(`SELECT 1 FROM memory_improvement_signals n JOIN memory_use_reports p
          ON p.id=n.report_id WHERE n.id=? AND p.recall_id=? AND ${activeSignal}`, [q.signalId,q.recallId]);
        if(!exists)throw new MindPondError('not_found','这次检索没有该线索。');
        return this.graph.resolveImprovementSignal({signalId:q.signalId,status:q.status,reason:q.reason,context:undefined});
      });
      default:return this.write(()=>this.edit(q));
    }
  }

  // A volunteered omission has no recall receipt. It participates in the
  // follow-up queue, never in retrieval denominators or host decisions.
  private async gap(q:Extract<Request,{action:'gap'}>){
    const scope=usageScope(q.owner==='all'?{operatorAll:true}:await this.graph.memoryOwners.ownerContext(q.owner));
    const build=releaseInfo().buildId;
    const old=await this.db.get<{id:number;scope:string;value:string;note:string}>(`SELECT e.id,c.scope_hash scope,e.value,e.note
      FROM memory_usage_items c JOIN memory_usage_events e ON e.item_id=c.id WHERE c.id=?`,[q.rootId]);
    if(old){
      if(old.scope!==scope||old.value!==q.value||old.note!==q.note)throw stale();
      return {eventId:old.id,rootId:q.rootId,replayed:true};
    }
    const item=await this.db.run(`INSERT INTO memory_usage_items(id,scope_hash,channel,continuation,build_id)
      VALUES(?,?,'manual',0,?)`,[q.rootId,scope,build]);
    const result=await this.db.run(`INSERT INTO memory_usage_events
      (root_id,previous,item_id,action,value,note,after_seq,build_id,created_at) VALUES(?,0,?,'gap',?,?,?,?,?)`,
      [q.rootId,q.rootId,q.value,q.note,item.lastID,build,Date.now()]);
    return {eventId:result.lastID!,rootId:q.rootId,replayed:false};
  }

  private async attention(recallId?:string){
    const found=await this.db.get<{count:number;root:string|null}>(`SELECT COUNT(*) count,MIN(root_id) root FROM (${ready(!!recallId)})`,
      recallId?[recallId]:[]);
    return {ready:found!.count,...(recallId&&found!.count===1?{rootId:found!.root!}:{})};
  }

  private async overview(q:Extract<Request,{action:'overview'}>) {
    const report = await usageReport(this.db,Date.now(),q.days,q.build);
    const builds = await this.db.all<{buildId:string;recalls:number}[]>(`
      SELECT build_id buildId, COUNT(recall_id) recalls FROM memory_usage_items
      GROUP BY build_id ORDER BY MAX(seq) DESC LIMIT 30`);
    const states = await this.db.all<{action:Event['action'];value:string;n:number}[]>(`
      SELECT last.action,last.value,COUNT(*) n FROM memory_usage_events e ${latest}
      WHERE e.previous=0 GROUP BY last.action,last.value`);
    const queue = {rated:0,open:0,waiting:0,verified:0,dismissed:0};
    for(const row of states)queue[phase(row)]+=row.n;
    const suggested=await this.db.get<{n:number}>(`SELECT COUNT(DISTINCT p.recall_id) n FROM
      memory_improvement_signals n JOIN memory_use_reports p ON p.id=n.report_id
      JOIN memory_usage_items c ON c.recall_id=p.recall_id
      WHERE n.status='pending' AND ${activeSignal}`);
    return {report,builds,runningBuild:releaseInfo().buildId,queue:{...queue,...await this.attention(),suggested:suggested!.n}};
  }

  private async lastEvent(rootId:string){
    return this.db.get<Event>(`SELECT ${eventColumns} FROM memory_usage_events
      WHERE root_id=? ORDER BY id DESC LIMIT 1`,[rootId]);
  }

  private async page(q:Extract<Request,{action:'list'|'candidates'}>) {
    const clauses=['c.seq<?'];
    const params:(string|number)[]=[q.before??Number.MAX_SAFE_INTEGER];
    let join='';
    if(q.action==='candidates'){
      const last=await this.lastEvent(q.rootId);
      if(!last||q.expected!==last.id)throw stale();
      const filter=candidateFilter(q.rootId,last);
      clauses.push(filter.where);
      params.push(...filter.params);
    }else{
      switch(q.filter){
        case 'recent':break;
        case 'empty':clauses.push('json_array_length(r.result_ids)=0');break;
        case 'unrated':clauses.push('e.id IS NULL');break;
        case 'suggested':clauses.push(pending+'>0');break;
        case 'ready':clauses.push(`c.id IN (${ready()})`);break;
        default:{
          join=latest;
          clauses.push("e.previous=0",({
            rated:"last.action='rate' AND last.value IN ('helpful','neutral')",
            open:"((last.action IN ('rate','gap') AND last.value NOT IN ('helpful','neutral')) OR last.value='recurred')",
            waiting:"last.action='change'",verified:"last.value='helped'",dismissed:"last.action='dismiss'"
          })[q.filter]);
        }
      }
    }
    const rows=await this.db.all<Receipt[]>(`SELECT ${receiptColumns} ${receipts} ${join}
      WHERE ${clauses.join(' AND ')} ORDER BY c.seq DESC LIMIT ?`,[...params,q.limit+1]);
    const more=rows.length>q.limit;
    if(more)rows.pop();
    return {rows,...(more?{before:rows.at(-1)!.seq}:{})};
  }

  private async receipt(recallId:string){
    const row=await this.db.get<Receipt>(`SELECT ${receiptColumns} ${receipts} WHERE c.id=?`,[recallId]);
    if(!row)throw new MindPondError('not_found','没有这次检索的版本记录。升级前的旧检索只参与汇总。');
    return row;
  }

  private async detail(recallId:string) {
    const receipt=await this.receipt(recallId);
    const root=receipt.rootId??recallId;
    const events=await this.db.all<Event[]>(`SELECT ${eventColumns} FROM memory_usage_events WHERE root_id=? ORDER BY id`,[root]);
    const last=events.at(-1);
    // Only link to live, readable nodes. The UI opens their *current* version
    // under the usual operator checks. Do not reconstitute a historical body.
    const entries=await this.db.all<{id:string|null;depth:number;disposition:string|null;changed:number}[]>(`
      SELECT n.id, j.value->>'depth' depth, f.disposition,
        CASE WHEN n.updated_at=j.value->>'updatedAt' THEN 0 ELSE 1 END changed
      FROM memory_recalls r,json_each(r.result_ids) j
      LEFT JOIN nodes n ON n.id=j.value->>'id' AND ${OPEN_SESSION_SQL}
      LEFT JOIN memory_recall_feedback f ON f.recall_id=r.id AND f.memory_id=j.value->>'id'
      WHERE r.id=? ORDER BY j.key`,[recallId]);
    const reports=await this.db.all<{outcome:string;n:number}[]>(`SELECT payload->>'outcome' outcome,COUNT(*) n
      FROM memory_use_reports WHERE recall_id=? GROUP BY outcome`,[recallId]);
    const signals=await this.db.all<{id:string;kind:string;status:string;reason:string}[]>(`
      SELECT n.id,n.kind,n.status,substr(n.reason,1,240) reason FROM memory_improvement_signals n
      JOIN memory_use_reports p ON p.id=n.report_id WHERE p.recall_id=? AND ${activeSignal}
      ORDER BY (n.status='pending') DESC,n.created_at DESC,n.id LIMIT 50`,[recallId]);
    return {receipt,entries,reports,signals,events,state:last?phase(last):'new'};
  }

  private async edit(q:Extract<Request,{action:'rate'|'change'|'verify'|'dismiss'|'forget'}>){
    const {rootId,action}=q;
    const root=await this.receipt(rootId);
    const last=await this.lastEvent(rootId);
    if(action==='forget'){
      if(!last||q.expected!==last.id)throw stale();
      await this.db.run('DELETE FROM memory_usage_events WHERE root_id=?',[rootId]);
      return {forgotten:true};
    }
    const previous=action==='rate'?0:q.expected;
    const receiptId=action==='rate'?rootId:action==='verify'?q.recallId:null;
    const value=action==='dismiss'?'dismissed':q.value;
    if((last?.id??0)!==previous){
      const already=await this.db.get<Event>(`SELECT ${eventColumns} FROM memory_usage_events
        WHERE root_id=? AND previous=?`,[rootId,previous]);
      if(already&&already.action===action&&already.receiptId===receiptId&&already.value===value&&already.note===q.note)
        return {eventId:already.id,replayed:true};
      throw stale();
    }
    if(action==='rate'){
      if(root.rootId)throw stale();
      if(!root.returned&&value!=='missed'&&value!=='neutral')throw invalid('空结果只能标为缺失或无需记忆。');
    }else{
      if(!last)throw stale();
      const state=phase(last);
      if(action==='change'){
        if(state!=='open'&&state!=='waiting')throw invalid('请先选择一条待处理的问题。');
        if(value==='upgrade'&&releaseInfo().buildId===root.buildId)throw invalid('当前仍为原构建，请先完成升级。');
      }else if(action==='verify'){
        const filter=candidateFilter(rootId,last);
        const candidate=await this.db.get<{returned:number}>(`SELECT json_array_length(r.result_ids) returned
          ${receipts} WHERE c.recall_id=? AND ${filter.where}`,[receiptId,...filter.params]);
        if(!candidate)throw invalid('只能选择改动后、同一读取范围、尚未评价的新检索首页。');
        if(value==='helped'&&!candidate.returned)throw invalid('空结果不能计为有效。');
      }else if(state!=='open'&&state!=='waiting')throw invalid('只能搁置尚未解决的问题。');
    }
    const result=await this.db.run(`INSERT INTO memory_usage_events
      (root_id,previous,item_id,action,value,note,after_seq,build_id,created_at)
      VALUES(?,?,?,?,?,?,(SELECT COALESCE(MAX(seq),0) FROM memory_usage_items),?,?)`,
      [rootId,previous,receiptId,action,value,q.note,releaseInfo().buildId,Date.now()]);
    return {eventId:result.lastID!,replayed:false};
  }
}
