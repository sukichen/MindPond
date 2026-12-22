import * as crypto from 'crypto';
import {associationPlacement,edgePlacements,endpointColumns} from './association-placement.js';
import { type Database } from 'sqlite';
import { createModuleLogger } from '../infra/logger.js';
import { AnchorStore, type AnchorMatch } from './anchors.js';
import { readConversation } from './conversation-memory.js';
import { READABLE_DOMAIN_SQL, resolveReadDomains, sameDomain, type MemoryDomainRef } from './domain.js';
import { embeddingRuntimeSchema } from './embedding-profiles.js';
import { getZhEmbeddingService, isChineseText } from './embedding-zh.js';
import { getEmbeddingService } from './embedding.js';
import { getErrorMessage, MindPondError } from './errors.js';
import type { GraphMemory } from './graph-memory.js';
import { NODE_COLUMNS_NO_EMBEDDING, NODE_COLUMNS_NO_EMBEDDING_N, readMemberships, rowToMembership, rowToNode, type NodeRow } from './graph-records.js';
import { type MemoryAssociation, type MemoryMembership, type MemoryNode, type MemoryQuery, type RetrievalDiagnostics, type SearchResult, type SearchResults } from './graph-types.js';
import { GrowthStore } from './growth.js';
import { type KnowledgeDimension } from './knowledge.js';
import { PriorityQueue } from './priority-queue.js';
import { ProfileRetrieval } from './profile-retrieval.js';
import { ProfileVectorIndex } from './profile-vector-index.js';
import { literalMatches, literalTerms, recallWindow, spreadEvidence } from './recall-strategy.js';
import { SemanticIndex } from './semantic-index.js';
import { SparseRecall } from './sparse-recall.js';
import { trigramExpression } from './text-index.js';
import { cosineSimilarity, VectorIndex } from './vector-index.js';

const logger = createModuleLogger('graph-memory');

/** Index mirrors can be replaced after a concurrent commit. The caller
 * supplies live getters, never a snapshot taken during database startup. */
interface RetrievalSource extends Pick<GraphMemory,'getNodeById' | 'getMemberships'> {
  readonly vectorIndex: VectorIndex;
  readonly zhVectorIndex: VectorIndex | null;
  readonly indexGeneration: number;
  readonly textIndexReady: boolean;
  readonly profileRetrieval: ProfileRetrieval;
  readonly anchors: AnchorStore;
  readonly semanticIndex: SemanticIndex;
  readonly growth: GrowthStore;
  clock(): number;
  refreshIndexIfStale(): Promise<void>;
  associationEvidence(id:string, a:string, b:string): Promise<Pick<MemoryAssociation, 'evidence' | 'evidenceStatus' | 'relations'>>;
}

/** Scope checks, candidate fusion and bounded ripple traversal share one read path. */
export class GraphRetrieval {
  constructor(private readonly db: Database, private readonly source: RetrievalSource) {}

  private readonly DEFAULT_MIN_SCORE = 0.3;
  private readonly DEFAULT_MAX_DEPTH = 2;
  private approximateIndexes=new WeakMap<VectorIndex,{generation:number;index:Promise<ProfileVectorIndex>}>();
  private queryDomains(query: MemoryQuery): MemoryDomainRef[] {
    // M02.b: single shared derivation — session entries in query.domains are
    // validated against query.sessionId, so no caller can widen into another
    // session by listing it.
    return resolveReadDomains({ domains: query.domains, sessionId: query.sessionId });
  }

  async search(query: MemoryQuery): Promise<SearchResults> {
    return this.rankedSearch(query,false);
  }

