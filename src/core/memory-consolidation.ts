/**
 * Memory Consolidation — L2 aggregation, L3 distillation, nightly maintenance
 * (P3: inspired by TencentDB Agent Memory's sleep/consolidation cycle)
 *
 * L2: Aggregates recent L1 atoms into "scene blocks" (thematic clusters)
 * L3: Distills L2 scenes into a persistent Persona summary
 * Maintenance: decay stale nodes, archive cold L0, report stats
 */

import type { GraphMemory, MemoryMembership, MemoryNode } from './graph-memory.js';
import type { LLMClient } from './llm.js';
import { MindPondError } from './errors.js';
import { createModuleLogger } from '../infra/logger.js';
import crypto from 'node:crypto';

const logger = createModuleLogger('memory-consolidation');
const offerTtl = 10 * 60_000;
const preview = ({id, content}: Pick<MemoryNode, 'id' | 'content'>, idx: number) => ({idx, id, content});

// ─── Config ──────────────────────────────────────────────────────────────────

export interface ConsolidationConfig {
  /** Opt-in legacy scene/persona automation. General profiles use organization synthesize. */
  legacyProfiles: boolean;
  /** Min L1 nodes needed before triggering L2 aggregation */
  l2MinAtoms: number;
  /** Max L1 atoms to feed into one L2 aggregation call */
  l2MaxBatch: number;
  /** Min L2 scenes needed before triggering L3 distillation */
  l3MinScenes: number;
  /** Decay: nodes older than this (ms) get importance reduced */
  decayOlderThanMs: number;
  /** Decay factor per maintenance run */
  decayFactor: number;
  /** Archive L0 older than this (ms) with 0 access */
  archiveOlderThanMs: number;
  /** Safety: keep at least this many active L0 nodes */
  archiveMinKeep: number;
  /** Nightly edge weaving: relate today's nodes to each other + old knowledge */
  weaveEnabled: boolean;
  /** Weaving window: nodes created within this period are "today's material" */
  weaveWindowMs: number;
  /** Max recent nodes fed into one weave call */
  weaveMaxNodes: number;
  /** Throttle: skip weaving if last run was within this period (runFullCycle path) */
  weaveMinIntervalMs: number;
  /** L3 persona re-distillation: re-run at least this often (ms) even when no
   *  new L2 scenes triggered it. Checked by nightly maintenance. */
  l3RedistillIntervalMs: number;
  /** Number of edges per explicit operator inspection. */
  edgeReviewBatchSize: number;
  /**
   * Noise filter (host-supplied): nodes whose first 200 chars match this regex
   * are excluded from edge weaving (e.g. host's own test residue).
   * Default: undefined — no filtering.
   */
  testContentPattern?: string;
}

const DEFAULT_CONFIG: ConsolidationConfig = {
  legacyProfiles: false,
  l2MinAtoms: 8,
  l2MaxBatch: 30,
  l3MinScenes: 3,
  decayOlderThanMs: 30 * 24 * 3600 * 1000, // 30 days
  decayFactor: 0.9,
  archiveOlderThanMs: 90 * 24 * 3600 * 1000, // 90 days
  archiveMinKeep: 50,
  weaveEnabled: true,
  weaveWindowMs: 24 * 3600 * 1000,
  weaveMaxNodes: 20,
  weaveMinIntervalMs: 4 * 3600 * 1000, // 4h — daytime cycles throttle, nightly always runs
  l3RedistillIntervalMs: 7 * 24 * 3600 * 1000, // 7 days — persona refresh cadence
  edgeReviewBatchSize: 12,
};

// ─── Consolidation Engine ─────────────────────────────────────────────────────

export class MemoryConsolidation {
  private graphMemory: GraphMemory;
  private llmClient?: LLMClient;
  private config: ConsolidationConfig;
  private running = false;
  private lastWeaveAt = 0;
  /** Two-phase mode: node ids already offered/committed this weave window. */
  private weaveProcessed = new Set<string>();
  /** Candidate ids are server-issued capability data. Never trust a client to
   * submit arbitrary memory ids in a weave commit. */
  private weaveOffers = new Map<string, { candidateIds: string[]; expiresAt: number }>();
  private l2Offers = new Map<string, { atoms: MemoryNode[]; expiresAt: number }>();
  private l3Offers = new Map<string, { scenes: MemoryNode[]; existing: MemoryNode | null; expiresAt: number }>();
  /** Claims and commits share the lock. Concurrent callers cannot issue or
   * consume the same offer twice. No model calls run inside the lock. */
  private offerLock: Promise<void> = Promise.resolve();
  /** Rolling anchor for weaveProcessed — the set resets each weave window so it stays bounded. */
  private weaveWindowStartedAt = Date.now();
  /** Lazily compiled from config.testContentPattern. */
  private noiseRegex?: RegExp;

