import * as crypto from 'crypto';
import { type Database } from 'sqlite';
import { resolveReadDomains, type DomainReadContext, type MemoryDomainRef } from './domain.js';
import { MindPondError } from './errors.js';
import type { GraphMemory } from './graph-memory.js';
import { type MemoryNode, type MemoryQuery, type MemoryUseReportInput, type RecallDisposition, type RecallFeedbackInput, type RecallFeedbackSummary, type SearchResult } from './graph-types.js';
import { digest, normalizeSources, stableJSON, textField, type SourceReference } from './growth.js';


interface RecallSource extends Pick<GraphMemory,'getNodeById' | 'logAction'> {
  growthWrite<T>(work:()=>Promise<T>): Promise<T>;
  assertNodeInReadableDomains(node:MemoryNode, context:DomainReadContext): Promise<void>;
}

/** A recall receipt records only presented results. Recheck access on each use. */
export class RecallHistory {
  constructor(private readonly db: Database, private readonly source: RecallSource) {}

  async recordRecall(query:MemoryQuery & {runId?:string;hostId?:string},results:SearchResult[],authorize?:()=>Promise<void>,presented?:Array<{evidence?:string[];representation?:string;content?:unknown}>) {
    const recallId = crypto.randomUUID();
    const resultIds = results.map((result,i) => {
      const row=presented?.[i];
      const shown=row?.representation==='excerpts'&&typeof row.content==='string'
        ?[row.content,...(row.evidence??[])]:row?.evidence;
      return {id:result.node.id,score:result.score,depth:result.depth,
        ...(shown?.length?{shown:shown.map(s=>[result.node.content.indexOf(s),s.length])}:{}),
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
  async reportRecallFeedback(input: RecallFeedbackInput, context?:DomainReadContext): Promise<{ recallId: string; recorded: number; replayed: number }> {
    return this.source.growthWrite(async () => { await this.authorizeRecall(input.recallId,context); return this.recordRecallFeedbackLocked(input); });
  }

  private async recordRecallFeedbackLocked(input: RecallFeedbackInput): Promise<{ recallId: string; recorded: number; replayed: number }> {
    if (!input.recallId || !Array.isArray(input.decisions) || input.decisions.length === 0 || input.decisions.length > 500) {
      throw new Error('recallId and 1..500 feedback decisions are required');
    }
    const seen = new Set<string>();
    for (const decision of input.decisions) {
      if (!decision.memoryId || seen.has(decision.memoryId) || !['used', 'rejected', 'unassessed'].includes(decision.disposition)) throw new Error('Invalid recall feedback decision');
      seen.add(decision.memoryId);
      if (decision.reason !== undefined && (typeof decision.reason !== 'string' || decision.reason.length > 2_000)) throw new Error('Invalid recall feedback reason');
    }
    const recall = await this.db.get<any>('SELECT run_id,host_id,result_ids FROM memory_recalls WHERE id=?', [input.recallId]);
    if (!recall) throw new MindPondError('not_found', 'Recall not found');
    if ((recall.run_id ?? null) !== (input.runId ?? null)) throw new MindPondError('scope_denied', 'Recall run identity mismatch', {field:'runId',nextAction:'Use the runId recorded by the original recall; a different run cannot submit its feedback.'});
    if ((recall.host_id ?? null) !== (input.hostId ?? null)) throw new MindPondError('scope_denied', 'Recall host identity mismatch', {field:'hostId',nextAction:'Use the hostId recorded by the original recall; a different host cannot submit its feedback.'});
    const returned = new Set((JSON.parse(recall.result_ids) as Array<{ id: string }>).map(entry => entry.id));
    let recorded = 0, replayed = 0;
    for (const decision of input.decisions) {
      if (!returned.has(decision.memoryId)) throw new MindPondError('invalid_input', 'Feedback may only address a memory returned by this recall', {field:'decisions'});
      const existing = await this.db.get<any>('SELECT disposition,reason FROM memory_recall_feedback WHERE recall_id=? AND memory_id=?', [input.recallId, decision.memoryId]);
      if (existing) {
        if (existing.disposition !== decision.disposition || (existing.reason ?? null) !== (decision.reason ?? null)) throw new MindPondError('idempotency_conflict', 'Recall feedback conflict');
        replayed += 1;
        continue;
      }
      await this.db.run('INSERT INTO memory_recall_feedback(recall_id,memory_id,disposition,reason,run_id,host_id,created_at) VALUES (?,?,?,?,?,?,?)',
        [input.recallId, decision.memoryId, decision.disposition, decision.reason ?? null, recall.run_id, recall.host_id, Date.now()]);
      recorded += 1;
    }
    await this.source.logAction({ action: 'recall_feedback_recorded', reason: stableJSON({ recallId: input.recallId, recorded, replayed }) });
    return { recallId: input.recallId, recorded, replayed };
  }

  /** One task-time call records actual use and preserves the circumstances
   * needed by a later organizer. Signals only request review: semantic edits,
   * association weights and importance never change here. */
  async reportMemoryUse(input: MemoryUseReportInput, context?:DomainReadContext,authorize?:()=>Promise<void>) {
    textField(input.reportId, 'reportId', 256);
    textField(input.recallId, 'recallId', 256);
    textField(input.task, 'task', 1000);
    if (!['completed','partial','failed','unknown'].includes(input.outcome)) throw new Error('Invalid task outcome');
    if (!Array.isArray(input.observations) || input.observations.length > 64 ||
        !Array.isArray(input.coUses ?? []) || (input.coUses?.length ?? 0) > 24 ||
        input.observations.length + (input.coUses?.length ?? 0) === 0) throw new Error('Report requires 1..64 observations or 1..24 coUses');
    const observedIds = new Set<string>(), usedIds = new Set<string>();
    const observations = input.observations.map(item => {
      textField(item.memoryId, 'memoryId', 256);
      textField(item.reason, 'observation reason');
      if (observedIds.has(item.memoryId)) throw new Error('Duplicate memory in report');
      observedIds.add(item.memoryId);
      if (!['used','rejected','unassessed'].includes(item.disposition)) throw new Error('Invalid disposition');
      if (item.disposition === 'used') usedIds.add(item.memoryId);
      if (item.issue !== undefined && !['incorrect','outdated','incomplete','missing_anchor'].includes(item.issue)) throw new Error('Invalid issue');
      if (item.issue && !item.context) throw new Error('Issue review requires the original task context');
      if (item.context !== undefined) textField(item.context, 'observation context');
      return { ...item, sourceRefs: normalizeSources(item.sourceRefs) };
    });
    const coUses = (input.coUses ?? []).map(pair => {
      if (!Array.isArray(pair.memoryIds) || pair.memoryIds.length !== 2 || pair.memoryIds[0] === pair.memoryIds[1] ||
          pair.memoryIds.some(id => !usedIds.has(id))) throw new Error('Co-use needs two distinct memories reported used in this task');
      textField(pair.spaceId, 'coUse.spaceId', 128); textField(pair.memoryType, 'coUse.memoryType', 128);
      textField(pair.reason, 'coUse.reason'); textField(pair.context, 'coUse.context');
      return { ...pair, memoryIds: [...pair.memoryIds].sort() as [string,string] };
    });
    if (new Set(coUses.map(pair => JSON.stringify([pair.memoryIds,pair.spaceId,pair.memoryType]))).size !== coUses.length)
      throw new Error('Duplicate co-use pair');
    const normalized = { ...input, observations, coUses };
    const requestHash = digest(normalized);
    return this.source.growthWrite(async () => {
      await authorize?.();
      await this.authorizeRecall(input.recallId,context);
      const prior = await this.db.get<any>('SELECT request_hash,receipt FROM memory_use_reports WHERE id=?',[input.reportId]);
      if (prior) {
        if (prior.request_hash !== requestHash) throw new Error('idempotency_conflict');
        return JSON.parse(prior.receipt);
      }
      const recall = await this.db.get<any>('SELECT run_id,host_id,result_ids FROM memory_recalls WHERE id=?',[input.recallId]);
      if (!recall) throw new MindPondError('not_found', 'Recall not found');
      if ((recall.run_id ?? null) !== (input.runId ?? null) || (recall.host_id ?? null) !== (input.hostId ?? null))
        throw new MindPondError('scope_denied', 'Recall identity mismatch', {nextAction:'Submit the original recallId, runId and hostId together. A different run or host cannot report use for this recall.'});
      const returned = new Set((JSON.parse(recall.result_ids) as Array<{id:string}>).map(r=>r.id));
      for (const id of observedIds) if (!returned.has(id)) throw new MindPondError('invalid_input', 'Report may only address returned memories', {field:'observations'});
      const signalRows: Array<{id:string;kind:'review_memory'|'review_association';domain:MemoryDomainRef;spaceId:string|null;memoryType:string|null;memoryAId:string;memoryBId:string|null;reason:string;context:string;sourceRefs:SourceReference[]}> = [];
      for (const item of observations) {
        if (!item.issue) continue;
        const node = await this.db.get<any>('SELECT domain_kind,domain_id FROM nodes WHERE id=?',[item.memoryId]);
        if (!node) throw new Error('Memory to review no longer exists');
        signalRows.push({id:crypto.randomUUID(),kind:'review_memory',domain:{kind:node.domain_kind,id:node.domain_id},spaceId:null,memoryType:null,
          memoryAId:item.memoryId,memoryBId:null,reason:`${item.issue}: ${item.reason}`,context:item.context!,sourceRefs:item.sourceRefs});
      }
      for (const pair of coUses) {
        const rows = await this.db.all<any>(`SELECT DISTINCT n.id,n.domain_kind,n.domain_id FROM nodes n JOIN memory_memberships m ON m.memory_id=n.id
          WHERE n.id IN (?,?) AND n.superseded_by IS NULL AND m.active=1 AND m.space_id=? AND m.memory_type=?`,
          [...pair.memoryIds,pair.spaceId,pair.memoryType]);
        if (rows.length !== 2 || rows[0].domain_kind !== rows[1].domain_kind || rows[0].domain_id !== rows[1].domain_id)
          throw new Error('Co-use pair needs one active domain/space/type; no cross-scope suggestion is recorded');
        signalRows.push({id:crypto.randomUUID(),kind:'review_association',domain:{kind:rows[0].domain_kind,id:rows[0].domain_id},
          spaceId:pair.spaceId,memoryType:pair.memoryType,memoryAId:pair.memoryIds[0],memoryBId:pair.memoryIds[1],
          reason:pair.reason,context:pair.context,sourceRefs:[]});
      }
      const feedback = observations.length ? await this.recordRecallFeedbackLocked({recallId:input.recallId,runId:input.runId,hostId:input.hostId,
        decisions:observations.map(({memoryId,disposition,reason})=>({memoryId,disposition,reason}))}) : {recallId:input.recallId,recorded:0,replayed:0};
      const now=Date.now();
      const receipt={reportId:input.reportId,recallId:input.recallId,feedback,signals:signalRows.map(({id,kind})=>({id,kind})),
        next:signalRows.length?'memory_improvement_list: review suggestions in their original domain; verify evidence before changing memory':'no memory maintenance required'};
      await this.db.run('INSERT INTO memory_use_reports(id,recall_id,request_hash,payload,receipt,created_at) VALUES (?,?,?,?,?,?)',
        [input.reportId,input.recallId,requestHash,stableJSON(normalized),stableJSON(receipt),now]);
      for (const row of signalRows) await this.db.run(`INSERT INTO memory_improvement_signals
        (id,report_id,kind,domain_kind,domain_id,space_id,memory_type,memory_a_id,memory_b_id,reason,context,source_refs,status,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'pending',?,?)`,
        [row.id,input.reportId,row.kind,row.domain.kind,row.domain.id,row.spaceId,row.memoryType,row.memoryAId,row.memoryBId,
          row.reason,row.context,stableJSON(row.sourceRefs),now,now]);
      await this.source.logAction({action:'memory_use_reported',reason:stableJSON({reportId:input.reportId,recallId:input.recallId,signals:signalRows.length})});
      return receipt;
    });
  }

  /** Pending suggestions are domain-scoped and carry no authority to edit. */
  async listImprovementSignals(context: DomainReadContext|undefined, limit=10) {
    if (!Number.isInteger(limit) || limit<1 || limit>50) throw new Error('limit must be 1..50');
    const domains=context?resolveReadDomains(context):undefined;
    if (domains&&!domains.length) return [];
    const where=domains?domains.map(()=>'(s.domain_kind=? AND s.domain_id=?)').join(' OR '):'1=1';
    const rows=await this.db.all<any>(`SELECT s.* FROM memory_improvement_signals s WHERE s.status='pending' AND (${where})
      AND (s.domain_kind!='session' OR EXISTS(SELECT 1 FROM memory_domains d WHERE d.kind='session' AND d.id=s.domain_id AND d.status IN ('active','paused')))
      ORDER BY CASE s.kind WHEN 'review_memory' THEN 0 ELSE 1 END,s.created_at,s.id LIMIT ?`,
      [...(domains?.flatMap(d=>[d.kind,d.id])??[]),limit]);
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
      if(!row)throw new Error('Improvement signal not found');
      const domains=input.context?resolveReadDomains(input.context):undefined;
      if(domains&&!domains.some(d=>d.kind===row.domain_kind&&d.id===row.domain_id))throw new Error('Improvement signal outside readable domains');
      if(row.domain_kind==='session'){
        const session=await this.db.get<any>("SELECT status FROM memory_domains WHERE kind='session' AND id=?",[row.domain_id]);
        if(!session||!['active','paused'].includes(session.status))throw new Error('Session is closed');
      }
      if(row.status!=='pending'){
        if(row.status===input.status&&row.resolution===input.reason)return{id:input.signalId,status:input.status,replayed:true};
        throw new Error('Improvement signal already resolved differently');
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

  private async authorizeRecall(recallId:string, context?:DomainReadContext): Promise<void> {
    if(!context)return;
    const row=await this.db.get<{result_ids:string}>('SELECT result_ids FROM memory_recalls WHERE id=?',[recallId]);
    if(!row)throw new MindPondError('scope_denied','Recall unavailable in current scope');
    for(const entry of JSON.parse(row.result_ids) as Array<{id:string}>) {
      const node=await this.source.getNodeById(entry.id,{trackAccess:false});
      if(!node)throw new MindPondError('scope_denied','Recall target no longer available in current scope');
      await this.source.assertNodeInReadableDomains(node,context);
    }
  }
}
