import type {EpisodeLedger,ReadPlan} from './episodes/ledger.js';
import * as crypto from 'crypto';
import { type Database } from 'sqlite';
import { OPEN_SESSION_SQL, READABLE_DOMAIN_SQL, resolveReadDomains, sameDomain, type DomainReadContext, type MemoryDomainRef } from './domain.js';
import { MindPondError } from './errors.js';
import { readMemberships, storedDomain, type NodeRow } from './graph-records.js';
import type { GraphMemory } from './graph-memory.js';
import { ACTION_CONDITIONS, type MemoryNode, type MemoryQuery, type MemoryUseReportInput, type RecallDisposition, type RecallFeedbackInput, type RecallFeedbackSummary, type SearchResult } from './graph-types.js';
import { stampRecall, type RecallChannel } from './usage-receipt.js';
import {localText,roleDelivery,type RecallIntent} from './usage-context.js';
import { digest, normalizeSources, stableJSON, textField, type SourceReference } from './growth.js';

/** Local database work only. Runs before the receipt transaction commits. */
export type RecallDelivery=RecallIntent & {
  onDelivery?:(id:string,rows:readonly {id:string;updatedAt:number}[])=>Promise<void>;
};


type FeedbackRow = Pick<NodeRow,'domain_kind'|'domain_id'|'session_id'|'superseded_by'> & {
  id: string; present: string | null; disposition: RecallDisposition | null; reason: string | null;
};
interface RecallSource extends Pick<GraphMemory,'logAction'> {
  episodes:EpisodeLedger;
  growthWrite<T>(work:()=>Promise<T>): Promise<T>;
  assertNodeInReadableDomains(node:Pick<MemoryNode,"id"|"domain">, context:DomainReadContext): Promise<void>;
}

/** A recall receipt records only presented results. Recheck access on each use. */
export class RecallHistory {
  constructor(private readonly db: Database, private readonly source: RecallSource) {}

  async recordRecall(query:MemoryQuery & {runId?:string;hostId?:string},results:SearchResult[],authorize?:()=>Promise<void>,presented?:Array<{evidence?:string[];offsets?:(number|undefined)[];representation?:string;content?:unknown}>,channel:RecallChannel='api',intent:RecallDelivery={},plan:ReadPlan={}) {
    const recallId = crypto.randomUUID();
    const resultIds = results.map((result,i) => {
      const row=presented?.[i];
      const shown=row?.representation==='excerpts'&&typeof row.content==='string'
        ?[row.content,...(row.evidence??[])]:row?.evidence;
      const positions=shown?.flatMap((s,j)=>{
        // A turn-aware reader knows the exact occurrence, including a repeated
        // passage within one speaker's turn. Never guess on older text-only data.
        const at=row?.offsets?.[j];
        if(at!==undefined&&at>=0&&result.node.content.startsWith(s,at))return [[at,s.length]];
        const start=result.node.content.indexOf(s);
        return start<0||result.node.content.indexOf(s,start+1)>=0?[]:[[start,s.length]];
      });
      return {id:result.node.id,score:result.score,depth:result.depth,
        // Older receipts cannot prove whether a whole body or only its
        // summary was returned. Record the form even for ordinary originals.
        representation:row?.representation??(channel==='conversation'?'excerpts':'full'),
        ...(row?.representation==='summary'&&typeof row.content==='string'?{summaryHash:digest(row.content)}:{}),
        ...(positions?.length?{shown:positions}:{}),
        updatedAt:result.node.updatedAt,contentHash:digest(result.node.content)};
    });
    const queryHash = crypto.createHash('sha256').update(stableJSON({
      query: query.query ?? null, queries: query.queries ?? null, nodeId: query.nodeId ?? null, domains: query.domains ?? null,
      sessionId: query.sessionId ?? null, spaceId: query.spaceId ?? null, memoryType: query.memoryType ?? null,
      maxDepth: query.maxDepth ?? null, minScore: query.minScore ?? null, preferTime:query.preferTime??null,...(query.asOf?{asOf:query.asOf}:{}),
    })).digest('hex');
    await this.source.growthWrite(async () => {
      await authorize?.();
      await this.db.run(
        'INSERT INTO memory_recalls(id,run_id,host_id,query_hash,result_ids,created_at) VALUES (?,?,?,?,?,?)',
        [recallId, query.runId ?? null, query.hostId ?? null, queryHash, stableJSON(resultIds), Date.now()]
      );
      const receiptRun=await stampRecall(this.db, recallId, query, channel, results.some(result=>result.depth>0),intent,
        presented?.length===results.length?presented:undefined);
      // The task, version and delivered originals must be pinned together.
      // Expansion and guided prefetch reach this same transaction.
      if(intent.onDelivery)await intent.onDelivery(recallId,resultIds);
      else await roleDelivery(query.hostId)?.(recallId,resultIds,receiptRun);
      await this.source.episodes.stamp(recallId,query,results,plan);
      await this.source.logAction({ action: 'memory_recalled', reason: stableJSON({ recallId, runId: query.runId ?? null, resultCount: resultIds.length }) });
      // Log only delivered records, after the context budget has been applied.
      // The action log records ids and ranking metadata, never a second copy of
      // private memory text. The operator UI fetches the current node on demand.
      for (const result of results) {
        await this.source.logAction({ action: 'memory_read', nodeId: result.node.id, reason: stableJSON({
          recallId, runId: query.runId ?? null, depth: result.depth, score: result.score,
          path: result.path, routes:result.routes??[], spaceId: result.spaceId ?? null, memoryType: result.memoryType ?? null,
        }) });
      }
    });
    return recallId;
  }