  constructor(graphMemory: GraphMemory, llmClient?: LLMClient, config?: Partial<ConsolidationConfig>) {
    this.graphMemory = graphMemory;
    this.llmClient = llmClient;
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  /** Host-configurable noise filter for weave candidates (default: no filtering). */
  private isNoise(content: string): boolean {
    if (!this.config.testContentPattern) return false;
    if (!this.noiseRegex) this.noiseRegex = new RegExp(this.config.testContentPattern, 'i');
    return this.noiseRegex.test(content.slice(0, 200));
  }

  private async withOfferLock<T>(work: () => Promise<T>): Promise<T> {
    const previous = this.offerLock;
    let release!: () => void;
    this.offerLock = new Promise<void>(resolve => { release = resolve; });
    await previous;
    try {
      const now = Date.now();
      for (const offers of [this.l2Offers, this.l3Offers, this.weaveOffers])
        for (const [id, offer] of offers) if (offer.expiresAt < now) offers.delete(id);
      return await work();
    } finally {
      release();
    }
  }

  private async ask(prompt: string, persona = false) {
    const response = await this.llmClient!.chat([{role: 'user', content: prompt}], {
      temperature: persona ? 0.2 : 0.1, maxTokens: 131072, maxThinkingTokens: persona ? 3000 : 2000,
    });
    return response.choices?.[0]?.message?.content ?? '';
  }

  private async consolidate<T>(stage: string, empty: T, run: () => Promise<T>): Promise<T> {
    if (!this.llmClient || this.running) return empty;
    this.running = true;
    try { return await run(); }
    catch (err) { logger.error(`${stage} failed: ${err}`); return empty; }
    finally { this.running = false; }
  }

  async aggregateL2(): Promise<number> {
    return this.consolidate('L2 aggregation', 0, async () => {
      const batch = await this.buildL2Batch();
      return batch ? (await this.commitL2Batch(batch.batchId, await this.ask(batch.prompt))).scenes : 0;
    });
  }

  async distillL3(): Promise<boolean> {
    return this.consolidate('L3 distillation', false, async () => {
      const batch = await this.buildL3Batch();
      return batch ? (await this.commitL3Batch(batch.batchId, await this.ask(batch.prompt, true))).completed : false;
    });
  }

  private async checkSources(batchId: string, stage: 'L2' | 'L3', sources: MemoryNode[]) {
    const current = await this.graphMemory.consolidationSources({ids: sources.map(n => n.id)});
    const byId = new Map(current.map(n => [n.id, n]));
    for (const source of sources) {
      const node = byId.get(source.id);
      if (node && node.content === source.content && node.layer === source.layer && node.sessionId === source.sessionId) continue;
      (stage === 'L2' ? this.l2Offers : this.l3Offers).delete(batchId);
      throw new MindPondError('stale_version', `${stage} source ${source.id} changed since the batch was issued`, {
        retryable: true, nextAction: `重新领取 ${stage} 批次，按最新源内容重做。旧 batchId 已作废。`,
      });
    }
  }

  /** Claim a bounded, single-session L1 batch for L2 aggregation. */
  async buildL2Batch(): Promise<{
    batchId: string;
    atoms: Array<{ idx: number; id: string; content: string }>;
    prompt: string;
  } | null> {
    return this.withOfferLock(async () => {
      const offered = new Set([...this.l2Offers.values()].flatMap(offer => offer.atoms.map(node => node.id)));
      const bySession = new Map<string | undefined, MemoryNode[]>();
      for (const node of await this.graphMemory.consolidationSources({atoms: true})) {
        if (offered.has(node.id)) continue;
        const key = node.sessionId;
        const group = bySession.get(key) ?? [];
        group.push(node);
        bySession.set(key, group);
      }
      const atoms = [...bySession.values()]
        .filter(group => group.length >= this.config.l2MinAtoms)
        .sort((a, b) => a[0].createdAt - b[0].createdAt)[0]
        ?.slice(0, this.config.l2MaxBatch);
      if (!atoms || atoms.length < this.config.l2MinAtoms) return null;

      const batchId = crypto.randomUUID();
      this.l2Offers.set(batchId, { atoms, expiresAt: Date.now() + offerTtl });
      return {
        batchId,
        atoms: atoms.map(preview),
        prompt: this.buildL2Prompt(atoms.map((node, idx) => `[${idx}] ${node.content}`).join('\n')),
      };
    });
  }

  /** Apply a response only to the exact L1 atoms issued in buildL2Batch().
   * R04: the commit never consumes the offer before its own preconditions
   * hold — an invalid reply keeps the batch held (correctable retry on the
   * same batchId), and a source atom edited/superseded since build time is
   * rejected as stale instead of weaving scenes into a moved foundation. */
  async commitL2Batch(batchId: string, reply: string): Promise<{ scenes: number; completed: boolean }> {
    return this.withOfferLock(async () => {
      const offer = this.l2Offers.get(batchId);
      if (!offer) {
        throw new MindPondError('stale_lease', 'L2 batch is missing or expired; retrieve a new L2 batch', {
          retryable: true, nextAction: '重新 GET /api/consolidate/l2/batch 领取新批次；不要复用旧 batchId',
        });
      }
      await this.checkSources(batchId, 'L2', offer.atoms);
      const parsed = this.parseL2Response(reply);
      if (parsed === null) {
        throw new MindPondError('invalid_input', 'L2 reply is not a valid scenes JSON object', {
          field: 'reply', nextAction: '按批次提示词的输出契约修正回复后，向同一 batchId 重新提交；批次仍被保留',
        });
      }
      const used = new Set<number>();
      let created = 0;
      for (const scene of parsed) {
        const indices = [...new Set(scene.atomIndices)]
          .filter(idx => Number.isInteger(idx) && idx >= 0 && idx < offer.atoms.length && !used.has(idx));
        if (indices.length === 0 || !scene.summary.trim() || scene.summary.length > 8_000) continue;
        indices.forEach(idx => used.add(idx));
        const l2Node = await this.graphMemory.createNode({
          dimension: 'event', layer: 'L2', content: scene.summary.trim(), importance: 7,
          tags: ['scene', scene.theme.trim().slice(0, 120) || 'untitled'], sessionId: offer.atoms[0].sessionId,
        });
        for (const idx of indices) await this.graphMemory.createEdge(offer.atoms[idx].id, l2Node.id, 'aggregates', 0.7);
        created++;
      }
      this.l2Offers.delete(batchId);
      if (created > 0) logger.info(`L2 aggregation: created ${created} scene(s) from ${offer.atoms.length} L1 atoms`);
      return { scenes: created, completed: true };
    });
  }

  /** Claim global L2 scenes for persona distillation. Scoped scenes never enter a global persona. */
  async buildL3Batch(): Promise<{
    batchId: string;
    scenes: Array<{ idx: number; id: string; content: string }>;
    existing: { id: string; content: string } | null;
    prompt: string;
  } | null> {
    return this.withOfferLock(async () => {
      if (this.l3Offers.size > 0) return null;
      const scenes = await this.graphMemory.getUnscopedNodesByLayer('L2', 50);
      if (scenes.length < this.config.l3MinScenes) return null;
      const existing = (await this.graphMemory.getUnscopedNodesByLayer('L3', 1))[0] ?? null;
      const batchId = crypto.randomUUID();
      this.l3Offers.set(batchId, { scenes, existing, expiresAt: Date.now() + offerTtl });
      return {
        batchId,
        scenes: scenes.map(preview),
        existing: existing ? { id: existing.id, content: existing.content } : null,
        prompt: this.buildL3Prompt(scenes.map((scene, idx) => `[scene-${idx}] ${scene.content}`).join('\n'), existing?.content ?? ''),
      };
    });
  }

  /** Persist an issued L3 persona response. R04: same offer discipline as L2 —
   * stale scene/persona sources are rejected as stale_version (offer voided),
   * an invalid persona reply keeps the offer held for a corrected retry. */
  async commitL3Batch(batchId: string, reply: string): Promise<{ completed: boolean }> {
    return this.withOfferLock(async () => {
      const offer = this.l3Offers.get(batchId);
      if (!offer) {
        throw new MindPondError('stale_lease', 'L3 batch is missing or expired; retrieve a new L3 batch', {
          retryable: true, nextAction: '重新 GET /api/consolidate/l3/batch 领取新批次；不要复用旧 batchId',
        });
      }
      await this.checkSources(batchId, 'L3', offer.existing ? [...offer.scenes, offer.existing] : offer.scenes);
      const persona = reply.trim();
      if (persona.length < 20 || persona.length > 16_000) {
        throw new MindPondError('invalid_input', `persona text must be 20–16000 characters (got ${persona.length})`, {
          field: 'reply', nextAction: '修正画像正文后向同一 batchId 重新提交；批次仍被保留',
        });
      }
      if (offer.existing) {
        await this.graphMemory.updateNodeContent(offer.existing.id, persona);
        logger.info(`L3 persona updated (${persona.length} chars)`);
      } else {
        const l3Node = await this.graphMemory.createNode({ dimension: (await this.graphMemory.getDimensionConfiguration()).defaultDimension, layer: 'L3', content: persona, importance: 10, tags: ['persona'] });
        for (const scene of offer.scenes) await this.graphMemory.createEdge(scene.id, l3Node.id, 'distills', 0.8);
        logger.info(`L3 persona created (${persona.length} chars)`);
      }
      this.l3Offers.delete(batchId);
      await this.graphMemory.setMeta('l3_last_distill_at', String(Date.now()));
      return { completed: true };
    });
  }

  /** True when the L3 persona hasn't been distilled within l3RedistillIntervalMs. */
  private async l3Due(): Promise<boolean> {
    const last = Number((await this.graphMemory.getMeta('l3_last_distill_at')) ?? 0);
    return Date.now() - last >= this.config.l3RedistillIntervalMs;
  }

  // ─── Nightly Edge Weaving (Graph Integration) ─────────────────────────────

  /**
   * Weave semantic edges between recent nodes and existing knowledge.
   * This is what makes the graph "learn from experience": today's problems,
   * solutions, and facts get connected to older related memories, so future
   * ripple retrieval can walk from a symptom straight to its fix.
   *
   * Two passes per recent node:
   *   1. Candidate recall: graph search (hybrid ANN+ngram) for related old nodes
   *   2. LLM judgment: which candidates are genuinely related, and how
   *
   * Edge direction: from NEW node → OLD node (BFS ripples follow from→to,
   * so hitting today's memory pulls in the historical answer it needs).
   */
  async weaveEdges(force = false): Promise<{ candidates: number; woven: number }> {
    if (!this.llmClient) return { candidates: 0, woven: 0 }; // service mode: weaving runs via /api/weave/batch+commit
    if (!this.config.weaveEnabled) return { candidates: 0, woven: 0 };
    if (this.running) return { candidates: 0, woven: 0 };
    // Throttle: daytime full-cycles skip if woven recently; nightly maintenance forces
    if (!force && Date.now() - this.lastWeaveAt < this.config.weaveMinIntervalMs) {
      logger.debug('Weave throttled: last run too recent');
      return { candidates: 0, woven: 0 };
    }
    this.running = true;

    try {
      const since = Date.now() - this.config.weaveWindowMs;
      const recent = await this.graphMemory.consolidationSources({since, limit: this.config.weaveMaxNodes});
      if (recent.length < 2) {
        logger.info(`Weave skip: only ${recent.length} recent node(s)`);
        return { candidates: 0, woven: 0 };
      }

      // 过滤噪声节点（host 通过 config.testContentPattern 配置；默认不过滤）
      const meaningful = recent.filter(n => !this.isNoise(n.content));
      if (meaningful.length < 2) {
        logger.info(`Weave skip: only ${meaningful.length} meaningful node(s) after noise filter (${recent.length - meaningful.length} filtered)`);
        return { candidates: 0, woven: 0 };
      }

      let candidates = 0;
      let woven = 0;

      for (const node of meaningful) {
        const related = await this.weaveCandidates(node);
        if (!related?.length) continue;
        candidates += related.length;

        // LLM judges which candidates deserve an edge, and what kind
        const prompt = this.buildWeavePrompt(node, related);
        let raw: string;
        try {
          raw = await this.ask(prompt);
        } catch (err) {
          logger.warn(`Weave: LLM call failed for node ${node.id.slice(0, 8)}: ${err}`);
          continue;
        }

        const links = this.parseWeaveResponse(raw, related.map(r => r.id));
        if (!links.length) continue;
        const members = await this.graphMemory.membershipsByMemory([node.id, ...links.map(l => l.to)], true);
        for (const link of links) {
          try {
            const result = await this.applyPlacement(this.placement(members, node.id, link), link);
            if (result.reason) logger.info('Weave skip: ' + result.reason);
            else woven++;
          } catch (err) {
            logger.warn(`Weave: edge create failed: ${err}`);
          }
        }
      }

      logger.info(`🕸️ Edge weaving: ${meaningful.length} meaningful nodes (${recent.length - meaningful.length} test noise filtered), ${candidates} candidates, ${woven} edges woven`);
      this.lastWeaveAt = Date.now();
      return { candidates, woven };
    } finally {
      this.running = false;
    }
  }

  private async weaveCandidates(node: MemoryNode) {
    try {
      const hits = await this.graphMemory.search({
        query: node.content, limit: 8, minScore: 0.15,
        ...(node.sessionId ? {sessionId: node.sessionId} : {}),
      });
      return hits.filter(h => h.node.id !== node.id).map(({node: {id, content}}) => ({id, content}));
    } catch {
      logger.warn(`Weave: search failed for node ${node.id.slice(0, 8)}, skipping recall`);
    }
  }

  /** Resolve all placements before applying a host batch. The in-process
   * organizer uses the same rule: prefer the earliest shared active placement. */
  private placement(members: Map<string, MemoryMembership[]>, from: string,
    link: {to: string; label: string; spaceId?: string; memoryType?: string}) {
    if (link.label === 'contradicts')
      return {skip: 'legacy weave route does not apply contradicts; use the organization flow for conditional supersession'};
    let shared = false;
    for (const a of members.get(from) ?? []) {
      const b = members.get(link.to)?.find(m => m.spaceId === a.spaceId && m.memoryType === a.memoryType);
      if (!b) continue;
      shared = true;
      if (link.spaceId === undefined || (link.spaceId === a.spaceId && link.memoryType === a.memoryType))
        return {a, b};
    }
    if (!shared) return {skip: 'no shared active membership in the same space and memory type'};
    throw new MindPondError('invalid_input',
      `requested weave placement ${link.spaceId}/${link.memoryType} is not a shared membership of both nodes`, {
        field: 'links.spaceId', nextAction: '从两个节点共同拥有的 space/memoryType 中选择位置，或同时省略两个字段。',
      });
  }

  private async applyPlacement(place: ReturnType<MemoryConsolidation['placement']>,
    link: {weight: number; reason: string; context: string}) {
    if (!place.a) return {reason: place.skip};
    const {a, b} = place;
    const {spaceId, memoryType} = a;
    await this.graphMemory.upsertAssociation(a.id, b.id, spaceId, memoryType, link.weight, {
      reason: link.reason, context: link.context,
    });
    return {spaceId, memoryType};
  }

  private buildWeavePrompt(node: { content: string }, related: { id: string; content: string }[]): string {
    const relatedText = related.map((r, i) => `[${i}] ${r.content}`).join('\n');
    return `你是记忆图谱的管理员。判断下面哪些旧记忆与新记忆有真实关联。

新记忆: ${node.content}

候选旧记忆:
${relatedText}

规则:
- 只连接在具体任务中共同回想有实际价值的记忆；同项目、同主题本身不构成依据
- 每条关联必须写 reason（共同回想的具体价值与观察依据）和 context（可脱离对话理解的适用场景、对象、条件与例外），禁止编造缺失背景
- 原场景缺失或只有表面矛盾时暂缓，不以当前任务不同为由否定历史关联
- label 从这些里选: related, similar-to, caused-by, fixes, supports, contradicts
- 本兼容接口不处理 contradicts；请交给有完整范围和来源的 organization 流程确认条件，不自动覆盖旧事实
- weight: 0.3-0.9, 关联越强越高
- 没有真实关联就返回空数组

必须只输出 JSON，不要任何解释文字；无关联时输出 {"links":[]}
输出格式:
{"links":[{"idx":0,"label":"related","weight":0.5,"reason":"一起回想的具体价值","context":"完整适用条件及例外"}]}`;
  }

  private parseWeaveResponse(raw: string, candidateIds: string[]): {to:string;label:string;weight:number;reason:string;context:string}[] {
    try {
      // 容错提取：思考模型可能输出解释文字+JSON 混合体，从中挖出第一个 {..} 块
      let cleaned = raw.replace(/```json?\n?/g, '').replace(/```\n?/g, '').trim();
      if (!cleaned.startsWith('{')) {
        const start = cleaned.indexOf('{');
        const end = cleaned.lastIndexOf('}');
        if (start >= 0 && end > start) {
          cleaned = cleaned.slice(start, end + 1);
        }
      }
      const parsed = JSON.parse(cleaned);
      const links = parsed.links;
      if (!Array.isArray(links)) return [];
      return links
        .filter((l: any) => Number.isInteger(l.idx) && l.idx >= 0 && l.idx < candidateIds.length)
        .filter((l: any) => typeof l.label === 'string' && Number.isFinite(l.weight) && typeof l.reason === 'string' && !!l.reason.trim() && typeof l.context === 'string' && !!l.context.trim())
        .map((l: any) => ({
          to: candidateIds[l.idx],
          label: l.label,
          weight: Math.max(0.1, Math.min(0.95, l.weight)), reason: l.reason, context: l.context,
        }));
    } catch {
      logger.warn('Weave response parse failed');
      return [];
    }
  }

  // ─── Two-phase weave API (service mode: MindPond proposes, host LLM judges) ──

  /**
   * Build one weave batch: a meaningful recent node + its nearest candidates +
   * the judgment prompt. The host LLM answers; commitWeaveVerdicts() applies.
   * Returns null when there is nothing to weave right now.
   */
  async buildWeaveBatch(): Promise<{
    nodeId: string; nodeContent: string;
    candidates: Array<{ idx: number; id: string; content: string }>;
    prompt: string;
  } | null> {
    return this.withOfferLock(async () => {
      const now = Date.now();
      // Roll the processed-set with the weave window: keeps it bounded and lets
      // nodes become eligible again in the next window.
      if (now - this.weaveWindowStartedAt >= this.config.weaveWindowMs) {
        this.weaveProcessed.clear();
        this.weaveWindowStartedAt = now;
      }
      const since = now - this.config.weaveWindowMs;
      const recent = await this.graphMemory.consolidationSources({since, limit: this.config.weaveMaxNodes});
      const meaningful = recent.filter(n => !this.isNoise(n.content));

      for (const node of meaningful) {
        // Skip nodes already processed by the two-phase flow this window
        if (this.weaveProcessed.has(node.id) || this.weaveOffers.has(node.id)) continue;
        const related = await this.weaveCandidates(node);
        if (!related) continue; // Failed reads must remain eligible for retry.
        if (related.length === 0) { this.weaveProcessed.add(node.id); continue; }
        const prompt = this.buildWeavePrompt(node, related);
        this.weaveOffers.set(node.id, { candidateIds: related.map(item => item.id), expiresAt: Date.now() + offerTtl });
        return {
          nodeId: node.id,
          nodeContent: node.content,
          candidates: related.map(preview),
          prompt,
        };
      }
      return null;
    });
  }

  /**
   * Commit the host LLM's weave verdicts for one node. R04: the offer is a
   * server-issued capability and is consumed exactly once — after every link
   * has been validated and resolved. Shape/basis/placement errors throw before
   * any mutation and keep the offer held so the host can correct and resubmit
   * to the same nodeId; an accepted verdict (including an empty one or one
   * whose links are all skipped with reasons) consumes it. upsertAssociation
   * is idempotent, so a retry after a mid-apply failure never duplicates edges.
   */
  async commitWeaveVerdicts(
    nodeId: string,
    links: Array<{ idx: number; label: string; weight: number; reason?: string; context?: string; spaceId?: string; memoryType?: string }>,
    candidateIds: string[],
  ): Promise<{ woven: number; applied: Array<{ idx: number; spaceId: string; memoryType: string }>; skipped: Array<{ idx: number; reason: string }> }> {
    return this.withOfferLock(async () => {
      const offer = this.weaveOffers.get(nodeId);
      if (!offer) {
        throw new MindPondError('stale_lease', 'weave batch is missing, expired, or does not match its issued candidates', {
          retryable: true, nextAction: '重新 GET /api/weave/batch 领取新批次；不要复用旧 nodeId',
        });
      }
      if (offer.candidateIds.length !== candidateIds.length ||
        offer.candidateIds.some((id, index) => id !== candidateIds[index])) {
        throw new MindPondError('invalid_input', 'candidateIds do not match the issued weave batch', {
          field: 'candidateIds', nextAction: '原样回传批次签发的 candidateIds 后向同一 nodeId 重新提交；批次仍被保留',
        });
      }
      // Pass 1 — validate every link before touching the graph.
      const validated = links.map((link, position) => {
        const field = `links[${position}]`;
        if (typeof link?.idx !== 'number' || !Number.isInteger(link.idx) || link.idx < 0 || link.idx >= candidateIds.length) {
          throw new MindPondError('invalid_input', `link idx must be an integer within 0..${candidateIds.length - 1}`, {
            field: `${field}.idx`, nextAction: '按签发的 candidateIds 修正 idx 后向同一 nodeId 重新提交；批次仍被保留',
          });
        }
        if (typeof link.label !== 'string' || !link.label.trim()) {
          throw new MindPondError('invalid_input', 'label (non-empty string) required', { field: `${field}.label`, nextAction: '补充 label 后向同一 nodeId 重新提交；批次仍被保留' });
        }
        if (typeof link.weight !== 'number' || !Number.isFinite(link.weight)) {
          throw new MindPondError('invalid_input', 'weight (finite number) required', { field: `${field}.weight`, nextAction: '补充 weight 后向同一 nodeId 重新提交；批次仍被保留' });
        }
        if (typeof link.reason !== 'string' || !link.reason.trim() || link.reason.length > 2000 ||
            typeof link.context !== 'string' || !link.context.trim() || link.context.length > 2000) {
          throw new MindPondError('invalid_input', 'association reason and context are required (1–2000 characters each)', {
            field: `${field}.reason`, nextAction: '按共同回想价值补全 reason 与适用条件 context 后向同一 nodeId 重新提交；批次仍被保留',
          });
        }
        if ((link.spaceId !== undefined) !== (link.memoryType !== undefined)) {
          throw new MindPondError('invalid_input', 'placement requires spaceId and memoryType together', {
            field: `${field}.spaceId`, nextAction: '同时提供 spaceId 与 memoryType，或两者都省略；批次仍被保留',
          });
        }
        return {
          idx: link.idx,
          to: candidateIds[link.idx],
          label: link.label,
          weight: Math.max(0.1, Math.min(0.95, link.weight)),
          reason: link.reason,
          context: link.context,
          spaceId: link.spaceId,
          memoryType: link.memoryType,
        };
      });
      const members = await this.graphMemory.membershipsByMemory(validated.length ? [nodeId, ...validated.map(v => v.to)] : [], true);
      const resolved = validated.map(link => ({link, place: this.placement(members, nodeId, link)}));
      const applied: Array<{ idx: number; spaceId: string; memoryType: string }> = [];
      const skipped: Array<{ idx: number; reason: string }> = [];
      for (const {link, place} of resolved) {
        const result = await this.applyPlacement(place, link);
        if (result.reason !== undefined) skipped.push({idx: link.idx, reason: result.reason});
        else applied.push({idx: link.idx, spaceId: result.spaceId, memoryType: result.memoryType});
      }
      this.weaveOffers.delete(nodeId);
      this.weaveProcessed.add(nodeId);
      this.lastWeaveAt = Date.now();
      if (applied.length > 0) logger.info(`Weave commit: ${applied.length} applied, ${skipped.length} skipped for node ${nodeId.slice(0, 8)}`);
      return { woven: applied.length, applied, skipped };
    });
  }

  /** @deprecated Scores without contextual evidence cannot change a link. */
  async reviewEdgeWeights(): Promise<number> {
    return 0;
  }

  /** Read-only evidence for operators identifying links that need review.
   * The cursor advances only on explicit inspection, never during maintenance. */
  async buildEdgeReviewBatch(): Promise<{
    items: Array<{ idx: number; edgeId: string; label: string; weight: number; fromContent: string; toContent: string }>;
    prompt: string;
  } | null> {
    const size = this.config.edgeReviewBatchSize;
    let cursor = Number((await this.graphMemory.getMeta('edge_review_cursor')) ?? 0);
    let rows = await this.graphMemory.listEdgesWithEndpoints(cursor, size);
    if (rows.length === 0 && cursor > 0) {
      // Wrapped past the last row — restart from the top.
      rows = await this.graphMemory.listEdgesWithEndpoints(0, size);
    }
    if (rows.length === 0) return null;
    // Short page means we hit the end: next run wraps to 0.
    const nextCursor = rows.length < size ? 0 : rows[rows.length - 1].rid;
    await this.graphMemory.setMeta('edge_review_cursor', String(nextCursor));

    const items = rows.map((r, idx) => ({
      idx,
      edgeId: r.edge.id,
      label: r.edge.label,
      weight: r.edge.weight,
      fromContent: r.fromContent,
      toContent: r.toContent,
    }));
    return { items, prompt: 'Inspect the original context before reviewing links. Use memory_association_review or the organization workflow. Score-only updates are deferred.' };
  }

  /** @deprecated Existing callers receive zero changes. */
  async commitEdgeReviewVerdicts(
    _items: Array<{ idx: number; edgeId: string; label: string; weight: number }>,
    _verdicts: Array<{ idx: number; score: number }>
  ): Promise<number> {
    return 0;
  }

  /**
   * Community detection via label propagation (no LLM, no embedding — pure graph topology).
   * Finds clusters of tightly-connected memories (e.g. "K10 debugging cluster", "ai-teacher cluster").
   * Communities become L2 scene candidates and get tagged on member nodes.
   */
  async detectCommunities(): Promise<{ communities: number; tagged: number }> {
    if (!this.graphMemory) return { communities: 0, tagged: 0 };
    const db = (this.graphMemory as any).db;
    if (!db) return { communities: 0, tagged: 0 };

    // Load associative edges for topology (deleted edges are gone for good)
    const edges = await db.all(`SELECT from_id, to_id, label FROM edges WHERE label IN ('related','similar-to','caused-by','fixes','supports')`);
    if (edges.length < 10) return { communities: 0, tagged: 0 };

    // Build adjacency
    const adj = new Map<string, Set<string>>();
    for (const e of edges) {
      if (!adj.has(e.from_id)) adj.set(e.from_id, new Set());
      if (!adj.has(e.to_id)) adj.set(e.to_id, new Set());
      adj.get(e.from_id)!.add(e.to_id);
      adj.get(e.to_id)!.add(e.from_id);
    }

    // Label propagation: each node adopts the most common label among neighbors
    const labels = new Map<string, string>();
    const ids = [...adj.keys()];
    for (const id of ids) labels.set(id, id);
    for (let iter = 0; iter < 10; iter++) {
      let changed = 0;
      // Asynchronous update in random-ish order
      for (const id of ids) {
        const neighbors = adj.get(id)!;
        if (neighbors.size === 0) continue;
        const counts = new Map<string, number>();
        for (const n of neighbors) {
          const l = labels.get(n);
          if (l) counts.set(l, (counts.get(l) ?? 0) + 1);
        }
        let best = labels.get(id)!;
        let bestCount = 0;
        for (const [l, c] of counts) if (c > bestCount) { best = l; bestCount = c; }
        if (best !== labels.get(id)) { labels.set(id, best); changed++; }
      }
      if (changed === 0) break;
    }

    // Group into communities (min size 3)
    const groups = new Map<string, string[]>();
    for (const [id, label] of labels) {
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label)!.push(id);
    }
    const communities = [...groups.entries()].filter(([, members]) => members.length >= 3);

    // Tag member nodes with community id (merge into existing tags)
    let tagged = 0;
    for (const [label, members] of communities) {
      const communityTag = `community:${label.slice(0, 8)}`;
      for (const nodeId of members) {
        try {
          const node = await this.graphMemory.getNodeById(nodeId, { trackAccess: false });
          if (!node) continue;
          const tags = Array.isArray(node.tags) ? [...node.tags] : [];
          if (!tags.includes(communityTag)) {
            tags.push(communityTag);
            await db.run(`UPDATE nodes SET tags = ? WHERE id = ?`, [JSON.stringify(tags), nodeId]);
            tagged++;
          }
        } catch { /* skip individual failures */ }
      }
    }

    logger.info(`🏘️ Community detection: ${communities.length} communities (≥3 members), ${tagged} nodes tagged`);
    return { communities: communities.length, tagged };
  }