  private async rankedSearch(query:MemoryQuery,separateLinks:boolean):Promise<SearchResults> {
    // M02.b: validate the read context up front. A session entry that does not
    // match the declared sessionId is a widening attempt and must be rejected
    // explicitly before any channel is eligible to return scoped candidates.
    this.queryDomains(query);
    this.source.profileRetrieval.validateSelection(query);
    const time=recallWindow(query,this.source.clock());
    if(time)query={...query,preferTime:time};

    await this.source.refreshIndexIfStale();
    const limit = Math.min(500, Math.max(1, Math.floor(query.limit || 20)));
    const minScore = query.minScore ?? this.DEFAULT_MIN_SCORE;
    const maxDepth = Math.min(5, Math.max(0, Math.floor(query.maxDepth ?? this.DEFAULT_MAX_DEPTH)));

    const retrieval:RetrievalDiagnostics={degraded:false,channels:[],...(time?{preferredTime:time}:{})};
    const delivered=(hits:SearchResult[]):SearchResults=>Object.assign(hits,{retrieval});
    // Step 1: Get seeds via hybrid search (ANN + text) or ID lookup
    let seeds: Array<{routes?:string[];node:MemoryNode;score:number;spaceId?:string;memoryType?:string;matchedAnchors?:AnchorMatch[]}> = [];

    if (query.nodeId) {
      const node = await this.source.getNodeById(query.nodeId, { trackAccess: false });
      if (node && await this.isNodeReadable(node, query)) seeds.push({ node, score: 1.0 });
    } else if (query.query || query.queries?.length) {
      if (query.queries && (!Array.isArray(query.queries) || query.queries.length > 4 || query.queries.some(text => typeof text !== 'string' || !text.trim() || text.length > 10000)))
        throw new MindPondError('invalid_input', 'queries must contain at most four nonempty alternate entrances');
      const entrances = [...new Set([query.query, ...(query.queries ?? [])].filter((text): text is string => !!text))];
      const selection=await this.source.profileRetrieval.select(query.retrievalProfile);
      const coverage=new Map<string,number>();
      for(const entrance of entrances){
        const matches=await this.hybridSearch(entrance,{...query,embedding:entrance===query.query?query.embedding:undefined},limit*2,retrieval,selection);
        seeds.push(...matches);
        for(const hit of matches){
          if(hit.score<minScore)continue;
          const key=hit.node.id+'|'+hit.spaceId+'|'+hit.memoryType;
          coverage.set(key,(coverage.get(key)??0)+1);
        }
      }
      // Distinct formulations may corroborate one membership. Never require all.
      if(entrances.length>1)for(const hit of seeds){
        const count=coverage.get(hit.node.id+'|'+hit.spaceId+'|'+hit.memoryType)??0;
        if(count>1&&hit.score>=minScore)hit.score=Math.min(1,hit.score+.025*(count-1));
      }
    }

    seeds = seeds.filter(seed => seed.score >= minScore);
    const routes=new Map<string,Set<string>>();
    for(const seed of seeds){
      const set=routes.get(seed.node.id)??new Set<string>();
      for(const route of seed.routes??[])set.add(route);
      routes.set(seed.node.id,set);
    }
    if (seeds.length === 0) return delivered([]);

    // Step 2: each direct hit becomes an independent entry point in every
    // eligible space where it exists.  There is no implicit layer/dimension
    // multiplier: a path score is exactly the direct-hit score multiplied by
    // the association weights on that path.  Associations are unordered, so
    // retrieval naturally has the "pull one root, bring its soil" behavior.
    type RippleState = {
      node: MemoryNode; membership: MemoryMembership; score: number; depth: number;
      path: string[]; membershipPath: string[];
      dimensionBridges:NonNullable<SearchResult['dimensionBridges']>;matchedAnchors?:AnchorMatch[];
    };
    const queue = new PriorityQueue<RippleState>();
    const bestByMembership = new Map<string, number>();
    const stateKey = (memberId:string, depth:number) => `${memberId}:${depth}`;

    // Recheck after fusion in case another writer moved a memory.
    const seedPlacements=await readMemberships(this.db,routes.keys(),true);
    for (const seed of seeds) {
      const memberships = seedPlacements.get(seed.node.id)!;
      for (const membership of memberships) {
        if (!this.matchesMembershipScope(membership, query)) continue;
        if(seed.spaceId!==undefined && (seed.spaceId!==membership.spaceId || seed.memoryType!==membership.memoryType))continue;
        const previous = bestByMembership.get(stateKey(membership.id, 0)) ?? -1;
        if (seed.score <= previous) continue;
        bestByMembership.set(stateKey(membership.id, 0), seed.score);
        queue.push({ node: seed.node, membership, score: seed.score, depth: 0,
          path: [seed.node.id], membershipPath: [membership.id],dimensionBridges:[],matchedAnchors:seed.matchedAnchors });
      }
    }

    // A body may have multiple independent memberships.  Collapse them only
    // for presentation, after traversal; they never allow a path to teleport
    // from one space to another.
    const bestByNode = new Map<string, SearchResult>();
    // An inspector has its own channel for graph leads. Keep the strongest
    // direct match, including its placement and tie order, even when a
    // heavier path reaches that same node first. Traversal is unchanged.
    const indirect = separateLinks ? new Map<string,SearchResult>() : undefined;
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (current.score !== bestByMembership.get(stateKey(current.membership.id, current.depth))) continue;
      const rendered: SearchResult = {
        dimensionBridges:current.dimensionBridges,matchedAnchors:current.matchedAnchors,
        node: current.node, score: current.score, depth: current.depth, path: current.path,
        membershipPath: current.membershipPath, spaceId: current.membership.spaceId,
        memoryType: current.membership.memoryType,
      };
      const bucket = indirect && current.depth ? indirect : bestByNode;
      const previous = bucket.get(current.node.id);
      if (!previous || rendered.score > previous.score ||
          (rendered.score === previous.score && rendered.depth < previous.depth)) {
        bucket.set(current.node.id, rendered);
      }
      if (current.depth >= maxDepth) continue;
      // Events are terminal evidence. Being mentioned in the same log is not
      // grounds to propagate from one piece of knowledge to another.
      if(current.node.kind==='event')continue;
      const dimensions=current.node.dimensions ?? [];
      if(dimensions.length>1 && dimensions.includes(current.membership.memoryType as KnowledgeDimension)) {
        for(const bridge of await this.source.getMemberships(current.node.id,{activeOnly:true})) {
          if(bridge.spaceId!==current.membership.spaceId || !dimensions.includes(bridge.memoryType as KnowledgeDimension) || !this.matchesMembershipScope(bridge,query))continue;
          if(current.score<=(bestByMembership.get(stateKey(bridge.id,current.depth)) ?? -1))continue;
          bestByMembership.set(stateKey(bridge.id,current.depth),current.score);
          queue.push({...current,membership:bridge,membershipPath:[...current.membershipPath,bridge.id],
            dimensionBridges:[...current.dimensionBridges,{memoryId:current.node.id,spaceId:bridge.spaceId,from:current.membership.memoryType,to:bridge.memoryType}]});
        }
      }

      const associations = await this.db.all<any>(
        `SELECT a.*, m.id AS neighbor_membership_id, m.memory_id AS neighbor_memory_id,
                m.space_id AS neighbor_space_id, m.memory_type AS neighbor_memory_type,
                m.active AS neighbor_active, m.version AS neighbor_version,
                m.created_at AS neighbor_membership_created_at, m.updated_at AS neighbor_membership_updated_at,
                m.last_reviewed_at AS neighbor_last_reviewed_at,
                ${NODE_COLUMNS_NO_EMBEDDING_N}
           FROM memory_associations a
           JOIN memory_memberships m ON m.id = CASE WHEN a.member_a_id = ? THEN a.member_b_id ELSE a.member_a_id END
           JOIN nodes n ON n.id = m.memory_id
          WHERE (a.member_a_id = ? OR a.member_b_id = ?) AND m.active = 1
            AND (NOT EXISTS (SELECT 1 FROM association_evidence e WHERE e.association_id = a.id)
              OR EXISTS (SELECT 1 FROM association_evidence e WHERE e.association_id = a.id AND COALESCE(json_extract(e.payload, '$.review.decision'), '') != 'retire'))
          ORDER BY a.weight DESC`,
        [current.membership.id, current.membership.id, current.membership.id]
      );
      // Private → team references are one-way and owned by the private side.
      // Readability still checks the host's explicit team set on every hop.
      if(current.node.domain.kind!=='team')associations.push(...await this.db.all<any[]>(
        `SELECT r.*,m.id AS neighbor_membership_id,m.memory_id AS neighbor_memory_id,
          m.space_id AS neighbor_space_id,m.memory_type AS neighbor_memory_type,
          m.active AS neighbor_active,m.version AS neighbor_version,m.created_at AS neighbor_membership_created_at,
          m.updated_at AS neighbor_membership_updated_at,m.last_reviewed_at AS neighbor_last_reviewed_at,
          ${NODE_COLUMNS_NO_EMBEDDING_N}
         FROM memory_team_references r JOIN memory_memberships m ON m.id=r.target_member_id JOIN nodes n ON n.id=m.memory_id
         WHERE r.source_member_id=? AND m.active=1 AND n.domain_kind='team'`,[current.membership.id]));
      for (const row of associations) {
        const neighbor = rowToNode(row);
        const membership = rowToMembership({
          id: row.neighbor_membership_id, memory_id: row.neighbor_memory_id,
          space_id: row.neighbor_space_id, memory_type: row.neighbor_memory_type,
          active: row.neighbor_active, version: row.neighbor_version,
          created_at: row.neighbor_membership_created_at, updated_at: row.neighbor_membership_updated_at,
          last_reviewed_at: row.neighbor_last_reviewed_at,
        });
        if (!await this.isNodeReadable(neighbor, query, false) || !this.matchesMembershipScope(membership, query)) continue;
        if(current.node.domain.kind==='team' && neighbor.domain.kind!=='team')continue;
        // Ordinary historical associations must obey the same domain rule as new writes.
        // Only an explicit one-way team reference may cross that boundary.
        if(!sameDomain(current.node.domain,neighbor.domain) && !row.source_member_id)continue;
        // An ordinary or malformed historical edge cannot become a bridge.
        // Both endpoints have already passed the caller's scope filters.
        const placement=associationPlacement(current.membership,membership);
        if(row.source_member_id ? (!placement.spaceId||!placement.memoryType)
          : (row.space_id!==placement.spaceId||row.memory_type!==placement.memoryType))continue;
        const neighborScore = current.score * row.weight;
        if (neighborScore < minScore) continue;
        const prior = bestByMembership.get(stateKey(membership.id,current.depth+1)) ?? -1;
        if (neighborScore <= prior) continue;
        bestByMembership.set(stateKey(membership.id,current.depth+1), neighborScore);
        queue.push({ node: neighbor, membership, score: neighborScore, depth: current.depth + 1,
          path: [...current.path, neighbor.id], membershipPath: [...current.membershipPath, membership.id],
          dimensionBridges:current.dimensionBridges,matchedAnchors:current.matchedAnchors });
      }
    }