  /** Idempotent host feedback. A conflicting re-write is rejected so an agent
   * cannot rewrite a prior adoption decision after the fact. */
  async reportRecallFeedback(input: RecallFeedbackInput, context?:DomainReadContext) {
    return this.source.growthWrite(async () =>
      this.recordFeedback(input, await this.feedbackTargets(input, context)));
  }

  // Check the full original result set, including on replay. Membership in a
  // readable domain is enough here. No bodies, vectors or anchor lists needed.
  private async feedbackTargets(input: Pick<RecallFeedbackInput,'recallId'|'runId'|'hostId'>, context?:DomainReadContext) {
    const recall = await this.db.get<{run_id:string|null;host_id:string|null;result_ids:string}>(
      'SELECT run_id,host_id,result_ids FROM memory_recalls WHERE id=?', [input.recallId]);
    if (!recall) throw new MindPondError(context?'scope_denied':'not_found', 'Recall unavailable in current scope');
    if (recall.run_id !== (input.runId ?? null)) throw new MindPondError('scope_denied', 'Recall run identity mismatch', {field:'runId',nextAction:'Use the runId recorded by the original recall.'});
    if (recall.host_id !== (input.hostId ?? null)) throw new MindPondError('scope_denied', 'Recall host identity mismatch', {field:'hostId',nextAction:'Use the hostId recorded by the original recall.'});
    // Older receipts carry bare IDs. Keep the same scope and replay checks
    // for both formats without inventing a delivered version or path.
    const rows = await this.db.all<FeedbackRow[]>(`WITH targets AS (
      SELECT CASE type WHEN 'object' THEN value->>'id' WHEN 'text' THEN value END id FROM json_each(?)
    ) SELECT r.id,n.id AS present,n.domain_kind,n.domain_id,n.session_id,n.superseded_by,f.disposition,f.reason
      FROM targets r LEFT JOIN nodes n ON n.id=r.id
      LEFT JOIN memory_recall_feedback f ON f.recall_id=? AND f.memory_id=r.id`,
      [recall.result_ids, input.recallId]);
    if (context) {
      const checked = new Set<string>();
      for (const row of rows) {
        if (!row.present) throw new MindPondError('scope_denied','Recall target no longer available in current scope');
        const domain = storedDomain(row), key = domain.kind + ':' + domain.id;
        if (checked.has(key)) continue;
        await this.source.assertNodeInReadableDomains({id:row.id,domain},context);
        checked.add(key);
      }
    }
    return new Map(rows.map(row => [row.id,row]));
  }