  // ─── Nightly Maintenance ("Deep Sleep") ────────────────────────────────────

  /**
   * Run full maintenance cycle: decay + archive + stats.
   * Designed to run once per 24h (via schedule_wake or cron).
   */
  async runMaintenance(): Promise<{ decayed: number; archived: number; woven: number; reweighted: number; stats: Record<string, number> }> {
    logger.info('🌙 Nightly maintenance started');

    const decayed = await this.graphMemory.decayStaleNodes(
      this.config.decayOlderThanMs,
      this.config.decayFactor
    );

    const archived = await this.graphMemory.archiveColdL0(
      this.config.archiveOlderThanMs,
      this.config.archiveMinKeep
    );

    // Edge weaving — turn today's experience into graph structure (nightly = forced)
    const { woven } = await this.weaveEdges(true);

    // L3 persona: periodic re-distillation even without new L2 scenes —
    // a stale persona should still absorb recent scene drift (cadence: l3RedistillIntervalMs)
    if (this.config.legacyProfiles && await this.l3Due()) {
      await this.distillL3();
    }

    // Keep the existing maintenance receipt shape.
    const reweighted = 0;

    // Community detection — cluster tightly-connected memories (no LLM, pure topology)
    const community = await this.detectCommunities();

    const stats = await this.graphMemory.countByLayer();

    logger.info(`🌙 Maintenance done: decayed=${decayed}, archived=${archived}, woven=${woven}, reweighted=${reweighted}, communities=${community.communities}, stats=${JSON.stringify(stats)}`);
    return { decayed, archived, woven, reweighted, stats };
  }