    let results = [...bestByNode.values()];
    for(const hit of results){
      const sources=routes.get(hit.node.id)??new Set<string>();
      if(hit.depth)sources.add('graph');
      if(time){
        const stamp=hit.node[time.field??'createdAt'];
        if(stamp>=time.from&&stamp<time.until)sources.add('time');
      }
      if(sources.size)hit.routes=[...sources];
    }
    results.sort((a, b) => b.score - a.score);
    if(query.reranker&&query.query){
      const ranked=await this.source.profileRetrieval.rerank(query.reranker,query.query,results);
      results=ranked.items;
      retrieval.channels.push({channel:'reranker',status:ranked.status,...(ranked.status==='failed'?{code:'reranker_unavailable'}:{})});
      retrieval.degraded ||= ranked.status==='failed';
    }
    // Retain original ripple scores for audit. Window preference changes order only.
    if(time&&!query.reranker) {
      const priority=(h:SearchResult)=>h.score+(h.routes?.includes('time') ? .08 : 0);
      results.sort((a,b)=>priority(b)-priority(a));
    }
    const top = (query.reranker||query.nodeId?results:spreadEvidence(results)).slice(0, limit);
    if(indirect && top.length<limit){
      const extra=[...indirect.values()].filter(h=>!bestByNode.has(h.node.id))
        .sort((a,b)=>b.score-a.score).slice(0,limit-top.length);
      for(const hit of extra){hit.routes=['associationLead'];top.push(hit);}
    }
    const descriptors=await this.source.growth.metadataMany(top.map(hit=>hit.node.id));
    // Carry the original situational basis to the host, not just a score.
    for (const hit of top) {
      Object.assign(hit.node, descriptors.get(hit.node.id));
      const memberId = hit.membershipPath?.at(-1);
      if (memberId) hit.freshness = !hit.node.sourceRefs?.length && !hit.node.profiles?.some(p=>p.membershipId===memberId) ? {status:'unknown',reasons:['no_source_evidence']} : await this.source.growth.freshness(memberId,query.sourceContext);
      hit.associationPath = [];
      for (let i = 1; i < (hit.membershipPath?.length ?? 0); i++) {
        const [a, b] = [hit.membershipPath![i - 1], hit.membershipPath![i]].sort();
        const r = await this.db.get<any>(`SELECT a.*,${endpointColumns} FROM memory_associations a
          JOIN memory_memberships x ON x.id=a.member_a_id JOIN memory_memberships y ON y.id=a.member_b_id
          WHERE a.member_a_id=? AND a.member_b_id=?`, [a, b]);
        if (r) hit.associationPath.push({ id: r.id, spaceId: r.space_id, memoryType: r.memory_type,
          memberAId: a, memberBId: b, weight: r.weight, createdAt: r.created_at, updatedAt: r.updated_at,
          ...edgePlacements(r), ...await this.source.associationEvidence(r.id, a, b) });
        else {
          const reference=await this.db.get<any>('SELECT r.*,m.space_id,m.memory_type,m.version current_source_version,t.version current_target_version FROM memory_team_references r JOIN memory_memberships m ON m.id=r.source_member_id JOIN memory_memberships t ON t.id=r.target_member_id WHERE r.source_member_id=? AND r.target_member_id=?',[hit.membershipPath![i-1],hit.membershipPath![i]]);
          if(reference)hit.associationPath.push({id:reference.id,spaceId:reference.space_id,memoryType:reference.memory_type,memberAId:reference.source_member_id,memberBId:reference.target_member_id,weight:reference.weight,createdAt:reference.created_at,updatedAt:reference.created_at,evidenceStatus:reference.source_version===reference.current_source_version && reference.target_version===reference.current_target_version?'supported':'needs_review',evidence:[{id:reference.id,reason:reference.reason,context:reference.context,createdAt:reference.created_at,memberAId:reference.source_member_id,memberBId:reference.target_member_id,versionA:reference.source_version??0,versionB:reference.target_version??0}]});
        }
      }
    }
    this.markDuplicatesWithin(top);
    return delivered(top);
  }

  /** A paraphrase may miss relevant transcripts even if other words match.
   * Allow a bounded second look in an explicitly named placement.
   * A zero score here means "unranked", never evidence of relevance. */
  async recentConversationCandidates(query:MemoryQuery):Promise<SearchResult[]> {
    if(!query.spaceId||!query.memoryType||query.minScore!==0||query.nodeId)return [];
    const limit=Math.min(100,Math.max(1,Math.floor(query.limit??64)));
    const scope=this.seedScope(query);
    const rows=await this.db.all<NodeRow[]>(
      `SELECT ${NODE_COLUMNS_NO_EMBEDDING_N} FROM nodes n
       WHERE n.content GLOB 'Session date: *' AND ${scope.where}
       ORDER BY n.updated_at DESC, n.rowid DESC LIMIT ?`,[...scope.params,limit]);
    const placements=await readMemberships(this.db,rows.map(r=>r.id),true);
    const hits:SearchResult[]=[];
    for(const row of rows){
      const node=rowToNode(row);
      if(!this.matchesNodeScope(node,query)||!readConversation(node.content))continue;
      const member=placements.get(node.id)?.find(m=>this.matchesMembershipScope(m,query));
      if(member)hits.push({node,score:0,depth:0,path:[node.id],membershipPath:[member.id],
        spaceId:member.spaceId,memoryType:member.memoryType,routes:['recentConversation']});
    }
    return hits;
  }

  /** A synthesized note may look like a transcript. Resolve its actual
   * provenance even for recent/fallback hits before passing it to a reader.
   * Use a stale profile only to find current, scoped originals. Never copy
   * claims from its old support ledger into the reader's evidence. */
  async conversationSources(query:MemoryQuery,inspect:boolean){
    const separateLinks=inspect&&!query.nodeId;
    const ranked=await this.rankedSearch(query,separateLinks);
    const limit=Math.min(500,Math.max(1,Math.floor(query.limit||64)));
    const depthLimit=Math.min(5,Math.max(0,Math.floor(query.maxDepth??this.DEFAULT_MAX_DEPTH)));
    const expanded=new Set<string>();
    // Cap all profile-source work per request, even for a wide support DAG.
    let remaining=100;
    const direct=separateLinks?ranked.filter(h=>!h.depth):ranked;
    const recent=direct.length<limit?await this.recentConversationCandidates(query):[];
    // Leave a transcript already present in the fallback in its original
    // position. A genuinely new neighbor can use a vacant slot, provided
    // every hop has current evidence. No extra slot or direct rank vote.
    const known=new Set(recent.map(h=>h.node.id));
    const leads=separateLinks?ranked.filter(h=>h.depth>0&&!known.has(h.node.id)&&
      h.freshness?.status!=='needs_review'&&h.associationPath?.length===h.depth&&
      h.associationPath.every(e=>e.evidenceStatus==='supported')):[];
    const metadata=await this.source.growth.metadataMany(recent.map(h=>h.node.id));
    for(const hit of recent)Object.assign(hit.node,metadata.get(hit.node.id));
    const hits:SearchResult[]=[];
    const seen=new Set<string>();
    let withheldProfiles=0;
    for(const hit of [...direct,...leads,...recent]){
      if(hits.length>=limit)break;
      if(seen.has(hit.node.id))continue;
      seen.add(hit.node.id);
      const profiles=hit.node.profiles??[];
      const memberId=hit.membershipPath?.at(-1);
      if(!profiles.length){
        // Recent transcript fallbacks bypass the ordinary search enrichment.
        // Check their references too before offering any association as a lead.
        if(memberId&&!hit.freshness&&hit.node.sourceRefs?.length)
          hit.freshness=await this.source.growth.freshness(memberId,query.sourceContext);
        hits.push(hit);
        continue;
      }
      let stale=false;
      for(const profile of profiles){
        const freshness=await this.source.growth.freshness(profile.membershipId,query.sourceContext);
        if(freshness.status==='needs_review')stale=true;
        if(profile.membershipId===memberId)hit.freshness=freshness;
      }
      if(!stale){hits.push(hit);continue;}
      withheldProfiles++;
      if(query.nodeId||!memberId||!profiles.some(p=>p.membershipId===memberId))continue;
      // A support hop has the same depth cost as a graph hop. Nested
      // profiles are routing only. Never offer their summaries as originals.
      const queue=[{id:memberId,depth:hit.depth,path:hit.path,members:hit.membershipPath??[]}];
      while(queue.length&&hits.length<limit&&remaining>0){
        const from=queue.shift()!;
        if(from.depth>=depthLimit||expanded.has(from.id))continue;
        expanded.add(from.id);
        const rows=await this.db.all<Array<{id:string;memory_id:string}>>(
          `SELECT m.id,m.memory_id FROM profile_supports s
            JOIN memory_memberships m ON m.id=s.source_id JOIN nodes n ON n.id=m.memory_id
           WHERE s.profile_id=? AND m.active=1 AND m.space_id=? AND m.memory_type=?
             AND n.domain_kind=? AND n.domain_id=? AND n.superseded_by IS NULL
             AND n.layer!='L0' AND n.dimension!='event'
           ORDER BY (m.version!=s.source_version) DESC,n.updated_at DESC,m.id LIMIT ?`,
          [from.id,hit.spaceId,hit.memoryType,hit.node.domain.kind,hit.node.domain.id,Math.min(24,remaining)]);
        remaining-=rows.length;
        for(const row of rows){
          if(hits.length>=limit)break;
          if(expanded.has(row.id))continue;
          const node=await this.source.getNodeById(row.memory_id,{trackAccess:false});
          if(!node||node.quarantined||node.supersededBy||
             !sameDomain(node.domain,hit.node.domain)||!await this.isNodeReadable(node,query))continue;
          const depth=from.depth+1,path=[...from.path,node.id],members=[...from.members,row.id];
          if(node.profiles?.length){
            if(node.profiles.some(p=>p.membershipId===row.id)&&depth<depthLimit)
              queue.push({id:row.id,depth,path,members});
            continue;
          }
          if(seen.has(node.id))continue;
          const freshness=await this.source.growth.freshness(row.id,query.sourceContext);
          if(freshness.status==='needs_review')continue;
          seen.add(node.id);
          hits.push({node,score:0,depth,path,membershipPath:members,viaProfile:{membershipId:memberId,hops:depth-hit.depth},
            spaceId:hit.spaceId,memoryType:hit.memoryType,routes:['currentProfileSource'],freshness});
        }
      }
    }
    return {hits,withheldProfiles};
  }

  /** Apply the same privacy/state eligibility to every retrieval channel.
   * A scoped search may read its own session and explicitly-global memories,
   * but never another session via ANN, ngram, or graph traversal. */
  private matchesNodeScope(node: MemoryNode, query: MemoryQuery, enforceDimension = true): boolean {
    if(query.eventOnly && node.kind!=='event' && node.layer!=='L0')return false;
    if (!query.includeSuperseded && node.supersededBy) return false;
    // Uncertainty travels with the body/tags; it is not a reason to suppress
    // useful candidates. Hosts must distinguish hypotheses from conclusions.
    if (node.layer === 'L0' && !query.includeL0) return false;
    if(node.kind==='event' && !query.includeEvents && !query.includeL0 && !(Array.isArray(query.dimension)?query.dimension.includes('event'):query.dimension==='event'))return false;
    if (query.layer) {
      const layers = Array.isArray(query.layer) ? query.layer : [query.layer];
      if (!layers.includes(node.layer)) return false;
    }
    if (enforceDimension && query.dimension) {
      const dimensions = Array.isArray(query.dimension) ? query.dimension : [query.dimension];
      if (!dimensions.some(d=>d===node.dimension || node.dimensions?.includes(d as KnowledgeDimension))) return false;
    }
    const readable = this.queryDomains(query);
    if (!query.operatorAll && !readable.some(domain => sameDomain(domain, node.domain))) return false;
    if (query.tags?.length && !query.tags.some(tag => node.tags.includes(tag))) return false;
    return true;
  }

  async isNodeReadable(node: MemoryNode, query: MemoryQuery, enforceDimension = true): Promise<boolean> {
    if (!this.matchesNodeScope(node, query, enforceDimension)) return false;
    if (query.operatorAll || node.domain.kind !== 'session') return true;
    const status = await this.db.get<any>("SELECT status FROM memory_domains WHERE kind='session' AND id=?", [node.domain.id]);
    return status?.status === 'active' || status?.status === 'paused';
  }

  private matchesMembershipScope(membership: Pick<MemoryMembership,'active'|'spaceId'|'memoryType'>, query: MemoryQuery): boolean {
    if (!membership.active) return false;
    if (query.spaceId) {
      const spaces = Array.isArray(query.spaceId) ? query.spaceId : [query.spaceId];
      if (!spaces.includes(membership.spaceId)) return false;
    }
    if (query.memoryType) {
      const types = Array.isArray(query.memoryType) ? query.memoryType : [query.memoryType];
      if (!types.includes(membership.memoryType)) return false;
    }
    return true;
  }

  private scopedAnchors(rows:Awaited<ReturnType<AnchorStore['candidates']>>,eligible:Set<string>,query:MemoryQuery){
    return rows.filter(row=>eligible.has(row.memory_id)&&this.matchesMembershipScope({
      active:true,spaceId:row.space_id,memoryType:row.memory_type,
    },query));
  }

  /** Eligibility shared by every ranked seed channel. SQL refers to the canonical node as n. */
  private seedScope(query: MemoryQuery) {
    const domains = this.queryDomains(query);
    const clauses: string[] = [];
    const params: string[] = [];
    if (!query.operatorAll) {
      clauses.push(READABLE_DOMAIN_SQL);
      params.push(JSON.stringify(domains));
    }
    if (!query.includeSuperseded) clauses.push('n.superseded_by IS NULL');
    if (!query.includeL0) clauses.push("COALESCE(n.layer,'L1')!='L0'");
    if (query.eventOnly) clauses.push("(n.dimension='event' OR n.layer='L0')");
    const dimensions = query.dimension && [query.dimension].flat();
    if (!query.includeEvents && !query.includeL0 && !dimensions?.includes('event'))
      clauses.push("n.dimension!='event'");
    if (dimensions) {
      clauses.push(`EXISTS (SELECT 1 FROM json_each(
        CASE WHEN json_valid(n.dimensions) AND json_array_length(n.dimensions)>0 AND n.dimension!='event'
          THEN n.dimensions ELSE json_array(n.dimension) END)
        WHERE value IN (SELECT value FROM json_each(?)))`);
      params.push(JSON.stringify(dimensions));
    }
    if (query.layer) {
      clauses.push("COALESCE(n.layer,'L1') IN (SELECT value FROM json_each(?))");
      params.push(JSON.stringify([query.layer].flat()));
    }
    if (query.tags?.length) {
      clauses.push(`EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(n.tags) THEN n.tags ELSE '[]' END)
        WHERE value IN (SELECT value FROM json_each(?)))`);
      params.push(JSON.stringify(query.tags));
    }
    const placement = ['m.memory_id=n.id', 'm.active=1'];
    if (query.spaceId) {
      placement.push('m.space_id IN (SELECT value FROM json_each(?))');
      params.push(JSON.stringify([query.spaceId].flat()));
    }
    if (query.memoryType) {
      placement.push('m.memory_type IN (SELECT value FROM json_each(?))');
      params.push(JSON.stringify([query.memoryType].flat()));
    }
    clauses.push(`EXISTS (SELECT 1 FROM memory_memberships m WHERE ${placement.join(' AND ')})`);
    return {where: clauses.join(' AND '), params};
  }

  private async eligibleNodeIds(nodeIds: string[], query: MemoryQuery): Promise<Set<string>> {
    if (!this.db || !nodeIds.length) return new Set();
    const scope = this.seedScope(query);
    const rows = await this.db.all<Array<{id:string}>>(
      `SELECT n.id FROM json_each(?) candidate CROSS JOIN nodes n ON n.id=candidate.value WHERE ${scope.where}`,
      [JSON.stringify(nodeIds), ...scope.params],
    );
    return new Set(rows.map(row => row.id));
  }

  /**
   * Annotate a result set with in-set near-duplicates (cosine ≥ 0.92 on the
   * vector index). Hosts can then call deleteNode / mergeDuplicates to clean
   * up redundant memories. Result sets are tiny (≤ limit), so pairwise is cheap.
   */
  private markDuplicatesWithin(results: SearchResult[]): void {
    if (results.length < 2) return;
    const DUP_THRESHOLD = 0.92;
    for (let i = 0; i < results.length; i++) {
      const source = results[i].node;
      if (source.supersededBy || source.layer === 'L0') continue;
      const a = this.source.vectorIndex.get(source.id)?.vector;
      if (!a) continue;
      for (let j = i + 1; j < results.length; j++) {
        const target = results[j].node;
        if (target.supersededBy || target.layer === 'L0' || !sameDomain(source.domain,target.domain)) continue;
        const b = this.source.vectorIndex.get(target.id)?.vector;
        if (!b) continue;
        const sim = cosineSimilarity(a, b);
        if (sim >= DUP_THRESHOLD) {
          (results[i].nearDuplicates ??= []).push({ id: results[j].node.id, similarity: sim });
          (results[j].nearDuplicates ??= []).push({ id: results[i].node.id, similarity: sim });
        }
      }
    }
  }

  /**
   * Hybrid search: combines ANN vector search + ngram text search.
   * Always runs both paths and merges results using reciprocal-rank fusion.
   * This ensures memories are findable even without embeddings.
   */
  private async hybridSearch(queryText:string, query:MemoryQuery, limit:number, diagnostic:RetrievalDiagnostics,selection:Awaited<ReturnType<ProfileRetrieval['select']>>):Promise<Array<{node:MemoryNode;score:number;routes:string[];spaceId:string;memoryType:string;matchedAnchors:AnchorMatch[]}>> {
    diagnostic.profile={selected:selection.id,...(selection.fallback?{fallbackReason:selection.reason}: {})};
    diagnostic.degraded ||= selection.fallback;
    let profileHits:Awaited<ReturnType<GraphRetrieval['profileSearch']>>|undefined;
    const states:RetrievalDiagnostics['channels']=[];
    const run=async<T>(channel:string, enabled:boolean, effective:()=>boolean, work:()=>Promise<T[]>):Promise<T[]>=>{
      if(!enabled){states.push({channel,status:'disabled'});return [];}
      try {const hits=await work();states.push({channel,status:effective()||hits.length?'available':'unavailable'});return hits;}
      catch(error){states.push({channel,status:'failed',code:'retrieval_channel_failed'});logger.debug(`Retrieval channel ${channel} failed`,getErrorMessage(error));return [];}
    };
    const vectorEnabled=getEmbeddingService().status().state!=='disabled'||!!query.embedding?.length;
    if(selection.id==='legacy' && query.vectorAlgorithm && !vectorEnabled)
      diagnostic.profile.algorithm={requested:query.vectorAlgorithm,actual:'unavailable',fallbackReason:'vector_channel_disabled'};
    const literals=query.minScore ? [] : literalTerms(queryText);
    const [main,text,zh,exact,dated]=await Promise.all([
      run('body-vector',vectorEnabled,()=>selection.id!=='legacy'||!!query.embedding?.length || getEmbeddingService().status().state==='ready',async()=>{
        if(selection.id==='legacy') return this.annSearch(queryText,query,limit,diagnostic);
        if(query.embedding?.length)throw new MindPondError('invalid_input','Precomputed vectors require a matching profile identity; use a text query');
        profileHits=await this.profileSearch(selection.id,queryText,query,limit);
        diagnostic.profile!.algorithm=profileHits.algorithm;diagnostic.profile!.runtime=profileHits.runtime;
        if(profileHits.algorithm.fallbackReason)diagnostic.degraded=true;
        return profileHits.body;
      }),
      run('body-text',true,()=>true,()=>this.ngramSearch(queryText,query,limit)),
      run('body-zh',selection.id==='legacy'&&!!this.source.zhVectorIndex?.size&&isChineseText(queryText),()=>getZhEmbeddingService().status().state==='ready',()=>this.zhAnnSearch(queryText,query,limit)),
      run('literal',!!literals.length,()=>true,()=>this.literalSearch(literals,query,limit)),
      run('time',!!query.preferTime,()=>true,async()=>{
        const t=query.preferTime!,column=t.field==='updatedAt'?'updated_at':'created_at';
        const scope=this.seedScope(query);
        const rows=await this.db.all<NodeRow[]>(`SELECT ${NODE_COLUMNS_NO_EMBEDDING_N} FROM nodes n
          WHERE n.${column}>=? AND n.${column}<? AND ${scope.where} ORDER BY n.${column} DESC,n.id LIMIT ?`,
          [t.from,t.until,...scope.params,Math.min(limit,40)]);
        return rows.map(row=>rowToNode(row)).filter(n=>this.matchesNodeScope(n,query))
          .map((node,i)=>({node,score:1/(i+1)}));
      }),
    ]);
    const auxiliary=await run('semantic-index',(selection.id==='legacy'||!!profileHits)&&vectorEnabled&&!query.embedding?.length&&this.source.semanticIndex.enabled,()=>false,async()=>{
        const scope=this.seedScope(query);
        const {windows,factors}=await this.source.semanticIndex.search(queryText,scope,limit,
          this.source.profileRetrieval.factorModel(selection.id),profileHits?.queryVector);
        const ids=[...new Set([...windows,...factors].map(hit=>hit.id))];
        if(!ids.length)return [];
        const rows=await this.db.all<Array<NodeRow & {version:number}>>(
          `SELECT ${NODE_COLUMNS_NO_EMBEDDING_N},COALESCE(v.version,0) version FROM nodes n
           LEFT JOIN memory_profile_body_versions v ON v.memory_id=n.id
           WHERE n.id IN (SELECT value FROM json_each(?)) AND ${scope.where}`,[JSON.stringify(ids),...scope.params]);
        const current=new Map(rows.map(row=>[row.id,{node:rowToNode(row),version:row.version}]));
        return [['body-window',windows] as const,['factor',factors] as const].flatMap(([channel,hits])=>hits.flatMap(hit=>{
          const record=current.get(hit.id);
          return record?.version===hit.version&&this.matchesNodeScope(record.node,query)?[{channel,node:record.node,score:hit.score,exactFactor:hit.exactFactor}]:[];
        }));
    });
    const hits=await run('anchors',query.useAnchors!==false,()=>false,async()=>{
      const rows=await this.source.anchors.candidates();
      const eligible=await this.eligibleNodeIds([...new Set(rows.map(r=>r.memory_id))],query);
      const scoped=this.scopedAnchors(rows,eligible,query);
      return [...await this.source.anchors.search(queryText,scoped,0.3,selection.id==='legacy',true),...(profileHits?.anchors??[])];
    });
    diagnostic.channels.push(...states);
    diagnostic.degraded ||= states.some(s=>s.status==='failed' || (s.status==='unavailable' && s.channel!=='anchors' && s.channel!=='semantic-index'));
    // An empty supplemental lookup (e.g. an unbuilt factor index) cannot
    // establish that no memory matches when the body searches failed.
    const bodyAvailable=states.some(s=>s.status==='available' && s.channel.startsWith('body-'));
    if(states.some(s=>s.status==='failed') && !bodyAvailable && !hits.length && !auxiliary.length && !exact.length && !dated.length)
      throw new MindPondError('temporarily_unavailable','All effective retrieval channels failed; retry after checking service health',{retryable:true,details:{retrieval:diagnostic}});
    type Hit={node:MemoryNode;score:number;spaceId?:string;memoryType?:string;match?:AnchorMatch};
    const channels=new Map<string,Hit[]>([['body-vector',main],['body-text',text],['body-zh',zh],['literal',exact],['time',dated]]);
    for(const channel of ['body-window','factor'])channels.set(channel,auxiliary.filter(hit=>hit.channel===channel));
    const nodes=new Map([...main,...text,...zh,...auxiliary].map(h=>[h.node.id,h.node]));
    const grouped=new Map<string,typeof hits>();
    for(const h of hits){const list=grouped.get(h.match.channel)??[];list.push(h);grouped.set(h.match.channel,list);}
    for(const [channel,list] of grouped) {
      const best=new Map<string,number>();for(const h of list)best.set(h.memoryId,Math.max(best.get(h.memoryId)??-1,h.match.similarity));
      const ids=new Set([...best].sort((a,b)=>b[1]-a[1] || a[0].localeCompare(b[0])).slice(0,limit).map(([id])=>id));
      const candidates:Hit[]=[];
      for(const h of list) {
        if(!ids.has(h.memoryId))continue;
        if(!nodes.has(h.memoryId)) {
          const row=await this.db.get<any>(`SELECT ${NODE_COLUMNS_NO_EMBEDDING} FROM nodes WHERE id=?`,[h.memoryId]);
          if(row)nodes.set(h.memoryId,rowToNode(row));
        }
        const node=nodes.get(h.memoryId);
        if(node && this.matchesNodeScope(node,query))candidates.push({node,score:h.match.similarity,spaceId:h.spaceId,memoryType:h.memoryType,match:h.match});
      }
      channels.set(channel,candidates);
    }
    const merged=new Map<string,{node:MemoryNode;spaceId:string;memoryType:string;strengths:Map<string,number>;matches:Map<string,AnchorMatch>}>();
    const placements=await readMemberships(this.db,[...channels.values()].flatMap(list=>list.map(hit=>hit.node.id)),true);
    for(const [channel,list] of channels) {
      const best=new Map<string,number>();for(const h of list)best.set(h.node.id,Math.max(best.get(h.node.id)??-1,h.score));
      const ranked=[...best].sort((a,b)=>b[1]-a[1]);
      const ranks=new Map<string,number>();
      let rank=0, previousScore=Number.POSITIVE_INFINITY;
      for(let i=0;i<ranked.length;i++){const [id,score]=ranked[i];if(score<previousScore){rank=i+1;previousScore=score;}ranks.set(id,rank);}
      for(const h of list) {
        const rank=ranks.get(h.node.id)!;
        for(const m of placements.get(h.node.id)!) {
          if(!this.matchesMembershipScope(m,query) || (h.spaceId!==undefined && (h.spaceId!==m.spaceId || h.memoryType!==m.memoryType)))continue;
          const entry=merged.get(m.id)??{node:h.node,spaceId:m.spaceId,memoryType:m.memoryType,strengths:new Map(),matches:new Map()};
          entry.strengths.set(channel,Math.max(entry.strengths.get(channel)??0,20/(19+rank)));
          if(h.match && h.match.similarity>(entry.matches.get(h.match.id)?.similarity??-1))entry.matches.set(h.match.id,h.match);
          merged.set(m.id,entry);
        }
      }
    }
    // Broadly related terms add candidates. Only a literal factor match can
    // promote one over stronger or tied full-text evidence.
    const confirmedFactors=new Set(auxiliary.filter(h=>h.exactFactor).map(h=>h.node.id));
    const specificity=new Map(exact.map(h=>[h.node.id,Math.min(1,h.score)]));
    const results=[...merged.values()].map(e=>{
      // A project name matching every document ties them at literal rank 1.
      // Preserve the ordering from independent body and anchor evidence.
      const strongest=Math.max(0,...[...e.strengths].filter(([k])=>k!=='literal'&&k!=='time'&&k!=='factor').map(([,s])=>s));
      const body=Math.max(e.strengths.get('body-vector')??0,e.strengths.get('body-window')??0)
        +(e.strengths.get('body-text')??0)+(e.strengths.get('body-zh')??0);
      const factor=e.strengths.get('factor')??0;
      const anchor=Math.max(0,...[...e.strengths].filter(([k])=>k.startsWith('anchor-')).map(([,s])=>s));
      const routes=[...new Set([...e.strengths.keys()].map(k=>k.startsWith('anchor-')?'anchor':k))];
      // Keep the most selective literal even when many other records also
      // match a common identifier and every generic word in the query.
      if(e.strengths.has('literal')&&exact[0]?.node.id===e.node.id&&exact[0].score> (exact.at(-1)?.score??0))routes.push('rare');
      const literal=e.strengths.get('literal')??0,dated=e.strengths.get('time')??0;
      const basis=strongest ? .7*strongest+.3*(body+anchor)/4 : Math.max(.55*literal,.41*dated,.48*factor);
      const score=Math.min(1,basis+(strongest&&confirmedFactors.has(e.node.id) ? .055*factor : 0)+.12*literal*(specificity.get(e.node.id)??0)+.04*dated);
      return {node:e.node,spaceId:e.spaceId,memoryType:e.memoryType,score,routes,matchedAnchors:[...e.matches.values()]};
    }).sort((a,b)=>b.score-a.score || a.node.content.localeCompare(b.node.content) || a.node.id.localeCompare(b.node.id));
    const ids=new Set<string>(results.slice(0,1).map(h=>h.node.id));
    const rare=results.find(h=>h.routes.includes('rare'));
    if(rare&&ids.size<limit)ids.add(rare.node.id);
    for(const channel of channels.keys()){
      const top=results.find(h=>h.routes.includes(channel.startsWith('anchor-')?'anchor':channel));
      if(top&&ids.size<limit)ids.add(top.node.id);
    }
    for(const h of results){if(ids.size>=limit)break;ids.add(h.node.id);}
    return results.filter(h=>ids.has(h.node.id));
  }

  private async profileSearch(profileId:string,text:string,query:MemoryQuery,limit:number){
    const eligible=await this.eligibleNodeIds(await this.source.profileRetrieval.ownerIds(profileId),query);
    const rows=query.useAnchors===false ? [] : await this.source.anchors.candidates();
    const scoped=this.scopedAnchors(rows,eligible,query);
    const hits=await this.source.profileRetrieval.search(profileId,text,eligible,new Set(scoped.map(row=>row.id)),limit,query.vectorAlgorithm);
    // The index already ranks the best chunk per owner. Revalidate stored
    // versions and permissions below after the asynchronous search.
    const best=new Map(hits.body.slice(0,limit).map(hit=>[hit.ownerId,hit]));
    const ids=[...best.keys()];
    const body:Array<{node:MemoryNode;score:number}>=[];
    if(ids.length){
      const nodes=await this.db.all<Array<NodeRow & {profile_version:number}>>(`SELECT ${NODE_COLUMNS_NO_EMBEDDING},COALESCE((SELECT version FROM memory_profile_body_versions v WHERE v.memory_id=n.id),0) profile_version FROM nodes n WHERE n.id IN (${ids.map(()=>'?').join(',')})`,ids);
      for(const node of nodes){const memory=rowToNode(node);if(best.get(memory.id)?.version===String(node.profile_version)&&eligible.has(memory.id)&&this.matchesNodeScope(memory,query))body.push({node:memory,score:best.get(memory.id)!.score});}
      body.sort((a,b)=>b.score-a.score);
    }
    const anchors:Array<{memoryId:string;spaceId:string;memoryType:string;match:AnchorMatch}>=[];
    const latest=hits.anchors.length ? await this.source.anchors.candidates() : [];
    const byId=new Map(this.scopedAnchors(latest,eligible,query).map(row=>[row.id,row]));
    for(const hit of hits.anchors){const row=byId.get(hit.ownerId);if(row&&row.content_hash===hit.version)anchors.push({memoryId:row.memory_id,spaceId:row.space_id,memoryType:row.memory_type,match:{id:row.id,text:row.text,channel:'anchor-profile',similarity:hit.score}});}
    return {body,anchors,queryVector:hits.queryVector,algorithm:hits.algorithm,runtime:hits.runtime};
  }

  /**
   * ZH-side ANN search (bge-small-zh, 512d). Returns [] unless the side
   * channel is enabled, its index is loaded, and the query is Chinese-dominant.
   * Score semantics identical to annSearch (cosine similarity).
   */
  private async zhAnnSearch(
    queryText: string,
    query: MemoryQuery,
    limit: number
  ): Promise<{ node: MemoryNode; score: number }[]> {
    if (!this.source.zhVectorIndex) return [];

    const embedding = await getZhEmbeddingService().generateEmbedding(queryText);
    if (embedding.length === 0) return [];

    return this.searchVectorIndex(this.source.zhVectorIndex, embedding, query, limit);
  }

  private async approximateSearch(index:VectorIndex,query:number[],eligible:Set<string>,limit:number){
    let cached=this.approximateIndexes.get(index);
    if(!cached||cached.generation!==this.source.indexGeneration){
      const promise=(async()=>{
        const accelerated=new ProfileVectorIndex();
        await accelerated.load(index.getAll().map(item=>({id:item.id,ownerId:item.id,vector:Array.from(item.vector)})),embeddingRuntimeSchema.parse({algorithm:'hnsw'}));
        return accelerated;
      })();
      cached={generation:this.source.indexGeneration,index:promise};this.approximateIndexes.set(index,cached);
    }
    return (await cached.index).search(query,eligible,limit,this.DEFAULT_MIN_SCORE);
  }

  /**
   * ANN search with optional dimension filter.
   */
  private async annSearch(
    queryText: string,
    query: MemoryQuery,
    limit: number,
    diagnostic: RetrievalDiagnostics
  ): Promise<{ node: MemoryNode; score: number }[]> {
    if (!this.db) return [];

    let embedding = query.embedding;
    if (!embedding || embedding.length === 0) {
      embedding = await getEmbeddingService().generateEmbedding(queryText);
    }

    if (!embedding.length) {
      if (query.vectorAlgorithm)
        diagnostic.profile!.algorithm={requested:query.vectorAlgorithm,actual:'unavailable',fallbackReason:'query_embedding_unavailable'};
      return [];
    }
    const hits=await this.searchVectorIndex(this.source.vectorIndex, embedding, query, limit);
    if (query.vectorAlgorithm==='hnsw') {
      const index=await this.approximateIndexes.get(this.source.vectorIndex)?.index;
      diagnostic.profile!.algorithm=index?.status();
      if(index?.status().fallbackReason) diagnostic.degraded=true;
    } else if (query.vectorAlgorithm==='exact') {
      diagnostic.profile!.algorithm={requested:'exact',actual:'exact'};
    }
    return hits;
  }

  private async searchVectorIndex(index:VectorIndex, embedding:number[], query:MemoryQuery, limit:number) {
    const eligible = await this.eligibleNodeIds(index.getAll().map(item => item.id), query);
    const results = query.vectorAlgorithm === 'hnsw'
      ? await this.approximateSearch(index, embedding, eligible, limit)
      : index.search(embedding, {
          topK: limit, minScore: this.DEFAULT_MIN_SCORE,
          filterKey: crypto.createHash('sha256').update(JSON.stringify([...eligible].sort())).digest('hex'),
          filter: item => eligible.has(item.id),
        });
    if (results.length === 0) return [];

    // Batch-fetch all candidates in one query instead of one getNodeById
    // round-trip per candidate (which also bumped access_count on every
    // search). ANN distance order is preserved by iterating `results`.
    const placeholders = results.map(() => '?').join(',');
    const rows = await this.db.all<NodeRow[]>(
      `SELECT ${NODE_COLUMNS_NO_EMBEDDING} FROM nodes WHERE id IN (${placeholders})`,
      results.map(r => r.id)
    );
    const nodesById = new Map<string, MemoryNode>(rows.map((r: NodeRow) => [r.id, rowToNode(r)]));

    const nodes: { node: MemoryNode; score: number }[] = [];
    for (const r of results) {
      const node = nodesById.get(r.id);
      if (!node) continue;
      if (!eligible.has(node.id)) continue;

      if (!this.matchesNodeScope(node, query)) continue;

      nodes.push({ node, score: r.score });
    }

    return nodes;
  }

  /**
   * Ngram-based text search — works for Chinese, English, and mixed text.
   * Uses character bigrams/trigrams for CJK + whitespace tokens for Latin.
   *
   * FTS5/trigram narrows eligible candidates when available; short queries
   * use escaped multi-token LIKE. Keyset pages score the complete matching
   * set and retain the best bounded candidates, without a collection cutoff.
   */
  /** One bounded shortlist per literal. Count document frequency only inside
   * the readable scope and only for terms actually present in this request. */
  private async literalSearch(terms:string[],query:MemoryQuery,limit:number){
    const scope=this.seedScope(query),freq=terms.map(()=>0);
    const best=terms.map(()=>[] as {node:MemoryNode;matched:string[]}[]);
    const trigram=this.source.textIndexReady?trigramExpression(terms):undefined;
    const filter=trigram?'n.rowid IN (SELECT rowid FROM memory_text WHERE memory_text MATCH ?)':
      terms.map(()=>"(instr(lower(n.content),?)>0 OR instr(lower(n.tags),?)>0)").join(' OR ');
    const params=trigram?[trigram]:terms.flatMap(t=>[t,t]);
    let cursor=0;
    for(;;){
      const rows=await this.db.all<(NodeRow&{rid:number})[]>(`SELECT n.rowid rid,${NODE_COLUMNS_NO_EMBEDDING_N}
        FROM nodes n WHERE n.rowid>? AND (${filter}) AND ${scope.where} ORDER BY n.rowid LIMIT 256`,[cursor,...params,...scope.params]);
      if(!rows.length)break;
      cursor=rows.at(-1)!.rid;
      for(const row of rows){
        const node=rowToNode(row);
        if(!this.matchesNodeScope(node,query))continue;
        const matched=literalMatches(node.content+' '+node.tags.join(' '),terms);
        for(const term of matched){
          const i=terms.indexOf(term);
          freq[i]++;
          best[i].push({node,matched});
        }
      }
      for(const list of best){
        list.sort((a,b)=>b.matched.length-a.matched.length||b.node.updatedAt-a.node.updatedAt||a.node.id.localeCompare(b.node.id));
        list.splice(Math.min(40,limit));
      }
    }
    const scores=new Map<string,{node:MemoryNode;score:number}>();
    for(const {node,matched} of best.flat()){
      const score=matched.reduce((sum,t)=>sum+1/Math.sqrt(freq[terms.indexOf(t)]),0);
      scores.set(node.id,{node,score});
    }
    return [...scores.values()].sort((a,b)=>b.score-a.score).slice(0,limit);
  }

  async ngramSearch(
    queryText: string,
    query: MemoryQuery,
    limit: number
  ): Promise<{ node: MemoryNode; score: number }[]> {
    if (!this.db) return [];

    const queryTokens = this.tokenize(queryText);
    if (queryTokens.length === 0) return [];

    // Keep technical identifiers intact but also accept the spelling used in
    // prose (office_wait / office-wait / office wait). Count a group only once.
    const codes = new Set(Array.from(queryText.matchAll(/\b[A-Z][A-Z0-9]{4,}\b/g), match=>match[0].toLowerCase()));
    const identifiers = new Set<string>(codes);
    const aliases = new Map<string, string[]>();
    for (const token of queryTokens) {
      const parts = token.split('_').filter(Boolean);
      if (parts.length > 1) aliases.set(token, [parts.join(' '), parts.join('-')]);
      if (parts.length > 1 || (/[a-z]/.test(token) && /[0-9]/.test(token))) identifiers.add(token);
    }
    // Do not let the first six long words hide a key detail at the end.
    // Bound SQL size and sample across the query for exceptionally long input.
    const terms = queryTokens.filter(t => t.length >= 2).sort((a,b)=>b.length-a.length);
    const sampled = terms.length <= 32 ? terms : [
      ...terms.filter(t=>identifiers.has(t)).slice(0,8),
      ...terms.slice(0, 8),
      ...Array.from({length:16}, (_,i)=>terms[8+Math.round((terms.length-9)*i/15)]),
    ];
    const discriminative = [...new Set(sampled)].flatMap(t=>[t, ...(aliases.get(t)??[])]);

    // Honour explicit score thresholds and retain the original spelling
    // aliases for identifier queries. Single terms need no proximity ranking.
    const sparse = query.minScore === undefined && sampled.length >= 2 && !aliases.size
      ? new SparseRecall(sampled) : undefined;
    const pool = sparse ? Math.max(40,limit) : limit;

    // Keyset pages bound working memory, not recall coverage. Rank the whole
    // eligible match set rather than an arbitrary first 5000 SQL rows.
    const conditions = discriminative.map(() => "content LIKE ? ESCAPE '\\' OR tags LIKE ? ESCAPE '\\'").join(' OR ');
    const escapeLike = (text: string) => text.replace(/[\\%_]/g, c => '\\' + c);
    const params = discriminative.flatMap(t => [`%${escapeLike(t)}%`, `%${escapeLike(t)}%`]);
    const expression=this.source.textIndexReady?trigramExpression(discriminative):undefined;
    const strongTerms=new Set(queryTokens.filter(t=>/^[a-z0-9_]{5,}$/.test(t) || /^[\u3400-\u9fff]{3}$/.test(t)));
    const scored: { node: MemoryNode; score: number }[] = [];
    const scope = this.seedScope(query);
    const textFilter = expression ? 'AND n.rowid IN (SELECT rowid FROM memory_text WHERE memory_text MATCH ?)'
      : conditions ? `AND (${conditions})` : '';
    const sql = `SELECT n.rowid AS search_rowid, ${NODE_COLUMNS_NO_EMBEDDING_N} FROM nodes n
      WHERE n.rowid > ? ${textFilter} AND ${scope.where} ORDER BY n.rowid LIMIT 256`;
    const filters = [...(expression ? [expression] : params), ...scope.params];
    const tokenWeight = (token:string) => token.length >= 3 ? 1 : token.length === 2 ? .8 : .2;
    const maxScore = queryTokens.reduce((sum, token) => sum + tokenWeight(token), 0);
    let cursor = 0;
    for (;;) {
      const allRows = await this.db.all<Array<NodeRow & {search_rowid:number}>>(sql, [cursor, ...filters]);
      if (!allRows.length) break;
      cursor = allRows.at(-1)!.search_rowid;
      for (const row of allRows) {
        const content = (row.content || '').toLowerCase();
        const tags = (row.tags || '[]').toLowerCase();
        const searchable = content + ' ' + tags;

        let hitScore = 0, matchedWords = 0, identifier = false;
        for (const token of queryTokens) {
          if (searchable.includes(token) || aliases.get(token)?.some(form=>searchable.includes(form))) {
            if (strongTerms.has(token)) matchedWords++;
            if (identifiers.has(token) && token.length>=3) identifier=true;
            // Longer tokens are more discriminative;
            // unigrams (single CJK chars) are very common and add little signal
            hitScore += tokenWeight(token);
          }
        }

        if (hitScore > 0) {
          const node = rowToNode(row);
          if (!this.matchesNodeScope(node, query)) continue;

          // Normalize score: hits / max possible
          const normalizedScore = hitScore / maxScore;

          // Boost by importance (1-10 → 0.9-1.1 multiplier)
          const importanceBoost = 0.9 + (node.importance / 10) * 0.2;

          // Length, punctuation and author role do not establish knowledge value.
          // Rich procedures and useful open questions deserve the same entrances.
          const score = normalizedScore * importanceBoost;
          // A literal diagnostic code or multiple substantial terms can survive
          // a verbose question. Keep their original rank below stronger hits,
          // and never relax a caller-specified threshold.
          const partial = query.minScore === undefined && (identifier || matchedWords >= 2);
          const accepted = partial || score >= (query.minScore ?? this.DEFAULT_MIN_SCORE);
          sparse?.add(node.id,searchable,accepted);
          if (accepted) scored.push({ node, score });
        }
      }

      // Keep only the best candidates between pages; no complete bodies are
      // retained for discarded hits, regardless of the collection's size.
      scored.sort((a, b) => b.score - a.score || a.node.id.localeCompare(b.node.id));
      scored.splice(pool);
    }
    if (sparse) return sparse.rank(scored,limit,async ids=>{
      const rows=await this.db.all<NodeRow[]>(`SELECT ${NODE_COLUMNS_NO_EMBEDDING_N} FROM nodes n
        WHERE n.id IN (SELECT value FROM json_each(?)) AND ${scope.where}`,[JSON.stringify(ids),...scope.params]);
      return rows.map(row=>rowToNode(row)).filter(node=>this.matchesNodeScope(node,query));
    });
    return scored.slice(0, limit);
  }

  /**
   * Tokenize text for search: Chinese ngrams + English words.
   * - CJK characters → bigrams + trigrams (sliding window)
   * - Latin/numbers → split by whitespace/punctuation, keep tokens ≥ 2 chars
   * - Single CJK chars also kept as unigrams for short queries
   */
  private tokenize(text: string): string[] {
    const lower = text.toLowerCase();
    const tokens: Set<string> = new Set();

    // Extract CJK segments and generate ngrams
    const cjkRegex = /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]+/g;
    let match: RegExpExecArray | null;
    while ((match = cjkRegex.exec(lower)) !== null) {
      const segment = match[0];
      // Unigrams (for single-char matching like "吃" "瓜")
      for (const ch of segment) {
        tokens.add(ch);
      }
      // Bigrams
      for (let i = 0; i < segment.length - 1; i++) {
        tokens.add(segment.slice(i, i + 2));
      }
      // Trigrams
      for (let i = 0; i < segment.length - 2; i++) {
        tokens.add(segment.slice(i, i + 3));
      }
    }

    // Extract Latin/number tokens
    const latinRegex = /[a-z0-9_]+/g;
    while ((match = latinRegex.exec(lower)) !== null) {
      if (match[0].length >= 2) {
        tokens.add(match[0]);
      }
    }

    return Array.from(tokens);
  }
}