  private async recordFeedback(input:RecallFeedbackInput, targets:Map<string,FeedbackRow>) {
    if (!Array.isArray(input.decisions) || !input.decisions.length || input.decisions.length > 500)
      throw new MindPondError('invalid_input','Submit 1..500 feedback decisions',{field:'decisions'});
    const seen = new Set<string>(), pending: RecallFeedbackInput['decisions'] = [];
    for (const {memoryId,disposition,reason} of input.decisions) {
      if (!memoryId || seen.has(memoryId) || !['used','rejected','unassessed'].includes(disposition))
        throw new MindPondError('invalid_input','Choose one valid decision per returned memory',{field:'decisions'});
      if (reason !== undefined && (typeof reason !== 'string' || reason.length > 2000))
        throw new MindPondError('invalid_input','Invalid recall feedback reason',{field:'decisions'});
      seen.add(memoryId);
      const target=targets.get(memoryId);
      if (!target) throw new MindPondError('invalid_input','Feedback may only address a memory returned by this recall',{field:'decisions'});
      if (!target.disposition) pending.push({memoryId,disposition,reason});
      else if (target.disposition !== disposition || target.reason !== (reason ?? null))
        throw new MindPondError('idempotency_conflict','Recall feedback conflict');
    }
    if (pending.length) await this.db.run(`INSERT INTO memory_recall_feedback(recall_id,memory_id,disposition,reason,run_id,host_id,created_at)
      SELECT ?,json_extract(value,'$.memoryId'),json_extract(value,'$.disposition'),json_extract(value,'$.reason'),?,?,?
      FROM json_each(?)`, [input.recallId,input.runId??null,input.hostId??null,Date.now(),JSON.stringify(pending)]);
    const receipt={recallId:input.recallId,recorded:pending.length,replayed:seen.size-pending.length};
    await this.source.logAction({action:'recall_feedback_recorded',reason:stableJSON(receipt)});
    return receipt;
  }