  // ─── Full consolidation cycle (L2 → L3 → maintenance) ─────────────────────

  /**
   * Run the full consolidation pipeline.
   * Called after L1 extraction completes, or on schedule.
   */
  async runFullCycle(): Promise<void> {
    logger.info('🧠 Consolidation cycle started');
    const l2Count = this.config.legacyProfiles ? await this.aggregateL2() : 0;
    if (l2Count > 0) {
      await this.distillL3();
    }
    // Weave edges so today's fresh atoms connect to the existing graph
    await this.weaveEdges();
    logger.info('🧠 Consolidation cycle complete');
  }

  // ─── Prompt Builders ───────────────────────────────────────────────────────

  private buildL2Prompt(atomsText: string): string {
    return `You are a memory consolidation engine. Group the following atomic memories into thematic "scenes".

Rules:
- Each scene should have a clear theme/topic name
- Each scene summary should be 1-3 sentences capturing the essence
- An atom can belong to at most one scene
- Atoms that don't fit any theme can be left ungrouped

Input atoms:
${atomsText}

Respond in JSON:
{
  "scenes": [
    {
      "theme": "short theme name",
      "summary": "1-3 sentence summary of this scene",
      "atomIndices": [0, 2, 5]
    }
  ]
}

Only output valid JSON, no explanation.`;
  }