  /** One task-time call records actual use and preserves the circumstances
   * needed by a later organizer. Signals only request review: semantic edits,
   * association weights and importance never change here. */
  async reportMemoryUse(input: MemoryUseReportInput, context?:DomainReadContext,authorize?:()=>Promise<void>) {
    if(input.envMismatch!==undefined&&typeof input.envMismatch!=='boolean')
      throw new MindPondError('invalid_input','envMismatch must be boolean.');
    textField(input.reportId, 'reportId', 256);
    textField(input.recallId, 'recallId', 256);
    textField(input.task, 'task', 1000);
    if (!['completed','partial','failed','unknown'].includes(input.outcome)) throw new MindPondError('invalid_input','Invalid task outcome');
    if (!Array.isArray(input.observations) || input.observations.length > 64 ||
        !Array.isArray(input.coUses ?? []) || (input.coUses?.length ?? 0) > 24 ||
        input.observations.length === 0) throw new MindPondError('invalid_input','Report requires 1..64 observations and at most 24 coUses');
    const observedIds = new Set<string>(), usedIds = new Set<string>();
    const observations = input.observations.map(item => {
      textField(item.memoryId, 'memoryId', 256);
      textField(item.reason, 'observation reason');
      if (observedIds.has(item.memoryId)) throw new MindPondError('invalid_input','Duplicate memory in report');
      observedIds.add(item.memoryId);
      if (!['used','rejected','unassessed'].includes(item.disposition)) throw new MindPondError('invalid_input','Invalid disposition');
      if (item.disposition === 'used') usedIds.add(item.memoryId);
      const {actionCheck,...observation}=item;
      if ('fit' in observation || 'checkedAction' in observation ||
        (actionCheck!==undefined && (!actionCheck || !ACTION_CONDITIONS.includes(actionCheck.prerequisites))))
        throw new MindPondError('invalid_input','Invalid actionCheck for this task.');
      const action=actionCheck&&textField(actionCheck.action,'actionCheck.action',96);
      if(action&&(/[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]/u.test(action)||localText(action,96)!==action))
        throw new MindPondError('invalid_input','Use a single line without credentials for actionCheck.action.');
      if (item.issue !== undefined && !['incorrect','outdated','incomplete','missing_anchor'].includes(item.issue)) throw new MindPondError('invalid_input','Invalid issue');
      if (item.issue && !item.context) throw new MindPondError('invalid_input','Issue review requires the original task context');
      if (item.context !== undefined) textField(item.context, 'observation context');
      // Normalize only explicit reports to the curator's existing vocabulary.
      // A reminder that prevents an action can still be useful.
      const fit=actionCheck&&({met:'applies',unmet:'excluded',unknown:'unknown'} as const)[actionCheck.prerequisites];
      return { ...observation,...(action?{fit,checkedAction:action}:{}),sourceRefs:normalizeSources(item.sourceRefs) };
    });
    const coUses = (input.coUses ?? []).map(pair => {
      if (!Array.isArray(pair.memoryIds) || pair.memoryIds.length !== 2 || pair.memoryIds[0] === pair.memoryIds[1] ||
          pair.memoryIds.some(id => !usedIds.has(id))) throw new MindPondError('invalid_input','Co-use needs two distinct memories reported used in this task');
      textField(pair.spaceId, 'coUse.spaceId', 128); textField(pair.memoryType, 'coUse.memoryType', 128);
      textField(pair.reason, 'coUse.reason'); textField(pair.context, 'coUse.context');
      return { ...pair, memoryIds: [...pair.memoryIds].sort() as [string,string] };
    });
    if (new Set(coUses.map(pair => JSON.stringify([pair.memoryIds,pair.spaceId,pair.memoryType]))).size !== coUses.length)
      throw new MindPondError('invalid_input','Duplicate co-use pair');
    const normalized = { ...input, observations, coUses };
    const requestHash = digest(normalized);
    return this.source.growthWrite(async () => {
      await authorize?.();
      const targets = await this.feedbackTargets(input,context);
      const prior = await this.db.get<any>('SELECT request_hash,receipt FROM memory_use_reports WHERE id=?',[input.reportId]);
      if (prior) {
        if (prior.request_hash !== requestHash) throw new MindPondError('idempotency_conflict','Report ID already used with different observations',{field:'reportId'});
        return JSON.parse(prior.receipt);
      }
      for (const id of observedIds) {
        if (!targets.has(id)) throw new MindPondError('invalid_input','Report may only address returned memories',{
          field:'observations',
          nextAction:'Choose a recallId that returned every observed memoryId. For separate reads, send separate reports with distinct reportIds. Keep coUses within one report.'
        });
        if (!targets.get(id)!.present) throw new MindPondError('not_found','Memory to review no longer exists');
      }
      const signalRows: Array<{id:string;kind:'review_memory'|'review_association';domain:MemoryDomainRef;spaceId:string|null;memoryType:string|null;memoryAId:string;memoryBId:string|null;reason:string;context:string;sourceRefs:SourceReference[]}> = [];
      for (const item of observations) {
        if (!item.issue) continue;
        signalRows.push({id:crypto.randomUUID(),kind:'review_memory',domain:storedDomain(targets.get(item.memoryId)!),spaceId:null,memoryType:null,
          memoryAId:item.memoryId,memoryBId:null,reason:`${item.issue}: ${item.reason}`,context:item.context!,sourceRefs:item.sourceRefs});
      }
      const placements = await readMemberships(this.db,coUses.flatMap(pair=>pair.memoryIds),true);
      for (const pair of coUses) {
        const [left,right] = pair.memoryIds.map(id=>targets.get(id)!);
        const active = (row:FeedbackRow) => row.superseded_by===null && placements.get(row.id)!.some(
          m=>m.spaceId===pair.spaceId && m.memoryType===pair.memoryType);
        const domain = storedDomain(left);
        if (!active(left) || !active(right) || !sameDomain(domain,storedDomain(right)))
          throw new MindPondError('invalid_input','Co-use pair needs one active domain/space/type; no cross-scope suggestion is recorded',
            {field:'coUses',nextAction:'Choose two used memories with an active membership in the same domain, space and type, or omit that pair.'});
        signalRows.push({id:crypto.randomUUID(),kind:'review_association',domain,
          spaceId:pair.spaceId,memoryType:pair.memoryType,memoryAId:pair.memoryIds[0],memoryBId:pair.memoryIds[1],
          reason:pair.reason,context:pair.context,sourceRefs:[]});
      }
      const feedback = await this.recordFeedback({...input,decisions:observations},targets);
      const correction=input.envMismatch?{environmentCleared:await this.source.episodes.mismatch(input)}:{};
      const now=Date.now();
      const receipt={reportId:input.reportId,recallId:input.recallId,feedback,...correction,signals:signalRows.map(({id,kind})=>({id,kind})),
        next:signalRows.length?'memory_improvement_list: review suggestions in their original domain; verify evidence before changing memory':'no memory maintenance required'};
      await this.db.run('INSERT INTO memory_use_reports(id,recall_id,request_hash,payload,receipt,created_at) VALUES (?,?,?,?,?,?)',
        [input.reportId,input.recallId,requestHash,stableJSON(normalized),stableJSON(receipt),now]);
      // At most 64 observations + 24 co-uses. Only the placeholder count varies.
      if (signalRows.length) await this.db.run(`INSERT INTO memory_improvement_signals
        (id,report_id,kind,domain_kind,domain_id,space_id,memory_type,memory_a_id,memory_b_id,reason,context,source_refs,status,created_at,updated_at)
        VALUES ${signalRows.map(() => "(?,?,?,?,?,?,?,?,?,?,?,?,'pending',?,?)").join(',')}`,
        signalRows.flatMap(row => [row.id,input.reportId,row.kind,row.domain.kind,row.domain.id,row.spaceId,row.memoryType,
          row.memoryAId,row.memoryBId,row.reason,row.context,stableJSON(row.sourceRefs),now,now]));
      await this.source.episodes.advisory(()=>this.source.episodes.capture(normalized));
      await this.source.logAction({action:'memory_use_reported',reason:stableJSON({reportId:input.reportId,recallId:input.recallId,signals:signalRows.length})});
      return receipt;
    });
  }

  /** Pending suggestions are domain-scoped and carry no authority to edit. */
  async listImprovementSignals(context: DomainReadContext|undefined, limit=10) {
    if (!Number.isInteger(limit) || limit<1 || limit>50) throw new MindPondError('invalid_input','limit must be 1..50');
    const domains=context?resolveReadDomains(context):undefined;
    if (domains&&!domains.length) return [];
    const rows=await this.db.all<any>(`SELECT n.* FROM memory_improvement_signals n WHERE n.status='pending'
      AND ${domains?READABLE_DOMAIN_SQL:OPEN_SESSION_SQL}
      ORDER BY CASE n.kind WHEN 'review_memory' THEN 0 ELSE 1 END,n.created_at,n.id LIMIT ?`,
      domains ? [JSON.stringify(domains),limit] : [limit]);
    return rows.map((row:any)=>({id:row.id,kind:row.kind,domain:{kind:row.domain_kind,id:row.domain_id},
      spaceId:row.space_id??undefined,memoryType:row.memory_type??undefined,memoryIds:[row.memory_a_id,...(row.memory_b_id?[row.memory_b_id]:[])],
      reason:row.reason,context:row.context,sourceRefs:JSON.parse(row.source_refs),createdAt:row.created_at,
      next:row.kind==='review_memory'?'Read current memory and actual evidence; use memory_update with expectedUpdatedAt only if a full correction is supported.':'Read both full memories and original context; use memory_association_upsert only if co-recall is still justified.'}));
  }