  private buildL3Prompt(scenesText: string, existingPersona: string): string {
    const existingSection = existingPersona
      ? `\nExisting persona (update/refine this):\n${existingPersona}\n`
      : '';

    return `You are a memory distillation engine. Synthesize the following scene summaries into a coherent long-term user persona.

The persona should capture:
- Key preferences and habits
- Important constraints and rules
- Recurring themes and interests
- Communication style preferences
${existingSection}
Scene summaries:
${scenesText}

Write the persona as a concise paragraph (100-300 words). No JSON, just plain text.`;
  }

  // ─── Response Parsers ──────────────────────────────────────────────────────

  /** R04: null = malformed reply (caller keeps the batch held for a corrected
   * resubmission); [] = a valid "no scenes" verdict. A scenes array containing
   * shape-violating entries is also malformed, not silently filtered. */
  private parseL2Response(raw: string): { theme: string; summary: string; atomIndices: number[] }[] | null {
    try {
      // Strip markdown code fences if present
      const cleaned = raw.replace(/```json?\n?/g, '').replace(/```\n?/g, '').trim();
      const parsed = JSON.parse(cleaned);
      const scenes = parsed.scenes;
      if (!Array.isArray(scenes)) return null;
      const out: { theme: string; summary: string; atomIndices: number[] }[] = [];
      for (const s of scenes) {
        if (!s || typeof s.theme !== 'string' || typeof s.summary !== 'string' || !Array.isArray(s.atomIndices)) return null;
        const indices = s.atomIndices.filter((i: any) => typeof i === 'number');
        if (indices.length !== s.atomIndices.length) return null;
        out.push({ theme: s.theme, summary: s.summary, atomIndices: indices });
      }
      return out;
    } catch {
      logger.warn('L2 response parse failed');
      return null;
    }
  }
}