  async resolveImprovementSignal(input:{signalId:string;status:'reviewed'|'deferred'|'dismissed';reason:string;context:DomainReadContext|undefined},authorize?:()=>Promise<void>) {
    textField(input.signalId,'signalId',256);textField(input.reason,'resolution reason');
    return this.source.growthWrite(async()=>{
      await authorize?.();
      const row=await this.db.get<any>('SELECT * FROM memory_improvement_signals WHERE id=?',[input.signalId]);
      if(!row)throw new MindPondError('not_found','Improvement signal not found');
      const domains=input.context?resolveReadDomains(input.context):undefined;
      if(domains&&!domains.some(d=>d.kind===row.domain_kind&&d.id===row.domain_id))throw new MindPondError('scope_denied','Improvement signal outside readable domains');
      if(row.domain_kind==='session'){
        const session=await this.db.get<any>("SELECT status FROM memory_domains WHERE kind='session' AND id=?",[row.domain_id]);
        if(!session||!['active','paused'].includes(session.status))throw new MindPondError('scope_denied','Session is closed');
      }
      if(row.status!=='pending'){
        if(row.status===input.status&&row.resolution===input.reason)return{id:input.signalId,status:input.status,replayed:true};
        throw new MindPondError('idempotency_conflict','Improvement signal already resolved differently');
      }
      await this.db.run('UPDATE memory_improvement_signals SET status=?,resolution=?,updated_at=? WHERE id=?',
        [input.status,input.reason,Date.now(),input.signalId]);
      await this.source.logAction({action:'memory_improvement_resolved',reason:stableJSON({signalId:input.signalId,status:input.status})});
      return{id:input.signalId,status:input.status,replayed:false};
    });
  }

  async recallFeedbackSummary(): Promise<RecallFeedbackSummary> {
    const counts = await this.db.get<{recalls:number;returned:number;decisions:string}>(`
      SELECT COUNT(*) AS recalls, COALESCE(SUM(json_array_length(result_ids)),0) AS returned,
        (SELECT json_group_object(disposition,total) FROM (
          SELECT disposition,COUNT(*) AS total FROM memory_recall_feedback GROUP BY disposition
        )) AS decisions
      FROM memory_recalls`);
    const {recalls,returned}=counts!;
    const decisions:Record<RecallDisposition,number> = {used:0,rejected:0,unassessed:0,...JSON.parse(counts!.decisions)};
    const reported = decisions.used + decisions.rejected + decisions.unassessed;
    return { recalls, returned, decisions, unreported: Math.max(0, returned - reported) };
  }

  /** Receipts contain only offsets. Resolve against the same authorized version. */
  async recallExcerpts(recallId:string,authorized:ReadonlyMap<string,MemoryNode>){
    const row=await this.db.get<{result_ids:string}>('SELECT result_ids FROM memory_recalls WHERE id=?',[recallId]);
    if(!row)throw new MindPondError('not_found','Recall unavailable. Repeat the search or omit recallId.');
    const seen=new Map<string,string[]>();
    for(const entry of JSON.parse(row.result_ids) as Array<{id:string;contentHash:string;shown?:[number,number][]}>){
      if(!entry.shown?.length)continue;
      const node=authorized.get(entry.id);
      if(node&&digest(node.content)===entry.contentHash)
        seen.set(entry.id,entry.shown.filter(([p])=>p>=0).map(([p,n])=>node.content.slice(p,p+n)));
    }
    return seen;
  }
}
