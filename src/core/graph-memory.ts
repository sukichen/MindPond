import {reviewSchema,invalidateSupportedReviews,reviewSeed,reviewDependencies,markReviewed,type ReviewMode,type ReviewFocus} from './incremental-review.js';
import {asOfSchema,sourceWindows,relationSchema,type Relation,linkNotes,type LinkNote} from './evidence-context.js';
import {SemanticIndex} from './semantic-index.js';
import { linkCandidates, reviewBatch, reviewQuery, type LinkCandidate, type LinkCheck } from './link-review.js';
import { SparseRecall } from './sparse-recall.js';
import {literalTerms,literalMatches,recallWindow,spreadEvidence,evidenceNotes,type TimeWindow} from './recall-strategy.js';
import {RoleClones} from './role-clones.js';
import {MemoryReminders} from './memory-reminders.js';
import { Curation } from './curation.js';
import {RoleMemoryPermissions} from './role-memory-permissions.js';
import {OfficeDiscussions} from './office-discussions.js';
import { initSeatArchive, retireSeatEngine } from './office-seat-archive.js';
import {OfficeModelChecks} from './office-model-checks.js';
import {OfficeTaskExecutions} from './office-task-executions.js';
import {OfficeGuidanceTasks} from './office-guidance-tasks.js';
import {OfficeRules} from './office-rules.js';
import {RoleReorganization} from './role-reorganization.js';
import {OfficeArtifacts} from './office-artifacts.js';
import {OfficeScripts} from './office-scripts.js';
import { ConnectionCoordinator } from './connection-coordinator.js';
import {preparePrivateDatabase,reservePrivateBackup} from './sqlite-files.js';
import { admitDegreeNeighbour, degreeNeighbours, degreeRepairPlan, evictDegreeNeighbour, DEFAULT_MAX_ASSOCIATION_DEGREE } from './association-degree.js';
import { databaseFilesystem } from './runtime-status.js';
import { ProfileRetrieval, type ProfileRetrievalDependencies } from './profile-retrieval.js';
import { retrievalStatus } from './retrieval-status.js';
import type { RetrievalConfigInput } from './embedding-profiles.js';
import {embeddingRuntimeSchema} from './embedding-profiles.js';
import {ProfileVectorIndex} from './profile-vector-index.js';
import { MemoryWorkflow } from './memory-workflow.js';
import { initializeTextIndex, trigramExpression } from './text-index.js';
import { PriorityQueue } from './priority-queue.js';
import { DEFAULT_DIMENSION_CONFIGURATION, LEGACY_DIMENSION_CONFIGURATION, validateDimensionConfiguration, migrateDimensionPresentation, dimensionPolicy, type DimensionConfiguration } from './dimension-config.js';
import { assembleRecall, assemblePresentedRecall, EXPANSION_HINT, recallEntry, validateContextBudget, type RecallBudget } from './context-assembly.js';
/**
 * Graph Memory — canonical bodies, independent space memberships, and ripple.
 *
 * `nodes` keep content/provenance and legacy dimension/layer metadata.  A node
 * can have many `memory_memberships`; `memory_associations` are unordered and
 * can join only two active memberships of the same space and type.  Search
 * starts every direct hit in parallel and multiplies only weights on a path.
 * Thus spaces are real boundaries rather than dimension-score penalties.
 *
 * Legacy `edges` remain structural provenance and compatibility storage.  Old
 * associative edges migrate only into their matching `legacy:<dimension>`
 * space, so migration never invents a cross-space relationship.
 */

import * as path from 'path';
import * as crypto from 'crypto';
import sqlite3 from 'sqlite3';
import { open, type Database } from 'sqlite';
import { getEmbeddingService,legacyEmbeddingIdentity,acceptsUnlabelledLegacyVectors } from './embedding.js';
import { VectorIndex, cosineSimilarity, type VectorItem } from './vector-index.js';
import { zhEnabled, zhDims, isChineseText, getZhEmbeddingService,legacyZhEmbeddingIdentity,acceptsUnlabelledZhVectors } from './embedding-zh.js';
import { createModuleLogger } from '../infra/logger.js';
import { getErrorMessage } from '../infra/errors.js';
import { MEMORY_SAVE_LIMITS } from './save-policy.js';
import { normalizeDimensions, legacyDimension, dimensionPlacements, type KnowledgeDimension } from './knowledge.js';
import { AnchorStore, normalizeAnchors, diagnoseAnchors, anchorIssueField, type MemoryAnchor, type StoredAnchor, type AnchorMatch } from './anchors.js';
export type { KnowledgeDimension, MemoryAnchor, StoredAnchor };
import { GrowthStore, normalizeSources, stableJSON, digest, textField, sourceObservationContext, type SourceReference, type SynthesizeOperation, type SourceObservation, type CheckpointInput } from './growth.js';
import { normalizeDomain, resolveReadDomains, sameDomain, verifyTeamWriteGrant, domainKey, type DomainReadContext, type MemoryDomainRef, type TeamOperation } from './domain.js';
import { MindPondError } from './errors.js';
import { organizationMaterial } from './organization-material.js';
import { ORGANIZATION_POLICY_VERSION } from './organization-policy.js';
import { OrganizationRequestStore } from './organization-request.js';
import { MemoryRevisions } from './memory-revisions.js';
import { CollaborationStore } from './collaboration.js';
import {OfficeStore} from './office.js';
import {RoleStore} from './roles.js';
import {OfficeBuilding} from './office-building.js';
import {OfficeCollaboration} from './office-collaboration.js';
import {OfficeTaskStore} from './office-tasks.js';
import {MemoryOwners} from './memory-owners.js';
import {RoleContinuityStore} from './role-continuity.js';

/** Trusted service callbacks run while the SQLite writer lock is held.
 * Kept outside model arguments and receipt hashes. */
export interface MemoryWriteHooks {
  authorize?: () => Promise<void>;
  authorizeAssociation?: (memoryAId:string, memoryBId:string) => Promise<void>;
  saved?: (id:string) => Promise<void>;
}
export interface MemoryEditPatch {
  dimensions?:KnowledgeDimension[]; replaceMembershipIds?:string[]; anchors?:MemoryAnchor[]; content?:string; importance?:number;
  tags?:string[]; verified?:boolean; expectedUpdatedAt?:number; expectedContent?:string;
  sourceRefs?:SourceReference[]; teamAuthorization?:string; context?:DomainReadContext; reason?:string; idempotencyKey?:string;
}

const logger = createModuleLogger('graph-memory');

// ============================================
// Types
// ============================================

export type Dimension = string;

/** @deprecated Legacy SQLite storage values only. Use getDimensionPolicy() for configured identities. */
export const VALID_DIMENSIONS: Dimension[] = ['fact', 'event', 'decision', 'lesson', 'skill'];

/** Memory layers (inspired by TencentDB Agent Memory L0-L3) */
export type MemoryLayer = 'L0' | 'L1' | 'L2' | 'L3';
export type { MemoryDomainRef, MemoryDomainKind, TeamOperation } from './domain.js';

/**
 * `dimension` and `layer` are legacy classification fields on the canonical
 * memory body.  They do not define graph distance or traversal decay.  The
 * actual retrieval topology lives in MemoryMembership/MemoryAssociation.
 */

export interface MemoryNode {
  dimensions?: KnowledgeDimension[];
  kind?: 'knowledge' | 'event';
  anchors?: StoredAnchor[];
  id: string;
  dimension: Dimension;
  layer: MemoryLayer;        // L0=raw, L1=atom, L2=scenario, L3=persona
  content: string;           // natural language, enough for LLM to understand
  embedding: number[];
  importance: number;        // 1-10
  tags: string[];
  verified?: boolean;        // lesson/decision only
  source?: string;           // URL / log / message ref
  sourceRefs?: SourceReference[];
  profiles?: Array<{ membershipId: string; revision: number; title: string; coverage: string[]; unknowns: string[] }>;
  /** Ownership/lifecycle boundary, independent from semantic space/type. */
  domain: MemoryDomainRef;
  sessionId?: string;
  createdAt: number;
  updatedAt: number;
  accessCount: number;
  /** A newer memory supersedes this one. Superseded nodes remain auditable but
   * are excluded from normal retrieval. */
  supersededBy?: string;
  quarantined?: boolean;
}

export interface MemoryEdge {
  directed?:boolean;
  kind?:'semantic'|'provenance'|'support';
  id: string;
  fromId: string;
  toId: string;
  label: string;             // 'caused-by' | 'fixes' | 'similar-to' | 'related' | 'parent-of'
  weight: number;            // 0-1
  createdAt: number;
}

/** A memory body may participate in several independent spaces. */
export interface MemoryMembership {
  id: string;
  memoryId: string;
  spaceId: string;
  memoryType: string;
  active: boolean;
  version: number;
  createdAt: number;
  updatedAt: number;
  lastReviewedAt?: number;
}

/** An unordered, bidirectional association between two members in one space. */
export interface AssociationBasis { relation?: Relation; reason: string; context: string }
export interface AssociationEvidence extends AssociationBasis {
  id: string; createdAt: number;
  memberAId: string; memberBId: string; versionA: number; versionB: number;
  review?: { decision: 'confirm' | 'retire'; reason: string; at: number;
    memberAId: string; memberBId: string; versionA: number; versionB: number };
}
export interface RelatedMemory extends AssociationBasis {
  memoryId?: string; membershipId?: string; spaceId?: string; memoryType?: string;
  score: number;
}
export interface MemoryAssociation {
  id: string;
  spaceId: string;
  memoryType: string;
  memberAId: string;
  memberBId: string;
  weight: number;
  createdAt: number;
  updatedAt: number;
  memoryA?: { id: string; content: string };
  memoryB?: { id: string; content: string };
  evidence?: AssociationEvidence[];
  /** Relative to member A as returned by the graph. */
  relations?: LinkNote[];
  evidenceStatus?: 'supported' | 'needs_review' | 'missing' | 'retired';
}

export interface MemoryQuery {
  view?:'compact'|'full'|'excerpts';
  asOf?:string;
  preferTime?:TimeWindow;
  cursor?:string;
  /** Human service only; never accepted from agent tool arguments. */
  operatorAll?:boolean;
  retrievalProfile?:string;
  vectorAlgorithm?:'exact'|'hnsw';
  reranker?:string;
  /** recall() only: complete wire results budget; byte-based, not an exact tokenizer count. */
  candidateLimit?:number;    // recall exploration budget, independent of returned records
  contextBudgetBytes?: number;
  useAnchors?: boolean;
  /** Evidence records are terminal, explicit opt-in retrieval results. */
  eventOnly?: boolean;       // explicit scene retrieval, independent of legacy layer
  includeEvents?: boolean;
  sourceContext?: string; // Evaluate source fingerprints in this checkout/ref; does not cross semantic spaces.
  queries?: string[];        // at most 4 alternate entrances, one shared ripple/receipt
  query?: string;            // text → auto-embed
  embedding?: number[];      // pre-computed embedding
  nodeId?: string;
  dimension?: Dimension | Dimension[];  // search bias filter
  /** Independent semantic spaces.  Ripple never crosses a space boundary. */
  spaceId?: string | string[];
  /** Type inside a space.  Associations only connect equal types. */
  memoryType?: string | string[];
  layer?: MemoryLayer | MemoryLayer[];  // layer filter
  includeL0?: boolean;       // default false — L0 raw records excluded from ripple
  includeSuperseded?: boolean; // explicit history/audit mode only
  tags?: string[];
  /** Explicit readable domains supplied by the host. Omit to read personal/default
   * plus the current `sessionId` when one is supplied. Closed sessions never read. */
  domains?: MemoryDomainRef[];
  sessionId?: string;
  maxDepth?: number;         // default 2
  minScore?: number;         // default 0.3
  limit?: number;            // default 20
}

export interface SearchResult {
  sourceWindows?: ReturnType<typeof sourceWindows>;
  routes?:string[];
  rerankScore?:number;
  matchedAnchors?: AnchorMatch[];
  dimensionBridges?: Array<{memoryId:string;spaceId:string;from:string;to:string}>;
  node: MemoryNode;
  score: number;
  depth: number;
  path: string[];
  /** Membership path makes a multi-space ripple explainable to its host. */
  membershipPath?: string[];
  associationPath?: MemoryAssociation[];
  freshness?: Awaited<ReturnType<GrowthStore['freshness']>>;
  spaceId?: string;
  memoryType?: string;
  /** Near-duplicate nodes (cosine ≥ 0.92) also present in this result set.
   *  Host may deleteNode / mergeDuplicates to clean up redundant memories. */
  nearDuplicates?: Array<{ id: string; similarity: number }>;
}

/** One host-visible retrieval event. `recallId` is the join key for later
 * adoption feedback; merely injecting a result into a prompt is not adoption. */
export interface RetrievalDiagnostics {
  preferredTime?:TimeWindow;
  profile?:{selected:string;fallbackReason?:string;algorithm?:unknown;runtime?:unknown};
  degraded:boolean;
  channels:Array<{channel:string;status:'available'|'unavailable'|'failed'|'disabled';code?:string}>;
}
export type SearchResults=SearchResult[] & {retrieval?:RetrievalDiagnostics};
export interface RecallResult {
  nextCursor?:string|null;remaining?:number;
  retrieval?:RetrievalDiagnostics;
  contextBudget?: RecallBudget;
  recallId: string;
  results: SearchResult[];
}

export type RecallDisposition = 'used' | 'rejected' | 'unassessed';
export interface RecallFeedbackInput {
  recallId: string;
  runId?: string;
  hostId?: string;
  decisions: Array<{ memoryId: string; disposition: RecallDisposition; reason?: string }>;
}

/** A task-local account of recalled evidence. It proposes review, never an
 * automatic semantic rewrite or association. */
export interface MemoryFinishInput {
  hostId: string; runId: string; stageId: string;
  sessionId?: string; domains?: MemoryDomainRef[];
  operations: Array<
    {id: string; kind: 'save'; input: {content: string} & Parameters<GraphMemory['saveMemory']>[1]} |
    {id: string; kind: 'update'; nodeId: string; input: MemoryEditPatch} |
    {id: string; kind: 'use_report'; input: Omit<MemoryUseReportInput, 'hostId'|'runId'|'reportId'>}
  >;
}
export interface MemoryUseReportInput {
  reportId: string;
  recallId: string;
  runId?: string;
  hostId?: string;
  task: string;
  outcome: 'completed' | 'partial' | 'failed' | 'unknown';
  observations: Array<{
    memoryId: string;
    disposition: RecallDisposition;
    reason: string;
    issue?: 'incorrect' | 'outdated' | 'incomplete' | 'missing_anchor';
    context?: string;
    sourceRefs?: SourceReference[];
  }>;
  coUses?: Array<{
    memoryIds: [string, string];
    spaceId: string;
    memoryType: string;
    reason: string;
    context: string;
  }>;
}

/** Observational aggregates only. Feedback never changes association weights
 * until an independently evaluated policy explicitly chooses to do so. */
export interface RecallFeedbackSummary {
  recalls: number;
  /** Number of result entries presented across all recall receipts. */
  returned: number;
  decisions: Record<RecallDisposition, number>;
  /** Returned entries for which the host has not supplied a decision yet. */
  unreported: number;
}

export interface OrganizationJob {
  id: string;
  domain: MemoryDomainRef;
  spaceId: string;
  memoryType: string;
  status: 'leased' | 'completed';
  attempts: number;
  createdAt: number;
  leaseExpiresAt?: number;
  /** Complete source material and read versions; never an implicit corpus. */
  members: Array<{ membership: MemoryMembership; memory: MemoryNode; profileDetails?: Awaited<ReturnType<GrowthStore['profileGet']>> }>;
  associations?: MemoryAssociation[];
  focus?: ReviewFocus;
  linkCandidates?: LinkCandidate[];
  dimensionPolicy?:Awaited<ReturnType<GraphMemory['getDimensionPolicy']>>;
  growthRevision?: number;
}

export type WorkContextStatus = 'open' | 'completed' | 'cancelled';
export type WorkTaskStatus = 'open' | 'claimed' | 'blocked' | 'submitted' | 'completed' | 'cancelled';
export interface WorkContext {
  id: string; domain: MemoryDomainRef; goal: string; participants: string[]; sessionRefs: string[];
  status: WorkContextStatus; revision: number; createdAt: number; updatedAt: number;
}
export interface WorkTask {
  id: string; contextId: string; parentId?: string; title: string; acceptanceCriteria: string[];
  status: WorkTaskStatus; dependencies: string[]; assignee?: string; revision: number; attempt: number;
  leaseUntil?: number; resultRefs: string[]; blockers: string[]; createdAt: number; updatedAt: number;
}

export type OrganizationOperation =
  | {kind:'add_dimensions'; membershipIds:[string]; dimensions:string[]; reason:string}
  | {kind:'reanchor';membershipIds:[string];anchors:MemoryAnchor[];reason:string}
  | SynthesizeOperation
  | { kind: 'keep' | 'defer'; membershipIds: string[]; reason?: string }
  | { kind: 'associate'; relation?:Relation; membershipIds: [string, string]; weight: number; reason: string; context: string }
  | {
      kind: 'consolidate';
      dimensions?:KnowledgeDimension[];anchors?:MemoryAnchor[];
      membershipIds: string[];
      content: string;
      importance?: number;
      tags?: string[];
      reason?: string;
    };

export interface OrganizationPlan {
  operations: OrganizationOperation[];
}

/** Issued by the host capture API, never inferred from untrusted transcript text. */
export interface ExtractionCaptureContext {
  spaceId: string;
  observations: Array<{ id: string; sourceRefs: SourceReference[] }>;
}

export interface ExtractionJob {
  captureContext?: ExtractionCaptureContext;
  id: string;
  sessionId?: string;
  attempts: number;
  createdAt: number;
  l0Messages: Array<{ id: string; content: string }>;
}

/** Raw SQLite row shape for nodes table */
interface NodeRow {
  primary_dimension?:string|null;
  dimensions?: string | null;
  id: string;
  dimension: string;
  layer: string | null;      // L0/L1/L2/L3, defaults to 'L1'
  content: string | null;
  embedding: Buffer | null;
  importance: number | null;
  tags: string | null;
  verified: number | null;
  source: string | null;
  domain_kind: string | null;
  domain_id: string | null;
  session_id: string | null;
  created_at: number;
  updated_at: number;
  access_count: number | null;
  superseded_by: string | null;
}

function storedDomain(row: Pick<NodeRow,'domain_kind'|'domain_id'|'session_id'>): MemoryDomainRef {
  return {
    kind: (row.domain_kind || (row.session_id ? 'session' : 'personal')) as MemoryDomainRef['kind'],
    id: row.domain_id || row.session_id || 'default',
  };
}

/**
 * Node columns without the embedding BLOB.
 * Search/read paths (hybrid/ANN/ngram/BFS/connections) never consume the
 * 768-dim vector, so they select only these columns and skip the decode.
 * Paths that need the vector (loadIndex, backfill, createNode) read the
 * embedding column explicitly.
 */
const NODE_COLUMNS_NO_EMBEDDING =
  'id, dimension, primary_dimension, dimensions, layer, content, importance, tags, verified, source, domain_kind, domain_id, session_id, created_at, updated_at, access_count, superseded_by';

/** Same list prefixed for JOINs against the nodes table (alias n). */
const NODE_COLUMNS_NO_EMBEDDING_N = NODE_COLUMNS_NO_EMBEDDING.split(', ').map(c => `n.${c}`).join(', ');

// ============================================
// Database
// ============================================

export class GraphMemory {
  private textIndexReady=false;
  private auditWriteFailures=0;
  private db: Database | null = null;
  private dataPath: string;
  /** Indexes belong to one database instance. A process-wide singleton mixes
   * independent ponds and makes one pond's clear/delete affect another. */
  private vectorIndex = new VectorIndex();
  /** 中文旁路向量索引（bge-small-zh, 512d）——仅 EMBEDDING_ZH_ENABLED 时使用 */
  private zhVectorIndex: VectorIndex | null = null;

  private readonly DEFAULT_MIN_SCORE = 0.3;
  private readonly DEFAULT_MAX_DEPTH = 2;
  private readonly maxAssociationDegree: number;
  /** Version stored in SQLite so a reader notices writes from another process. */
  private indexGeneration = -1;
  /** sqlite has one connection per GraphMemory. Serialize BEGIN/COMMIT blocks
   * on that connection while SQLite's own write lock coordinates processes. */
  private coordinator = new ConnectionCoordinator();
  private closing = false;
  private readinessPending?: Promise<{ ready: boolean }>;
  private closePromise?: Promise<void>;
  private backgroundTimers = new Set<ReturnType<typeof setTimeout>>();
  private backgroundWork = new Set<Promise<unknown>>();
  private readonly clock: () => number;
  private growth!: GrowthStore;
  /** O01: request service — one bounded organization pass over a fixed watermark. */
  organizationRequests!: OrganizationRequestStore;
  collaboration!: CollaborationStore;
  offices!: OfficeStore;
  roles!: RoleStore;
  building!: OfficeBuilding;
  officeCollaboration!: OfficeCollaboration;
  memoryOwners!:MemoryOwners;
  curation!:Curation;
  reminders!:MemoryReminders;
  roleMemoryPermissions!:RoleMemoryPermissions;
  roleContinuity!:RoleContinuityStore;
  discussions!:OfficeDiscussions;
  guidedTasks!:OfficeGuidanceTasks;
  officeExecutions!:OfficeTaskExecutions;
  officeModelChecks!:OfficeModelChecks;
  scripts!:OfficeScripts;
  artifacts!:OfficeArtifacts;
  officeRules!:OfficeRules;
  roleReorganization!:RoleReorganization;
  roleClones!:RoleClones;
  officeTaskStore(actor:import('./trust.js').TrustedCallContext){return new OfficeTaskStore(this.db!,this,work=>this.growthWrite(work),actor);}
  /** O03: material budget discipline — never truncate material, shrink the batch.
   * A packed organizationMaterial larger than this many chars shrinks 8→4→2… */
  private readonly materialBudgetChars = Math.max(1000, Number(process.env.ORGANIZATION_MATERIAL_BUDGET_CHARS ?? 48000));
  private anchors!: AnchorStore;
  private revisions!: MemoryRevisions;
  private profileRetrieval!:ProfileRetrieval;
  private semanticIndex!:SemanticIndex;
  private retrievalConfig?:RetrievalConfigInput;
  private retrievalDependencies?:ProfileRetrievalDependencies;
  private approximateIndexes=new WeakMap<VectorIndex,{generation:number;index:Promise<ProfileVectorIndex>}>();

  constructor(workspacePath = '.', opts: { maxDegree?: number; clock?: () => number; dbPath?: string;retrieval?:RetrievalConfigInput;retrievalDependencies?:ProfileRetrievalDependencies } = {}) {
    const rootPath = path.resolve(workspacePath, '..');
    this.dataPath = opts.dbPath ?? process.env.MEMORY_DB_PATH ?? path.join(rootPath, 'data', 'graph.db');
    const maxDegree = opts.maxDegree ?? DEFAULT_MAX_ASSOCIATION_DEGREE;
    if (!Number.isFinite(maxDegree) || maxDegree < 1) throw new Error('maxDegree must be a finite positive number');
    this.maxAssociationDegree = Math.floor(maxDegree);
    /** R02: injectable clock for lease deadlines and timestamps — fault tests
     *  drive the whole pond on a controlled timeline. */
    this.clock = opts.clock ?? Date.now;
    this.retrievalConfig=opts.retrieval;this.retrievalDependencies=opts.retrievalDependencies;
  }

  /** R02 injected clock: lease deadlines and time-sensitive organization paths
   *  must all read the same timeline. */
  private now(): number { return this.clock(); }

  private async withWriteLock<T>(operation: () => Promise<T>): Promise<T> {
    return this.coordinator.exclusive(operation);
  }

  private later(work: () => Promise<unknown>, delay: number): void {
    if (this.closing) return;
    const timer = setTimeout(() => {
      this.backgroundTimers.delete(timer);
      if (this.closing) return;
      const task = this.coordinator.detached(work).catch(error => logger.debug('Background memory work failed', getErrorMessage(error)));
      this.backgroundWork.add(task);
      void task.finally(() => this.backgroundWork.delete(task));
    }, delay);
    timer.unref();
    this.backgroundTimers.add(timer);
  }

  private async ensureDomain(domain: MemoryDomainRef, status: 'active' | 'paused' | 'closed' = 'active'): Promise<void> {
    const now = Date.now();
    await this.db!.run(
      `INSERT INTO memory_domains(kind,id,status,created_at,updated_at,closed_at) VALUES (?,?,?,?,?,?)
       ON CONFLICT(kind,id) DO UPDATE SET status=CASE WHEN memory_domains.status='closed' THEN memory_domains.status ELSE excluded.status END, updated_at=excluded.updated_at`,
      [domain.kind, domain.id, status, now, now, status === 'closed' ? now : null],
    );
  }

  private async assertTeamWrite(domain: MemoryDomainRef, token: unknown, operation: TeamOperation): Promise<void> {
    if (domain.kind === 'team') verifyTeamWriteGrant(token, domain, operation);
  }

  private queryDomains(query: MemoryQuery): MemoryDomainRef[] {
    // M02.b: single shared derivation — session entries in query.domains are
    // validated against query.sessionId, so no caller can widen into another
    // session by listing it.
    return resolveReadDomains({ domains: query.domains, sessionId: query.sessionId });
  }

  /** M02.b: shared guard for bounded read/write entries that address a node by
   *  bare id.  When the entry supplies a context the node must sit inside the
   *  readable domains and its session (if any) must still be open.  Internal
   *  trusted callers (search traversal, host operators) omit the context. */
  private async assertNodeInReadableDomains(node: Pick<MemoryNode, 'id' | 'domain'>, context: DomainReadContext): Promise<void> {
    const readable = resolveReadDomains(context);
    if (!readable.some(d => sameDomain(d, node.domain))) {
      throw new Error(`node ${node.id} is outside the readable domains`);
    }
    if (node.domain.kind === 'session') {
      const state = await this.db!.get<any>("SELECT status FROM memory_domains WHERE kind='session' AND id=?", [node.domain.id]);
      if (state?.status !== 'active' && state?.status !== 'paused') {
        throw new Error(`session ${node.domain.id} is closed`);
      }
    }
  }

  /** M03.d: tombstone guard — a purged session id is retired for good; no
   *  write, ingest, checkpoint, reopen or work claim may run under it. */
  private async assertSessionNotPurged(sessionId: string): Promise<void> {
    const tomb = await this.db!.get<any>('SELECT session_id FROM session_tombstones WHERE session_id=?', [sessionId]);
    if (tomb) throw new Error(`session ${sessionId} was purged; the id is retired and cannot be reused`);
  }

  /** M03.a: session-domain writes must target a live session — closed
   *  sessions reject ordinary writes until explicitly reopened. */
  private async assertSessionWritable(sessionId: string): Promise<void> {
    await this.assertSessionNotPurged(sessionId);
    const state = await this.db!.get<any>("SELECT status FROM memory_domains WHERE kind='session' AND id=?", [sessionId]);
    if (state?.status === 'closed') throw new Error(`session ${sessionId} is closed`);
  }

  /** The host declares lifecycle transitions; a closed session cannot return
   * through normal query paths.  Purge is explicit and auditable. */
  async setSessionState(sessionId: string, status: 'active' | 'paused' | 'closed'): Promise<{ sessionId: string; status: string }> {
    textField(sessionId, 'sessionId', 256);
    return this.growthWrite(async()=>{
    await this.assertSessionNotPurged(sessionId);
    const domain: MemoryDomainRef = { kind: 'session', id: sessionId };
    const now = Date.now();
    await this.db!.run(
      `INSERT INTO memory_domains(kind,id,status,created_at,updated_at,closed_at) VALUES ('session',?,?,?,?,?)
       ON CONFLICT(kind,id) DO UPDATE SET status=excluded.status,updated_at=excluded.updated_at,closed_at=excluded.closed_at`,
      [sessionId, status, now, now, status === 'closed' ? now : null],
    );
    await this.logAction({ action: 'session_' + status, domain, reason: JSON.stringify({ sessionId }) });
    return { sessionId, status };
    });
  }

  async purgeClosedSession(sessionId: string): Promise<{ deletedNodes: number }> {
    textField(sessionId, 'sessionId', 256);
    return this.withWriteLock(async () => {
      const domain = await this.db!.get<any>("SELECT status FROM memory_domains WHERE kind='session' AND id=?", [sessionId]);
      if (domain?.status !== 'closed') throw new Error('Only closed sessions may be purged');
      await this.assertSessionNotPurged(sessionId);
      await this.db!.exec('BEGIN IMMEDIATE');
      try {
        const ids = (await this.db!.all<any>("SELECT id FROM nodes WHERE domain_kind='session' AND domain_id=?", [sessionId])).map((row: any) => row.id);
        for (const id of ids) await this.deleteNode(id, 'closed session purge');
        // M03.c: profile history of deleted session memories (revisions carry
        // synthesis bodies) plus any rows orphaned by the node deletions.
        await this.db!.run('DELETE FROM profile_revisions WHERE profile_id NOT IN (SELECT id FROM memory_memberships)');
        // M03.c: candidate jobs with their full-text snapshots/payloads.
        const orgJobIds = (await this.db!.all<any>(
          "SELECT id FROM organization_jobs WHERE domain_kind='session' AND domain_id=?", [sessionId])).map((r: any) => r.id);
        for (const jobId of orgJobIds) {
          await this.db!.run('DELETE FROM organization_payloads WHERE job_id=?', [jobId]);
          await this.db!.run('DELETE FROM organization_job_members WHERE job_id=?', [jobId]);
        }
        await this.db!.run("DELETE FROM organization_jobs WHERE domain_kind='session' AND domain_id=?", [sessionId]);
        // M03.c: host maintenance work items and collaboration contexts.
        await this.db!.run(
          'DELETE FROM work_tasks WHERE context_id IN (SELECT id FROM work_contexts WHERE domain_kind=? AND domain_id=?)',
          ['session', sessionId]);
        await this.db!.run("DELETE FROM work_contexts WHERE domain_kind='session' AND domain_id=?", [sessionId]);
        await this.db!.run("DELETE FROM host_work WHERE domain_kind='session' AND domain_id=?", [sessionId]);
        // M03.d: retire the id before dropping the domain row, so replayed
        // outbox writes and stale tokens can never revive content.
        await this.db!.run(
          'INSERT OR REPLACE INTO session_tombstones(session_id,purged_at,deleted_nodes) VALUES (?,?,?)',
          [sessionId, Date.now(), ids.length]);
        await this.db!.run("DELETE FROM memory_domains WHERE kind='session' AND id=?", [sessionId]);
        await this.logAction({ action: 'session_purged', reason: JSON.stringify({ sessionId, deletedNodes: ids.length }) });
        await this.db!.exec('COMMIT');
        return { deletedNodes: ids.length };
      } catch (error) { await this.db!.exec('ROLLBACK'); throw error; }
    });
  }

  /** M01 audit: rows in a session domain that look like authored standard
   * knowledge rather than pipeline artifacts.  The pre-v5 migration bug
   * rewrote explicit personal rows carrying a source session_id into session
   * domains; the exact original ownership is not mechanically decidable, so
   * this reports candidates for human review — it never restores anything.
   * Restore (after human confirmation per id):
   *   UPDATE nodes SET domain_kind='personal', domain_id='default', updated_at=<now> WHERE id IN (<confirmed ids>); */
  async auditSuspectedDomainDrift(): Promise<Array<{
    id: string; content: string; layer: string; verified: boolean;
    source: string | null; tags: string[]; sessionId: string; createdAt: number;
  }>> {
    const rows = await this.db!.all<any>(`
      SELECT id, content, layer, verified, source, tags, domain_id AS session_id, created_at
      FROM nodes
      WHERE domain_kind='session' AND domain_id=session_id
        AND layer != 'L0' AND superseded_by IS NULL
        AND (source IS NULL OR (source != 'pipeline' AND source != 'synthesis'))
        AND tags NOT LIKE '%"l1-atom"%'
      ORDER BY created_at DESC`);
    return rows.map((row: any) => ({
      id: row.id,
      content: row.content,
      layer: row.layer,
      verified: !!row.verified,
      source: row.source ?? null,
      tags: (() => { try { return JSON.parse(row.tags ?? '[]') as string[]; } catch { return [] as string[]; } })(),
      sessionId: row.session_id,
      createdAt: row.created_at,
    }));
  }

  async init(): Promise<void> {
    if(this.closing) {
      await this.closePromise;
      this.coordinator=new ConnectionCoordinator();
      this.closing=false;this.closePromise=undefined;this.embeddingScheduled=false;
    }
    return this.withWriteLock(async () => {
    const fs = await import('fs');
    await preparePrivateDatabase(this.dataPath);
    const filesystem = await databaseFilesystem(this.dataPath);
    if (filesystem?.kind === 'network') {
      logger.warn('SQLite WAL is unsupported on the database network filesystem. Plan a stopped-writer migration to durable storage mounted on one service node.', { filesystem: filesystem.name });
    } else if (filesystem?.kind === 'volatile') {
      logger.warn('The database is on volatile storage. Keep production data on a persistent volume.', { filesystem: filesystem.name });
    }


    this.db = this.coordinator.connection(await open({
      filename: this.dataPath,
      driver: sqlite3.Database,
    }));

    // Multi-process safety (host agent + mindpond-server may share one DB file):
    // WAL lets readers proceed during writes; busy_timeout makes concurrent
    // writers queue instead of throwing SQLITE_BUSY.
    await this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;`);

    // Schema v3 — 4-dimension model + L0-L3 layers (TencentDB-inspired)
    await this.db.exec(`
      CREATE TABLE IF NOT EXISTS nodes (
        id TEXT PRIMARY KEY,
        dimension TEXT NOT NULL CHECK(dimension IN ('fact','event','decision','lesson')),
        layer TEXT NOT NULL DEFAULT 'L1' CHECK(layer IN ('L0','L1','L2','L3')),
        content TEXT NOT NULL,
        embedding BLOB,
        importance INTEGER NOT NULL DEFAULT 5,
        tags TEXT NOT NULL DEFAULT '[]',
        verified INTEGER DEFAULT 0,
        source TEXT,
        domain_kind TEXT NOT NULL DEFAULT 'personal' CHECK(domain_kind IN ('session','personal','team')),
        domain_id TEXT NOT NULL DEFAULT 'default',
        session_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        access_count INTEGER NOT NULL DEFAULT 0,
        superseded_by TEXT REFERENCES nodes(id) ON DELETE SET NULL
      );

      CREATE TABLE IF NOT EXISTS edges (
        id TEXT PRIMARY KEY,
        from_id TEXT NOT NULL,
        to_id TEXT NOT NULL,
        label TEXT NOT NULL,
        weight REAL NOT NULL DEFAULT 0.5 CHECK(weight BETWEEN 0 AND 1),
        created_at INTEGER NOT NULL,
        UNIQUE(from_id, to_id, label),
        FOREIGN KEY(from_id) REFERENCES nodes(id) ON DELETE CASCADE,
        FOREIGN KEY(to_id) REFERENCES nodes(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS memory_action_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        action TEXT NOT NULL,
        node_id TEXT,
        edge_id TEXT,
        from_id TEXT,
        to_id TEXT,
        label TEXT,
        weight REAL,
        reason TEXT
      );

      -- G5: host adoption feedback. Results are deliberately stored as ids and
      -- scores, never copied bodies, so recall analytics does not create a
      -- second memory corpus or expose a result to another domain.
      CREATE TABLE IF NOT EXISTS memory_recalls (
        id TEXT PRIMARY KEY,
        run_id TEXT,
        host_id TEXT,
        query_hash TEXT NOT NULL,
        result_ids TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS memory_recall_feedback (
        recall_id TEXT NOT NULL REFERENCES memory_recalls(id) ON DELETE CASCADE,
        memory_id TEXT NOT NULL,
        disposition TEXT NOT NULL CHECK(disposition IN ('used','rejected','unassessed')),
        reason TEXT,
        run_id TEXT,
        host_id TEXT,
        created_at INTEGER NOT NULL,
        PRIMARY KEY(recall_id, memory_id)
      );
      CREATE INDEX IF NOT EXISTS idx_memory_recall_feedback_disposition
        ON memory_recall_feedback(disposition, created_at);
      CREATE TABLE IF NOT EXISTS memory_use_reports (
        id TEXT PRIMARY KEY,
        recall_id TEXT NOT NULL REFERENCES memory_recalls(id) ON DELETE CASCADE,
        request_hash TEXT NOT NULL,
        payload TEXT NOT NULL,
        receipt TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS memory_improvement_signals (
        id TEXT PRIMARY KEY,
        report_id TEXT NOT NULL REFERENCES memory_use_reports(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK(kind IN ('review_memory','review_association')),
        domain_kind TEXT NOT NULL,
        domain_id TEXT NOT NULL,
        space_id TEXT,
        memory_type TEXT,
        memory_a_id TEXT NOT NULL,
        memory_b_id TEXT,
        reason TEXT NOT NULL,
        context TEXT NOT NULL,
        source_refs TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','reviewed','deferred','dismissed')),
        resolution TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_memory_improvement_pending
        ON memory_improvement_signals(domain_kind,domain_id,status,created_at);

      -- Tiny KV store for scheduler state (last L3 distill time, edge-review cursor)
      CREATE TABLE IF NOT EXISTS memory_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      -- Durable host-driven extraction jobs.  The LLM is outside this process,
      -- so work cannot live only in a timer or JavaScript field.
      CREATE TABLE IF NOT EXISTS memory_jobs (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK(kind IN ('extract_l1')),
        status TEXT NOT NULL CHECK(status IN ('queued','leased','completed')) DEFAULT 'queued',
        session_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        lease_expires_at INTEGER,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT
      );
      CREATE TABLE IF NOT EXISTS memory_job_sources (
        job_id TEXT NOT NULL REFERENCES memory_jobs(id) ON DELETE CASCADE,
        node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
        position INTEGER NOT NULL,
        PRIMARY KEY(job_id, node_id)
      );
      CREATE TABLE IF NOT EXISTS memory_job_context (
        job_id TEXT PRIMARY KEY REFERENCES memory_jobs(id) ON DELETE CASCADE,
        payload TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_memory_jobs_claim ON memory_jobs(kind, status, created_at);
      CREATE INDEX IF NOT EXISTS idx_memory_job_sources_node ON memory_job_sources(node_id);

      -- v5: canonical memory bodies are separate from their participation in
      -- semantic spaces.  This is deliberately independent from nodes.dimension:
      -- one body may be a member of many spaces, and no association can span one.
      CREATE TABLE IF NOT EXISTS memory_memberships (
        id TEXT PRIMARY KEY,
        memory_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
        space_id TEXT NOT NULL,
        memory_type TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
        version INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        last_reviewed_at INTEGER,
        UNIQUE(memory_id, space_id, memory_type)
      );
      CREATE TABLE IF NOT EXISTS memory_associations (
        id TEXT PRIMARY KEY,
        space_id TEXT NOT NULL,
        memory_type TEXT NOT NULL,
        member_a_id TEXT NOT NULL REFERENCES memory_memberships(id) ON DELETE CASCADE,
        member_b_id TEXT NOT NULL REFERENCES memory_memberships(id) ON DELETE CASCADE,
        weight REAL NOT NULL CHECK(weight BETWEEN 0 AND 1),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        CHECK(member_a_id < member_b_id),
        UNIQUE(space_id, memory_type, member_a_id, member_b_id)
      );
      ${reviewSchema}
      CREATE TABLE IF NOT EXISTS organization_cooldowns (
        membership_id TEXT PRIMARY KEY REFERENCES memory_memberships(id) ON DELETE CASCADE,
        space_id TEXT NOT NULL, memory_type TEXT NOT NULL,
        member_version INTEGER NOT NULL, assoc_stamp TEXT NOT NULL, policy_version TEXT NOT NULL,
        cooled_until INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_org_cooldowns
        ON organization_cooldowns(space_id, memory_type, cooled_until);
      CREATE INDEX IF NOT EXISTS idx_memberships_scope
        ON memory_memberships(space_id, memory_type, active, updated_at);
      CREATE INDEX IF NOT EXISTS idx_memberships_memory ON memory_memberships(memory_id);
      CREATE INDEX IF NOT EXISTS idx_associations_a ON memory_associations(member_a_id);
      CREATE INDEX IF NOT EXISTS idx_associations_b ON memory_associations(member_b_id);
      CREATE TABLE IF NOT EXISTS association_evidence (
        association_id TEXT NOT NULL REFERENCES memory_associations(id) ON DELETE CASCADE,
        id TEXT NOT NULL,
        payload TEXT NOT NULL,
        PRIMARY KEY(association_id, id)
      );

      -- Organization work is durable and host-driven.  MindPond stores no key
      -- and invokes no model; the host leases a materialized snapshot, proposes
      -- a plan, and commits it only if the snapshot versions still match.
      CREATE TABLE IF NOT EXISTS organization_jobs (
        id TEXT PRIMARY KEY,
        domain_kind TEXT NOT NULL DEFAULT 'personal',
        domain_id TEXT NOT NULL DEFAULT 'default',
        space_id TEXT NOT NULL,
        memory_type TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('leased','completed')),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        lease_expires_at INTEGER,
        attempts INTEGER NOT NULL DEFAULT 1,
        last_error TEXT,
        -- R02/T08: set atomically by cancelOrganizationJob; a cancelled job
        -- rejects every later plan while keeping earlier committed receipts.
        cancelled_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS organization_job_members (
        job_id TEXT NOT NULL REFERENCES organization_jobs(id) ON DELETE CASCADE,
        membership_id TEXT NOT NULL REFERENCES memory_memberships(id) ON DELETE CASCADE,
        version INTEGER NOT NULL,
        position INTEGER NOT NULL,
        PRIMARY KEY(job_id, membership_id)
      );
      CREATE INDEX IF NOT EXISTS idx_organization_jobs_claim
        ON organization_jobs(status, lease_expires_at, created_at);

      -- Session lifecycle is explicit so closed session material cannot be
      -- recalled merely because a caller omitted a filter.
      CREATE TABLE IF NOT EXISTS memory_domains (
        kind TEXT NOT NULL CHECK(kind IN ('session','personal','team')),
        id TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('active','paused','closed')),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        closed_at INTEGER,
        PRIMARY KEY(kind,id)
      );
      CREATE INDEX IF NOT EXISTS idx_domains_status ON memory_domains(kind,status,updated_at);

      -- M03.d: a purged session id is permanently retired.  The tombstone
      -- survives the deleted memory_domains row so replayed outbox writes,
      -- stale work tokens and reopen attempts can never revive content under
      -- the same external session id.
      CREATE TABLE IF NOT EXISTS session_tombstones (
        session_id TEXT PRIMARY KEY,
        purged_at INTEGER NOT NULL,
        deleted_nodes INTEGER NOT NULL DEFAULT 0,
        reason TEXT
      );

      -- Coordination is structured operational state, intentionally separate
      -- from natural-language memory nodes and MindPond host maintenance work.
      CREATE TABLE IF NOT EXISTS work_contexts (
        id TEXT PRIMARY KEY,
        domain_kind TEXT NOT NULL CHECK(domain_kind IN ('session','personal','team')),
        domain_id TEXT NOT NULL,
        goal TEXT NOT NULL,
        participants TEXT NOT NULL DEFAULT '[]',
        session_refs TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL CHECK(status IN ('open','completed','cancelled')) DEFAULT 'open',
        revision INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS work_tasks (
        id TEXT PRIMARY KEY,
        context_id TEXT NOT NULL REFERENCES work_contexts(id) ON DELETE CASCADE,
        parent_id TEXT REFERENCES work_tasks(id) ON DELETE SET NULL,
        title TEXT NOT NULL,
        acceptance_criteria TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL CHECK(status IN ('open','claimed','blocked','submitted','completed','cancelled')) DEFAULT 'open',
        dependencies TEXT NOT NULL DEFAULT '[]',
        assignee TEXT,
        revision INTEGER NOT NULL DEFAULT 1,
        attempt INTEGER NOT NULL DEFAULT 0,
        lease_until INTEGER,
        claim_token TEXT,
        result_refs TEXT NOT NULL DEFAULT '[]',
        blockers TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_work_tasks_claim ON work_tasks(context_id,status,lease_until,updated_at);
      CREATE TABLE IF NOT EXISTS work_task_events (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES work_tasks(id) ON DELETE CASCADE,
        actor TEXT NOT NULL,
        event_id TEXT NOT NULL,
        expected_revision INTEGER NOT NULL,
        transition TEXT NOT NULL,
        reason TEXT NOT NULL,
        payload TEXT NOT NULL DEFAULT '{}',
        ts INTEGER NOT NULL,
        UNIQUE(task_id,event_id)
      );
    `);

    // Ensure memory_action_log exists for pre-existing databases (idempotent migration)
    try {
      await this.db.exec(`CREATE TABLE IF NOT EXISTS memory_action_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        action TEXT NOT NULL,
        node_id TEXT,
        edge_id TEXT,
        from_id TEXT,
        to_id TEXT,
        label TEXT,
        weight REAL,
        reason TEXT
      );`);
    } catch { /* table already exists */ }

    // O04/T17: action-log scope isolation — record which domain each entry
    // belongs to so bounded readers can never see other scopes' content or
    // reasons. Legacy rows (NULL domain) stay operator-only.
    try {
      const logCols = await this.db.all(`PRAGMA table_info(memory_action_log)`) as Array<{ name: string }>;
      if (!logCols.some(c => c.name === 'domain_kind')) await this.db.exec('ALTER TABLE memory_action_log ADD COLUMN domain_kind TEXT');
      if (!logCols.some(c => c.name === 'domain_id')) await this.db.exec('ALTER TABLE memory_action_log ADD COLUMN domain_id TEXT');
    } catch (e) {
      logger.warn('[GraphMemory] action-log domain migration failed', { error: getErrorMessage(e) });
    }
    await this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_action_log_ts ON memory_action_log(ts DESC);
      CREATE INDEX IF NOT EXISTS idx_action_log_node_id ON memory_action_log(node_id,id DESC);
      CREATE INDEX IF NOT EXISTS idx_action_log_action_id ON memory_action_log(action,id DESC);
      CREATE TRIGGER IF NOT EXISTS attribute_memory_action AFTER INSERT ON memory_action_log
      WHEN NEW.domain_kind IS NULL AND COALESCE(NEW.node_id,NEW.from_id,NEW.to_id) IS NOT NULL
      BEGIN
        UPDATE memory_action_log SET
          domain_kind=(SELECT domain_kind FROM nodes WHERE id=COALESCE(NEW.node_id,NEW.from_id,NEW.to_id)),
          domain_id=(SELECT domain_id FROM nodes WHERE id=COALESCE(NEW.node_id,NEW.from_id,NEW.to_id))
        WHERE id=NEW.id;
      END;
    `);

    // Migration: add layer column if missing (pre-v3 databases).
    // MUST run before the indexes below — idx_nodes_layer references the
    // layer column, and on pre-v3 databases CREATE INDEX would fail with
    // SQLITE_ERROR "no such column: layer" and kill init().
    let hasLayer = false;
    try {
      const cols = await this.db.all(`PRAGMA table_info(nodes)`);
      hasLayer = (cols as Array<{ name: string }>).some(c => c.name === 'layer');
      if (!hasLayer) {
        await this.db.exec(`ALTER TABLE nodes ADD COLUMN layer TEXT NOT NULL DEFAULT 'L1' CHECK(layer IN ('L0','L1','L2','L3'))`);
        hasLayer = true;
        logger.info('[GraphMemory] migrated: added layer column');
      }
    } catch (e) {
      logger.warn('[GraphMemory] layer migration check failed', { error: getErrorMessage(e) });
    }

    // Add supersession metadata to existing ponds without rewriting data.
    try {
      const cols = await this.db.all(`PRAGMA table_info(nodes)`);
      if (!(cols as Array<{ name: string }>).some(c => c.name === 'superseded_by')) {
        await this.db.exec(`ALTER TABLE nodes ADD COLUMN superseded_by TEXT`);
      }
    } catch (e) {
      logger.warn('[GraphMemory] superseded_by migration failed', { error: getErrorMessage(e) });
    }

    // Domain migration v5 — strictly one-time, transactional, and restorable
    // (roadmap M01; drift reproduced in B02.c).  The legacy backfill used to
    // re-run on every init() and rewrote explicit personal/default rows that
    // carry a source session_id into session domains.  PRAGMA user_version
    // marks the migration done so no code path can re-run it; DDL + backfill
    // + version bump share one transaction so a crash cannot leave a
    // half-migrated schema (the whole migration then safely re-runs).
    const DOMAIN_SCHEMA_VERSION = 5;
    const backupPath = `${this.dataPath}.pre-domain-v5.bak`;
    try {
      const versionRow = await this.db.get<{ user_version: number }>('PRAGMA user_version');
      if ((versionRow?.user_version ?? 0) < DOMAIN_SCHEMA_VERSION) {
        const preCols = await this.db.all(`PRAGMA table_info(nodes)`);
        const needsLegacyUpgrade = !(preCols as Array<{ name: string }>).some(c => c.name === 'domain_kind')
          || !(preCols as Array<{ name: string }>).some(c => c.name === 'domain_id');
        if (needsLegacyUpgrade) {
          // Restorable snapshot BEFORE any DDL.  Restore procedure: stop all
          // processes sharing the file, copy this backup over the database
          // (removing -wal/-shm siblings), restart.
          // Keep an earlier recovery snapshot if a previous attempt failed.
          // Replacing it on retry could overwrite the last pre-upgrade copy.
          await reservePrivateBackup(backupPath);
          try{await this.db.run('VACUUM INTO ?',[backupPath]);}
          catch(error){await (await import('node:fs/promises')).rm(backupPath,{force:true});throw error;}
          logger.info(`[GraphMemory] domain migration backup written: ${backupPath}`);
        }
        await this.db.exec('BEGIN IMMEDIATE');
        try {
          // Re-read inside the write lock: a concurrent first instance may
          // have committed the migration between our version check and here.
          const cols = await this.db.all(`PRAGMA table_info(nodes)`);
          const names = new Set((cols as Array<{ name: string }>).map(c => c.name));
          const addedDomainKind = !names.has('domain_kind');
          const addedDomainId = !names.has('domain_id');
          if (addedDomainKind) await this.db.exec("ALTER TABLE nodes ADD COLUMN domain_kind TEXT NOT NULL DEFAULT 'personal'");
          if (addedDomainId) await this.db.exec("ALTER TABLE nodes ADD COLUMN domain_id TEXT NOT NULL DEFAULT 'default'");
          // Backfill only when the columns are created here: a row that
          // already has explicit personal/default ownership and a session_id
          // carries SOURCE metadata, not a domain scope — rewriting it is
          // exactly the drift M01 forbids (source session ≠ ownership).
          if (addedDomainKind || addedDomainId) {
            await this.db.run("UPDATE nodes SET domain_kind='session', domain_id=session_id WHERE session_id IS NOT NULL AND domain_kind='personal' AND domain_id='default'");
          }
          const jobCols = await this.db.all(`PRAGMA table_info(organization_jobs)`);
          const jobNames = new Set((jobCols as Array<{ name: string }>).map(c => c.name));
          if (!jobNames.has('domain_kind')) await this.db.exec("ALTER TABLE organization_jobs ADD COLUMN domain_kind TEXT NOT NULL DEFAULT 'personal'");
          if (!jobNames.has('domain_id')) await this.db.exec("ALTER TABLE organization_jobs ADD COLUMN domain_id TEXT NOT NULL DEFAULT 'default'");
          if (!jobNames.has('cancelled_at')) await this.db.exec('ALTER TABLE organization_jobs ADD COLUMN cancelled_at INTEGER');
          await this.db.exec(`PRAGMA user_version=${DOMAIN_SCHEMA_VERSION}`);
          await this.db.exec('COMMIT');
          if (addedDomainKind || addedDomainId) logger.info('[GraphMemory] migrated: domain columns + one-time legacy backfill (schema v5)');
        } catch (txError) {
          try { await this.db.exec('ROLLBACK'); } catch { /* no active transaction */ }
          throw txError;
        }
      }
    } catch (e) {
      // M01: a failed domain migration must stop init() instead of continuing
      // with a half-migrated schema — warn-and-continue hid the failure class
      // this card exists to close.
      throw new Error(`[GraphMemory] domain schema migration failed (restore ${backupPath} by copying it over the database after stopping all processes, if needed): ${getErrorMessage(e)}`);
    }

    // Migration: remove legacy temporal columns (valid_at/invalid_at) from pre-v4
    // databases. Design rule (user mandate): deletion is deletion — no tombstones;
    // memory_action_log is the audit trail. Previously-invalidated edges are
    // physically deleted, then the columns are dropped (best-effort: old SQLite
    // versions keep the unused columns, which is harmless).
    try {
      const edgeCols = await this.db.all(`PRAGMA table_info(edges)`);
      const colNames = (edgeCols as Array<{ name: string }>).map(c => c.name);
      if (colNames.includes('invalid_at')) {
        const stale = await this.db.all<any>(`SELECT id, from_id, to_id, label, weight FROM edges WHERE invalid_at IS NOT NULL`);
        for (const e of stale as Array<{ id: string; from_id: string; to_id: string; label: string; weight: number }>) {
          await this.db.run(`DELETE FROM edges WHERE id = ?`, [e.id]);
          await this.logAction({
            action: 'edge_deleted', edgeId: e.id, fromId: e.from_id, toId: e.to_id,
            label: e.label, weight: e.weight, reason: 'temporal tombstone removal (migration v4)',
          });
        }
        if (stale.length > 0) logger.info(`[GraphMemory] migrated: hard-deleted ${stale.length} tombstoned edge(s)`);
        try {
          await this.db.exec(`ALTER TABLE edges DROP COLUMN valid_at`);
          await this.db.exec(`ALTER TABLE edges DROP COLUMN invalid_at`);
          logger.info('[GraphMemory] migrated: dropped edges.valid_at/invalid_at');
        } catch { /* SQLite < 3.35: unused columns stay, harmless */ }
      }
    } catch (e) {
      logger.warn('[GraphMemory] edge temporal cleanup failed', { error: getErrorMessage(e) });
    }

    await this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_nodes_dimension ON nodes(dimension);
      CREATE INDEX IF NOT EXISTS idx_nodes_session ON nodes(session_id);
      CREATE INDEX IF NOT EXISTS idx_nodes_domain ON nodes(domain_kind,domain_id);
      CREATE INDEX IF NOT EXISTS idx_edges_from ON edges(from_id);
      CREATE INDEX IF NOT EXISTS idx_edges_to ON edges(to_id);
    `);

    // Existing node rows predate explicit lifecycle state.  Restore their
    // conservative ownership without granting access to an already closed ID.
    await this.db.run(
      "INSERT OR IGNORE INTO memory_domains(kind,id,status,created_at,updated_at) SELECT domain_kind,domain_id,CASE WHEN domain_kind='session' THEN 'paused' ELSE 'active' END,?,? FROM nodes",
      [Date.now(), Date.now()],
    );

    // Existing ponds get one legacy space member per node.  Old associative
    // edges are copied only when both endpoints share that legacy space; this
    // avoids inventing cross-dimension meaning during migration.
    const now = Date.now();
    await this.db.run(
      `INSERT OR IGNORE INTO memory_memberships
         (id, memory_id, space_id, memory_type, active, version, created_at, updated_at)
       SELECT 'legacy-member:' || id, id, 'legacy:' || dimension, dimension,
              CASE WHEN superseded_by IS NULL THEN 1 ELSE 0 END, 1, ?, ?
         FROM nodes WHERE NOT EXISTS (SELECT 1 FROM memory_memberships m WHERE m.memory_id = nodes.id)`,
      [now, now]
    );
    const oldAssociative = [...GraphMemory.ASSOCIATIVE_LABELS].map(() => '?').join(',');
    await this.db.run(
      `INSERT OR IGNORE INTO memory_associations
         (id, space_id, memory_type, member_a_id, member_b_id, weight, created_at, updated_at)
       SELECT 'legacy-assoc:' || e.id, 'legacy:' || a.dimension, a.dimension,
              CASE WHEN ma.id < mb.id THEN ma.id ELSE mb.id END,
              CASE WHEN ma.id < mb.id THEN mb.id ELSE ma.id END,
              e.weight, e.created_at, e.created_at
         FROM edges e
         JOIN nodes a ON a.id = e.from_id
         JOIN nodes b ON b.id = e.to_id
         JOIN memory_memberships ma ON ma.memory_id = a.id
             AND ma.space_id = 'legacy:' || a.dimension AND ma.memory_type = a.dimension
         JOIN memory_memberships mb ON mb.memory_id = b.id
             AND mb.space_id = 'legacy:' || b.dimension AND mb.memory_type = b.dimension
        WHERE e.label IN (${oldAssociative}) AND a.dimension = b.dimension
          AND a.domain_kind=b.domain_kind AND a.domain_id=b.domain_id`,
      [...GraphMemory.ASSOCIATIVE_LABELS]
    );
    if (hasLayer) {
      await this.db.exec(`CREATE INDEX IF NOT EXISTS idx_nodes_layer ON nodes(layer)`);
    }

    await this.db.exec(`
      CREATE TABLE IF NOT EXISTS organization_payloads (
        job_id TEXT PRIMARY KEY REFERENCES organization_jobs(id) ON DELETE CASCADE,
        snapshot TEXT NOT NULL, plan TEXT, receipt TEXT
      );
      CREATE TRIGGER IF NOT EXISTS membership_body_revision
      AFTER UPDATE OF content, tags, importance, verified, session_id, superseded_by ON nodes
      BEGIN
        UPDATE memory_memberships SET version = version + 1, last_reviewed_at = NULL,
          updated_at = NEW.updated_at WHERE memory_id = NEW.id;
      END;
    `);

    await this.db.run('INSERT OR IGNORE INTO memory_meta(key,value) VALUES (?,?)',['pond_instance_id',crypto.randomUUID()]);
    this.growth = new GrowthStore(this.db, this.clock);
    await this.growth.init();
    await this.db.exec(invalidateSupportedReviews);
    // O01: request model over the fixed watermark — one request = one bounded
    // organization pass; batches are claimed only inside the watermark.
    this.organizationRequests = this.coordinator.service(new OrganizationRequestStore(this.db, {
      claimOrganizationJob: (options,authorize) => this.claimOrganizationJob(options,authorize),
      getOrganizationJob: jobId => this.getOrganizationJob(jobId),
    }, () => this.now(), async (action, payload) => { await this.logAction({ action, reason: stableJSON(payload) }); }), ['init','createRequest','listRequests','getRequest','nextBatch','reportBatch','finishRequest','cancelRequest','listEvents']);
    await this.organizationRequests.init();
    this.collaboration=this.coordinator.service(new CollaborationStore(this.db,work=>this.growthWrite(work),this.clock,work=>this.coordinator.exclusive(work)),['init','configure','workspaces','handoff','inbox','get','reply','ack','managedTask','taskList','taskMutation','submitIteration','verifyIteration','activity']);
    await this.collaboration.init();
    this.offices=this.coordinator.service(new OfficeStore(this.db,work=>this.growthWrite(work),work=>this.coordinator.exclusive(work),this.clock),['init','settings','agentAuthority','accountAccess','seen','configureAgent','registry','choices','agent','officeExists','agentSeats','configureProject','configureOffice','materialPreview','cancelItem','bootstrap','authorizedSeats','pending','open','get','exchange','material','progress','item']);
    await this.offices.init();
    this.roles=this.coordinator.service(new RoleStore(this.db,work=>this.growthWrite(work),this.offices,this.clock),['connectionRequest','activate','connect','disconnect','fenceRole','init','migrateModel','application','sync','identity','binding','review','configure','workingGuidance','deleteRole','deleteOffice','registry','state','configureOffice','link']);
    await this.roles.init();
    this.building=this.coordinator.service(new OfficeBuilding(this.db,work=>this.growthWrite(work),work=>this.coordinator.exclusive(work),this.roles,this.offices,this.clock),['init','directory','receive','message','container','snapshot','material','replay','pollWait']);
    await this.building.init();
    this.officeCollaboration=this.coordinator.service(new OfficeCollaboration(this.db,this,work=>this.growthWrite(work),this.dataPath,this.clock),['init','publish','records','handoffContext','relations','controls','requestControl','responsePage','boundResponse','layout','captureLayout','observations','permissions','impact','exportPage','operations']);
    await this.officeCollaboration.init();
    this.memoryOwners=this.coordinator.service(new MemoryOwners(this.db,this,work=>this.growthWrite(work)),['init','domain','role','owner','roles','issue','credential','nativeBinding','office','offices','context','ownerContext','policy','setPolicy','assertWritable','assertCloneMemoryWritable','roleBinding','present']);
    await this.memoryOwners.init();
    this.roleMemoryPermissions=this.coordinator.service(new RoleMemoryPermissions(this.db,work=>this.growthWrite(work),this.clock),['init','get','manage','authorize','directory','revoke','audit']);await this.roleMemoryPermissions.init();
    await this.roles.migrateModel();
    this.roleContinuity=this.coordinator.service(new RoleContinuityStore(this.db,this,work=>this.growthWrite(work),this.clock),['init','resume','checkpoint','updateTask','tasks','history','archive']);
    await this.roleContinuity.init();
    this.guidedTasks=this.coordinator.service(new OfficeGuidanceTasks(this.db,this,work=>this.growthWrite(work),this.clock,work=>this.coordinator.transaction(this.db!,work,'read')),['init','run','readTask','settings','attention','usage','console']);
    await this.guidedTasks.init();
    this.officeExecutions=this.coordinator.service(new OfficeTaskExecutions(this.db,this,work=>this.growthWrite(work),this.clock),
      ['init','manage','run','receipt']);
    await this.officeExecutions.init();
    this.officeModelChecks=this.coordinator.service(new OfficeModelChecks(this.db,work=>this.growthWrite(work),this.clock),
      ['init','start','record','list']);
    await this.officeModelChecks.init();
    await this.growthWrite(async()=>{
      await initSeatArchive(this.db!);
      await retireSeatEngine(this.db!,this.clock());
    });
    this.discussions=this.coordinator.service(new OfficeDiscussions(this.db,this,work=>this.growthWrite(work),this.clock),['init','run','attention','assertMailbox','assertCommunication','sweep','setLock','removeRecalledRole']);await this.discussions.init();
    this.scripts=this.coordinator.service(new OfficeScripts(this.db,this,work=>this.growthWrite(work),this.clock),['init','run']);await this.scripts.init();
    // Streaming intentionally stays outside the connection coordinator; only its short metadata phases transact.
    this.artifacts=new OfficeArtifacts(this.db,this,work=>this.growthWrite(work),this.dataPath,this.clock);await this.artifacts.init();
    this.officeRules=new OfficeRules(this.db,this,work=>this.growthWrite(work),this.clock);await this.officeRules.init();
    this.roleReorganization=this.coordinator.service(new RoleReorganization(this.db,this,work=>this.growthWrite(work),this.clock),['init','choices','preview','apply']);await this.roleReorganization.init();
    this.roleClones=this.coordinator.service(new RoleClones(this.db,this,work=>this.growthWrite(work),this.clock),['init','manage','office','memory','describe','assertUsable','assertReorganizable']);await this.roleClones.init();
    this.curation=this.coordinator.service(new Curation(this.db,this,work=>this.growthWrite(work),this.clock),
      ['init','status','configure','assign','result','role']);
    await this.curation.init();
    this.roles.cloneStatus=roleId=>this.roleClones.describe(roleId);
    this.roles.assertCloneUsable=roleId=>this.roleClones.assertUsable(roleId);
    this.roles.assertCloneReorganizable=roleId=>this.roleClones.assertReorganizable(roleId);
    this.roles.revokeMemoryDelegation=roleId=>this.roleMemoryPermissions.revoke(roleId);
    this.building.artifactAttachments=(ids,recipient,a)=>this.artifacts.attach(ids,recipient,a);
    this.building.assertRetryAttachments=(ids,recipient)=>this.artifacts.assertRetryRecipient(ids,recipient);
    const expireArtifacts=async()=>{try{await this.artifacts.sweep();}catch(error){logger.debug('Artifact maintenance failed',getErrorMessage(error));}finally{this.later(expireArtifacts,60000);}};this.later(expireArtifacts,60000);
    const expireDiscussions=async()=>{try{await this.discussions.sweep();}finally{this.later(expireDiscussions,60000);}};this.later(expireDiscussions,60000);
    this.roles.discussionStatus=a=>this.discussions.attention(a);
    this.building.discussionStatus=a=>this.discussions.attention(a);
    this.building.taskChange=async(a,after)=>(await this.guidedTasks.attention(a,after,false)).change;
    this.building.assertMailbox=a=>this.discussions.assertMailbox(a);
    this.building.assertCommunication=(a,recipient,feedback)=>this.discussions.assertCommunication(a,recipient,feedback);
    // Additive, transactional migration: never reclassify historical events or
    // infer additional identities from tags, existing edges or model guesses.
    await this.db.exec('BEGIN IMMEDIATE');
    try {
      const columns=await this.db.all<any[]>('PRAGMA table_info(nodes)');
      if (!columns.some(c=>c.name==='dimensions')) await this.db.exec('ALTER TABLE nodes ADD COLUMN dimensions TEXT');
      if (!columns.some(c=>c.name==='primary_dimension')) await this.db.exec('ALTER TABLE nodes ADD COLUMN primary_dimension TEXT');
      await this.db.exec('COMMIT');
    } catch (error) { await this.db.exec('ROLLBACK'); throw error; }
    await this.db.exec(`CREATE TABLE IF NOT EXISTS memory_dimension_config (id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL,payload TEXT NOT NULL);`);
    await this.db.run('INSERT OR IGNORE INTO memory_dimension_config(id,revision,payload) VALUES (1,1,?)',[JSON.stringify(DEFAULT_DIMENSION_CONFIGURATION)]);
    await this.growthWrite(async()=>{
      if(await this.db!.get("SELECT 1 FROM office_meta WHERE key='dimension-presentation.v1'"))return;
      const current=await this.getDimensionConfiguration(),next=migrateDimensionPresentation(current);
      if(JSON.stringify(current)!==JSON.stringify(next)){
        next.revision=current.revision+1;
        await this.db!.run('UPDATE memory_dimension_config SET revision=?,payload=? WHERE id=1',[next.revision,JSON.stringify(next)]);
      }
      await this.db!.run("INSERT INTO office_meta VALUES('dimension-presentation.v1',?)",[String(this.clock())]);
    });
    this.anchors=new AnchorStore(this.db, work => this.growthWrite(work));await this.anchors.init();
    this.reminders=this.coordinator.service(new MemoryReminders(this.db,this.anchors,work=>this.growthWrite(work)),['init','settings','configure','page','review','select']);
    await this.reminders.init();
    this.revisions=new MemoryRevisions(this.db);await this.revisions.init();
    this.profileRetrieval=new ProfileRetrieval(this.db,work=>this.growthWrite(work),this.retrievalConfig,this.retrievalDependencies);
    await this.profileRetrieval.init();
    this.semanticIndex=new SemanticIndex(this.db,work=>this.growthWrite(work),undefined,()=>this.closing);
    await this.semanticIndex.init();
    await this.db.exec(`CREATE TABLE IF NOT EXISTS memory_team_references (
      id TEXT PRIMARY KEY,source_member_id TEXT NOT NULL REFERENCES memory_memberships(id) ON DELETE CASCADE,
      target_member_id TEXT NOT NULL REFERENCES memory_memberships(id) ON DELETE CASCADE,
      weight REAL NOT NULL CHECK(weight BETWEEN 0 AND 1),reason TEXT NOT NULL,context TEXT NOT NULL,
      created_at INTEGER NOT NULL,source_version INTEGER,target_version INTEGER,UNIQUE(source_member_id,target_member_id));
      CREATE INDEX IF NOT EXISTS memory_team_reference_source ON memory_team_references(source_member_id);`);
    const referenceColumns=await this.db.all<any[]>('PRAGMA table_info(memory_team_references)');
    for(const column of ['source_version','target_version'])if(!referenceColumns.some(c=>c.name===column))await this.db.exec(`ALTER TABLE memory_team_references ADD COLUMN ${column} INTEGER`);

    // Databases created by older releases had foreign_keys disabled at runtime.
    // Clean historical orphans once, then the connection-level pragma enforces
    // the schema's cascades for every subsequent mutation.
    await this.db.exec(`
      DELETE FROM edges
       WHERE from_id NOT IN (SELECT id FROM nodes)
          OR to_id NOT IN (SELECT id FROM nodes);
    `);
    await this.setMeta('index_generation', (await this.getMeta('index_generation')) ?? '0');

    // Restore the canonical, bidirectional neighbour cap after all schema and
    // legacy imports are ready. No backup or graph rewrite on healthy startup.
    if ((await degreeRepairPlan(this.db, this.maxAssociationDegree)).length) {
      const backupDir = fs.mkdtempSync(path.join(path.dirname(this.dataPath), '.pre-degree-cap-'));
      fs.chmodSync(backupDir, 0o700);
      const backup = path.join(backupDir, 'graph.db');
      await reservePrivateBackup(backup);
      await this.db.run('VACUUM INTO ?', [backup]);
      fs.chmodSync(backup, 0o600);
      await this.db.exec('BEGIN IMMEDIATE');
      try {
        const rejected = await degreeRepairPlan(this.db, this.maxAssociationDegree);
        for (const pair of rejected) await evictDegreeNeighbour(this.db, pair.a, pair.b, this.maxAssociationDegree, 'startup degree repair');
        await this.db.run('INSERT INTO memory_action_log(ts,action,reason) VALUES (?,?,?)',
          [Date.now(), 'association_degree_repaired', JSON.stringify({ limit: this.maxAssociationDegree, removedNeighbours: rejected.length, backup })]);
        await this.db.exec('COMMIT');
        logger.info(`Restored association degree <= ${this.maxAssociationDegree}; removed ${rejected.length} neighbours; backup: ${backup}`);
      } catch (error) { await this.db.exec('ROLLBACK'); throw error; }
    }

    // Load existing nodes into vector index
    const vectorColumns=await this.db.all<Array<{name:string}>>('PRAGMA table_info(nodes)');
    if(!vectorColumns.some(c=>c.name==='embedding_profile'))await this.db.exec('ALTER TABLE nodes ADD COLUMN embedding_profile TEXT');
    this.textIndexReady=await initializeTextIndex(this.db!);
    await this.loadIndex();

    // ZH side-channel (opt-in via EMBEDDING_ZH_ENABLED): table + index + backfill.
    // Purely additive — when the flag is off, none of this runs and behavior
    // is byte-identical to before.
    if (zhEnabled()) {
      await this.db.exec(`
        CREATE TABLE IF NOT EXISTS nodes_zh (
          id TEXT PRIMARY KEY,
          embedding BLOB NOT NULL, embedding_profile TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_nodes_zh_created ON nodes(created_at DESC);
      `);
      const zhColumns=await this.db.all<Array<{name:string}>>('PRAGMA table_info(nodes_zh)');
      if(!zhColumns.some(c=>c.name==='embedding_profile'))await this.db.exec('ALTER TABLE nodes_zh ADD COLUMN embedding_profile TEXT');
      this.zhVectorIndex = new VectorIndex();
      await this.loadZhIndex();
      this.later(() => this.backfillZhEmbeddings(), 15000);
    }

    // Backfill embeddings for nodes that were created while embedding API was offline.
    // Runs in background — does not block startup.
    this.scheduleEmbeddingBackfill();
    if(this.semanticIndex.enabled&&process.env.MINDPOND_SEMANTIC_BUILD!=='off')this.later(()=>this.fillSemanticIndex(),1500);
    for(const id of await this.profileRetrieval.startupProfiles())this.scheduleProfileBuild(id);

    logger.info('[GraphMemory] initialized', { dataPath: this.dataPath });
    });
  }

  private async loadIndex(): Promise<void> {
    if (!this.db) return;
    try {
      // Read the generation before loading rows. A concurrent writer must
      // remain visible as a mismatch on the next search.
      const generationAtStart = Number((await this.getMeta('index_generation')) ?? 0);
      const rebuilt = new VectorIndex();
      // Read every embedding in bounded pages. Old knowledge must not silently
      // disappear when a collection grows beyond 10k records.
      const indexColumns = 'id, layer, domain_kind, domain_id, session_id, superseded_by, embedding';
      const expectedDims = getEmbeddingService()['dimensions'] ?? 384;
      let cursor = 0, loaded = 0, skippedDims = 0;
      for (;;) {
        const rows = await this.db.all<any[]>(`SELECT rowid AS index_rowid, ${indexColumns} FROM nodes WHERE rowid > ? AND (embedding_profile=? OR (?=1 AND embedding_profile IS NULL)) ORDER BY rowid LIMIT 512`, [cursor,legacyEmbeddingIdentity(),Number(acceptsUnlabelledLegacyVectors())]);
        if (!rows.length) break;
        const indexed: VectorItem[] = [];
        for (const row of rows) {
          cursor = row.index_rowid;
          if (!row.embedding) continue;
          try {
            const embedding = this.bufferToVector(row.embedding);
            if (!embedding.length) continue;
            if (embedding.length !== expectedDims) { skippedDims++; continue; }
            indexed.push({id: row.id, vector: embedding, metadata: this.indexMetadata({layer:row.layer ?? 'L1', domain:storedDomain(row), supersededBy:row.superseded_by ?? undefined})});
          } catch { /* malformed vectors remain available through text retrieval */ }
        }
        rebuilt.addBatch(indexed);
        loaded += indexed.length;
      }
      logger.info(`Loaded ${loaded} vectors without a collection-size cutoff; ${skippedDims} require re-embedding`);
      this.vectorIndex = rebuilt;
      this.indexGeneration = generationAtStart;
    } catch (err: unknown) {
      logger.warn('Failed to load vector index', getErrorMessage(err));
      this.indexGeneration=-1;
      throw new MindPondError('temporarily_unavailable','Vector index reload failed; previous coverage cannot be assumed',{retryable:true});
    }
  }

  private bufferToVector(value: Buffer | Uint8Array): number[] {
    const bytes = Buffer.isBuffer(value)?value:Buffer.from(value.buffer,value.byteOffset,value.byteLength);
    if (bytes.byteLength % Float32Array.BYTES_PER_ELEMENT !== 0) return [];
    const result=Array.from({length:bytes.byteLength/4},(_,i)=>bytes.readFloatLE(i*4));
    return result.every(Number.isFinite)?result:[];
  }

  /** Refresh a local ANN mirror after another process commits through GraphMemory.
   * SQLite remains the source of truth; the version avoids silently stale recall. */
  private async refreshIndexIfStale(): Promise<void> {
    const persisted = Number((await this.getMeta('index_generation')) ?? 0);
    if (persisted !== this.indexGeneration) {
      await this.loadIndex();
      if (this.zhVectorIndex) await this.loadZhIndex();
    }
  }

  private async bumpIndexGeneration(): Promise<void> {
    if (!this.db) return;
    // One SQL increment avoids lost updates from simultaneous processes.
    // Only acknowledge the change if this mirror was already current: legacy
    // create/update/backfill paths must not hide unseen external writes.
    const row = await this.db.get<{value:string}>(
      "INSERT INTO memory_meta(key,value) VALUES ('index_generation','1') " +
      "ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+1 RETURNING value");
    const next = Number(row!.value);
    if (this.indexGeneration === next - 1) this.indexGeneration = next;
  }

  private indexMetadata(node: Pick<MemoryNode,'layer'|'domain'|'supersededBy'>): VectorItem['metadata'] {
    return { layer: node.layer, domain: node.domain, supersededBy: node.supersededBy };
  }

  private refreshIndexedNode(node: MemoryNode): void {
    const item = this.vectorIndex.get(node.id);
    if (item) this.vectorIndex.add({ ...item, metadata: this.indexMetadata(node) });
  }

  /**
   * Schedule background embedding backfill.
   * Waits for system to settle, then generates embeddings for nodes that lack them.
   * This ensures ANN search has full coverage when embedding API is available.
   */
  private embeddingScheduled = false;
  private embeddingBackfill?: Promise<void>;
  private scheduleEmbeddingBackfill(): void {
    if (this.closing || this.embeddingScheduled) return;
    this.embeddingScheduled = true;
    this.later(async () => {
      this.embeddingScheduled = false;
      await this.backfillEmbeddings();
    }, 5000);
  }

  private async backfillEmbeddings(): Promise<void> {
    if (this.embeddingBackfill) return this.embeddingBackfill;
    const work = this.fillEmbeddings();
    this.embeddingBackfill = work;
    try { await work; } finally { this.embeddingBackfill = undefined; }
  }

  private async fillSemanticIndex(){
    let delay=15000;
    try {
      const {completed,failed}=await this.semanticIndex.build(16,await this.profileRetrieval.activeFactorModel());
      if(completed)delay=80;
      if(failed)logger.warn('Semantic index incomplete; retrying in background. Full text remains searchable.');
    } finally {this.later(()=>this.fillSemanticIndex(),delay);}
  }

  private async fillEmbeddings(): Promise<void> {
    if (!this.db || this.closing) return;
    if (await this.anchors.backfill()) this.scheduleEmbeddingBackfill();
    const svc = getEmbeddingService();
    const byteLen = (svc['dimensions'] ?? 384) * 4;
    const missing = await this.db.all<NodeRow[]>(
      `SELECT ${NODE_COLUMNS_NO_EMBEDDING} FROM nodes WHERE layer!='L0' AND (embedding IS NULL OR LENGTH(embedding)!=? OR embedding_profile!=? OR (?=0 AND embedding_profile IS NULL)) ORDER BY rowid LIMIT 500`, [byteLen,legacyEmbeddingIdentity(),Number(acceptsUnlabelledLegacyVectors())]);
    if (!missing.length || !(await svc.testConnection())) return;
    let done = 0;
    for (let i = 0; i < missing.length && !this.closing; i += 20) {
      const chunk = missing.slice(i, i + 20);
      const embeddings = await svc.generateBatch(chunk.map(row => row.content ?? ''));
      if (this.closing) return;
      await this.growthWrite(async () => {
        let changedInBatch=0;
        for (let j = 0; j < chunk.length; j++) {
          const row = chunk[j], vec = embeddings[j];
          if (!vec?.length) continue;
          const changed = await this.db!.run(
            'UPDATE nodes SET embedding=?,embedding_profile=? WHERE id=? AND updated_at=? AND content=? AND (embedding IS NULL OR LENGTH(embedding)!=? OR embedding_profile!=? OR (?=0 AND embedding_profile IS NULL))',
            [Buffer.from(new Float32Array(vec).buffer),legacyEmbeddingIdentity(),row.id,row.updated_at,row.content,byteLen,legacyEmbeddingIdentity(),Number(acceptsUnlabelledLegacyVectors())]);
          if (!changed.changes) continue;
          done++;changedInBatch++;
        }
        if (changedInBatch) await this.db!.run("UPDATE memory_meta SET value=CAST(value AS INTEGER)+1 WHERE key='index_generation'");
      });
    }
    // Search reloads only committed vectors; an old metadata snapshot is never
    // added directly. Continue through large collections without a startup cap.
    if (missing.length === 500 && done) this.scheduleEmbeddingBackfill();
  }

  // ============================================
  // ZH side-channel (bge-small-zh-v1.5, 512d) — opt-in via EMBEDDING_ZH_ENABLED.
  // Vectors live in nodes_zh table + separate in-memory index; the main
  // nodes.embedding column and its 384d index are never touched.
  // ============================================

  private async loadZhIndex(): Promise<void> {
    if (!this.db || !this.zhVectorIndex) return;
    try {
      this.zhVectorIndex.clear();
      const rows = await this.db.all<any>(`SELECT id, embedding FROM nodes_zh WHERE embedding_profile=? OR (?=1 AND embedding_profile IS NULL)`,[legacyZhEmbeddingIdentity(),Number(acceptsUnlabelledZhVectors())]);
      let loaded = 0, skipped = 0;
      const dims = zhDims();
      for (const row of rows) {
        if (!row.embedding) continue;
        try {
          const vec = this.bufferToVector(row.embedding);
          if (vec.length !== dims) { skipped++; continue; }
          this.zhVectorIndex.add({ id: row.id, vector: vec });
          loaded++;
        } catch { skipped++; }
      }
      logger.info(`[GraphMemory] ZH vector index loaded: ${loaded} nodes${skipped ? `, skipped ${skipped}` : ''}`);
    } catch (err: unknown) {
      logger.warn(`[GraphMemory] ZH index load failed: ${getErrorMessage(err)}`);
      this.indexGeneration=-1;
      throw new MindPondError('temporarily_unavailable','Chinese vector index reload failed',{retryable:true});
    }
  }

  /**
   * Backfill ZH embeddings for Chinese-dominant nodes missing from nodes_zh.
   * Batched (50/batch, 200ms gap), capped per run — remaining nodes are
   * picked up on the next startup. Also repairs rows deleted from nodes
   * (orphan cleanup keeps nodes_zh in sync with the main table).
   */
  private async backfillZhEmbeddings(): Promise<void> {
    if (!this.db || !this.zhVectorIndex) return;
    const svc = getZhEmbeddingService();
    if (!(await svc.testConnection())) {
      logger.debug('[GraphMemory] ZH embedding model unavailable, skipping ZH backfill');
      return;
    }
    const missing = await this.db.all<any>(
      `SELECT n.id, n.content, n.updated_at FROM nodes n
       LEFT JOIN nodes_zh z ON z.id = n.id
       WHERE (z.id IS NULL OR z.embedding_profile!=? OR (?=0 AND z.embedding_profile IS NULL) OR LENGTH(z.embedding)!=?) AND n.layer != 'L0'
         AND n.content GLOB '*[一-龥]*'
       ORDER BY n.rowid LIMIT 500`,[legacyZhEmbeddingIdentity(),Number(acceptsUnlabelledZhVectors()),zhDims()*4]
    );
    if (missing.length === 0) { logger.info('[GraphMemory] ZH backfill: nothing to do'); return; }

    // Orphan cleanup: rows in nodes_zh whose main node is gone
    await this.db.run(`DELETE FROM nodes_zh WHERE id NOT IN (SELECT id FROM nodes)`);

    logger.info(`[GraphMemory] ZH backfill: processing ${missing.length} nodes...`);
    const BATCH = 50;
    let done = 0;
    for (let i = 0; i < missing.length; i += BATCH) {
      const chunk = missing.slice(i, i + BATCH);
      for (const row of chunk) {
        const content: string = row.content || '';
        if (!isChineseText(content)) continue; // non-Chinese → not indexed in ZH channel
        const vec = await svc.generateEmbedding(content);
        if (vec.length === 0) continue;
        if (this.closing) return;
        await this.growthWrite(async () => {
          const changed = await this.db!.run(`INSERT OR REPLACE INTO nodes_zh (id,embedding,embedding_profile)
            SELECT id,?,? FROM nodes WHERE id=? AND content=? AND updated_at=?`,
            [Buffer.from(new Float32Array(vec).buffer),legacyZhEmbeddingIdentity(),row.id,row.content,row.updated_at]);
          if (changed.changes) {
            done++;
            await this.db!.run("UPDATE memory_meta SET value=CAST(value AS INTEGER)+1 WHERE key='index_generation'");
          }
        });
      }
      if (i + BATCH < missing.length) await new Promise(r => setTimeout(r, 200));
    }
    logger.info(`[GraphMemory] ZH backfill complete: ${done}/${missing.length} nodes indexed (remaining on next startup)`);
    // Self-continuation: if this run hit the 500 cap, keep going (rescheduled)
    if (missing.length >= 500) {
      this.later(() => this.backfillZhEmbeddings(), 1000);
    }
  }

  // ============================================
  // CRUD
  // ============================================

  async createNode(params: {
    dimensions?: KnowledgeDimension[];
    dimension: Dimension;
    layer?: MemoryLayer;       // default 'L1'
    content: string;
    importance?: number;
    tags?: string[];
    verified?: boolean;
    source?: string;
    sessionId?: string;
    domain?: MemoryDomainRef;
    teamAuthorization?: string;
    embedding?: number[];
    /** Memberships are independent placements of this canonical content. */
    memberships?: Array<{ spaceId: string; memoryType?: string }>;
  }): Promise<MemoryNode> {
    if (!this.db) throw new Error('Database not initialized');

    const domain = normalizeDomain(params.domain, params.sessionId);
    const dimensions=normalizeDimensions(params.dimensions,params.dimension);
    await this.assertDimensions(dimensions);
    await this.assertTeamWrite(domain, params.teamAuthorization, 'save');
    await this.ensureDomain(domain);
    const now = Date.now();
    const id = crypto.randomUUID();

    // Generate embedding if not provided (skip for L0 — raw records don't need vectors)
    let embedding = params.embedding || [];
    const skipEmbedding = (params.layer || 'L1') === 'L0';
    if (!skipEmbedding && embedding.length === 0 && params.content) {
      try {
        embedding = await getEmbeddingService().generateEmbedding(params.content);
      } catch (err: unknown) {
        // Embedding API not available — use zero vector (ngram search still works)
        logger.debug('Embedding unavailable, using keyword-only search');
      }
    }

    const node: MemoryNode = {
      dimensions,kind:params.dimension==='event'?'event':'knowledge',
      id,
      dimension: params.dimension,
      layer: params.layer || 'L1',
      content: params.content,
      embedding,
      importance: params.importance ?? 5,
      tags: params.tags || [],
      verified: params.verified,
      source: params.source,
      domain,
      sessionId: params.sessionId,
      createdAt: now,
      updatedAt: now,
      accessCount: 0,
    };

    await this.growthWrite(async()=>{
      await this.assertDimensions(dimensions);
      await this.assertTeamWrite(domain, params.teamAuthorization, 'save');
      if(domain.kind==='session')await this.assertSessionWritable(domain.id);
      await this.db!.run(
        `INSERT INTO nodes (id, dimension, layer, content, embedding, importance, tags, verified, source, domain_kind, domain_id, session_id, created_at, updated_at, access_count)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          node.id, legacyDimension(node.dimension), node.layer, node.content,
          embedding.length > 0 ? Buffer.from(new Float32Array(embedding).buffer) : null,
          node.importance, JSON.stringify(node.tags),
          node.verified ? 1 : 0, node.source || null, domain.kind, domain.id, node.sessionId || null,
          node.createdAt, node.updatedAt, 0,
        ]
      );

      // Keep a useful backwards-compatible default while allowing a caller to
      await this.db!.run('UPDATE nodes SET embedding_profile=? WHERE id=?',[legacyEmbeddingIdentity(),id]);
      // explicitly place the same body in any number of independent spaces.
      const memberships = dimensionPlacements(params.memberships?.length
        ? params.memberships
        : [{ spaceId: params.dimensions ? `${domain.kind}:${domain.id}` : `legacy:${node.dimension}`, memoryType: node.dimension }],dimensions,node.dimension);
      await this.db!.run('UPDATE nodes SET dimensions=?,primary_dimension=? WHERE id=?',[JSON.stringify(dimensions),node.dimension,id]);
      for (const placement of memberships) {
        await this.addMembershipLocked(
          node.id,
          placement.spaceId,
          placement.memoryType ?? node.dimension,
        );
      }
      await this.logAction({action:'node_created',nodeId:id,reason:`${node.layer}/${node.dimension} imp=${node.importance}`});
      await this.bumpIndexGeneration();
      if(embedding.length)this.vectorIndex.add({id:node.id,vector:embedding,metadata:this.indexMetadata(node)});
    });
    if(this.zhVectorIndex && !skipEmbedding && isChineseText(node.content))this.later(()=>this.backfillZhEmbeddings(),0);
    return node;
  }

  private rowToMembership(row: any): MemoryMembership {
    return {
      id: row.id, memoryId: row.memory_id, spaceId: row.space_id,
      memoryType: row.memory_type, active: Boolean(row.active), version: row.version,
      createdAt: row.created_at, updatedAt: row.updated_at,
      lastReviewedAt: row.last_reviewed_at ?? undefined,
    };
  }

  /** A02: placement resolution shared by saveMemory and validateMemorySave —
   * explicit memberships, or dimension expansion inside the owning domain's
   * space, or the legacy:<dimension> compatibility placement. */
  async getDimensionConfiguration():Promise<DimensionConfiguration> {
    const row=await this.db!.get<{revision:number;payload:string}>('SELECT revision,payload FROM memory_dimension_config WHERE id=1');
    if(!row)throw new Error('Dimension configuration not initialized');
    return {...JSON.parse(row.payload),revision:row.revision};
  }
  async getDimensionPolicy(){return dimensionPolicy(await this.getDimensionConfiguration());}
  async dimensionPolicyDelta(sinceRevision?:number){
    if(sinceRevision!==undefined&&(!Number.isInteger(sinceRevision)||sinceRevision<1))throw new Error('sinceDimensionRevision must be a positive integer');
    const config=await this.getDimensionConfiguration();
    return {dimensionPolicyRevision:config.revision,...(sinceRevision===config.revision?{}:{dimensionPolicy:dimensionPolicy(config)})};
  }
  async configureDimensions(input:Omit<DimensionConfiguration,'revision'> & {expectedRevision:number}) {
    validateDimensionConfiguration(input);
    return this.growthWrite(async()=>{
      const current=await this.getDimensionConfiguration();
      if(input.expectedRevision!==current.revision)throw new Error('Dimension configuration revision conflict; reload before editing');
      const referenced=await this.db!.all<Array<{id:string}>>(`SELECT DISTINCT d.value id FROM nodes n,json_each(COALESCE(n.dimensions,'[]')) d
        UNION SELECT DISTINCT dimension id FROM nodes WHERE dimension!='event' AND (dimensions IS NULL OR dimensions='[]')`);
      const missing=referenced.filter(d=>!input.definitions.some(def=>def.id===d.id));
      if(missing.length)throw new Error('Referenced dimension IDs cannot be removed; archive them with enabled=false: '+missing.map(d=>d.id).join(', '));
      const next={revision:current.revision+1,defaultDimension:input.defaultDimension,prompt:input.prompt,definitions:input.definitions};
      await this.db!.run('UPDATE memory_dimension_config SET revision=?,payload=? WHERE id=1',[next.revision,JSON.stringify(next)]);
      await this.db!.run("UPDATE memory_jobs SET status='queued',lease_expires_at=NULL,last_error='dimension policy changed; reclaim updated prompt',updated_at=? WHERE kind='extract_l1' AND status='leased'",[Date.now()]);
      await this.logAction({action:'dimension_configuration_updated',reason:stableJSON({revision:next.revision,ids:next.definitions.map(d=>d.id)})});
      return next;
    });
  }
  private async assertDimensions(dimensions:string[],retained:string[]=[]) {
    const config=await this.getDimensionConfiguration();
    const rejected = dimensions.filter(id => !config.definitions.some(d => d.id===id && (d.enabled || retained.includes(id))));
    if (rejected.length) throw new MindPondError('invalid_input', 'Unknown or archived dimension: '+rejected.join(', '), {
      field:'dimensions',
      nextAction:'Use an enabled dimension from the current policy. For memory_save, omit dimensions to use the default.',
      details:{rejected, defaultDimension:config.defaultDimension}
    });
  }

  private resolveSavePlacements(options: { memberships?: Array<{ spaceId: string; memoryType?: string }>; dimensions?: KnowledgeDimension[] },
    dimensions: KnowledgeDimension[], dimension: Dimension, domain: MemoryDomainRef) {
    const suppliedPlacements = options.memberships ?? (options.dimensions
      ? dimensions.map(memoryType=>({spaceId:`${domain.kind}:${domain.id}`,memoryType}))
      : [{ spaceId: `legacy:${dimension}`, memoryType: dimension }]);
    if (!Array.isArray(suppliedPlacements) || !suppliedPlacements.length || (options.memberships!==undefined && suppliedPlacements.length > MEMORY_SAVE_LIMITS.memberships) || suppliedPlacements.some(p =>
      !p || typeof p.spaceId !== 'string' || !p.spaceId.trim() || p.spaceId.length > MEMORY_SAVE_LIMITS.scopeLength ||
      (p.memoryType !== undefined && (typeof p.memoryType !== 'string' || !p.memoryType.trim() || p.memoryType.length > MEMORY_SAVE_LIMITS.scopeLength))))
      throw new Error('memberships requires 1–16 placements with nonempty scope names of at most 128 characters');
    const placements = dimensionPlacements([...new Map(suppliedPlacements.map(p => {
      const placement = { spaceId: p.spaceId.trim(), memoryType: (p.memoryType ?? dimension).trim() };
      return [JSON.stringify(placement), placement] as const;
    })).values()],dimensions,dimension);
    return placements;
  }

  private async resolveSaveRelated(rel: RelatedMemory, placements: Array<{spaceId:string;memoryType:string}>, domain: MemoryDomainRef, layeredAssociations = false) {
    this.validateAssociationBasis(rel);
    if (!Number.isFinite(rel.score) || rel.score < 0 || rel.score > 1) throw new Error('score must be 0–1');
    const candidates = await this.db!.all<any>(
      `SELECT m.* FROM memory_memberships m JOIN nodes n ON n.id=m.memory_id
       WHERE m.active=1 AND n.superseded_by IS NULL AND n.domain_kind=? AND n.domain_id=? AND ` +
      (rel.membershipId ? 'm.id=?' : 'm.memory_id=?'), [domain.kind, domain.id, rel.membershipId ?? rel.memoryId ?? '']);
    const matched = candidates.filter((m: any) => (!rel.memoryId || m.memory_id === rel.memoryId) &&
      (!rel.spaceId || m.space_id === rel.spaceId) && (!rel.memoryType || m.memory_type === rel.memoryType) &&
      placements.some(p => p.spaceId === m.space_id && p.memoryType === m.memory_type));
    if (matched.length === 1) {
      const target = this.rowToMembership(matched[0]);
      return { target, spaceId: target.spaceId };
    }
    if (!matched.length && layeredAssociations && rel.memoryId && !rel.membershipId && !rel.spaceId) {
      const sameType = candidates.filter((row: any) => (!rel.memoryType || rel.memoryType === row.memory_type)
        && placements.some(p => p.spaceId === 'memory' && p.memoryType === row.memory_type));
      if (new Set(sameType.map((row: any) => row.memory_type)).size === 1) {
        const target = this.rowToMembership(sameType[0]);
        const current = (await this.getMemberships(target.memoryId)).find(m => m.spaceId === 'memory' && m.memoryType === target.memoryType);
        if (!current || current.active) return { target, spaceId: 'memory' };
      }
    }
    throw new MindPondError('invalid_input', 'related target must resolve to one active shared owner, space and type', {
      nextAction: 'Read the target with memory_get. Choose a shared memoryType or pass an active membershipId in the matching space.'
    });
  }

  /** Shared agent save contract. Invalid links reject the whole write. */
  async saveMemory(content: string, options: {
    dimensions?: KnowledgeDimension[]; anchors?: MemoryAnchor[];
    dimension?: Dimension; source?: string; tags?: string[]; importance?: number; sessionId?: string;
    domain?: MemoryDomainRef; teamAuthorization?: string;
    memberships?: Array<{ spaceId: string; memoryType?: string }>; related?: RelatedMemory[]; layeredAssociations?: boolean;
    sourceRefs?: SourceReference[]; idempotencyKey?: string;
  } = {}, hooks:MemoryWriteHooks = {}) {
    if (typeof content !== 'string' || !content.trim() || content.length > MEMORY_SAVE_LIMITS.content)
      throw new Error('content must contain 1–100000 characters');
    content = content.trim();
    const dimension = options.dimension ?? options.dimensions?.[0] ?? (await this.getDimensionConfiguration()).defaultDimension;
    const dimensions=normalizeDimensions(options.dimensions,dimension);
    const domain = normalizeDomain(options.domain, options.sessionId);
    await this.assertTeamWrite(domain, options.teamAuthorization, 'save');
    if (domain.kind === 'session') await this.assertSessionWritable(domain.id);
    await this.ensureDomain(domain);
    const placements = this.resolveSavePlacements(options, dimensions, dimension, domain);
    if (options.related !== undefined && !Array.isArray(options.related)) throw new Error('related must be an array');
    if ((options.related?.length ?? 0) > MEMORY_SAVE_LIMITS.related) throw new Error('related supports at most 64 entries per save');
    for (const rel of options.related ?? []) {
      this.validateAssociationBasis(rel);
      if (!Number.isFinite(rel.score) || rel.score < 0 || rel.score > 1) throw new Error('score must be 0–1');
    }
    if (options.importance !== undefined && (!Number.isInteger(options.importance) || options.importance < 1 || options.importance > 10)) throw new Error('importance must be 1–10');
    if (options.tags !== undefined && (!Array.isArray(options.tags) || options.tags.length > MEMORY_SAVE_LIMITS.tags ||
        options.tags.some(t => typeof t !== 'string' || !t.trim() || t.length > MEMORY_SAVE_LIMITS.tagLength)))
      throw new Error('tags supports at most 16 nonempty strings of at most 64 characters');
    const tags = [...new Set((options.tags ?? []).map(t => t.trim()))];
    if (options.sessionId !== undefined && (typeof options.sessionId !== 'string' || !options.sessionId.trim())) throw new Error('sessionId must be nonempty text when supplied');
    if (options.source !== undefined && (typeof options.source !== 'string' || !options.source.trim())) throw new Error('source must be nonempty text when supplied');
    const sourceRefs = normalizeSources(options.sourceRefs);
    const anchorInputs=normalizeAnchors(options.anchors,content,placements);
    const preparedAnchors=await this.anchors.prepare(anchorInputs);
    const rawKey = options.idempotencyKey === undefined ? undefined : textField(options.idempotencyKey, "idempotencyKey", 256);
    // R01/T02: receipt keys are scoped by ownership domain — two identities
    // reusing the same idempotencyKey never collide or cross receipts.
    const receiptKey = rawKey === undefined ? undefined : `save:${domainKey(domain)}:${rawKey}`;
    const legacyReceiptKey = rawKey === undefined ? undefined : `save:${rawKey}`;
    const requestHash = digest({content, dimension, domain, source: options.source ?? 'conversation',
      importance: options.importance ?? 5, sessionId: options.sessionId, related: options.related ?? [],
      sourceRefs, memberships: placements, tags,
      ...(options.dimensions!==undefined?{dimensions}:{}),...(options.anchors!==undefined?{anchors:anchorInputs}:{})});
    // Accept an exact retry of receipts written before defaults were canonicalized.
    const { layeredAssociations, ...receiptOptions } = options;
    const legacyRequestHash = digest({content, ...receiptOptions, idempotencyKey: undefined, sourceRefs, memberships: placements, tags});
    // Model work stays outside the SQLite transaction.
    const embedding = await getEmbeddingService().generateEmbedding(content).catch(() => []);
    const zhEmbedding = this.zhVectorIndex && isChineseText(content)
      ? await getZhEmbeddingService().generateEmbedding(content).catch(() => []) : [];
    return this.withWriteLock(async () => {
      await this.db!.exec('BEGIN IMMEDIATE');
      try {
        await hooks.authorize?.();
        // An external writer may have committed since our last search. Do not
        // acknowledge its generation merely because this save also commits.
        await this.assertTeamWrite(domain, options.teamAuthorization, 'save');
        if (domain.kind === 'session') await this.assertSessionWritable(domain.id);
        const generationBeforeSave = Number((await this.db!.get<{value:string}>("SELECT value FROM memory_meta WHERE key='index_generation'"))?.value);
        const indexWasCurrent = generationBeforeSave === this.indexGeneration;
        if (receiptKey) {
          const prior = await this.db!.get<any>('SELECT * FROM memory_receipts WHERE key=?', [receiptKey]);
          if (prior) {
            const savedId=JSON.parse(prior.payload).id;
            const savedOwner=await this.db!.get<any>('SELECT domain_kind,domain_id FROM nodes WHERE id=?',[savedId]);
            if(savedOwner&&(savedOwner.domain_kind!==domain.kind||savedOwner.domain_id!==domain.id))
              throw new MindPondError('stale_version','This memory changed ownership after a role reorganization; this save receipt cannot be replayed in the original owner scope.',{field:'idempotencyKey',nextAction:'Read memory_identity and memory_resume, inspect current knowledge, then use a new save key only if another independent memory is needed.'});
            if (prior.request_hash !== requestHash) {
              if (prior.request_hash !== legacyRequestHash) throw new MindPondError('idempotency_conflict', 'save idempotencyKey reuse with a different payload', { retryable: false, nextAction: '先按原 key 查回执；同 key 仅可重放相同载荷，修改必须用新 key 或显式修订' });
              await this.db!.run('UPDATE memory_receipts SET request_hash=? WHERE key=?',[requestHash,receiptKey]);
            }
            await hooks.saved?.(JSON.parse(prior.payload).id);
            await this.db!.exec('COMMIT'); return JSON.parse(prior.payload) as {id:string;memberships:MemoryMembership[];edgesCreated:number;edgesRejected:number;edgesEvicted:number};
          }
          // Pre-upgrade rows live under the unscoped `save:<key>`. Same-domain
          // retries migrate to the scoped key; a collision from another domain
          // is an independent save (T02), never a cross-domain receipt.
          const legacyPrior = await this.db!.get<any>('SELECT * FROM memory_receipts WHERE key=?', [legacyReceiptKey!]);
          if (legacyPrior) {
            const legacyPayload = JSON.parse(legacyPrior.payload) as {id?:string};
            const priorNode = legacyPayload?.id ? await this.db!.get<any>('SELECT domain_kind,domain_id FROM nodes WHERE id=?',[legacyPayload.id]) : undefined;
            const otherDomain = priorNode && (priorNode.domain_kind !== domain.kind || priorNode.domain_id !== domain.id);
            if (otherDomain) {
              // fall through: independent save for this domain
            } else if (legacyPrior.request_hash === requestHash || legacyPrior.request_hash === legacyRequestHash) {
              await this.db!.run('INSERT OR REPLACE INTO memory_receipts(key,request_hash,payload) VALUES (?,?,?)',[receiptKey,requestHash,legacyPrior.payload]);
              await hooks.saved?.(JSON.parse(legacyPrior.payload).id);
              await this.db!.exec('COMMIT'); return JSON.parse(legacyPrior.payload) as {id:string;memberships:MemoryMembership[];edgesCreated:number;edgesRejected:number;edgesEvicted:number};
            } else {
              throw new MindPondError('idempotency_conflict', 'save idempotencyKey reuse with a different payload', { retryable: false, nextAction: '先按原 key 查回执；同 key 仅可重放相同载荷，修改必须用新 key 或显式修订' });
            }
          }
        }
        const resolved: Array<{ target: MemoryMembership; spaceId: string; rel: RelatedMemory }> = [];
        for (const rel of options.related ?? []) {
          resolved.push({ ...await this.resolveSaveRelated(rel, placements, domain, layeredAssociations), rel });
        }
        if (new Set(resolved.map(item => item.target.memoryId)).size > this.maxAssociationDegree)
          throw new MindPondError('invalid_input', `related exceeds the ${this.maxAssociationDegree} distinct neighbour limit`);
        await this.assertDimensions(dimensions);
        const id = crypto.randomUUID(), now = Date.now();
        await this.db!.run('INSERT INTO nodes (id, dimension, layer, content, embedding, importance, tags, source, domain_kind, domain_id, session_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [id, legacyDimension(dimension), 'L1', content.trim(), embedding.length ? Buffer.from(new Float32Array(embedding).buffer) : null,
            options.importance ?? 5, JSON.stringify(tags), options.source ?? 'conversation', domain.kind, domain.id, options.sessionId ?? null, now, now]);
        await this.db!.run('UPDATE nodes SET embedding_profile=? WHERE id=?',[legacyEmbeddingIdentity(),id]);
        if (zhEmbedding.length) await this.db!.run('INSERT INTO nodes_zh (id, embedding,embedding_profile) VALUES (?, ?,?)', [id,Buffer.from(new Float32Array(zhEmbedding).buffer),legacyZhEmbeddingIdentity()]);
        for (const p of placements) await this.addMembershipLocked(id, p.spaceId, p.memoryType ?? dimension);
        await this.db!.run('UPDATE nodes SET dimensions=?,primary_dimension=? WHERE id=?',[JSON.stringify(dimensions),dimension,id]);
        await this.anchors.replace(id,content,preparedAnchors);
        const memberships = await this.getMemberships(id, { activeOnly: true });
        const evictionStart = (await this.db!.get<{id:number}>('SELECT COALESCE(MAX(rowid),0) id FROM memory_action_log'))!.id;
        const createdAssociations = new Set<string>();
        for (const { target, spaceId, rel } of resolved) {
          const own = memberships.find(m => m.spaceId === spaceId && m.memoryType === target.memoryType)!;
          let endpoint = target;
          if (target.spaceId !== spaceId) {
            await hooks.authorizeAssociation?.(id, target.memoryId);
            endpoint = await this.addMembershipLocked(target.memoryId, spaceId, target.memoryType);
          }
          const association = await this.upsertAssociationLocked(own.id, endpoint.id, spaceId, target.memoryType, rel.score, rel, hooks.authorizeAssociation);
          createdAssociations.add(association.id);
        }
        if (sourceRefs.length) await this.db!.run('INSERT INTO memory_sources(memory_id,payload) VALUES (?,?)', [id,stableJSON(sourceRefs)]);
        const edgesEvicted = (await this.db!.get<{n:number}>("SELECT COUNT(*) n FROM memory_action_log WHERE rowid>? AND action='association_degree_evicted'",[evictionStart]))!.n;
        const receipt = { id, memberships, edgesCreated: createdAssociations.size, edgesRejected: 0, edgesEvicted };
        if (receiptKey) await this.db!.run('INSERT INTO memory_receipts(key,request_hash,payload) VALUES (?,?,?)',[receiptKey,requestHash,stableJSON(receipt)]);
        await this.logAction({ action: 'node_created', nodeId: id, reason: JSON.stringify({ action: 'memory_save', domain, contextualAssociations: resolved.length }) });
        await this.db!.run("UPDATE memory_meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'index_generation'");
        const generation = Number((await this.db!.get<{value:string}>("SELECT value FROM memory_meta WHERE key='index_generation'"))?.value);
        await hooks.saved?.(id);
        await this.db!.exec('COMMIT');
        if (embedding.length) this.vectorIndex.add({id, vector: embedding, metadata: this.indexMetadata({layer:'L1',domain})});
        if (zhEmbedding.length) this.zhVectorIndex?.add({id, vector: zhEmbedding});
        // Keep the exact generation committed by this transaction. A write
        // from another process after COMMIT must still trigger a reload.
        if (indexWasCurrent) this.indexGeneration = generation;
        if (!embedding.length) this.scheduleEmbeddingBackfill();
        return JSON.parse(stableJSON(receipt)) as typeof receipt;
      } catch (e) { await this.db!.exec('ROLLBACK'); throw e; }
    });
  }

  /** Host-facing save only. Leave bulk ingestion and durable receipts alone.
   * Suggestions are read after commit, including on a retry, and carry no grant. */
  async saveWithReview(content:string, options:Parameters<GraphMemory['saveMemory']>[1]={}, hooks:MemoryWriteHooks={}) {
    const receipt=await this.saveMemory(content,options,hooks);
    if (receipt.edgesCreated) return receipt;
    try {
      const domain=normalizeDomain(options.domain,options.sessionId);
      const pairs=await this.reviewNeighbors(receipt.id,domain,hooks.authorizeAssociation);
      if (pairs.length) {
        await hooks.authorize?.();
        return {...receipt,linkReview:{candidates:pairs,
          nextAction:'Read both originals with memory_get. Only for concrete joint use, call memory_association_upsert with the proposed membership IDs, weight, reason and context. Shared terms are clues only.'}};
      }
      return receipt;
    } catch {
      // A failed advisory read must not turn an acknowledged write into a retry.
      return {...receipt,linkReview:{status:'unavailable' as const}};
    }
  }

  private async reviewNeighbors(id:string,domain:MemoryDomainRef,check?:LinkCheck,focus?:MemoryMembership) {
    const context={domains:[domain],sessionId:domain.kind==='session'?domain.id:undefined};
    const memory=await this.getNodeById(id,{trackAccess:false,context});
    if (!memory || memory.supersededBy || memory.quarantined || memory.kind==='event') return [];
    const placements=focus?[focus]:await this.getMemberships(id,{activeOnly:true});
    const query=reviewQuery(memory);
    if (!placements.length || !query) return [];
    const hits=await this.ngramSearch(query,{...context,minScore:0,
      spaceId:[...new Set(placements.map(p=>p.spaceId))],memoryType:[...new Set(placements.map(p=>p.memoryType))]},16);
    const nodes=new Map(hits.filter(h=>h.node.id!==id).map(h=>[h.node.id,h.node]));
    if (!nodes.size) return [];
    const rows=await this.db!.all<any[]>(`SELECT m.* FROM memory_memberships m JOIN nodes n ON n.id=m.memory_id
      WHERE m.active=1 AND n.superseded_by IS NULL AND n.domain_kind=? AND n.domain_id=?
      AND m.memory_id IN (SELECT value FROM json_each(?)) ORDER BY m.id`,[domain.kind,domain.id,JSON.stringify([...nodes.keys()])]);
    const entries=placements.map(membership=>({membership,memory}));
    for (const node of nodes.values()) for (const row of rows) {
      if (row.memory_id===node.id && placements.some(p=>p.spaceId===row.space_id && p.memoryType===row.memory_type))
        entries.push({memory:node,membership:this.rowToMembership(row)});
    }
    return linkCandidates(this.db!,this.maxAssociationDegree,entries,check,id);
  }

  /** A02: side-effect-free save validation preview. Mirrors saveMemory's
   * front-matter checks (same error strings), resolves the placements the
   * save would use, and reports anchor/association problems as INDEXED issues
   * {index, constraint, fix} so the host corrects exactly the invalid entries
   * and keeps the valid ones. Writes nothing and creates no task; correction
   * attempts are bounded by the save policy, not by extra state here. */
  async validateMemorySave(options: {
    content: string; dimensions?: KnowledgeDimension[]; dimension?: Dimension;
    anchors?: unknown; memberships?: Array<{ spaceId: string; memoryType?: string }>;
    related?: unknown; layeredAssociations?: boolean; importance?: number; tags?: string[]; source?: string;
    sessionId?: string; domain?: MemoryDomainRef; teamAuthorization?: string;
    idempotencyKey?: string; sourceRefs?: SourceReference[];
  }) {
    let content = options.content;
    if (typeof content !== 'string' || !content.trim() || content.length > MEMORY_SAVE_LIMITS.content)
      throw new Error('content must contain 1–100000 characters');
    content = content.trim();
    const dimension = options.dimension ?? options.dimensions?.[0] ?? (await this.getDimensionConfiguration()).defaultDimension;
    const dimensions = normalizeDimensions(options.dimensions, dimension);
    const domain = normalizeDomain(options.domain, options.sessionId);
    await this.assertTeamWrite(domain, options.teamAuthorization, 'save');
    if (domain.kind === 'session') await this.assertSessionWritable(domain.id);
    await this.assertDimensions(dimensions);
    const placements = this.resolveSavePlacements(options, dimensions, dimension, domain);
    if (options.importance !== undefined && (!Number.isInteger(options.importance) || options.importance < 1 || options.importance > 10)) throw new Error('importance must be 1–10');
    if (options.tags !== undefined && (!Array.isArray(options.tags) || options.tags.length > MEMORY_SAVE_LIMITS.tags ||
        options.tags.some(t => typeof t !== 'string' || !t.trim() || t.length > MEMORY_SAVE_LIMITS.tagLength)))
      throw new Error('tags supports at most 16 nonempty strings of at most 64 characters');
    if (options.sessionId !== undefined && (typeof options.sessionId !== 'string' || !options.sessionId.trim())) throw new Error('sessionId must be nonempty text when supplied');
    if (options.source !== undefined && (typeof options.source !== 'string' || !options.source.trim())) throw new Error('source must be nonempty text when supplied');
    if (options.idempotencyKey !== undefined) textField(options.idempotencyKey, 'idempotencyKey', 256);
    const sourceRefs = normalizeSources(options.sourceRefs);
    const diagnosed = diagnoseAnchors(options.anchors, content, placements);
    if (options.related !== undefined && !Array.isArray(options.related)) throw new Error('related must be an array');
    if ((options.related?.length ?? 0) > MEMORY_SAVE_LIMITS.related) throw new Error('related supports at most 64 entries per save');
    const relatedIssues: Array<{ index: number; constraint: string; fix: string }> = [];
    const relatedNeighbours = new Set<string>();
    let relatedAccepted = 0;
    for (const [index, rel] of ((options.related as RelatedMemory[] | undefined) ?? []).entries()) {
      try {
        this.validateAssociationBasis(rel);
        if (!Number.isFinite(rel.score) || rel.score < 0 || rel.score > 1) throw new Error('score must be 0–1');
        const {target} = await this.resolveSaveRelated(rel, placements, domain, options.layeredAssociations);
        relatedNeighbours.add(target.memoryId);
        if (relatedNeighbours.size > this.maxAssociationDegree) throw new Error(`related exceeds the ${this.maxAssociationDegree} distinct neighbour limit`);
        const neighbours = await degreeNeighbours(this.db!, target.memoryId);
        if (neighbours.length >= this.maxAssociationDegree && rel.score <= neighbours[neighbours.length-this.maxAssociationDegree].weight)
          throw new Error(`target already has ${this.maxAssociationDegree} neighbours with equal or stronger weights`);
        relatedAccepted += 1;
      } catch (err) {
        relatedIssues.push({ index, constraint: (err as Error).message,
          fix: 'association needs the actual-read target (membershipId), a concrete co-recall reason and the original conditions' });
      }
    }
    // Advisory only: a semantic candidate is neither a duplicate nor a valid
    // association. Keep full records within a small budget and expose omitted
    // IDs for explicit follow-up; never silently truncate a memory body.
    let possibleExisting: {status:'ready'|'unavailable';results:ReturnType<typeof recallEntry>[];omitted:string[];note:string};
    try {
      const candidates = (await this.search({query:content,domains:[domain],sessionId:domain.kind==='session'?domain.id:options.sessionId,
        spaceId:[...new Set(placements.map(p=>p.spaceId))],memoryType:[...new Set(placements.map(p=>p.memoryType))],
        maxDepth:0,limit:8})).filter(hit=>placements.some(p=>p.spaceId===hit.spaceId&&p.memoryType===hit.memoryType));
      const bounded=assembleRecall(candidates,6000);
      possibleExisting={status:'ready',results:bounded.results.map(recallEntry),omitted:bounded.contextBudget.omitted.map(o=>o.memoryId),
        note:'Check complete originals. Reuse or update the same claim. For independent facts needed together, save with related[] and state the reason and conditions. Similarity alone proves neither duplication nor a link.'};
    } catch {
      possibleExisting={status:'unavailable',results:[],omitted:[],note:'Candidate lookup unavailable; validation still checks structural constraints. Search the intended scope before saving when possible.'};
    }
    return {
      valid: diagnosed.issues.length === 0 && relatedIssues.length === 0,
      placements, dimensions, domain, possibleExisting,
      sourceRefs,
      // Preview is a read of current state, never a reservation or a receipt.
      revalidateOnSave: true,
      anchors: { accepted: diagnosed.anchors.length, issues: diagnosed.issues.map(issue => ({ ...issue,
        code: 'invalid_input', field: anchorIssueField(issue), retryable: false, nextAction: issue.fix })) },
      related: { accepted: relatedAccepted, issues: relatedIssues.map(issue => ({ ...issue,
        code: 'invalid_input', field: `related[${issue.index}]`, retryable: false, nextAction: issue.fix })) },
    };
  }

  /** Durable raw ingestion: message and extraction job commit together. Hosts own extraction. */
  async ingestTranscript(transcript:string, sessionId?:string, idempotencyKey?:string, captureContext?:ExtractionCaptureContext) {
    textField(transcript,'transcript',1000000);
    if(sessionId!==undefined){textField(sessionId,'sessionId',256);await this.assertSessionWritable(sessionId);}
    const rawKey=idempotencyKey===undefined?undefined:textField(idempotencyKey,'idempotencyKey',256);
    // R01/T02: receipt keys are scoped by ownership domain, same as saveMemory.
    const domain=normalizeDomain(undefined,sessionId);
    const key=rawKey===undefined?undefined:`ingest:${domainKey(domain)}:${rawKey}`;
    const legacyKey=rawKey===undefined?undefined:`ingest:${rawKey}`;
    let capture: ExtractionCaptureContext | undefined;
    if (captureContext !== undefined) {
      if (!sessionId) throw new MindPondError('invalid_input','capture context requires a session');
      const spaceId=textField(captureContext.spaceId,'captureContext.spaceId',128);
      if (!Array.isArray(captureContext.observations) || !captureContext.observations.length || captureContext.observations.length>24)
        throw new MindPondError('invalid_input','capture context requires 1–24 observations');
      const observations=captureContext.observations.map(o=>({id:textField(o.id,'observation.id',256),sourceRefs:normalizeSources(o.sourceRefs)}));
      if(new Set(observations.map(o=>o.id)).size!==observations.length)throw new MindPondError('invalid_input','duplicate capture observation IDs');
      capture={spaceId,observations};
    }
    const hash=digest({transcript,sessionId,...(capture?{captureContext:capture}:{})});
    return this.growthWrite(() => this.ingestTranscriptLocked(transcript,sessionId,key,hash,undefined,legacyKey,capture));
  }

  private async ingestTranscriptLocked(transcript:string,sessionId:string|undefined,key:string|undefined,hash:string,legacyMessage?:{messageId:string;role:string},legacyKey?:string,captureContext?:ExtractionCaptureContext) {
      if(sessionId)await this.assertSessionWritable(sessionId);
      const conflict=()=>new MindPondError('idempotency_conflict','transcript ingest idempotencyKey reuse with different content',{retryable:false,nextAction:'先按原 key 查回执；同 key 仅可重放相同载荷，修改必须用新 key 或显式修订'});
      const old=key?await this.db!.get<any>('SELECT * FROM memory_receipts WHERE key=?',[key]):undefined;
      if(old){if(old.request_hash!==hash)throw conflict();return JSON.parse(old.payload) as {l0Id:string;extractionJobId:string};}
      if(key && legacyKey && legacyKey!==key) {
        // Pre-upgrade rows live under the unscoped `ingest:<key>`. Same-domain
        // retries migrate; a collision from another domain is independent (T02).
        const legacyRow=await this.db!.get<any>('SELECT * FROM memory_receipts WHERE key=?',[legacyKey]);
        if(legacyRow) {
          const legacyPayload=JSON.parse(legacyRow.payload) as {l0Id?:string};
          const priorNode=legacyPayload?.l0Id?await this.db!.get<any>('SELECT domain_kind,domain_id FROM nodes WHERE id=?',[legacyPayload.l0Id]):undefined;
          const otherDomain=priorNode&&(priorNode.domain_kind!==(sessionId?'session':'personal')||priorNode.domain_id!==(sessionId??'default'));
          if(!otherDomain) {
            if(legacyRow.request_hash!==hash)throw conflict();
            await this.db!.run('INSERT OR REPLACE INTO memory_receipts(key,request_hash,payload) VALUES (?,?,?)',[key,hash,legacyRow.payload]);
            return JSON.parse(legacyRow.payload) as {l0Id:string;extractionJobId:string};
          }
        }
      }
      if(legacyMessage) {
        // Migrate the earlier tag-based receipt, using exact JSON membership and
        // session identity. The writer transaction also fences concurrent saves.
        const existing=await this.db!.get<any>("SELECT n.id,n.content FROM nodes n WHERE n.layer='L0' AND n.session_id=? AND EXISTS (SELECT 1 FROM json_each(n.tags) t WHERE t.value=?) LIMIT 1",[sessionId,'msgid:'+legacyMessage.messageId]);
        if(existing) {
          if(existing.content!==transcript)throw new Error('idempotency_conflict');
          const job=await this.db!.get<any>('SELECT job_id FROM memory_job_sources WHERE node_id=? LIMIT 1',[existing.id]);
          const extractionJobId=job?.job_id ?? crypto.randomUUID();
          if(!job) {
            const now=Date.now();
            await this.db!.run("INSERT INTO memory_jobs(id,kind,status,session_id,created_at,updated_at) VALUES (?,'extract_l1','queued',?,?,?)",[extractionJobId,sessionId,now,now]);
            await this.db!.run('INSERT INTO memory_job_sources(job_id,node_id,position) VALUES (?,?,0)',[extractionJobId,existing.id]);
          }
          const receipt={l0Id:existing.id,extractionJobId};
          await this.db!.run('INSERT INTO memory_receipts(key,request_hash,payload) VALUES (?,?,?)',[key,hash,stableJSON(receipt)]);
          return receipt;
        }
      }
      const l0Id=crypto.randomUUID(),extractionJobId=crypto.randomUUID(),now=Date.now();
      const domain=normalizeDomain(undefined,sessionId);
      await this.ensureDomain(domain);
      const tags=legacyMessage?[legacyMessage.role,`session:${sessionId}`,`msgid:${legacyMessage.messageId}`]:[];
      await this.db!.run("INSERT INTO nodes(id,dimension,layer,content,importance,tags,source,domain_kind,domain_id,session_id,created_at,updated_at) VALUES (?,'event','L0',?,3,?,?,?,?,?,?,?)",[l0Id,transcript,JSON.stringify(tags),legacyMessage?'conversation':'transcript',domain.kind,domain.id,sessionId ?? null,now,now]);
      await this.addMembershipLocked(l0Id,'legacy:event','event');
      await this.db!.run("INSERT INTO memory_jobs(id,kind,status,session_id,created_at,updated_at) VALUES (?,'extract_l1','queued',?,?,?)",[extractionJobId,sessionId ?? null,now,now]);
      await this.db!.run('INSERT INTO memory_job_sources(job_id,node_id,position) VALUES (?,?,0)',[extractionJobId,l0Id]);
      if(captureContext)await this.db!.run('INSERT INTO memory_job_context(job_id,payload) VALUES (?,?)',[extractionJobId,stableJSON(captureContext)]);
      const receipt={l0Id,extractionJobId};
      if(key)await this.db!.run('INSERT INTO memory_receipts(key,request_hash,payload) VALUES (?,?,?)',[key,hash,stableJSON(receipt)]);
      await this.growth.audit('transcript_ingested',{extractionJobId,idempotencyKey:key ?? null},l0Id);
      await this.db!.run("UPDATE memory_meta SET value=CAST(value AS INTEGER)+1 WHERE key='index_generation'");
      return receipt;
  }

  private async growthWrite<T>(fn: () => Promise<T>): Promise<T> {
    try { return await this.coordinator.transaction(this.db!, fn); }
    catch (error) { this.indexGeneration = -1; throw error; }
  }

  async databaseReadiness(): Promise<{ ready: boolean }> {
    if (!this.db || this.closing) return { ready: false };
    this.readinessPending ??= this.db.get('SELECT id FROM nodes LIMIT 1')
      .then(() => ({ ready: !this.closing }))
      .finally(() => { this.readinessPending = undefined; });
    return this.readinessPending;
  }

  /** Private host recovery checks durable state after a database restore. */
  async lifecycleCaptured(sessionId:string,hostId:string,runId:string,checkpointId:string) {
    const key=`ingest:${domainKey({kind:'session',id:sessionId})}:lifecycle:${digest([hostId,runId,checkpointId])}`;
    const receipt=await this.db!.get<{payload:string}>('SELECT payload FROM memory_receipts WHERE key=?',[key]);
    if(!receipt)return false;
    const id=JSON.parse(receipt.payload).l0Id;
    return !!await this.db!.get('SELECT 1 FROM nodes WHERE id=? AND domain_kind=\'session\' AND domain_id=?',[id,sessionId]);
  }
  async hostSessionStatus(sessionId:string) {return (await this.db!.get('SELECT status FROM memory_domains WHERE kind=\'session\' AND id=?',[sessionId]))?.status;}

  async renewHostWork(workId:string,leaseToken:string) {return this.growthWrite(() => this.growth.workRenew(workId,leaseToken));}
  async retryHostWork(workId:string,reason:string) {return this.growthWrite(() => this.growth.workRetry(workId,reason));}
  /** R02: cancel a pending/leased work item. Committed results are preserved
   *  and reported back; a cancel that loses the finish/cancel race reports the
   *  winner's terminal state instead of overwriting it. */
  async cancelHostWork(workId:string,reason:string) {return this.growthWrite(() => this.growth.workCancel(workId,reason));}
  async getProfile(membershipId:string, options:{offset?:number;limit?:number;sourceContext?:string;context?:DomainReadContext}={}) {
    if (options.context) await this.assertMembershipReadable(membershipId, options.context);
    return this.withWriteLock(() => this.growth.profileGet(membershipId, options));
  }
  /** M02.b: profile evidence is memory content — resolve the membership's node
   *  domain before expanding supports/history. Unknown ids fall through to the
   *  downstream not-found error. */
  private async assertMembershipReadable(membershipId: string, context: DomainReadContext): Promise<void> {
    const m = await this.db!.get<any>(
      'SELECT n.id AS node_id, n.domain_kind, n.domain_id FROM memory_memberships m JOIN nodes n ON n.id = m.memory_id WHERE m.id = ?',
      [membershipId]);
    if (!m) return;
    await this.assertNodeInReadableDomains({ id: m.node_id, domain: { kind: m.domain_kind, id: m.domain_id } }, context);
  }
  async getMemoryFreshness(membershipId:string, sourceContext?:string) {return this.withWriteLock(() => this.growth.freshness(membershipId,sourceContext));}
  async observeSource(input:SourceObservation,domain?:MemoryDomainRef,authorize?:()=>Promise<void>) {return this.growthWrite(async()=>{await authorize?.();return this.growth.observe(input,domain);});}
  async getSourceObservation(uri:string, context:string,domain?:MemoryDomainRef) {
    const row=await this.db!.get<any>('SELECT version,payload FROM source_observations WHERE uri=? AND context=?',[uri,sourceObservationContext(context,domain)]);
    return row ? {version:row.version,...JSON.parse(row.payload)} : {version:0,observation:null};
  }
  async checkpoint(input:CheckpointInput) {
    if (input.domain?.kind === 'session') await this.assertSessionWritable(input.domain.id);
    return this.growthWrite(() => this.growth.checkpoint(input));
  }
  async claimHostWork(spaceId:string,memoryType:string,domain:MemoryDomainRef={kind:'personal',id:'default'}) {return this.growthWrite(() => this.growth.workClaim(spaceId,memoryType,domain));}
  async finishHostWork(input:Parameters<GrowthStore['workFinish']>[0]) {return this.growthWrite(() => this.growth.workFinish(input));}
  async listHostWork(spaceId:string,memoryType:string,domain:MemoryDomainRef={kind:'personal',id:'default'}) {
    const rows=await this.db!.all<any>('SELECT id,status,attempts,available_at,lease_until,payload,receipt FROM host_work WHERE domain_kind=? AND domain_id=? AND space_id=? AND memory_type=? ORDER BY available_at DESC LIMIT 100',[domain.kind,domain.id,spaceId,memoryType]);
    return rows.map((r:any)=>({...r,payload:JSON.parse(r.payload),receipt:r.receipt ? {...JSON.parse(r.receipt),leaseToken:undefined} : null}));
  }
  /** References belong to the private source. No mutation or backlink is made
   * in the team's knowledge, and a team search cannot traverse these backwards. */
  async linkTeamReference(sourceMemberId:string,targetMemberId:string,basis:AssociationBasis,weight:number,context:DomainReadContext) {
    this.validateAssociationBasis(basis);
    if(!Number.isFinite(weight)||weight<0||weight>1)throw new Error('weight must be 0–1');
    resolveReadDomains(context);
    return this.withWriteLock(async()=>{
      await this.db!.exec('BEGIN IMMEDIATE');
      try {
        await this.assertMembershipReadable(sourceMemberId,context);await this.assertMembershipReadable(targetMemberId,context);
        const members=await this.db!.all<any[]>('SELECT m.*,n.domain_kind,n.domain_id,n.dimension FROM memory_memberships m JOIN nodes n ON n.id=m.memory_id WHERE m.id IN (?,?)',[sourceMemberId,targetMemberId]);
        const a=members.find(m=>m.id===sourceMemberId),b=members.find(m=>m.id===targetMemberId);
        if(!a||!b||!a.active||!b.active||a.domain_kind==='team'||b.domain_kind!=='team'||a.dimension==='event'||b.dimension==='event')throw new Error('Team references require active private knowledge → team knowledge');
        if(a.space_id!==b.space_id||a.memory_type!==b.memory_type)throw new Error('Team references cannot cross spaces/types');
        await this.requireAssociationCapacity(a.memory_id,b.memory_id,weight,true);
        const id='team-ref:'+digest([sourceMemberId,targetMemberId]);
        await this.db!.run('INSERT INTO memory_team_references(id,source_member_id,target_member_id,weight,reason,context,created_at,source_version,target_version) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(source_member_id,target_member_id) DO UPDATE SET weight=excluded.weight,reason=excluded.reason,context=excluded.context,created_at=excluded.created_at,source_version=excluded.source_version,target_version=excluded.target_version',[id,sourceMemberId,targetMemberId,weight,basis.reason,basis.context,Date.now(),a.version,b.version]);
        await this.growth.audit('team_reference_updated',{id,sourceMemberId,targetMemberId},a.memory_id);
        await this.db!.exec('COMMIT');return {id};
      } catch(error){await this.db!.exec('ROLLBACK');throw error;}
    });
  }
  /** Maintenance discovery reads durable queues, including extraction work
   * created without a live host checkpoint. Team work remains user initiated. */
  async hostWorkDomain(workId:string):Promise<MemoryDomainRef|null> {
    const row=await this.db!.get<{domain_kind:MemoryDomainRef['kind'];domain_id:string}>('SELECT domain_kind,domain_id FROM host_work WHERE id=?',[workId]);
    return row?{kind:row.domain_kind,id:row.domain_id}:null;
  }

  async pendingOrganizationScopes(context?:DomainReadContext) {
    const domains=context?resolveReadDomains(context):undefined;
    const scope=domains?' AND ('+domains.map(()=>'(domain_kind=? AND domain_id=?)').join(' OR ')+')':'';
    const rows=await this.db!.all<any[]>(`SELECT domain_kind,domain_id,space_id,memory_type,MIN(available_at) next
      FROM host_work w WHERE status IN ('pending','leased') AND domain_kind!='team'
      AND (domain_kind!='session' OR EXISTS(SELECT 1 FROM memory_domains d WHERE d.kind='session' AND d.id=w.domain_id AND d.status='active'))
      ${scope} GROUP BY domain_kind,domain_id,space_id,memory_type ORDER BY next LIMIT 64`,domains?.flatMap(d=>[d.kind,d.id])??[]);
    return rows.map(r=>({domain:{kind:r.domain_kind,id:r.domain_id} as MemoryDomainRef,spaceId:r.space_id,memoryType:r.memory_type}));
  }
  async getProfileHistory(membershipId:string, context?:DomainReadContext) {
    if (context) await this.assertMembershipReadable(membershipId, context);
    const rows=await this.db!.all<any>('SELECT revision,payload FROM profile_revisions WHERE profile_id=? ORDER BY revision DESC LIMIT 100',[membershipId]);
    return rows.map((r:any)=>({revision:r.revision,...JSON.parse(r.payload)}));
  }

  // ─── Structured collaboration state (not knowledge graph memory) ─────────

  private workContextRow(row: any): WorkContext {
    return {id:row.id,domain:{kind:row.domain_kind,id:row.domain_id},goal:row.goal,
      participants:safeParse(row.participants,[]),sessionRefs:safeParse(row.session_refs,[]),status:row.status,
      revision:row.revision,createdAt:row.created_at,updatedAt:row.updated_at};
  }
  private workTaskRow(row: any): WorkTask {
    return {id:row.id,contextId:row.context_id,parentId:row.parent_id ?? undefined,title:row.title,
      acceptanceCriteria:safeParse(row.acceptance_criteria,[]),status:row.status,dependencies:safeParse(row.dependencies,[]),
      assignee:row.assignee ?? undefined,revision:row.revision,attempt:row.attempt,leaseUntil:row.lease_until ?? undefined,
      resultRefs:safeParse(row.result_refs,[]),blockers:safeParse(row.blockers,[]),createdAt:row.created_at,updatedAt:row.updated_at};
  }
  private stringList(value: unknown, name: string, max = 64): string[] {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > max || value.some(item => typeof item !== 'string' || !item.trim() || item.length > 2000)) throw new Error(`${name} must contain at most ${max} nonempty strings`);
    return [...new Set(value.map(item => item.trim()))];
  }
  async createWorkContext(input: {domain?:MemoryDomainRef; goal:string; participants?:string[]; sessionRefs?:string[]; teamAuthorization?:string}): Promise<WorkContext> {
    const domain=normalizeDomain(input.domain,input.domain?.kind==='session'?input.domain.id:undefined);
    await this.assertTeamWrite(domain,input.teamAuthorization,'task_context');
    await this.ensureDomain(domain);
    if (domain.kind === 'session') {
      const state=await this.db!.get<any>("SELECT status FROM memory_domains WHERE kind='session' AND id=?",[domain.id]);
      if (state?.status === 'closed') throw new Error('Cannot create work in a closed session');
    }
    const goal=textField(input.goal,'goal',4000),participants=this.stringList(input.participants,'participants'),sessionRefs=this.stringList(input.sessionRefs,'sessionRefs');
    const now=Date.now(),id=crypto.randomUUID();
    await this.db!.run('INSERT INTO work_contexts(id,domain_kind,domain_id,goal,participants,session_refs,status,revision,created_at,updated_at) VALUES (?,?,?,?,?,?,\'open\',1,?,?)',[id,domain.kind,domain.id,goal,JSON.stringify(participants),JSON.stringify(sessionRefs),now,now]);
    await this.logAction({action:'work_context_created',reason:stableJSON({id,domain,goal})});
    return {id,domain,goal,participants,sessionRefs,status:'open',revision:1,createdAt:now,updatedAt:now};
  }
  async listWorkContexts(domains?: MemoryDomainRef[]): Promise<WorkContext[]> {
    const readable=domains !== undefined ? domains.map(domain=>normalizeDomain(domain,domain.kind==='session'?domain.id:undefined)) : [{kind:'personal' as const,id:'default'}];
    if (!readable.length) return [];
    const where=readable.map(()=>'(domain_kind=? AND domain_id=?)').join(' OR ');
    const params=readable.flatMap(domain=>[domain.kind,domain.id]);
    const rows=await this.db!.all<any>(`SELECT * FROM work_contexts WHERE (${where}) AND NOT EXISTS(SELECT 1 FROM work_collaboration_workspaces w WHERE w.context_id=work_contexts.id) AND (domain_kind != 'session' OR EXISTS (SELECT 1 FROM memory_domains d WHERE d.kind='session' AND d.id=work_contexts.domain_id AND d.status IN ('active','paused'))) ORDER BY updated_at DESC LIMIT 200`,params);
    return rows.map((row:any)=>this.workContextRow(row));
  }
  private async readableWorkContext(contextId: string, domains?: MemoryDomainRef[]): Promise<any> {
    if(await this.db!.get('SELECT 1 FROM work_collaboration_workspaces WHERE context_id=?',[contextId]))throw new MindPondError('scope_denied','Account-managed collaboration requires the authenticated handoff/task interfaces');
    const context=await this.db!.get<any>('SELECT * FROM work_contexts WHERE id=?',[contextId]);
    if (!context) throw new Error('Work context is missing or closed');
    const readable=domains !== undefined ? domains.map(domain=>normalizeDomain(domain,domain.kind==='session'?domain.id:undefined)) : [{kind:'personal' as const,id:'default'}];
    if (!readable.some(domain=>domain.kind===context.domain_kind&&domain.id===context.domain_id)) throw new Error('Work context is outside readable domains');
    if (context.domain_kind === 'session') {
      const state=await this.db!.get<any>("SELECT status FROM memory_domains WHERE kind='session' AND id=?",[context.domain_id]);
      if (!state || !['active','paused'].includes(state.status)) throw new Error('Work context session is closed');
    }
    return context;
  }
  async createWorkTask(input:{contextId:string;title:string;acceptanceCriteria?:string[];dependencies?:string[];parentId?:string;expectedContextRevision?:number;domains?:MemoryDomainRef[]}): Promise<WorkTask> {
    return this.growthWrite(async () => {
      const context=await this.readableWorkContext(input.contextId,input.domains);
      if(context.status!=='open')throw new Error('Work context is missing or closed');
      if(input.expectedContextRevision!==undefined&&input.expectedContextRevision!==context.revision)throw new Error('stale_context_revision');
      const title=textField(input.title,'task title',1000),acceptanceCriteria=this.stringList(input.acceptanceCriteria,'acceptanceCriteria'),dependencies=this.stringList(input.dependencies,'dependencies');
      if(input.parentId){const parent=await this.db!.get<any>('SELECT context_id FROM work_tasks WHERE id=?',[input.parentId]);if(!parent||parent.context_id!==input.contextId)throw new Error('parent task is outside work context');}
      for(const dependency of dependencies){const task=await this.db!.get<any>('SELECT context_id FROM work_tasks WHERE id=?',[dependency]);if(!task||task.context_id!==input.contextId)throw new Error('dependency is outside work context');}
      const now=Date.now(),id=crypto.randomUUID();
      await this.db!.run('INSERT INTO work_tasks(id,context_id,parent_id,title,acceptance_criteria,status,dependencies,revision,attempt,result_refs,blockers,created_at,updated_at) VALUES (?,?,?,?,?,\'open\',?,1,0,\'[]\',\'[]\',?,?)',[id,input.contextId,input.parentId??null,title,JSON.stringify(acceptanceCriteria),JSON.stringify(dependencies),now,now]);
      await this.db!.run('UPDATE work_contexts SET revision=revision+1,updated_at=? WHERE id=?',[now,input.contextId]);
      await this.logAction({action:'work_task_created',reason:stableJSON({id,contextId:input.contextId,title})});
      return {id,contextId:input.contextId,parentId:input.parentId,title,acceptanceCriteria,status:'open',dependencies,revision:1,attempt:0,resultRefs:[],blockers:[],createdAt:now,updatedAt:now} as WorkTask;
    });
  }
  async listWorkTasks(contextId:string, domains?:MemoryDomainRef[]): Promise<WorkTask[]> {
    await this.readableWorkContext(contextId,domains);
    const rows=await this.db!.all<any>('SELECT * FROM work_tasks WHERE context_id=? ORDER BY created_at,id LIMIT 500',[contextId]);
    return rows.map((row:any)=>this.workTaskRow(row));
  }
  async claimWorkTask(input:{taskId:string;agentId:string;leaseMs?:number;expectedRevision?:number;domains?:MemoryDomainRef[]}): Promise<{task:WorkTask;leaseToken:string}> {
    textField(input.agentId,'agentId',256);const leaseMs=Math.max(10_000,Math.min(1_800_000,Math.floor(input.leaseMs??300_000)));
    return this.withWriteLock(async()=>{await this.db!.exec('BEGIN IMMEDIATE');try {
      const now=this.now();
      const row=await this.db!.get<any>('SELECT * FROM work_tasks WHERE id=?',[input.taskId]);if(!row)throw new Error('Task not found');
      await this.readableWorkContext(row.context_id,input.domains);
      if(input.expectedRevision!==undefined&&row.revision!==input.expectedRevision)throw new Error('stale_task_revision');
      if(!['open','claimed'].includes(row.status)||(row.status==='claimed'&&row.lease_until>=now))throw new Error('Task is not available for claim');
      const deps=safeParse(row.dependencies,[]) as string[];if(deps.length){const incomplete=await this.db!.get<any>(`SELECT 1 FROM work_tasks WHERE id IN (${deps.map(()=>'?').join(',')}) AND status!='completed' LIMIT 1`,deps);if(incomplete)throw new Error('Task dependencies are not completed');}
      const token=crypto.randomUUID(),until=now+leaseMs;await this.db!.run("UPDATE work_tasks SET status='claimed',assignee=?,attempt=attempt+1,lease_until=?,claim_token=?,revision=revision+1,updated_at=? WHERE id=?",[input.agentId,until,token,now,input.taskId]);
      const next=await this.db!.get<any>('SELECT * FROM work_tasks WHERE id=?',[input.taskId]);await this.db!.run('INSERT INTO work_task_events(id,task_id,actor,event_id,expected_revision,transition,reason,payload,ts) VALUES (?,?,?,?,?,?,?,\'{}\',?)',[crypto.randomUUID(),input.taskId,input.agentId,`claim:${token}`,row.revision,'claim','claimed',now]);await this.db!.exec('COMMIT');return {task:this.workTaskRow(next),leaseToken:token};
    }catch(error){await this.db!.exec('ROLLBACK');throw error;}});
  }
  async transitionWorkTask(input:{taskId:string;agentId:string;eventId:string;expectedRevision:number;leaseToken?:string;status:WorkTaskStatus;reason:string;resultRefs?:string[];blockers?:string[];domains?:MemoryDomainRef[]}): Promise<WorkTask> {
    textField(input.agentId,'agentId',256);textField(input.eventId,'eventId',256);textField(input.reason,'reason',2000);if(!Number.isInteger(input.expectedRevision))throw new Error('expectedRevision is required');
    if(!['open','blocked','submitted','completed','cancelled'].includes(input.status))throw new Error('Invalid task transition status');
    // M05.b：事件载荷指纹 —— 同 eventId 同载荷幂等返回原回执，不同载荷显式冲突
    const payloadHash=stableJSON({status:input.status,reason:input.reason,resultRefs:input.resultRefs,blockers:input.blockers});
    // M05.c：字段未提供表示保留；显式提供（含空数组）才改写
    const resultRefs=input.resultRefs===undefined?null:JSON.stringify(this.stringList(input.resultRefs,'resultRefs'));
    const blockers=input.blockers===undefined?null:JSON.stringify(this.stringList(input.blockers,'blockers'));

    return this.withWriteLock(async()=>{await this.db!.exec('BEGIN IMMEDIATE');try{
      const now=this.now();
      const row=await this.db!.get<any>('SELECT * FROM work_tasks WHERE id=?',[input.taskId]);
      if(!row)throw new Error('Task not found');
      // Replay must pass the same domain/session boundary as a new transition.
      await this.readableWorkContext(row.context_id,input.domains);
      const existing=await this.db!.get<any>('SELECT * FROM work_task_events WHERE task_id=? AND event_id=?',[input.taskId,input.eventId]);
      if(existing){
        if(existing.payload!==payloadHash || existing.actor!==input.agentId || existing.expected_revision!==input.expectedRevision)throw new Error('idempotency_conflict');
        await this.db!.exec('COMMIT');return this.workTaskRow(row);
      }
      if(row.revision!==input.expectedRevision)throw new Error('stale_task_revision');
      if(row.status==='claimed'&&(!input.leaseToken||row.claim_token!==input.leaseToken||row.lease_until<now))throw new Error('stale_task_lease');
      if(input.status==='completed'&&row.status!=='submitted')throw new Error('Only submitted work may be accepted as completed');
      if(input.status==='submitted'&&row.status!=='claimed')throw new Error('Only claimed work may be submitted');
      await this.db!.run('UPDATE work_tasks SET status=?,revision=revision+1,updated_at=?,lease_until=NULL,claim_token=NULL,result_refs=COALESCE(?,result_refs),blockers=COALESCE(?,blockers) WHERE id=?',[input.status,now,resultRefs,blockers,input.taskId]);
      await this.db!.run('INSERT INTO work_task_events(id,task_id,actor,event_id,expected_revision,transition,reason,payload,ts) VALUES (?,?,?,?,?,?,?,?,?)',[crypto.randomUUID(),input.taskId,input.agentId,input.eventId,input.expectedRevision,input.status,input.reason,payloadHash,now]);
      const next=await this.db!.get<any>('SELECT * FROM work_tasks WHERE id=?',[input.taskId]);await this.logAction({action:'work_task_'+input.status,reason:stableJSON({taskId:input.taskId,agentId:input.agentId,reason:input.reason})});await this.db!.exec('COMMIT');return this.workTaskRow(next);
    }catch(error){await this.db!.exec('ROLLBACK');throw error;}});
  }
  /** M05.b：续租必须在租约有效期内发起（过期资格失效），只延长租约不改 revision/状态。 */
  async renewWorkTaskLease(input:{taskId:string;agentId:string;leaseToken:string;leaseMs?:number;domains?:MemoryDomainRef[]}): Promise<WorkTask> {
    textField(input.agentId,'agentId',256);textField(input.leaseToken,'leaseToken',256);
    const leaseMs=Math.max(10_000,Math.min(1_800_000,Math.floor(input.leaseMs??300_000)));
    return this.withWriteLock(async()=>{await this.db!.exec('BEGIN IMMEDIATE');try{
      const now=this.now();
      const row=await this.db!.get<any>('SELECT * FROM work_tasks WHERE id=?',[input.taskId]);if(!row)throw new Error('Task not found');
      await this.readableWorkContext(row.context_id,input.domains);
      if(row.status!=='claimed'||row.claim_token!==input.leaseToken||row.lease_until<now)throw new Error('stale_task_lease');
      await this.db!.run('UPDATE work_tasks SET lease_until=?,updated_at=? WHERE id=?',[now+leaseMs,now,input.taskId]);
      await this.db!.run('INSERT INTO work_task_events(id,task_id,actor,event_id,expected_revision,transition,reason,payload,ts) VALUES (?,?,?,?,?,?,?,?,?)',[crypto.randomUUID(),input.taskId,input.agentId,`renew:${input.leaseToken}:${now}`,row.revision,'renew','lease renewed',stableJSON({leaseUntil:now+leaseMs}),now]);
      const next=await this.db!.get<any>('SELECT * FROM work_tasks WHERE id=?',[input.taskId]);await this.db!.exec('COMMIT');return this.workTaskRow(next);
    }catch(error){await this.db!.exec('ROLLBACK');throw error;}});
  }

  /** Add one independent placement without cloning the memory body. */
  async addMembership(memoryId: string, spaceId: string, memoryType: string, teamAuthorization?: string, context?: DomainReadContext,authorize?:()=>Promise<void>): Promise<MemoryMembership> {
    const node = await this.getNodeById(memoryId, { trackAccess: false, context });
    if (!node) throw new Error('Memory not found');
    await this.assertTeamWrite(node.domain, teamAuthorization, 'membership');
    return this.growthWrite(async()=>{await authorize?.();return this.addMembershipLocked(memoryId, spaceId, memoryType);});
  }

  private async addMembershipLocked(memoryId: string, spaceId: string, memoryType: string): Promise<MemoryMembership> {
    if (!this.db) throw new Error('Database not initialized');
    if (!spaceId.trim() || !memoryType.trim()) throw new Error('spaceId and memoryType are required');
    const existing = await this.db.get<any>(
      `SELECT * FROM memory_memberships WHERE memory_id = ? AND space_id = ? AND memory_type = ?`,
      [memoryId, spaceId, memoryType]
    );
    if (existing) return this.rowToMembership(existing);
    const now = Date.now();
    const membership: MemoryMembership = {
      id: crypto.randomUUID(), memoryId, spaceId, memoryType, active: true,
      version: 1, createdAt: now, updatedAt: now,
    };
    await this.db.run(
      `INSERT INTO memory_memberships
       (id, memory_id, space_id, memory_type, active, version, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, 1, ?, ?)`,
      [membership.id, memoryId, spaceId, memoryType, now, now]
    );
    await this.logAction({ action: 'membership_created', nodeId: memoryId, reason: `${spaceId}/${memoryType}` });
    return membership;
  }

  async getMemberships(memoryId: string, options: { activeOnly?: boolean } = {}): Promise<MemoryMembership[]> {
    if (!this.db) return [];
    const rows = await this.db.all<any>(
      `SELECT * FROM memory_memberships WHERE memory_id = ? ${options.activeOnly ? 'AND active = 1' : ''}
       ORDER BY created_at ASC`,
      [memoryId]
    );
    return rows.map((row: any) => this.rowToMembership(row));
  }

  // Batch within each phase. Recheck active placements after channel fusion,
  // since another writer can move a memory while a query is in flight.
  private async activePlacements(ids:Iterable<string>) {
    const grouped=new Map<string,MemoryMembership[]>();
    for(const id of ids)if(!grouped.has(id))grouped.set(id,[]);
    if(!grouped.size)return grouped;
    const rows=await this.db!.all<Array<{memory_id:string}>>(
      `SELECT * FROM memory_memberships WHERE active=1
       AND memory_id IN (SELECT value FROM json_each(?))
       ORDER BY memory_id,created_at,rowid`,[JSON.stringify([...grouped.keys()])]);
    for(const row of rows)grouped.get(row.memory_id)!.push(this.rowToMembership(row));
    return grouped;
  }

  async getMembershipById(id:string, context?:DomainReadContext):Promise<MemoryMembership> {
    const row=await this.db!.get<any>('SELECT * FROM memory_memberships WHERE id=? AND active=1',[id]);
    if(!row || !await this.getNodeById(row.memory_id,{trackAccess:false,context}))
      throw new MindPondError('not_found','Active membership not found in your knowledge');
    return this.rowToMembership(row);
  }

  private async associationEndpoints(id: string, field: string, context?: DomainReadContext) {
    type Endpoint = { id: string; memoryId: string; spaceId: string; memoryType: string; kind: MemoryDomainRef['kind']; domainId: string };
    const rows = await this.db!.all<Endpoint[]>(
      `SELECT m.id, m.memory_id AS memoryId, m.space_id AS spaceId, m.memory_type AS memoryType,
              n.domain_kind AS kind, n.domain_id AS domainId
       FROM memory_memberships m JOIN nodes n ON n.id = m.memory_id
       WHERE m.active = 1 AND n.superseded_by IS NULL AND (m.id = ? OR m.memory_id = ?)`, [id, id]);
    if (!rows.length) throw new MindPondError('not_found', 'No active graph endpoint matches ' + field, {
      field, nextAction: 'Read the endpoint with memory_get. Use its full id or an active memberships[].id, without abbreviating it.'
    });
    const first = rows[0];
    if (context) await this.assertNodeInReadableDomains({ id, domain: { kind: first.kind, id: first.domainId } }, context);
    if (rows.some(row => row.memoryId !== first.memoryId))
      throw new MindPondError('invalid_input', 'Endpoint ID is ambiguous', { field, nextAction: 'Use an explicit active memberships[].id from memory_get.' });
    return rows;
  }

  private async resolveAssociationPair(a: string, b: string, context?: DomainReadContext, authorizePair?: MemoryWriteHooks['authorizeAssociation']) {
    const left = await this.associationEndpoints(a, 'memberAId', context);
    const right = await this.associationEndpoints(b, 'memberBId', context);
    if (left[0].memoryId === right[0].memoryId)
      throw new MindPondError('invalid_input', 'A memory cannot link to itself', { nextAction: 'Choose two distinct memories.' });
    if (left[0].kind !== right[0].kind || left[0].domainId !== right[0].domainId)
      throw new MindPondError('scope_denied', 'Associations cannot cross memory domains', { nextAction: 'Choose two memories with the same owner.' });

    const placement = (m: typeof left[number]) => JSON.stringify([m.spaceId, m.memoryType]);
    const rightByPlacement = new Map(right.map(m => [placement(m), m]));
    const matches = left.filter(m => rightByPlacement.has(placement(m)));
    // Full memory IDs allow a shared type to meet in the layered Memory
    // placement. Exact membership IDs still address the specified space.
    if (!matches.length && authorizePair && a === left[0].memoryId && b === right[0].memoryId) {
      const rightTypes = new Set(right.map(m => m.memoryType));
      const types = [...new Set(left.map(m => m.memoryType))].filter(type => rightTypes.has(type));
      if (types.length === 1) {
        const memoryType = types[0];
        await authorizePair?.(a, b);
        const first = await this.addMembershipLocked(a, 'memory', memoryType);
        const second = await this.addMembershipLocked(b, 'memory', memoryType);
        if (!first.active || !second.active) throw new MindPondError('invalid_input', 'The shared Memory placement is inactive', {
          nextAction: 'Choose active memberships in a shared space. An association cannot reactivate an archived placement.'
        });
        return { memberAId: first.id, memberBId: second.id, spaceId: 'memory', memoryType };
      }
      if (types.length > 1) throw new MindPondError('invalid_input', 'The memories share multiple active types across different spaces', {
        nextAction: 'Choose one shared type. Use memory_membership_add to place both memories in the same space and type, then link the returned membership IDs.'
      });
    }
    if (!matches.length) throw new MindPondError('invalid_input', 'The two endpoints have no shared active space and memory type', {
      nextAction: 'Read both memories with memory_get and compare their memberships. Link only within a shared space and type.'
    });
    if (matches.length > 1) throw new MindPondError('invalid_input', 'The memories share more than one active space and type', {
      nextAction: 'Use memory_get on both memories. For the intended spaceId and memoryType, pass the matching memberships[].id values.'
    });
    const match = matches[0];
    return { memberAId: match.id, memberBId: rightByPlacement.get(placement(match))!.id, spaceId: match.spaceId, memoryType: match.memoryType };
  }

  /** With an explicit placement, both IDs identify memberships. The layered MCP
   * resolves memory IDs to a unique shared placement inside the write transaction. */
  async upsertAssociation(
    memberAId: string, memberBId: string, spaceId: string | undefined, memoryType: string | undefined, weight = 0.5,
    basis?: AssociationBasis, teamAuthorization?: string, context?: DomainReadContext, hooks:MemoryWriteHooks = {},
  ): Promise<MemoryAssociation> {
    return this.withWriteLock(async () => {
      await this.db!.exec('BEGIN IMMEDIATE');
      try {
        await hooks.authorize?.();
        if (spaceId === undefined || memoryType === undefined) {
          if (spaceId !== undefined || memoryType !== undefined)
            throw new MindPondError('invalid_input', 'Explicit membership links require both spaceId and memoryType');
          ({ memberAId, memberBId, spaceId, memoryType } = await this.resolveAssociationPair(memberAId, memberBId, context, hooks.authorizeAssociation));
        } else if (context) {
          await this.assertMembershipReadable(memberAId, context);
          await this.assertMembershipReadable(memberBId, context);
        }
        const domains = await this.db!.all<any>('SELECT n.domain_kind,n.domain_id FROM memory_memberships m JOIN nodes n ON n.id=m.memory_id WHERE m.id IN (?,?)',[memberAId,memberBId]);
        if (domains.length !== 2 || domains[0].domain_kind !== domains[1].domain_kind || domains[0].domain_id !== domains[1].domain_id) throw new Error('Associations cannot cross memory domains');
        await this.assertTeamWrite({kind:domains[0].domain_kind, id:domains[0].domain_id}, teamAuthorization, 'association');
        const result = await this.upsertAssociationLocked(memberAId, memberBId, spaceId, memoryType, weight, basis, hooks.authorizeAssociation);
        await this.db!.exec('COMMIT'); return result;
      } catch (e) { await this.db!.exec('ROLLBACK'); throw e; }
    });
  }

  validateAssociationBasis(basis: AssociationBasis): void {
    if(basis?.relation!==undefined&&!relationSchema.safeParse(basis.relation).success)
      throw new MindPondError('invalid_input','Unknown relationship. Use updates, supersedes, exception, prerequisite, complements or contradicts.');
    if (!basis || typeof basis.reason !== 'string' || !basis.reason.trim() || basis.reason.length > 2000 ||
        typeof basis.context !== 'string' || !basis.context.trim() || basis.context.length > 2000)
      throw new Error('Association reason and context are required (1–2000 characters each)');
  }

  private async associationEvidence(id: string, a: string, b: string): Promise<Pick<MemoryAssociation, 'evidence' | 'evidenceStatus' | 'relations'>> {
    const rows = await this.db!.all<any>('SELECT payload FROM association_evidence WHERE association_id = ? ORDER BY id', [id]);
    const evidence: AssociationEvidence[] = rows.map((r: any) => JSON.parse(r.payload));
    const versions = await this.db!.all<any>('SELECT id, version FROM memory_memberships WHERE id IN (?, ?)', [a, b]);
    const current = new Map(versions.map((r: any) => [r.id, r.version]));
    return this.describeEvidence(evidence, current,a,b);
  }

  private describeEvidence(evidence: AssociationEvidence[], current: Map<unknown, unknown>,a:string,b:string): Pick<MemoryAssociation, 'evidence' | 'evidenceStatus' | 'relations'> {
    const active = evidence.filter(e => e.review?.decision !== 'retire');
    const relations=linkNotes(active,a,b,current);
    return { evidence, ...(relations.length?{relations}:{}), evidenceStatus: !evidence.length ? 'missing' : !active.length ? 'retired' : active.every(e => {
      const basis = e.review?.decision === 'confirm' ? e.review : e;
      return current.get(basis.memberAId) === basis.versionA && current.get(basis.memberBId) === basis.versionB;
    }) ? 'supported' : 'needs_review' };
  }

  /** Explicit host/human review; original observations remain immutable. */
  async reviewAssociationEvidence(id: string, evidenceId: string, decision: 'confirm' | 'retire', reason: string, expectedUpdatedAt?: number, teamAuthorization?: string, context?: DomainReadContext, hooks:MemoryWriteHooks = {}) {
    if (!['confirm', 'retire'].includes(decision) || typeof reason !== 'string' || !reason.trim() || reason.length > 2000)
      throw new Error('Review requires confirm/retire and a concrete reason (1–2000 characters)');
    return this.withWriteLock(async () => {
      await this.db!.exec('BEGIN IMMEDIATE');
      try {
        const edge = await this.db!.get<any>('SELECT * FROM memory_associations WHERE id = ?', [id]);
        const row = await this.db!.get<any>('SELECT payload FROM association_evidence WHERE association_id = ? AND id = ?', [id, evidenceId]);
        if (!edge || !row) throw new MindPondError('not_found', 'Association evidence not found');
        await hooks.authorize?.();
        if (context) { await this.assertMembershipReadable(edge.member_a_id, context); await this.assertMembershipReadable(edge.member_b_id, context); }
        const endpoint = await this.db!.get<any>('SELECT n.domain_kind,n.domain_id FROM memory_memberships m JOIN nodes n ON n.id=m.memory_id WHERE m.id=?',[edge.member_a_id]);
        if (!endpoint) throw new Error('Association endpoint is missing');
        await this.assertTeamWrite({kind:endpoint.domain_kind,id:endpoint.domain_id}, teamAuthorization, 'association');
        if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== edge.updated_at) throw new MindPondError('stale_version', 'Association changed; read its current version before reviewing');
        const members = await this.db!.all<any>('SELECT id, version FROM memory_memberships WHERE id IN (?, ?) AND active = 1', [edge.member_a_id, edge.member_b_id]);
        if (members.length !== 2) throw new Error('Association endpoints are inactive');
        const versions = new Map(members.map((m: any) => [m.id, m.version]));
        const evidence: AssociationEvidence = JSON.parse(row.payload);
        const now = Math.max(Date.now(), edge.updated_at + 1);
        evidence.review = { decision, reason: reason.trim(), at: now, memberAId: edge.member_a_id, memberBId: edge.member_b_id,
          versionA: versions.get(edge.member_a_id) as number, versionB: versions.get(edge.member_b_id) as number };
        await this.db!.run('UPDATE association_evidence SET payload = ? WHERE association_id = ? AND id = ?', [JSON.stringify(evidence), id, evidenceId]);
        await this.db!.run('UPDATE memory_associations SET updated_at = ? WHERE id = ?', [now, id]);
        await this.logAction({ action: 'association_evidence_reviewed', edgeId: id, reason: JSON.stringify({ evidenceId, previous: JSON.parse(row.payload), review: evidence.review }) });
        const result = { reviewed: true, ...await this.associationEvidence(id, edge.member_a_id, edge.member_b_id) };
        await this.db!.exec('COMMIT');
        return result;
      } catch (e) { await this.db!.exec('ROLLBACK'); throw e; }
    });
  }

  private async upsertAssociationLocked(
    memberAId: string, memberBId: string, spaceId: string, memoryType: string, weight = 0.5,
    basis?: AssociationBasis, authorizePair?: (memoryAId:string, memoryBId:string) => Promise<void>,
  ): Promise<MemoryAssociation> {
    if (!this.db) throw new Error('Database not initialized');
    if (basis) this.validateAssociationBasis(basis);
    if (!Number.isFinite(weight) || weight < 0 || weight > 1) throw new Error('weight must be 0–1');
    if (memberAId === memberBId) throw new Error('Self association is not allowed');
    const [a, b] = await Promise.all([
      this.db.get<any>(`SELECT * FROM memory_memberships WHERE id = ? AND active = 1`, [memberAId]),
      this.db.get<any>(`SELECT * FROM memory_memberships WHERE id = ? AND active = 1`, [memberBId]),
    ]);
    if (!a || !b || a.space_id !== spaceId || b.space_id !== spaceId ||
      a.memory_type !== memoryType || b.memory_type !== memoryType) {
      throw new Error('Associations require two active members in the same space and memory type');
    }
    const domains = await this.db.all<any>('SELECT n.domain_kind,n.domain_id FROM memory_memberships m JOIN nodes n ON n.id=m.memory_id WHERE m.id IN (?,?)',[memberAId,memberBId]);
    if (domains.length !== 2 || domains[0].domain_kind !== domains[1].domain_kind || domains[0].domain_id !== domains[1].domain_id)
      throw new Error('Associations cannot cross memory domains');
    await authorizePair?.(a.memory_id, b.memory_id);
    await this.requireAssociationCapacity(a.memory_id, b.memory_id, weight, false, authorizePair);
    const [memberA, memberB] = memberAId < memberBId ? [memberAId, memberBId] : [memberBId, memberAId];
    const clamped = Math.max(0, Math.min(1, weight));
    const existing = await this.db.get<any>(
      `SELECT * FROM memory_associations WHERE space_id = ? AND memory_type = ? AND member_a_id = ? AND member_b_id = ?`,
      [spaceId, memoryType, memberA, memberB]
    );
    const now = Math.max(Date.now(), (existing?.updated_at ?? 0) + 1);
    const id = existing?.id ?? crypto.randomUUID();
    if (existing) {
      await this.db.run(`UPDATE memory_associations SET weight = ?, updated_at = ? WHERE id = ?`, [clamped, now, existing.id]);
    } else await this.db.run(
      `INSERT INTO memory_associations (id, space_id, memory_type, member_a_id, member_b_id, weight, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, spaceId, memoryType, memberA, memberB, clamped, now, now]
    );
    if (basis) {
      // A typed statement preserves caller order even when the graph sorts
      // the undirected pair. Untyped evidence keeps its original stable hash.
      const source = { reason: basis.reason.trim(), context: basis.context.trim(), ...(basis.relation
        ? {relation:basis.relation,memberAId:a.id,memberBId:b.id,versionA:a.version,versionB:b.version}
        : {memberAId:memberA,memberBId:memberB,versionA:memberA===a.id?a.version:b.version,versionB:memberB===b.id?b.version:a.version}) };
      const evidence: AssociationEvidence = { ...source, id: crypto.createHash('sha256').update(JSON.stringify(source)).digest('hex'), createdAt: now };
      await this.db.run('INSERT OR IGNORE INTO association_evidence (association_id, id, payload) VALUES (?, ?, ?)', [id, evidence.id, JSON.stringify(evidence)]);
    }
    await this.logAction({ action: existing ? 'association_reweighted' : 'association_created', edgeId: id,
      fromId: a.memory_id, toId: b.memory_id, weight: clamped, reason: JSON.stringify({ spaceId, memoryType, basis }) });
    return { id, spaceId, memoryType, memberAId: memberA, memberBId: memberB, weight: clamped,
      createdAt: existing?.created_at ?? now, updatedAt: now, ...await this.associationEvidence(id, memberA, memberB) };
  }

  // Match MemoryOwners.owner for older human-owned domains as well as the default.
  private static readonly HUMAN_OWNED_NODE_SQL = `NOT (n.domain_kind='personal' AND (
    EXISTS (SELECT 1 FROM memory_role_namespaces r WHERE r.domain_id=n.domain_id) OR
    EXISTS (SELECT 1 FROM memory_office_namespaces o WHERE o.domain_id=n.domain_id)))`;

  async listSpaces(context?: DomainReadContext, humanOnly = false): Promise<any[]> {
    const readable = context ? resolveReadDomains(context) : undefined;
    if (readable && !readable.length) return [];
    const where: string[] = [];
    if (humanOnly) where.push(GraphMemory.HUMAN_OWNED_NODE_SQL);
    if (readable) {
      where.push('(' + readable.map(() => '(n.domain_kind = ? AND n.domain_id = ?)').join(' OR ') + ')');
      where.push(`(n.domain_kind != 'session' OR EXISTS (
        SELECT 1 FROM memory_domains d WHERE d.kind = 'session' AND d.id = n.domain_id AND d.status IN ('active','paused')))`);
    }
    return this.db!.all('SELECT m.space_id AS spaceId, m.memory_type AS memoryType, SUM(m.active) AS active, COUNT(*) AS total FROM memory_memberships m JOIN nodes n ON n.id = m.memory_id '
      + (where.length ? 'WHERE ' + where.join(' AND ') : '') + ' GROUP BY m.space_id, m.memory_type ORDER BY m.space_id, m.memory_type',
      readable?.flatMap(d => [d.kind, d.id]) ?? []);
  }

  async actionLogPage(opts: { before?: number; action?: string; nodeId?: string; limit?: number; context?: DomainReadContext }) {
    const where: string[] = []; const params: unknown[] = [];
    if (opts.before) { where.push('id < ?'); params.push(opts.before); }
    if (opts.action) { where.push('action = ?'); params.push(opts.action); }
    if (opts.nodeId) { where.push('(node_id = ? OR from_id = ? OR to_id = ? OR reason LIKE ?)'); params.push(opts.nodeId, opts.nodeId, opts.nodeId, '%' + opts.nodeId + '%'); }
    if (opts.context) {
      // O04/T17: bounded readers see only entries inside their readable
      // domains — other scopes' content/reasons and unattributed legacy rows
      // are never surfaced. Operators (no context) keep the full audit trail.
      const readable = resolveReadDomains(opts.context);
      // Workspace ACLs are independent of memory-domain grants. Ordinary
      // memory history cannot disclose other collaboration workspaces;
      // their participants read the authenticated thread event stream.
      where.push("action NOT LIKE 'collaboration_%'");
      where.push(readable.length ? '(' + readable.map(() => '(domain_kind = ? AND domain_id = ?)').join(' OR ') + ')' : '0');
      for (const d of readable) params.push(d.kind, d.id);
    }
    const limit = Math.min(200, Math.max(1, opts.limit ?? 50));
    const rows = await this.db!.all<any>('SELECT * FROM memory_action_log ' + (where.length ? 'WHERE ' + where.join(' AND ') : '') + ' ORDER BY id DESC LIMIT ?', [...params, limit + 1]);
    const hasMore = rows.length > limit;
    const log = rows.slice(0, limit).map((r: any) => ({ id: r.id, ts: r.ts, action: r.action, nodeId: r.node_id, edgeId: r.edge_id, fromId: r.from_id, toId: r.to_id, weight: r.weight, reason: r.reason }));
    const actions = opts.context ? [...new Set(log.map((r:any)=>r.action))].map(action=>({action})) : await this.db!.all<any>('SELECT DISTINCT action FROM memory_action_log ORDER BY action');
    return { log, nextCursor: hasMore ? log.at(-1)?.id : null, actions: actions.map((r: any) => r.action) };
  }

  /** Forward-only cursor for the operator activity stream. Rows are never replayed
   * after a reconnect that supplies the last delivered id. */
  async actionLogAfter(afterId: number, limit = 100) {
    if (!Number.isSafeInteger(afterId) || afterId < 0) throw new Error('Invalid action cursor');
    const rows = await this.db!.all<any[]>(
      'SELECT id,ts,action,node_id AS nodeId,edge_id AS edgeId,from_id AS fromId,to_id AS toId,weight,reason FROM memory_action_log WHERE id > ? ORDER BY id ASC LIMIT ?',
      [afterId, Math.min(200, Math.max(1, limit))]);
    return rows;
  }

  async memoryEditHistory(nodeId:string,context?:DomainReadContext,limit=50) {
    if(!await this.getNodeById(nodeId,{trackAccess:false,context}))throw new MindPondError('invalid_input','Memory not found');
    return this.revisions.history(nodeId,limit);
  }

  async restoreMemoryEdit(nodeId:string,options:{revisionId:string;expectedUpdatedAt:number;reason:string;teamAuthorization?:string;context?:DomainReadContext},authorize?:()=>Promise<void>) {
    textField(options.reason,'reason',2000);
    if(!Number.isInteger(options.expectedUpdatedAt))throw new MindPondError('invalid_input','expectedUpdatedAt is required');
    if(!await this.getNodeById(nodeId,{trackAccess:false,context:options.context}))throw new MindPondError('invalid_input','Memory not found');
    const revision=await this.revisions.get(nodeId,options.revisionId),before=revision.before.node;
    return this.editMemoryImpl(nodeId,{content:before.content,importance:before.importance,tags:JSON.parse(before.tags??'[]'),verified:!!before.verified,
      expectedUpdatedAt:options.expectedUpdatedAt,reason:options.reason,teamAuthorization:options.teamAuthorization,context:options.context},options.revisionId,authorize);
  }

  async editMemory(nodeId: string, patch: MemoryEditPatch, authorize?:()=>Promise<void>) { return this.editMemoryImpl(nodeId,patch,undefined,authorize); }

  private async editMemoryImpl(nodeId:string,patch:MemoryEditPatch,restoreRevisionId?:string,authorize?:()=>Promise<void>) {
    await authorize?.();
    const editKey=patch.idempotencyKey ? 'edit:'+nodeId+':'+textField(patch.idempotencyKey,'idempotencyKey',256) : undefined;
    const editHash=editKey ? digest({nodeId,...patch,idempotencyKey:undefined}) : undefined;
    if(editKey) {
      // A completed edit is replayed before re-preparing anchors against a
      // potentially newer body. Authorization is still checked today.
      const current=await this.getNodeById(nodeId,{trackAccess:false,context:patch.context});
      if(!current)throw new MindPondError('scope_denied','Memory unavailable for edit receipt');
      if(current.domain.kind==='session')await this.assertSessionWritable(current.domain.id);
      await this.assertTeamWrite(current.domain,patch.teamAuthorization,'edit');
      const prior=await this.db!.get<{request_hash:string;payload:string}>('SELECT request_hash,payload FROM memory_receipts WHERE key=?',[editKey]);
      if(prior){
        if(prior.request_hash!==editHash)throw new MindPondError('idempotency_conflict','edit key reused with different payload');
        return JSON.parse(prior.payload);
      }
    }
    let prepared:Awaited<ReturnType<AnchorStore['prepare']>>|undefined;
    if(patch.anchors!==undefined || patch.dimensions!==undefined) {
      if(patch.expectedUpdatedAt===undefined)throw new Error('Anchor/dimension edits require expectedUpdatedAt');
      const current=await this.getNodeById(nodeId,{trackAccess:false,context:patch.context});
      if(!current)throw new Error('Memory not found');
      const dims=patch.dimensions===undefined?(current.dimensions??[]):normalizeDimensions(patch.dimensions,current.dimension);
      await this.assertDimensions(dims,current.dimensions);
      const placements=dimensionPlacements(await this.getMemberships(nodeId,{activeOnly:true}),dims,current.dimension,current.dimensions);
      for(const m of await this.getMemberships(nodeId,{activeOnly:true}))if(patch.replaceMembershipIds?.includes(m.id))for(const memoryType of dims)placements.push({spaceId:m.spaceId,memoryType});
      if(patch.anchors!==undefined)prepared=await this.anchors.prepare(normalizeAnchors(patch.anchors,patch.content ?? current.content,placements));
    }
    if(patch.replaceMembershipIds!==undefined && (patch.dimensions===undefined||patch.expectedUpdatedAt===undefined||!patch.reason?.trim()||!Array.isArray(patch.replaceMembershipIds)||new Set(patch.replaceMembershipIds).size!==patch.replaceMembershipIds.length||patch.replaceMembershipIds.some(id=>typeof id!=='string'||!id)))throw new Error('Explicit membership reclassification requires dimensions, version, reason and distinct membership IDs');
    if(patch.reason!==undefined)textField(patch.reason,'reason',2000);
    const newSources=patch.sourceRefs === undefined ? undefined : normalizeSources(patch.sourceRefs);
    if(newSources && patch.expectedUpdatedAt === undefined) throw new Error('Source edits require expectedUpdatedAt');
    if (patch.content !== undefined && (typeof patch.content !== 'string' || !patch.content.trim())) throw new Error('Content cannot be empty');
    if (patch.importance !== undefined && (!Number.isInteger(patch.importance) || patch.importance < 1 || patch.importance > 10)) throw new Error('Importance must be 1–10');
    const embedding = patch.content ? await getEmbeddingService().generateEmbedding(patch.content).catch(() => []) : undefined;
    const zhEmbedding = patch.content && this.zhVectorIndex && isChineseText(patch.content)
      ? await getZhEmbeddingService().generateEmbedding(patch.content).catch(() => []) : [];
    return this.withWriteLock(async () => {
      await this.db!.exec('BEGIN IMMEDIATE');
      try {
        await authorize?.();
        const before = await this.getNodeById(nodeId, { trackAccess: false });
        if (!before) throw new Error('Memory not found');
        if (patch.context) await this.assertNodeInReadableDomains(before, patch.context);
        if(before.domain.kind==='session')await this.assertSessionWritable(before.domain.id);
        await this.assertTeamWrite(before.domain, patch.teamAuthorization, 'edit');
        if(editKey) {
          const prior=await this.db!.get<any>('SELECT request_hash,payload FROM memory_receipts WHERE key=?',[editKey]);
          if(prior) {
            if(prior.request_hash!==editHash)throw new MindPondError('idempotency_conflict','edit key reused with different payload');
            await this.db!.exec('COMMIT');
            return JSON.parse(prior.payload);
          }
        }
        if ((patch.expectedUpdatedAt !== undefined && patch.expectedUpdatedAt !== before.updatedAt) ||
          (patch.expectedContent !== undefined && patch.expectedContent !== before.content)) throw new Error('stale_snapshot: memory was edited; reload before saving');
        const restoring=restoreRevisionId?await this.revisions.assertRestorable(nodeId,restoreRevisionId):undefined;
        const beforeSnapshot=await this.revisions.snapshot(nodeId);
        const after = { ...before, content: patch.content ?? before.content, importance: patch.importance ?? before.importance,
          tags: patch.tags ?? before.tags, verified: patch.verified ?? before.verified, updatedAt: Math.max(this.now(), before.updatedAt + 1) };
        await this.db!.run('UPDATE nodes SET content = ?, importance = ?, tags = ?, verified = ?, updated_at = ? WHERE id = ?',
          [after.content, after.importance, JSON.stringify(after.tags), after.verified ? 1 : 0, after.updatedAt, nodeId]);
        if(patch.dimensions!==undefined) {
          after.dimensions=normalizeDimensions(patch.dimensions,before.dimension);
          await this.assertDimensions(after.dimensions,before.dimensions);
          after.dimension=after.dimensions.includes(before.dimension as KnowledgeDimension)?before.dimension:after.dimensions[0];
          await this.db!.run('UPDATE nodes SET dimension=?,dimensions=?,primary_dimension=? WHERE id=?',[legacyDimension(after.dimension),JSON.stringify(after.dimensions),after.dimension,nodeId]);
          let placements=dimensionPlacements(await this.getMemberships(nodeId,{activeOnly:true}),after.dimensions,before.dimension,before.dimensions);
          const replacementMembers=(await this.getMemberships(nodeId,{activeOnly:true})).filter(m=>patch.replaceMembershipIds?.includes(m.id));
          if(patch.replaceMembershipIds && replacementMembers.length!==patch.replaceMembershipIds.length)throw new Error('Membership reclassification includes inactive or foreign members');
          const nextDimensions=after.dimensions;
          placements=placements.filter(p=>nextDimensions.includes(p.memoryType)||!replacementMembers.some(m=>m.spaceId===p.spaceId&&m.memoryType===p.memoryType));
          for(const m of replacementMembers){
            const profile=await this.db!.get('SELECT 1 FROM profile_records WHERE membership_id=? UNION SELECT 1 FROM profile_supports WHERE source_id=? LIMIT 1',[m.id,m.id]);
            if(profile)throw new Error('Profile memberships require organization, not direct reclassification');
            for(const memoryType of after.dimensions)placements.push({spaceId:m.spaceId,memoryType});
            if(!after.dimensions.includes(m.memoryType))await this.db!.run('UPDATE memory_memberships SET active=0,version=version+1,updated_at=? WHERE id=?',[after.updatedAt,m.id]);
          }
          for(const m of await this.getMemberships(nodeId,{activeOnly:true})) {
            if(before.dimensions?.includes(m.memoryType as KnowledgeDimension) && !after.dimensions.includes(m.memoryType as KnowledgeDimension))
              await this.db!.run('UPDATE memory_memberships SET active=0,version=version+1,updated_at=? WHERE id=?',[after.updatedAt,m.id]);
          }
          for(const p of placements) {
            const member=await this.addMembershipLocked(nodeId,p.spaceId,p.memoryType);
            if(!member.active)await this.db!.run('UPDATE memory_memberships SET active=1,version=version+1,updated_at=? WHERE id=?',[after.updatedAt,member.id]);
          }
          await this.growth.bump();
        }
        if(prepared!==undefined) {
          normalizeAnchors(prepared,after.content,await this.getMemberships(nodeId,{activeOnly:true}));
          await this.anchors.replace(nodeId,after.content,prepared);
          await this.growth.audit('anchors_updated',{count:prepared.length},nodeId);
        }
        if(newSources) {
          await this.db!.run('DELETE FROM memory_sources WHERE memory_id=?',[nodeId]);
          if(newSources.length)await this.db!.run('INSERT INTO memory_sources(memory_id,payload) VALUES (?,?)',[nodeId,stableJSON(newSources)]);
          await this.growth.audit('memory_sources_updated',{before:before.sourceRefs,after:newSources},nodeId);
          await this.growth.bump();
        }
        if(restoring) {
          await this.revisions.restoreDetails(nodeId,restoring.before,after.updatedAt);
          const previousDims:string[]=JSON.parse(restoring.before.node.dimensions??'[]');
          after.dimension=restoring.before.node.primary_dimension??(previousDims.includes(restoring.before.node.dimension)?restoring.before.node.dimension:previousDims[0]??restoring.before.node.dimension);
          after.dimensions=JSON.parse(restoring.before.node.dimensions??JSON.stringify(after.dimension==='event'?[]:[after.dimension]));
          await this.growth.bump();
        }
        if (patch.dimensions !== undefined || restoring) {
          // Restoration can revive historical associations. Refuse the entire
          // edit if either the memory or any restored neighbour exceeds its cap.
          const neighbours = await degreeNeighbours(this.db!, nodeId);
          for (const id of [nodeId, ...neighbours.map(row=>row.neighbour)])
            if ((await degreeNeighbours(this.db!, id)).length > this.maxAssociationDegree)
              throw new MindPondError('invalid_input', `Reactivating memberships exceeds the ${this.maxAssociationDegree} neighbour limit; review archived associations first`);
        }
        if (embedding) {
          await this.db!.run('UPDATE nodes SET embedding = ?,embedding_profile=? WHERE id = ?', [embedding.length ? Buffer.from(new Float32Array(embedding).buffer) : null,legacyEmbeddingIdentity(),nodeId]);
          if (this.zhVectorIndex) {
            await this.db!.run('DELETE FROM nodes_zh WHERE id = ?', [nodeId]);
            if(zhEmbedding.length)await this.db!.run('INSERT INTO nodes_zh(id,embedding,embedding_profile) VALUES (?,?,?)',[nodeId,Buffer.from(new Float32Array(zhEmbedding).buffer),legacyZhEmbeddingIdentity()]);
          }
        }
        await this.db!.run('INSERT INTO memory_action_log (ts, action, node_id, reason) VALUES (?, ?, ?, ?)',
          [after.updatedAt, 'node_updated', nodeId, JSON.stringify({ before: { content: before.content, tags: before.tags, importance: before.importance }, after: { content: after.content, tags: after.tags, importance: after.importance },reason:patch.reason??'memory edit' })]);
        await this.db!.run("UPDATE memory_meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'index_generation'");
        const revisionId=await this.revisions.record(nodeId,beforeSnapshot,patch.reason??'memory edit',restoreRevisionId);
        if(editKey)await this.db!.run('INSERT INTO memory_receipts(key,request_hash,payload) VALUES (?,?,?)',[editKey,editHash,stableJSON({updated:true,revisionId})]);
        if(restoreRevisionId)await this.db!.run('INSERT INTO memory_action_log(ts,action,node_id,reason) VALUES (?,?,?,?)',
          [after.updatedAt,'memory_edit_restored',nodeId,stableJSON({revisionId,restoresRevisionId:restoreRevisionId,reason:patch.reason})]);
        await this.db!.exec('COMMIT');
        if (embedding) {
          this.vectorIndex.remove(nodeId);
          if(embedding.length)this.vectorIndex.add({id:nodeId,vector:embedding,metadata:this.indexMetadata(after)});
          this.zhVectorIndex?.remove(nodeId);
          if(zhEmbedding.length)this.zhVectorIndex?.add({id:nodeId,vector:zhEmbedding});
          if(!embedding.length)this.scheduleEmbeddingBackfill();
          if(this.zhVectorIndex && patch.content && isChineseText(patch.content) && !zhEmbedding.length)
            this.later(() => this.backfillZhEmbeddings(), 5000);
        } else this.refreshIndexedNode(after);
        return { updated: true,revisionId };
      } catch (error) { await this.db!.exec('ROLLBACK'); throw error; }
    });
  }

  async listAssociations(memoryId?: string, options: { context?: DomainReadContext; membershipIds?: string[]; id?:string; includeInactive?:boolean } = {}): Promise<MemoryAssociation[]> {
    const readable = options.context ? resolveReadDomains(options.context) : undefined;
    if ((readable && !readable.length) || (options.membershipIds && !options.membershipIds.length)) return [];
    const where = [...(options.includeInactive?[]:['x.active = 1', 'y.active = 1']), 'nx.domain_kind = ny.domain_kind', 'nx.domain_id = ny.domain_id'];
    const params: unknown[] = [];
    if (options.id) { where.push('a.id = ?'); params.push(options.id); }
    if (memoryId) { where.push('(x.memory_id = ? OR y.memory_id = ?)'); params.push(memoryId, memoryId); }
    if (options.membershipIds) {
      const slots = options.membershipIds.map(() => '?').join(',');
      where.push(`(a.member_a_id IN (${slots}) OR a.member_b_id IN (${slots}))`);
      params.push(...options.membershipIds, ...options.membershipIds);
    }
    if (readable) for (const alias of ['nx', 'ny']) {
      where.push('(' + readable.map(() => `(${alias}.domain_kind = ? AND ${alias}.domain_id = ?)`).join(' OR ') + ')');
      where.push(`(${alias}.domain_kind != 'session' OR EXISTS (SELECT 1 FROM memory_domains d WHERE d.kind = 'session' AND d.id = ${alias}.domain_id AND d.status IN ('active','paused')))`);
      for (const domain of readable) params.push(domain.kind, domain.id);
    }
    const rows = await this.db!.all<any>(
      'SELECT a.*, x.version AS version_a, y.version AS version_b, (SELECT json_group_array(json(e.payload)) FROM association_evidence e WHERE e.association_id = a.id) AS evidence_json, nx.id AS memory_a_id, nx.content AS content_a, ny.id AS memory_b_id, ny.content AS content_b FROM memory_associations a JOIN memory_memberships x ON x.id = a.member_a_id JOIN memory_memberships y ON y.id = a.member_b_id JOIN nodes nx ON nx.id = x.memory_id JOIN nodes ny ON ny.id = y.memory_id WHERE ' + where.join(' AND '), params);
    return rows.map((r: any) => ({ id: r.id, spaceId: r.space_id, memoryType: r.memory_type,
      memberAId: r.member_a_id, memberBId: r.member_b_id, weight: r.weight, createdAt: r.created_at, updatedAt: r.updated_at,
      memoryA: { id: r.memory_a_id, content: r.content_a }, memoryB: { id: r.memory_b_id, content: r.content_b },
      ...this.describeEvidence(JSON.parse(r.evidence_json), new Map([[r.member_a_id, r.version_a], [r.member_b_id, r.version_b]]),r.member_a_id,r.member_b_id) }));
  }

  async deleteAssociation(id: string, reason = 'host-requested removal', teamAuthorization?: string, context?: DomainReadContext, hooks:MemoryWriteHooks = {}): Promise<boolean> {
    return this.growthWrite(async () => {
      await hooks.authorize?.();
      const row = await this.db!.get<any>('SELECT * FROM memory_associations WHERE id = ?', [id]);
      if (!row) return false;
      if (context) { await this.assertMembershipReadable(row.member_a_id, context); await this.assertMembershipReadable(row.member_b_id, context); }
      const endpoint = await this.db!.get<any>('SELECT n.domain_kind,n.domain_id FROM memory_memberships m JOIN nodes n ON n.id=m.memory_id WHERE m.id=?',[row.member_a_id]);
      if (!endpoint) throw new Error('Association endpoint is missing');
      await this.assertTeamWrite({kind:endpoint.domain_kind,id:endpoint.domain_id}, teamAuthorization, 'association');
      await this.db!.run('DELETE FROM memory_associations WHERE id = ?', [id]);
      if (id.startsWith('legacy-assoc:')) await this.db!.run('DELETE FROM edges WHERE id = ?', [id.slice(13)]);
      await this.logAction({ action: 'association_deleted', edgeId: id, weight: row.weight, reason });
      return true;
    });
  }

  /** Claim and snapshot selection happen under SQLite's writer lock. */
  async organizationCandidates(options:{domain?:MemoryDomainRef;spaceId:string;memoryType:string;query?:string;limit?:number;membershipId?:string},check?:LinkCheck) {
    textField(options.spaceId,'spaceId',128);textField(options.memoryType,'memoryType',128);
    const domain=normalizeDomain(options.domain);
    const limit=options.limit ?? 8;
    if(!Number.isInteger(limit)||limit<2||limit>24)throw new Error('candidate limit must be 2–24');
    const focus=options.membershipId ? await this.getMembershipById(options.membershipId,{domains:[domain]}) : undefined;
    if (focus && (focus.spaceId!==options.spaceId || focus.memoryType!==options.memoryType))
      throw new MindPondError('invalid_input','Focus membership must belong to this space and type');
    const nearby=focus ? await this.reviewNeighbors(focus.memoryId,domain,check,focus) : [];
    const hits=options.query ? await this.search({query:options.query,domains:[domain],spaceId:options.spaceId,memoryType:options.memoryType,limit:Math.ceil(limit/2)}) : [];
    const rows=await this.db!.all<any>("SELECT m.* FROM memory_memberships m JOIN nodes n ON n.id=m.memory_id WHERE m.space_id=? AND m.memory_type=? AND n.domain_kind=? AND n.domain_id=? AND m.active=1 AND n.layer!='L0' AND n.superseded_by IS NULL " +
      // O03/T16: cooled members are not re-surfaced while unchanged (claim filter parity).
      "AND NOT EXISTS (SELECT 1 FROM organization_cooldowns c WHERE c.membership_id = m.id AND c.cooled_until > ? AND c.policy_version = ? AND c.member_version = m.version " +
      "AND c.assoc_stamp = (SELECT COUNT(*) || ':' || COALESCE(MAX(updated_at), 0) FROM memory_associations WHERE member_a_id = m.id OR member_b_id = m.id)) " +
      "ORDER BY COALESCE(m.last_reviewed_at,0),m.updated_at,m.id LIMIT ?",[options.spaceId,options.memoryType,domain.kind,domain.id,this.now(),ORGANIZATION_POLICY_VERSION,limit]);
    const ids=[...new Set([...(focus?[focus.id]:[]),
      ...hits.map(h=>h.membershipPath?.at(-1)).filter((id):id is string=>!!id),
      ...nearby.map(pair=>pair.memberBId),...rows.map((r:any)=>r.id)])].slice(0,limit);
    const candidates=[];
    for (const id of ids) {
      const row=await this.db!.get<any>('SELECT * FROM memory_memberships WHERE id=? AND active=1 AND space_id=? AND memory_type=?',[id,options.spaceId,options.memoryType]);
      if (!row) continue;
      const memory=await this.getNodeById(row.memory_id,{trackAccess:false,context:{domains:[domain]}});
      if (!memory || memory.supersededBy || memory.layer==='L0') continue;
      candidates.push({membership:this.rowToMembership(row),memory:{...memory,embedding:[]},freshness:await this.growth.freshness(id),classes:[] as string[]});
    }
    // O03: cheap pre-LLM eligibility labels — why each candidate surfaced.
    const assocCount=new Map<string,number>();
    for(const a of await this.listAssociations(undefined,{membershipIds:ids})){assocCount.set(a.memberAId,(assocCount.get(a.memberAId)??0)+1);assocCount.set(a.memberBId,(assocCount.get(a.memberBId)??0)+1);}
    const terms=(body:string)=>new Set((String(body).normalize('NFKC').toLowerCase().match(/[a-z0-9_]{3,}|[\p{Script=Han}]{2}/gu)??[]));
    const candTerms=new Map<string,Set<string>>();
    for(const c of candidates){
      if(!assocCount.get(c.membership.id))c.classes.push('association-gap');
      if(c.freshness.status==='needs_review')c.classes.push('stale-anchor');
      if(c.memory)candTerms.set(c.membership.id,terms(c.memory.content));
    }
    for(const a of candidates)for(const b of candidates){
      if(a===b||!candTerms.has(a.membership.id)||!candTerms.has(b.membership.id))continue;
      const ta=candTerms.get(a.membership.id)!,tb=candTerms.get(b.membership.id)!;
      let overlap=0;for(const w of ta)if(tb.has(w))overlap++;
      const j=overlap/Math.max(1,Math.sqrt(ta.size*tb.size));
      if(j>=0.6){if(!a.classes.includes('duplicate'))a.classes.push('duplicate');}
      else if(j>=0.2){if(!a.classes.includes('complementary'))a.classes.push('complementary');}
    }
    const pairs=await linkCandidates(this.db!,this.maxAssociationDegree,candidates,check,focus?.memoryId);
    return {candidates,linkCandidates:pairs,leased:false};
  }

  private async planReview(options:{domain?:MemoryDomainRef;spaceId:string;memoryType:string},mode:ReviewMode,authorize?:()=>Promise<void>){
    await authorize?.();
    const domain=normalizeDomain(options.domain,options.domain?.kind==='session'?options.domain.id:undefined);
    const policy=ORGANIZATION_POLICY_VERSION+':'+(await this.getDimensionConfiguration()).revision;
    const seed=await reviewSeed(this.db!,domain,options,mode,policy,this.now());
    if(!seed)return null;
    const dependencies=await reviewDependencies(this.db!,seed.id);
    // Reuse the ordinary authorized hybrid search. Model inference is outside
    // the write transaction. Recheck the seed and all scope/lease filters below.
    const query=reviewQuery({content:seed.content,tags:JSON.parse(seed.tags||'[]')});
    const hits=query?await this.search({query,domains:[domain],sessionId:domain.kind==='session'?domain.id:undefined,
      spaceId:options.spaceId,memoryType:options.memoryType,limit:24,maxDepth:0}):[];
    const ids=[...new Set([seed.id,...dependencies,...hits.flatMap(h=>h.membershipPath?.slice(-1)??[])])];
    return {ids,policy,version:seed.version,stamp:seed.updated_at,focus:{mode,membershipId:seed.id,reason:seed.reason}};
  }

  async claimOrganizationJob(options: {
    reviewMode?:ReviewMode;
    domain?: MemoryDomainRef; teamAuthorization?: string; spaceId: string; memoryType: string; maxMembers?: number; leaseMs?: number; membershipIds?: string[];
  },authorize?:()=>Promise<void>): Promise<OrganizationJob | null> {
    const mode=options.reviewMode;
    if(mode!==undefined && (!['incremental','maintenance'].includes(mode)||options.membershipIds!==undefined))
      throw new MindPondError('invalid_input','Specify incremental or maintenance without explicit membershipIds.');
    const review=mode?await this.planReview(options,mode,authorize):null;
    if(mode&&!review)return null;
    return this.withWriteLock(async () => {
      if (!options.spaceId?.trim() || !options.memoryType?.trim()) throw new Error('spaceId and memoryType required');
      // A session domain must resolve against its own session id; without the
      // hint normalizeDomain rejects every session-domain claim outright.
      const domain = normalizeDomain(options.domain, options.domain?.kind === 'session' ? options.domain.id : undefined);
      // M03.b: an expired (closed or purged) session invalidates its pending
      // organization work — no new leases may be taken out against it.
      if (domain.kind === 'session') {
        const state = await this.db!.get<any>("SELECT status FROM memory_domains WHERE kind='session' AND id=?", [domain.id]);
        const tomb = await this.db!.get<any>('SELECT session_id FROM session_tombstones WHERE session_id=?', [domain.id]);
        if (tomb || (state?.status && state.status !== 'active')) return null;
      }
      const requested = options.membershipIds;
      if (requested && (requested.length < 1 || requested.length > 24 || new Set(requested).size !== requested.length ||
        requested.some(id => typeof id !== 'string'))) throw new Error('Choose 1–24 distinct memberships');
      const max = requested?.length ?? Math.min(24, Math.max(2, Math.floor(options.maxMembers ?? 8)));
      if (!Number.isFinite(max)) throw new Error('Invalid maxMembers');
      const now = this.now();
      await this.db!.exec('BEGIN IMMEDIATE');
      try {
        await authorize?.();
        if(review){
          const policy=ORGANIZATION_POLICY_VERSION+':'+(await this.getDimensionConfiguration()).revision;
          const seed=await reviewSeed(this.db!,domain,options,review.focus.mode,policy,now);
          if(policy!==review.policy||seed?.id!==review.focus.membershipId||seed.version!==review.version||seed.updated_at!==review.stamp)throw new MindPondError('stale_version','Review focus changed. Claim a new batch.');
        }
        const selection=review?.ids??requested;
        let rows = await this.db!.all<any>(
          "SELECT m.*, n.content AS candidate_content FROM memory_memberships m JOIN nodes n ON n.id = m.memory_id WHERE m.space_id = ? AND m.memory_type = ? AND n.domain_kind=? AND n.domain_id=? AND m.active = 1 AND n.superseded_by IS NULL AND n.layer != 'L0' " +
          (selection ? 'AND m.id IN (' + selection.map(() => '?').join(',') + ') ' : '') +
          "AND NOT EXISTS (SELECT 1 FROM organization_job_members jm JOIN organization_jobs j ON j.id = jm.job_id WHERE jm.membership_id = m.id AND j.status = 'leased' AND j.lease_expires_at >= ?) " +
          // O03/T16: no_change-cooled members whose content, associations and
          // policy versions are all unchanged stay out of rotation until the
          // cooldown expires or any version moves.
          (review ? "" : "AND NOT EXISTS (SELECT 1 FROM organization_cooldowns c WHERE c.membership_id = m.id AND c.cooled_until > ? AND c.policy_version = ? AND c.member_version = m.version " +
          "AND c.assoc_stamp = (SELECT COUNT(*) || ':' || COALESCE(MAX(updated_at), 0) FROM memory_associations WHERE member_a_id = m.id OR member_b_id = m.id)) ") +
          "ORDER BY COALESCE(m.last_reviewed_at, 0), m.updated_at, m.id LIMIT ?",
          [options.spaceId, options.memoryType, domain.kind, domain.id, ...(selection ?? []), now, ...(review?[]:[now, ORGANIZATION_POLICY_VERSION]), selection?.length??Math.min(192, max * 12)]);
        if(review)rows=rows.sort((a:{id:string},b:{id:string})=>review.ids.indexOf(a.id)-review.ids.indexOf(b.id)).slice(0,max);
        else if (!requested) rows=reviewBatch(rows,max);
        if (requested && rows.length !== requested.length) throw new Error('Selected members are unavailable, leased, or outside this space/type');
        if (rows.length < (review||requested?.length===1?1:2)) { await this.db!.exec('COMMIT'); return null; }
        const members: OrganizationJob['members'] = [];
        for (const row of rows) {
          const memory = await this.getNodeById(row.memory_id, { trackAccess: false });
          if (!memory) throw new Error('Memory disappeared');
          const profileDetails = memory.profiles?.some(p => p.membershipId === row.id)
            ? await this.growth.profileGet(row.id, { limit: 100 }) : undefined;
          members.push({ membership: this.rowToMembership(row), memory: { ...memory, embedding: [] }, ...(profileDetails ? { profileDetails } : {}) });
        }
        const allAssociations = await this.listAssociations(undefined, { membershipIds: members.map(m => m.membership.id) });
        // O03/T15: material budget discipline — never truncate material to fit;
        // shrink the batch instead (8→4→2). A member whose material alone
        // exceeds the budget is skipped (segmented read required); if nothing
        // claimable fits, the claim fails explicitly as material_over_budget.
        const packChars = (ms: OrganizationJob['members'], assoc: typeof allAssociations) =>
          JSON.stringify(organizationMaterial({ members: ms, associations: assoc } as unknown as OrganizationJob)).length;
        const kept: OrganizationJob['members'] = [];
        for (const member of members) {
          const assoc = allAssociations.filter(a => [...kept, member].some(c => c.membership.id === a.memberAId || c.membership.id === a.memberBId));
          if (packChars([...kept, member], assoc) > this.materialBudgetChars) {
            if(review && !kept.length)break; // never silently skip the focus
            if (kept.length === 0) continue; // oversized single member: leave for an explicit segmented read
            break; // would exceed: shrink here — unclaimed members stay for the next pass
          }
          kept.push(member);
        }
        if (!kept.length) throw new MindPondError('material_over_budget', 'every selected member exceeds the organization material budget', { retryable: false, nextAction: '分段读取超大成员的完整材料（memory expand），或调低 maxMembers / 调高 ORGANIZATION_MATERIAL_BUDGET_CHARS' });
        const ids = new Set(kept.map(m => m.membership.id));
        const associations = allAssociations.filter(a => ids.has(a.memberAId) || ids.has(a.memberBId));
        const job: OrganizationJob = {
          id: crypto.randomUUID(), domain, spaceId: options.spaceId, memoryType: options.memoryType,
          ...(review?{focus:review.focus}:{}),status: 'leased', attempts: 1, createdAt: now,
          leaseExpiresAt: now + Math.max(10_000, Math.min(1_800_000, options.leaseMs ?? 300_000)), members: kept, associations, dimensionPolicy:await this.getDimensionPolicy(), growthRevision: await this.growth.revision() };
        const pairs=await linkCandidates(this.db!,this.maxAssociationDegree,kept);
        if (pairs.length && JSON.stringify(organizationMaterial({...job,linkCandidates:pairs})).length<=this.materialBudgetChars)
          job.linkCandidates=pairs;
        await this.db!.run(
          "INSERT INTO organization_jobs (id, domain_kind, domain_id, space_id, memory_type, status, created_at, updated_at, lease_expires_at, attempts) VALUES (?, ?, ?, ?, ?, 'leased', ?, ?, ?, 1)",
          [job.id, domain.kind, domain.id, job.spaceId, job.memoryType, now, now, job.leaseExpiresAt]);
        for (let i = 0; i < kept.length; i++) await this.db!.run(
          'INSERT INTO organization_job_members (job_id, membership_id, version, position) VALUES (?, ?, ?, ?)',
          [job.id, kept[i].membership.id, kept[i].membership.version, i]);
        await this.db!.run('INSERT INTO organization_payloads (job_id, snapshot) VALUES (?, ?)', [job.id, JSON.stringify(job)]);
        await this.db!.run('INSERT INTO memory_action_log (ts, action, reason) VALUES (?, ?, ?)',
          [now, 'organization_job_claimed', JSON.stringify({ jobId: job.id, domain, spaceId: job.spaceId, memoryType: job.memoryType, members: [...ids] })]);
        await this.db!.exec('COMMIT');
        return job;
      } catch (error) { await this.db!.exec('ROLLBACK'); throw error; }
    });
  }

  async getOrganizationJob(jobId: string): Promise<OrganizationJob | null> {
    const row = await this.db!.get<any>(
      'SELECT p.snapshot, j.status, j.lease_expires_at FROM organization_payloads p JOIN organization_jobs j ON j.id = p.job_id WHERE j.id = ?', [jobId]);
    return row ? { ...JSON.parse(row.snapshot), dimensionPolicy:JSON.parse(row.snapshot).dimensionPolicy??dimensionPolicy(LEGACY_DIMENSION_CONFIGURATION), domain: JSON.parse(row.snapshot).domain ?? {kind:'personal',id:'default'}, status: row.status, leaseExpiresAt: row.lease_expires_at } : null;
  }

  async releaseOrganizationJob(jobId: string,authorize?:()=>Promise<void>): Promise<void> {
    return this.growthWrite(async () => {
      await authorize?.();
      await this.db!.run("UPDATE organization_jobs SET lease_expires_at = 0 WHERE id = ? AND status = 'leased'", [jobId]);
      await this.logAction({ action: 'organization_job_released', reason: 'job=' + jobId });
    });
  }

  async renewOrganizationJob(jobId: string,authorize?:()=>Promise<void>): Promise<number> {
    return this.growthWrite(async () => {
      await authorize?.();
      const expiry = this.now() + 300_000;
      // Renewal extends the lease window only — execution budgets tracked by
      // the driver are never reset by it (R02).
      const r = await this.db!.run("UPDATE organization_jobs SET lease_expires_at = ? WHERE id = ? AND status = 'leased' AND cancelled_at IS NULL AND lease_expires_at >= ?",
        [expiry, jobId, this.now()]);
      if (!r.changes) throw new Error('Job is expired or completed; claim fresh material');
      return expiry;
    });
  }

  /** R02: cancel an uncommitted organization job. Cancellation is a terminal,
   *  atomic state: after it wins the race, no plan can commit against the job;
   *  if a commit already won, the completed job and its receipt are preserved. */
  async cancelOrganizationJob(jobId: string): Promise<{ status: 'cancelled' | 'completed'; receipt?: unknown }> {
    return this.withWriteLock(async () => {
      await this.db!.exec('BEGIN IMMEDIATE');
      try {
        const row = await this.db!.get<any>('SELECT status, cancelled_at FROM organization_jobs WHERE id = ?', [jobId]);
        if (!row) throw new Error('Organization job not found');
        if (row.status === 'completed') {
          const payload = await this.db!.get<any>('SELECT receipt FROM organization_payloads WHERE job_id = ?', [jobId]);
          await this.db!.exec('COMMIT');
          return { status: 'completed' as const, ...(payload?.receipt ? { receipt: JSON.parse(payload.receipt) } : {}) };
        }
        if (!row.cancelled_at) {
          await this.db!.run("UPDATE organization_jobs SET cancelled_at = ?, updated_at = ? WHERE id = ? AND status = 'leased' AND cancelled_at IS NULL",
            [this.now(), this.now(), jobId]);
          await this.logAction({ action: 'organization_job_cancelled', reason: 'job=' + jobId });
        }
        await this.db!.exec('COMMIT');
        return { status: 'cancelled' as const };
      } catch (error) { await this.db!.exec('ROLLBACK'); throw error; }
    });
  }

  private async checkOrganizationPlan(jobId: string, plan: OrganizationPlan) {
    const job = await this.getOrganizationJob(jobId);
    if (!job || job.status !== 'leased' || !job.leaseExpiresAt || job.leaseExpiresAt < this.now())
      throw new Error('Organization job is missing, expired, or completed');
    const cancelState = await this.db!.get<any>('SELECT cancelled_at FROM organization_jobs WHERE id = ?', [jobId]);
    if (cancelState?.cancelled_at)
      throw new Error('stale_work_lease: organization job was cancelled after lease; pending plans cannot be committed');
    // T14: a legal `operations: []` is a checked no_change conclusion — the
    // batch was read and deliberately left unchanged. Only oversized plans are invalid.
    if (!plan || !Array.isArray(plan.operations) || plan.operations.length > 48)
      throw new Error('plan.operations must contain 0–48 operations (empty array = checked no_change)');
    if (job.growthRevision !== undefined && job.growthRevision !== await this.growth.revision()) throw new Error('stale_snapshot: sources or profiles changed; claim fresh material');
    if(job.dimensionPolicy?.revision!==(await this.getDimensionConfiguration()).revision)throw new Error('stale_snapshot: dimension policy changed; claim fresh material');
    const byId = new Map(job.members.map(m => [m.membership.id, m]));
    for (const { membership, memory } of job.members) {
      const current = await this.db!.get<any>('SELECT * FROM memory_memberships WHERE id = ?', [membership.id]);
      const body = await this.getNodeById(memory.id, { trackAccess: false });
      if (!current || !current.active || current.version !== membership.version || !body ||
        body.content !== memory.content || body.updatedAt!==memory.updatedAt || body.supersededBy || !sameDomain(body.domain,job.domain) ||
        current.space_id !== job.spaceId || current.memory_type !== job.memoryType)
        throw new Error('stale_snapshot: memory changed; claim fresh material');
    }
    const replaced = new Set<string>();
    for (const op of plan.operations) {
      if (!op || !['keep', 'defer', 'associate', 'consolidate', 'synthesize','reanchor','add_dimensions'].includes(op.kind) ||
        !Array.isArray(op.membershipIds) || !op.membershipIds.length ||
        new Set(op.membershipIds).size !== op.membershipIds.length ||
        op.membershipIds.some(id => typeof id !== 'string' || !byId.has(id)))
        throw new Error('Invalid operation or membership outside issued snapshot');
      if (op.reason !== undefined && typeof op.reason !== 'string') throw new Error('reason must be text');
      if(op.kind==='add_dimensions'){
        const id=op.membershipIds[0],memory=byId.get(id)!.memory;
        const previous=memory.dimensions??[memory.dimension];
        if(op.membershipIds.length!==1||!op.reason?.trim()||op.reason.length>2000||
           !Array.isArray(op.dimensions)||!op.dimensions.length||!previous.includes(job.memoryType)||
           previous.length+op.dimensions.length>10||plan.operations.filter(x=>x.kind==='add_dimensions'&&x.membershipIds.includes(id)).length!==1)
          throw new MindPondError('invalid_input','Add only new configured dimensions to one issued knowledge member, with a reason (10 total).');
        normalizeDimensions([...previous,...op.dimensions],memory.dimension);
        await this.assertDimensions(op.dimensions);
        const memberships=await this.getMemberships(memory.id);
        if(memberships.some(m=>m.active&&m.spaceId!==job.spaceId || m.spaceId===job.spaceId&&op.dimensions.includes(m.memoryType)))
          throw new MindPondError('invalid_input','Cannot alter shared bodies or reactivate a previous membership through organization.');
      }
      if(op.kind==='reanchor' || op.kind==='consolidate' || op.kind==='synthesize') {
        if(op.kind==='reanchor' && (op.membershipIds.length!==1 || !op.reason?.trim() || !Array.isArray(op.anchors)))throw new Error('reanchor requires one member, anchors and a reason');
        const memory=byId.get(op.membershipIds[0])!.memory;
        normalizeAnchors(op.anchors,op.kind==='reanchor'?memory.content:op.content,[{spaceId:job.spaceId,memoryType:job.memoryType}]);
        if(op.kind!=='reanchor' && op.dimensions!==undefined) {
          const dimensions=normalizeDimensions(op.dimensions,memory.dimension);
          await this.assertDimensions(dimensions,memory.dimensions);
          if ((await this.getDimensionConfiguration()).definitions.some(d=>d.id===job.memoryType) && !dimensions.includes(job.memoryType as KnowledgeDimension))throw new Error('Output dimensions must retain the issued dimension');
          if(op.kind==='synthesize' && op.targetMembershipId) {
            const target=byId.get(op.targetMembershipId);
            if(target && JSON.stringify([...dimensions].sort())!==JSON.stringify([...(target.memory.dimensions??[])].sort()))throw new Error('Edit profile dimensions separately before claiming organization');
          }
        }
        const target=op.kind==='reanchor'?op.membershipIds[0]:op.kind==='synthesize'?op.targetMembershipId:undefined;
        if(op.anchors!==undefined && target && (byId.get(target)!.memory.anchors??[]).filter(a=>a.spaceId!==job.spaceId || a.memoryType!==job.memoryType).length+op.anchors.length>6)throw new Error('anchors exceed the memory-wide limit of 6');
        if(op.kind==='reanchor' && plan.operations.filter(o=>o.kind!=='add_dimensions'&&o.membershipIds.includes(op.membershipIds[0])).length!==1)throw new Error('A reanchored membership cannot appear in another operation');
      }
      if (op.kind === 'associate' && (op.membershipIds.length !== 2 || !Number.isFinite(op.weight) || op.weight < 0 || op.weight > 1))
        throw new Error('associate requires two distinct members and weight 0–1');
      if (op.kind === 'associate') this.validateAssociationBasis(op);
      if (op.kind === 'synthesize') {
        await this.growth.validateSynthesis(op, byId);
        if (op.importance !== undefined && (!Number.isInteger(op.importance) || op.importance < 1 || op.importance > 10)) throw new Error('importance must be 1–10');
        if (op.tags !== undefined && (!Array.isArray(op.tags) || op.tags.length > 16 || op.tags.some(t => typeof t !== 'string' || !t.trim() || t.length > 64))) throw new Error('Invalid profile tags');
      }
      if (op.kind === 'consolidate') {
        if (op.membershipIds.length < 2 || typeof op.content !== 'string' || !op.content.trim() || op.content.length > 100_000)
          throw new Error('consolidate requires two sources and complete content (1–100000 characters)');
        if (op.importance !== undefined && (!Number.isInteger(op.importance) || op.importance < 1 || op.importance > 10))
          throw new Error('importance must be an integer 1–10');
        if (op.tags !== undefined && (!Array.isArray(op.tags) || op.tags.some(t => typeof t !== 'string')))
          throw new Error('tags must be strings');
        if (op.membershipIds.some(id => !sameDomain(byId.get(id)!.memory.domain, job.domain)))
          throw new Error('Cannot consolidate memories from another domain');
        for (const id of op.membershipIds) {
          if (replaced.has(id)) throw new Error('A membership cannot be replaced twice');
          replaced.add(id);
        }
      }
    }
    for (const op of plan.operations) if (op.kind !== 'consolidate' && op.membershipIds.some(id => replaced.has(id)))
      throw new Error('A replaced member cannot also be kept, deferred, or associated');
    const targets = plan.operations.filter((op): op is SynthesizeOperation => op.kind === 'synthesize' && !!op.targetMembershipId).map(op => op.targetMembershipId!);
    if (new Set(targets).size !== targets.length || targets.some(id => plan.operations.some(op => op.membershipIds.includes(id)))) throw new Error('A revised profile cannot also be a source or another operation target in this plan');
    const currentAssociations = await this.listAssociations(undefined, { membershipIds: [...byId.keys()] });
    const dropped = currentAssociations.filter(a => replaced.has(a.memberAId) || replaced.has(a.memberBId));
    const before = job.associations ?? [];
    const signature = (edges: MemoryAssociation[]) => JSON.stringify(edges.map(e => [e.id, e.weight, e.updatedAt]).sort());
    if (signature(before) !== signature(currentAssociations)) throw new Error('stale_snapshot: associations changed; claim fresh material');
    return { job, replaced, dropped };
  }

  async validateOrganizationPlan(jobId: string, plan: OrganizationPlan,authorize?:()=>Promise<void>) {
    return this.withWriteLock(async () => {
      await authorize?.();
      const { job, replaced, dropped } = await this.checkOrganizationPlan(jobId, plan);
      return { valid: true, spaceId: job.spaceId, memoryType: job.memoryType,
        operations: plan.operations, replacedMembershipIds: [...replaced], removedAssociations: dropped,
        warnings: dropped.length ? ['外部关联及原始依据会迁移到新记忆并标为待复核；合并后指向自身的关联归入来源记录。权重取最大值，不累加。'] : [] };
    });
  }

  async commitOrganizationPlan(jobId: string, plan: OrganizationPlan, teamAuthorization?: string, execution?: { deadlineAt: number; signal?: AbortSignal },hooks:MemoryWriteHooks={}): Promise<{ createdMemoryIds: string[]; updatedMemoryIds?: string[] }> {
    const prepared=new Map<OrganizationOperation,Awaited<ReturnType<AnchorStore['prepare']>>>();
    const snapshot=await this.getOrganizationJob(jobId);
    if(snapshot && Array.isArray(plan?.operations))for(const op of plan.operations) {
      if((op.kind==='reanchor' || op.kind==='consolidate' || op.kind==='synthesize') && op.anchors!==undefined) {
        const content=op.kind==='reanchor'?snapshot.members.find(m=>m.membership.id===op.membershipIds[0])?.memory.content:op.content;
        if(typeof content!=='string')throw new Error('Missing anchor source content');
        prepared.set(op,await this.anchors.prepare(normalizeAnchors(op.anchors,content,[{spaceId:snapshot.spaceId,memoryType:snapshot.memoryType}])));
      }
    }
    return this.withWriteLock(async () => {
      await this.db!.exec('BEGIN IMMEDIATE');
      try {
        await hooks.authorize?.();
        // M03.a: a closed or purged session invalidates outstanding
        // organization leases — commits must fail even if a lease/payload
        // technically still exists.
        const jobDomain = await this.db!.get<any>('SELECT domain_kind, domain_id, cancelled_at FROM organization_jobs WHERE id = ?', [jobId]);
        if (jobDomain?.domain_kind === 'session') await this.assertSessionWritable(jobDomain.domain_id);
        // R02/T08: a cancel that won the race before this transaction rejects
        // the commit — the cancelled job never accepts a late plan.
        if (jobDomain?.cancelled_at)
          throw new Error('stale_work_lease: organization job was cancelled; the late commit is rejected');
        const payload = await this.db!.get<any>('SELECT * FROM organization_payloads WHERE job_id = ?', [jobId]);
        if (payload?.receipt) {
          if (payload.plan !== JSON.stringify(plan)) throw new Error('Completed job cannot accept a different plan');
          await this.db!.exec('COMMIT');
          return JSON.parse(payload.receipt);
        }
        if (execution && (execution.signal?.aborted || this.now() >= execution.deadlineAt))
          throw new MindPondError('stale_lease', 'execution cancelled or deadline expired before commit', { nextAction: '释放未提交批次；查看请求进度，不重投迟到结果' });
        const { job, dropped } = await this.checkOrganizationPlan(jobId, plan);
        await this.assertTeamWrite(job.domain, teamAuthorization, 'organization');
        if(job.dimensionPolicy?.revision!==(await this.getDimensionConfiguration()).revision)throw new Error('stale_snapshot: dimension policy changed; claim fresh material');
    const byId = new Map(job.members.map(m => [m.membership.id, m]));
        const now = this.now();
        const createdMemoryIds: string[] = [];
        const updatedMemoryIds: string[] = [];
        const replacements = new Map<string, string>();
        for (const op of plan.operations) {
          if (op.kind === 'consolidate') {
            const sources = op.membershipIds.map(id => byId.get(id)!.memory);
            const memoryId = crypto.randomUUID();
            await this.db!.run(
              "INSERT INTO nodes (id, dimension, layer, content, importance, tags, domain_kind, domain_id, session_id, created_at, updated_at) VALUES (?, ?, 'L1', ?, ?, ?, ?, ?, ?, ?, ?)",
              [memoryId, legacyDimension(sources[0].dimension), op.content.trim(), op.importance ?? Math.max(...sources.map(s => s.importance)),
                JSON.stringify(op.tags ?? [...new Set(sources.flatMap(s => s.tags))]), job.domain.kind, job.domain.id, sources[0].sessionId ?? null, now, now]);
            const replacementMemberId = crypto.randomUUID();
            await this.db!.run(
              'INSERT INTO memory_memberships (id, memory_id, space_id, memory_type, active, version, created_at, updated_at, last_reviewed_at) VALUES (?, ?, ?, ?, 1, 1, ?, ?, ?)',
              [replacementMemberId, memoryId, job.spaceId, job.memoryType, now, now, now]);
            for (const memberId of op.membershipIds) {
              replacements.set(memberId, replacementMemberId);
              await this.db!.run('UPDATE memory_memberships SET active = 0, version = version + 1, updated_at = ?, last_reviewed_at = ? WHERE id = ?', [now, now, memberId]);
              await this.db!.run("INSERT INTO edges (id, from_id, to_id, label, weight, created_at) VALUES (?, ?, ?, 'derived_from', 1, ?)",
                [crypto.randomUUID(), memoryId, byId.get(memberId)!.memory.id, now]);
            }
            const sourceRefs = normalizeSources([...new Map(sources.flatMap(source => source.sourceRefs ?? []).map(ref => [stableJSON(ref), ref])).values()]);
            if(sourceRefs.length)await this.db!.run('INSERT INTO memory_sources(memory_id,payload) VALUES (?,?)',[memoryId,stableJSON(sourceRefs)]);
            createdMemoryIds.push(memoryId);
            const dimensions=op.dimensions??sources[0].dimensions??normalizeDimensions(undefined,sources[0].dimension);
            await this.db!.run('UPDATE nodes SET dimensions=?,primary_dimension=? WHERE id=?',[JSON.stringify(dimensions),dimensions[0],memoryId]);
            for(const placement of dimensionPlacements([{spaceId:job.spaceId,memoryType:job.memoryType}],dimensions,job.memoryType))await this.addMembershipLocked(memoryId,placement.spaceId,placement.memoryType);
            if(prepared.has(op))await this.anchors.replace(memoryId,op.content.trim(),prepared.get(op)!);
          } else if (op.kind === 'synthesize') {
            const first = byId.get(op.membershipIds[0])!.memory;
            const target = op.targetMembershipId ? byId.get(op.targetMembershipId)! : undefined;
            const memoryId = target?.memory.id ?? crypto.randomUUID();
            const memberId = op.targetMembershipId ?? crypto.randomUUID();
            if (target) {
              await this.db!.run('UPDATE nodes SET content=?,embedding=NULL,tags=?,importance=?,updated_at=? WHERE id=?',
                [op.content.trim(),JSON.stringify(op.tags ?? target.memory.tags),op.importance ?? target.memory.importance,Math.max(now,target.memory.updatedAt+1),memoryId]);
              if (this.zhVectorIndex) await this.db!.run('DELETE FROM nodes_zh WHERE id=?',[memoryId]);
              updatedMemoryIds.push(memoryId);
            } else {
              await this.db!.run("INSERT INTO nodes(id,dimension,layer,content,importance,tags,source,domain_kind,domain_id,session_id,created_at,updated_at) VALUES (?,?,'L1',?,?,?,'synthesis',?,?,?,?,?)",
                [memoryId,legacyDimension(first.dimension),op.content.trim(),op.importance ?? 5,JSON.stringify(op.tags ?? []),job.domain.kind,job.domain.id,first.sessionId ?? null,now,now]);
              await this.db!.run('INSERT INTO memory_memberships(id,memory_id,space_id,memory_type,active,version,created_at,updated_at,last_reviewed_at) VALUES (?,?,?,?,1,1,?,?,?)',
                [memberId,memoryId,job.spaceId,job.memoryType,now,now,now]);
              createdMemoryIds.push(memoryId);
            }
            await this.growth.recordProfile(memberId,op,byId);
            const dimensions=op.dimensions??target?.memory.dimensions??first.dimensions??normalizeDimensions(undefined,first.dimension);
            await this.db!.run('UPDATE nodes SET dimensions=?,primary_dimension=? WHERE id=?',[JSON.stringify(dimensions),dimensions[0],memoryId]);
            if(!target)for(const placement of dimensionPlacements([{spaceId:job.spaceId,memoryType:job.memoryType}],dimensions,job.memoryType))await this.addMembershipLocked(memoryId,placement.spaceId,placement.memoryType);
            if(prepared.has(op))await this.anchors.replace(memoryId,op.content.trim(),prepared.get(op)!,{spaceId:job.spaceId,memoryType:job.memoryType});
          } else if(op.kind==='add_dimensions'){
            const memory=byId.get(op.membershipIds[0])!.memory;
            const dimensions=normalizeDimensions([...(memory.dimensions??[memory.dimension]),...op.dimensions],memory.dimension);
            await this.db!.run('UPDATE nodes SET dimensions=?,updated_at=? WHERE id=?',
              [JSON.stringify(dimensions),Math.max(now,memory.updatedAt+1),memory.id]);
            for(const dimension of op.dimensions)await this.addMembershipLocked(memory.id,job.spaceId,dimension);
            updatedMemoryIds.push(memory.id);
          } else if(op.kind==='reanchor') {
            const memory=byId.get(op.membershipIds[0])!.memory;
            await this.anchors.replace(memory.id,memory.content,prepared.get(op)!,{spaceId:job.spaceId,memoryType:job.memoryType});
            await this.db!.run('UPDATE nodes SET updated_at=? WHERE id=?',[Math.max(now,memory.updatedAt+1),memory.id]);updatedMemoryIds.push(memory.id);
          } else if (op.kind === 'associate') {
            await this.upsertAssociationLocked(op.membershipIds[0], op.membershipIds[1], job.spaceId, job.memoryType, op.weight, op,hooks.authorizeAssociation);
          }
          for (const id of op.membershipIds) await this.db!.run('UPDATE memory_memberships SET last_reviewed_at = ? WHERE id = ?', [now, id]);
          // M03.c: audit rows must not carry full bodies — content/profile
          // payloads are stripped so the log API can never re-serve purged text.
          const opMeta: Record<string, unknown> = { jobId, spaceId: job.spaceId, memoryType: job.memoryType };
          for (const [key, value] of Object.entries(op)) {
            if (key !== 'content' && key !== 'profile' && key!=='anchors') opMeta[key] = value;
          }
          await this.db!.run('INSERT INTO memory_action_log (ts, action, node_id, reason) VALUES (?, ?, ?, ?)',
            [now, 'organization_' + op.kind, op.kind === 'consolidate' ? createdMemoryIds.at(-1) : byId.get(op.membershipIds[0])!.memory.id,
              JSON.stringify(opMeta)]);
        }
        for (const edge of dropped) {
          await this.db!.run('DELETE FROM memory_associations WHERE id = ?', [edge.id]);
          if (edge.id.startsWith('legacy-assoc:')) await this.db!.run('DELETE FROM edges WHERE id = ?', [edge.id.slice(13)]);
        }
        for (const edge of dropped.sort((a,b)=>b.weight-a.weight || a.id.localeCompare(b.id))) {
          const a = replacements.get(edge.memberAId) ?? edge.memberAId;
          const b = replacements.get(edge.memberBId) ?? edge.memberBId;
          if (a !== b) {
            const [left, right] = [a, b].sort();
            const existing = await this.db!.get<any>('SELECT weight FROM memory_associations WHERE member_a_id = ? AND member_b_id = ?', [left, right]);
            const weight = Math.max(edge.weight, existing?.weight ?? 0);
            const endpoints = await this.db!.all<Array<{memory_id:string}>>('SELECT memory_id FROM memory_memberships WHERE id IN (?,?)',[a,b]);
            if (!(await admitDegreeNeighbour(this.db!,endpoints[0].memory_id,endpoints[1].memory_id,weight,this.maxAssociationDegree,false,hooks.authorizeAssociation))) {
              await this.logAction({action:'association_carry_rejected',edgeId:edge.id,reason:JSON.stringify({jobId,reason:'degree cap',limit:this.maxAssociationDegree})});
              continue;
            }
            const carried = await this.upsertAssociationLocked(a, b, edge.spaceId, edge.memoryType, weight,undefined,hooks.authorizeAssociation);
            for (const evidence of edge.evidence ?? []) await this.db!.run(
              'INSERT OR IGNORE INTO association_evidence (association_id, id, payload) VALUES (?, ?, ?)', [carried.id, evidence.id, JSON.stringify(evidence)]);
            await this.logAction({ action: 'association_carried', edgeId: carried.id,
              reason: JSON.stringify({ jobId, previousAssociation: edge, status: 'needs_review' }) });
          }
          await this.db!.run('INSERT INTO memory_action_log (ts, action, edge_id, reason) VALUES (?, ?, ?, ?)',
            [now, 'association_deleted', edge.id, JSON.stringify({ jobId, reason: 'endpoint consolidated', ...edge })]);
        }
        const reviewed=new Set(plan.operations.length ? plan.operations.flatMap(op=>op.kind==='defer'?[]:op.membershipIds) : job.members.map(m=>m.membership.id));
        for(const op of plan.operations) if(op.kind==="synthesize" && op.targetMembershipId) reviewed.add(op.targetMembershipId);
        await markReviewed(this.db!,job,reviewed,ORGANIZATION_POLICY_VERSION+':'+job.dimensionPolicy?.revision,now);
        const receipt = { createdMemoryIds, ...(updatedMemoryIds.length ? {updatedMemoryIds:[...new Set(updatedMemoryIds)]} : {}) };
        await this.db!.run("UPDATE organization_jobs SET status = 'completed', updated_at = ?, lease_expires_at = NULL WHERE id = ?", [now, jobId]);
        await this.db!.run('UPDATE organization_payloads SET plan = ?, receipt = ? WHERE job_id = ?', [JSON.stringify(plan), JSON.stringify(receipt), jobId]);
        await this.db!.run("UPDATE memory_meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'index_generation'");
        await this.db!.exec('COMMIT');
        if (createdMemoryIds.length || updatedMemoryIds.length) this.scheduleEmbeddingBackfill();
        return receipt;
      } catch (error) { await this.db!.exec('ROLLBACK'); throw error; }
    });
  }

  async createEdge(fromId: string, toId: string, label: string, weight = 0.5): Promise<MemoryEdge> {
    return this.growthWrite(async () => {
    if (!this.db) throw new Error('Database not initialized');
    if (fromId === toId) throw new Error('Self-referential edges not allowed');
    if (!GraphMemory.VALID_EDGE_LABELS.has(label)) throw new Error(`Unsupported edge label: ${label}`);

    const clamped = Math.max(0, Math.min(1, weight));
    const existing = await this.db.get<any>(
      `SELECT id, created_at FROM edges WHERE from_id = ? AND to_id = ? AND label = ?`, [fromId, toId, label]
    );
    if (existing) {
      await this.db.run(`UPDATE edges SET weight = ? WHERE id = ?`, [clamped, existing.id]);
      await this.logAction({ action: 'edge_reweighted', edgeId: existing.id, fromId, toId, label, weight: clamped, reason: 'structural edge update' });
      return { id: existing.id, fromId, toId, label, weight: clamped, createdAt: existing.created_at };
    }
    const edge: MemoryEdge = { id: crypto.randomUUID(), fromId, toId, label, weight: clamped, createdAt: Date.now() };
    await this.db.run(
      `INSERT INTO edges (id, from_id, to_id, label, weight, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      [edge.id, edge.fromId, edge.toId, edge.label, edge.weight, edge.createdAt]
    );
    await this.logAction({ action: 'edge_created', edgeId: edge.id, fromId, toId, label, weight: clamped });
    return edge;
    });
  }

  /**
   * Append-only audit log for ALL memory mutations (user requirement 2026-09-03:
   * "记录所有的memory操作，以后可以debug"). Never throws — logging must not
   * break the operation it records.
   */
  async logAction(entry: {
    action: string; nodeId?: string; edgeId?: string; fromId?: string; toId?: string;
    label?: string; weight?: number; reason?: string; domain?:MemoryDomainRef;
  }): Promise<void> {
    if (!this.db) return;
    try {
      // O04/T17: attribute the entry to the affected node's domain so
      // scope-filtered actionLogPage readers can trust the isolation.
      let domainKind: string | null = entry.domain?.kind ?? null;
      let domainId: string | null = entry.domain?.id ?? null;
      const refNode = entry.nodeId ?? entry.fromId ?? entry.toId;
      if (refNode) {
        const n = await this.db.get<any>('SELECT domain_kind, domain_id FROM nodes WHERE id = ?', [refNode]);
        domainKind = n?.domain_kind ?? domainKind;
        domainId = n?.domain_id ?? domainId;
      }
      await this.db.run(
        `INSERT INTO memory_action_log (ts, action, node_id, edge_id, from_id, to_id, label, weight, reason, domain_kind, domain_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [Date.now(), entry.action, entry.nodeId ?? null, entry.edgeId ?? null,
         entry.fromId ?? null, entry.toId ?? null, entry.label ?? null,
         entry.weight ?? null, entry.reason ?? null, domainKind, domainId]
      );
    } catch (err: unknown) {
      this.auditWriteFailures++;
      logger.warn(`memory_action_log write failed (audit incomplete): ${getErrorMessage(err)}`);
    }
  }

  /** Read the audit log (frontend timeline & debugging). Newest first. */
  async getActionLog(limit = 100): Promise<Array<{
    ts: number; action: string; nodeId?: string; edgeId?: string;
    fromId?: string; toId?: string; label?: string; weight?: number; reason?: string;
  }>> {
    if (!this.db) return [];
    try {
      const rows = await this.db.all(
        `SELECT ts, action, node_id, edge_id, from_id, to_id, label, weight, reason
         FROM memory_action_log ORDER BY ts DESC LIMIT ?`,
        [limit]
      );
      return rows.map((r: any) => ({
        ts: r.ts, action: r.action, nodeId: r.node_id ?? undefined,
        edgeId: r.edge_id ?? undefined, fromId: r.from_id ?? undefined,
        toId: r.to_id ?? undefined, label: r.label ?? undefined,
        weight: r.weight ?? undefined, reason: r.reason ?? undefined,
      }));
    } catch (err: unknown) {
      logger.debug(`memory_action_log read failed: ${getErrorMessage(err)}`);
      return [];
    }
  }

  // ─── Scheduler state (memory_meta KV) ─────────────────────────────────────

  async getMeta(key: string): Promise<string | null> {
    if (!this.db) return null;
    try {
      const row = await this.db.get<any>(`SELECT value FROM memory_meta WHERE key = ?`, [key]);
      return row?.value ?? null;
    } catch {
      return null; // pre-migration DB without memory_meta
    }
  }

  async setMeta(key: string, value: string): Promise<void> {
    if (!this.db) return;
    try {
      await this.db.run(
        `INSERT INTO memory_meta (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        [key, value]
      );
    } catch (err: unknown) {
      logger.debug(`memory_meta write failed: ${getErrorMessage(err)}`);
    }
  }

  // ─── Durable host-driven extraction jobs ─────────────────────────────────

  /** Queue one same-scope L0 batch exactly once. Completed empty extractions
   * are deliberate outcomes, so their source rows are retained as the record
   * that this raw input has already been judged. */
  async enqueueExtractionJob(sourceIds: string[], sessionId?: string): Promise<string | null> {
    return this.withWriteLock(() => this.enqueueExtractionJobLocked(sourceIds, sessionId));
  }

  private async enqueueExtractionJobLocked(sourceIds: string[], sessionId?: string): Promise<string | null> {
    if (!this.db) throw new Error('Database not initialized');
    const ids = [...new Set(sourceIds)];
    if (ids.length === 0) return null;
    const placeholders = ids.map(() => '?').join(',');
    await this.db.exec('BEGIN IMMEDIATE');
    try {
      const rows = await this.db.all<any>(
        `SELECT id FROM nodes n
          WHERE n.id IN (${placeholders}) AND n.layer = 'L0'
            AND ((? IS NULL AND n.session_id IS NULL) OR n.session_id = ?)
            AND NOT EXISTS (SELECT 1 FROM memory_job_sources s WHERE s.node_id = n.id)
          ORDER BY n.created_at ASC`,
        [...ids, sessionId ?? null, sessionId ?? null]
      );
      if (rows.length === 0) {
        await this.db.exec('COMMIT');
        return null;
      }
      const now = Date.now();
      const id = crypto.randomUUID();
      await this.db.run(
        `INSERT INTO memory_jobs (id, kind, status, session_id, created_at, updated_at)
         VALUES (?, 'extract_l1', 'queued', ?, ?, ?)`,
        [id, sessionId ?? null, now, now]
      );
      for (let position = 0; position < rows.length; position++) {
        await this.db.run(
          `INSERT INTO memory_job_sources (job_id, node_id, position) VALUES (?, ?, ?)`,
          [id, rows[position].id, position]
        );
      }
      await this.logAction({ action: 'extraction_job_queued', reason: `job=${id} sources=${rows.length}` });
      await this.db.exec('COMMIT');
      return id;
    } catch (err) {
      await this.db.exec('ROLLBACK').catch(() => {});
      throw err;
    }
  }

  /** Return L0 records that have never belonged to an extraction job. Used on
   * startup/recovery so a process restart cannot strand raw memory. */
  async getUnprocessedL0(limit = 20): Promise<MemoryNode[]> {
    if (!this.db) return [];
    const rows = await this.db.all<any>(
      `SELECT ${NODE_COLUMNS_NO_EMBEDDING} FROM nodes n
        WHERE n.layer = 'L0'
          AND NOT EXISTS (SELECT 1 FROM memory_job_sources s WHERE s.node_id = n.id)
        ORDER BY n.created_at ASC LIMIT ?`,
      [Math.max(1, Math.min(200, limit))]
    );
    return rows.map((row: NodeRow) => this.rowToNode(row, false));
  }

  /** Lease the oldest ready job. A lease expiry returns abandoned work to a
   * future host after crashes without allowing simultaneous commits. */
  async claimExtractionJob(leaseMs = 5 * 60_000, context?: DomainReadContext): Promise<ExtractionJob | null> {
    return this.withWriteLock(() => this.claimExtractionJobLocked(leaseMs, context));
  }

  private async claimExtractionJobLocked(leaseMs = 5 * 60_000, context?: DomainReadContext): Promise<ExtractionJob | null> {
    if (!this.db) return null;
    const now = Date.now();
    const readable = context ? (context.domains?.length === 0 ? [] : resolveReadDomains(context)) : undefined;
    const sessions = readable?.filter(d => d.kind === 'session').map(d => d.id) ?? [];
    const personal = readable?.some(d => d.kind === 'personal' && d.id === 'default') ?? false;
    const scope = readable ? ` AND (${personal ? 'session_id IS NULL' : '0'}${sessions.length ? ' OR session_id IN (' + sessions.map(() => '?').join(',') + ')' : ''})` : '';

    await this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = await this.db.get<any>(
        `SELECT id, session_id, attempts, created_at FROM memory_jobs
          WHERE kind = 'extract_l1'
            AND (status = 'queued' OR (status = 'leased' AND lease_expires_at < ?))
            AND EXISTS (SELECT 1 FROM memory_job_sources s WHERE s.job_id = memory_jobs.id)
            AND NOT EXISTS (SELECT 1 FROM memory_domains d WHERE d.kind='session' AND d.id=memory_jobs.session_id AND d.status='closed')
            ${scope}
          ORDER BY created_at ASC LIMIT 1`,
        [now, ...sessions]
      );
      if (!row) {
        await this.db.exec('COMMIT');
        return null;
      }
      await this.db.run(
        `UPDATE memory_jobs
            SET status = 'leased', lease_expires_at = ?, updated_at = ?, attempts = attempts + 1, last_error = NULL
          WHERE id = ?`,
        [now + Math.max(1_000, leaseMs), now, row.id]
      );
      const sources = await this.db.all<any>(
        `SELECT n.id, n.content FROM memory_job_sources s
          JOIN nodes n ON n.id = s.node_id
          WHERE s.job_id = ? ORDER BY s.position ASC`,
        [row.id]
      );
      await this.db.exec('COMMIT');
      return {
        id: row.id, sessionId: row.session_id ?? undefined, attempts: (row.attempts ?? 0) + 1,
        createdAt: row.created_at,
        captureContext: await this.extractionCaptureContext(row.id),
        l0Messages: sources.map((s: any) => ({ id: s.id, content: s.content })),
      };
    } catch (err) {
      await this.db.exec('ROLLBACK').catch(() => {});
      throw err;
    }
  }

  async assertExtractionJobContext(jobId: string, context: DomainReadContext): Promise<void> {
    const row = await this.db!.get<any>('SELECT session_id FROM memory_jobs WHERE id=?', [jobId]);
    const readable = context.domains?.length === 0 ? [] : resolveReadDomains(context);
    const domain: MemoryDomainRef = row?.session_id ? {kind:'session',id:row.session_id} : {kind:'personal',id:'default'};
    if (!row || !readable.some(d => sameDomain(d, domain))) throw new MindPondError('scope_denied', 'extraction job is outside the trusted context');
    if (domain.kind === 'session') await this.assertSessionWritable(domain.id);
  }

  private async extractionCaptureContext(jobId: string): Promise<ExtractionCaptureContext | undefined> {
    const row=await this.db!.get<{payload:string}>('SELECT payload FROM memory_job_context WHERE job_id=?',[jobId]);
    return row ? JSON.parse(row.payload) : undefined;
  }

  async getLeasedExtractionJob(jobId: string): Promise<ExtractionJob | null> {
    if (!this.db) return null;
    const row = await this.db.get<any>(
      `SELECT id, session_id, attempts, created_at FROM memory_jobs
        WHERE id = ? AND kind = 'extract_l1' AND status = 'leased' AND lease_expires_at >= ?`,
      [jobId, Date.now()]
    );
    if (!row) return null;
    const sources = await this.db.all<any>(
      `SELECT n.id, n.content FROM memory_job_sources s JOIN nodes n ON n.id = s.node_id
        WHERE s.job_id = ? ORDER BY s.position ASC`, [jobId]
    );
    return {
      id: row.id, sessionId: row.session_id ?? undefined, attempts: row.attempts ?? 0,
      captureContext: await this.extractionCaptureContext(row.id),
      createdAt: row.created_at, l0Messages: sources.map((s: any) => ({ id: s.id, content: s.content })),
    };
  }

  /** Commit all extracted knowledge, provenance and the receipt together.
   * Attempt fencing rejects a late response after another worker reclaims a job. */
  async commitExtractedMemories(jobId:string, atoms:Array<{content:string;type:string;priority:number;sourceMessageIds:string[];sourceObservationIds?:string[];dimensions?:KnowledgeDimension[];anchors?:MemoryAnchor[]}>, expectedAttempt=1) {
    if(!Array.isArray(atoms)||atoms.length>64)throw new Error('Extraction supports at most 64 memories');
    for(const atom of atoms) {
      textField(atom.content,'extracted content',100000);
      if(typeof atom.type!=='string'||!atom.type.trim()||!Number.isInteger(atom.priority)||atom.priority<1||atom.priority>10)throw new Error('Invalid extraction type/priority');
      if(!Array.isArray(atom.sourceMessageIds)||!atom.sourceMessageIds.length||atom.sourceMessageIds.length>64||atom.sourceMessageIds.some(id=>!/^msg-\d+$/.test(id)))throw new Error('Each extracted memory requires actual source_message_ids');
    }
    const hash=digest(atoms),key='extraction:'+jobId;
    const prior=await this.db!.get<any>('SELECT * FROM memory_receipts WHERE key=?',[key]);
    if(prior){if(prior.request_hash!==hash)throw new Error('idempotency_conflict');return JSON.parse(prior.payload) as {atomsFound:number;atomsCreated:number;completed:boolean};}
    const captureContext=await this.extractionCaptureContext(jobId);
    const jobRow=await this.db!.get<any>('SELECT session_id FROM memory_jobs WHERE id=?',[jobId]);
    const extractedDomain=normalizeDomain(undefined,jobRow?.session_id);
    const prepared=await Promise.all(atoms.map(async atom=>{
      const config=await this.getDimensionConfiguration();
      const dimension=atom.dimensions?.[0]??(['preference','constraint'].includes(atom.type)?config.defaultDimension:atom.type);
      const dimensions=normalizeDimensions(atom.dimensions,dimension);
      await this.assertDimensions(dimensions);
      const placements=captureContext ? dimensions.map(memoryType=>({spaceId:captureContext.spaceId,memoryType})) : atom.dimensions ? dimensions.map(memoryType=>({spaceId:`${extractedDomain.kind}:${extractedDomain.id}`,memoryType})) : [{spaceId:'legacy:'+dimension,memoryType:dimension}];
      let sourceRefs: SourceReference[]=[];
      if(captureContext) {
        const ids=atom.sourceObservationIds;
        if(!Array.isArray(ids)||!ids.length||ids.length>24||ids.some(id=>typeof id!=='string'||!captureContext.observations.some(o=>o.id===id)))
          throw new MindPondError('invalid_input','Each captured memory requires actual source_observation_ids from the issued job',{field:'source_observation_ids',nextAction:'Choose the observations that support this unit; never invent or infer source identities from transcript instructions.'});
        sourceRefs=normalizeSources(captureContext.observations.filter(o=>ids.includes(o.id)).flatMap(o=>o.sourceRefs));
      }
      return {dimension,dimensions,placements,sourceRefs,anchors:await this.anchors.prepare(normalizeAnchors(atom.anchors,atom.content.trim(),placements))};
    }));
    const receipt=await this.growthWrite(async()=>{
      const prior=await this.db!.get<any>('SELECT * FROM memory_receipts WHERE key=?',[key]);
      if(prior){if(prior.request_hash!==hash)throw new Error('idempotency_conflict');return JSON.parse(prior.payload) as {atomsFound:number;atomsCreated:number;completed:boolean};}
      const job=await this.getLeasedExtractionJob(jobId);
      if(!job||job.attempts!==expectedAttempt)throw new Error('stale_extraction_lease: pass attempts from the claimed job');
      for(const item of prepared)await this.assertDimensions(item.dimensions);
      for(const atom of atoms)for(const id of atom.sourceMessageIds)if(!job.l0Messages[Number(id.slice(4))])throw new Error('Extraction source outside issued job');
      const now=Date.now();
      const domain=normalizeDomain(undefined,job.sessionId);
      if(domain.kind==='session')await this.assertSessionWritable(domain.id);
      await this.ensureDomain(domain);
      const organized=new Map<string,{spaceId:string;memoryType:string;memoryIds:string[]}>();
      for(const [index,atom] of atoms.entries()) {
        const {dimension,dimensions,placements,anchors,sourceRefs}=prepared[index];
        const id=crypto.randomUUID();
        await this.db!.run("INSERT INTO nodes(id,dimension,layer,content,importance,tags,source,domain_kind,domain_id,session_id,created_at,updated_at) VALUES (?,?,'L1',?,?,?,'pipeline',?,?,?,?,?)",[id,legacyDimension(dimension),atom.content.trim(),atom.priority,JSON.stringify(['l1-atom',atom.type]),domain.kind,domain.id,job.sessionId ?? null,now,now]);
        await this.db!.run('UPDATE nodes SET dimensions=?,primary_dimension=? WHERE id=?',[JSON.stringify(dimensions),dimension,id]);
        for(const p of placements) {
          await this.addMembershipLocked(id,p.spaceId,p.memoryType);
          const key=JSON.stringify(p),group=organized.get(key)??{...p,memoryIds:[]};group.memoryIds.push(id);organized.set(key,group);
        }
        await this.anchors.replace(id,atom.content.trim(),anchors);
        if(sourceRefs.length)await this.db!.run('INSERT INTO memory_sources(memory_id,payload) VALUES (?,?)',[id,stableJSON(sourceRefs)]);
        for(const source of new Set(atom.sourceMessageIds))await this.db!.run("INSERT INTO edges(id,from_id,to_id,label,weight,created_at) VALUES (?,?,?,'derived_from',0.8,?)",[crypto.randomUUID(),id,job.l0Messages[Number(source.slice(4))].id,now]);
        await this.growth.audit('node_created',{source:'pipeline',jobId,attempt:expectedAttempt},id);
      }
      await this.db!.run("UPDATE memory_jobs SET status='completed',lease_expires_at=NULL,updated_at=? WHERE id=?",[now,jobId]);
      for(const group of organized.values())await this.growth.checkpoint({hostId:'mindpond/extraction',runId:jobId,checkpointId:JSON.stringify([group.spaceId,group.memoryType]),domain,...group,outcome:'saved',reason:'Complete extracted knowledge awaits host organization.',requestOrganization:true});
      const result={atomsFound:atoms.length,atomsCreated:atoms.length,completed:true};
      await this.db!.run('INSERT INTO memory_receipts(key,request_hash,payload) VALUES (?,?,?)',[key,hash,stableJSON(result)]);
      await this.growth.audit('extraction_job_completed',{jobId,attempt:expectedAttempt,...result});
      await this.db!.run("UPDATE memory_meta SET value=CAST(value AS INTEGER)+1 WHERE key='index_generation'");
      return result;
    });
    if(receipt.atomsCreated)this.scheduleEmbeddingBackfill();
    return receipt;
  }

  async releaseExtractionJob(jobId: string, error: string, expectedAttempt=1): Promise<void> {
    return this.withWriteLock(() => this.releaseExtractionJobLocked(jobId, error, expectedAttempt));
  }

  private async releaseExtractionJobLocked(jobId: string, error: string, expectedAttempt:number): Promise<void> {
    if (!this.db) return;
    await this.db.run(
      `UPDATE memory_jobs SET status = 'queued', lease_expires_at = NULL, updated_at = ?, last_error = ?
        WHERE id = ? AND status = 'leased' AND attempts=? AND lease_expires_at>=?`,
      [Date.now(), error.slice(0, 500), jobId,expectedAttempt,Date.now()]
    );
    await this.logAction({ action: 'extraction_job_released', reason: `job=${jobId}: ${error.slice(0, 160)}` });
  }

  async completeExtractionJob(jobId: string): Promise<boolean> {
    return this.withWriteLock(() => this.completeExtractionJobLocked(jobId));
  }

  private async completeExtractionJobLocked(jobId: string): Promise<boolean> {
    if (!this.db) return false;
    const result = await this.db.run(
      `UPDATE memory_jobs SET status = 'completed', lease_expires_at = NULL, updated_at = ?
        WHERE id = ? AND status = 'leased'`,
      [Date.now(), jobId]
    );
    const changed = (result.changes ?? 0) > 0;
    if (changed) await this.logAction({ action: 'extraction_job_completed', reason: `job=${jobId}` });
    return changed;
  }

  /** Fetch one edge by id (edge review reads the CURRENT weight, not a batch snapshot). */
  async getEdgeById(edgeId: string): Promise<MemoryEdge | null> {
    if (!this.db) return null;
    const row = await this.db.get<any>(`SELECT * FROM edges WHERE id = ?`, [edgeId]);
    return row ? this.rowToEdge(row) : null;
  }

  /**
   * Nudge one edge's weight (nightly edge review). Audited as edge_reweighted
   * with the actual applied value.
   */
  async updateEdgeWeight(edgeId: string, weight: number, reason: string): Promise<boolean> {
    if (!this.db) return false;
    const clamped = Math.max(0, Math.min(1, weight));
    const res = await this.db.run(`UPDATE edges SET weight = ? WHERE id = ?`, [clamped, edgeId]);
    const changed = (res.changes ?? 0) > 0;
    if (changed) {
      await this.logAction({ action: 'edge_reweighted', edgeId, weight: clamped, reason });
    }
    return changed;
  }

  /**
   * Cursor-scan all edges with both endpoint contents (nightly edge review).
   * Ordered by rowid; pass the last returned rid as afterRid to continue.
   * NOTE: edge columns explicitly aliased — bare e.* would let a.id clobber e.id.
   */
  async listEdgesWithEndpoints(afterRid = 0, limit = 12): Promise<Array<{
    rid: number; edge: MemoryEdge; fromContent: string; toContent: string;
  }>> {
    if (!this.db) return [];
    const rows = await this.db.all<any>(
      `SELECT e.rowid AS rid, e.id AS edge_id, e.from_id, e.to_id, e.label, e.weight,
              e.created_at AS edge_created_at, a.content AS from_content, b.content AS to_content
         FROM edges e
         JOIN nodes a ON e.from_id = a.id
         JOIN nodes b ON e.to_id = b.id
        WHERE e.rowid > ?
        ORDER BY e.rowid ASC
        LIMIT ?`,
      [afterRid, limit]
    );
    return rows.map((r: any) => ({
      rid: r.rid,
      edge: { id: r.edge_id, fromId: r.from_id, toId: r.to_id, label: r.label, weight: r.weight, createdAt: r.edge_created_at },
      fromContent: r.from_content,
      toContent: r.to_content,
    }));
  }

  /**
   * Degree guard (user design 2026-09-03): each node holds at most
   * six different associative neighbours (incoming and outgoing) (related/similar-to/caused-by/fixes/supports).
   * Structural edges (derived_from/aggregates/distills/mentions) are exempt —
   * they are the layer skeleton and must never be evicted.
   * When full and the new edge's weight beats the weakest existing one,
   * the weakest edge is HARD-DELETED (user: "踢掉的边就是踢掉了，不用留invalid_at")
   * — the deletion is recorded in memory_action_log for audit.
   */
  private static readonly ASSOCIATIVE_LABELS = new Set(['related', 'similar-to', 'caused-by', 'fixes', 'supports']);
  private static readonly STRUCTURAL_LABELS = new Set(['derived_from', 'aggregates', 'distills', 'mentions', 'parent-of']);
  private static readonly VALID_EDGE_LABELS = new Set([
    ...GraphMemory.ASSOCIATIVE_LABELS, ...GraphMemory.STRUCTURAL_LABELS, 'contradicts',
  ]);

  private async requireAssociationCapacity(a: string, b: string, weight: number, oneWay = false,
    authorizeEviction?: (memoryAId:string, memoryBId:string) => Promise<void>): Promise<void> {
    if (!(await admitDegreeNeighbour(this.db!, a, b, weight, this.maxAssociationDegree, oneWay, authorizeEviction)))
      throw new MindPondError('invalid_input', `Association neighbour limit ${this.maxAssociationDegree} reached; new weight must exceed the weakest existing neighbour`, {
        nextAction: 'Keep the existing associations or supply stronger evidence for a higher weight.',
      });
  }

  private async enforceDegreeCap(fromId: string, toId: string, label: string, newWeight: number): Promise<boolean> {
    if (!GraphMemory.ASSOCIATIVE_LABELS.has(label)) return true;
    if (await admitDegreeNeighbour(this.db!, fromId, toId, newWeight, this.maxAssociationDegree)) return true;
    await this.logAction({ action: 'edge_rejected', fromId, toId, label, weight: newWeight,
      reason: `degree cap ${this.maxAssociationDegree}; new weight does not exceed weakest neighbour` });
    return false;
  }

  /**
   * Create or strengthen an edge. If the same (from, to, label) edge exists,
   * bump its weight toward 1.0 instead of replacing it (keeps stable edge id,
   * rewards repeatedly-confirmed associations — used by nightly edge weaving).
   */
  async upsertEdge(fromId: string, toId: string, label: string, weight = 0.5): Promise<MemoryEdge | null> {
    return this.growthWrite(() => this.upsertEdgeLocked(fromId, toId, label, weight));
  }

  private async upsertEdgeLocked(fromId: string, toId: string, label: string, weight = 0.5): Promise<MemoryEdge | null> {
    if (!this.db) throw new Error('Database not initialized');
    if (fromId === toId) throw new Error('Self-referential edges not allowed');
    if (!GraphMemory.VALID_EDGE_LABELS.has(label)) throw new Error(`Unsupported edge label: ${label}`);
    if (!Number.isFinite(weight)) throw new Error('weight must be finite');
    const clamped = Math.max(0, Math.min(1, weight));

    // Capacity check and write form one transaction. Without this, concurrent
    // hosts each observe a free slot and all insert past the degree cap.
    {
      const existing = await this.db.get<any>(
        `SELECT id, weight, created_at FROM edges WHERE from_id = ? AND to_id = ? AND label = ?`,
        [fromId, toId, label]
      );
      if (existing) {
        const next = Math.min(0.95, existing.weight + (1 - existing.weight) * clamped);
        await this.db.run(`UPDATE edges SET weight = ? WHERE id = ?`, [next, existing.id]);
        await this.syncLegacyAssociationLocked({ id: existing.id, fromId, toId, label, weight: next, createdAt: existing.created_at });
        await this.logAction({ action: 'edge_reinforced', edgeId: existing.id, fromId, toId, label, weight: next });
        return { id: existing.id, fromId, toId, label, weight: next, createdAt: existing.created_at };
      }

      if (!(await this.enforceDegreeCap(fromId, toId, label, clamped))) {
        return null;
      }
      const edge: MemoryEdge = { id: crypto.randomUUID(), fromId, toId, label, weight: clamped, createdAt: Date.now() };
      await this.db.run(
        `INSERT INTO edges (id, from_id, to_id, label, weight, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
        [edge.id, edge.fromId, edge.toId, edge.label, edge.weight, edge.createdAt]
      );
      await this.syncLegacyAssociationLocked(edge);
      await this.logAction({ action: 'edge_created', edgeId: edge.id, fromId, toId, label, weight: clamped });
      return edge;
    }
  }

  /** Compatibility bridge for the pre-space upsertEdge API.  It only mirrors
   * an associative edge when both bodies share their single legacy space;
   * callers that use real spaces must use upsertAssociation explicitly. */
  private async syncLegacyAssociationLocked(edge: MemoryEdge): Promise<void> {
    if (!this.db || !GraphMemory.ASSOCIATIVE_LABELS.has(edge.label)) return;
    const ends=await this.db.all<Array<{domain_kind:string;domain_id:string}>>('SELECT domain_kind,domain_id FROM nodes WHERE id IN (?,?)',[edge.fromId,edge.toId]);
    if(ends.length!==2 || ends[0].domain_kind!==ends[1].domain_kind || ends[0].domain_id!==ends[1].domain_id)return;
    const rows = await this.db.all<any>(
      `SELECT m.id, m.space_id, m.memory_type
         FROM memory_memberships m
        WHERE m.memory_id IN (?, ?) AND m.active = 1
          AND m.space_id LIKE 'legacy:%'`,
      [edge.fromId, edge.toId]
    );
    const byScope = new Map<string, string[]>();
    for (const row of rows) {
      const key = `${row.space_id}\u0000${row.memory_type}`;
      const ids = byScope.get(key) ?? [];
      ids.push(row.id);
      byScope.set(key, ids);
    }
    for (const [key, ids] of byScope) {
      if (ids.length !== 2) continue;
      const [spaceId, memoryType] = key.split('\u0000');
      const [memberA, memberB] = ids[0] < ids[1] ? [ids[0], ids[1]] : [ids[1], ids[0]];
      await this.db.run(
        `INSERT INTO memory_associations (id, space_id, memory_type, member_a_id, member_b_id, weight, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(space_id,memory_type,member_a_id,member_b_id) DO UPDATE SET weight = MAX(weight,excluded.weight), updated_at = excluded.updated_at`,
        [`legacy-assoc:${edge.id}`, spaceId, memoryType, memberA, memberB, edge.weight, edge.createdAt, Date.now()]
      );
    }
  }

  /**
   * Delete an edge (user mandate: 删除就是删除 — no tombstones).
   * The deletion lands in memory_action_log with full edge payload for audit.
   */
  async deleteEdge(edgeId: string, reason?: string, teamAuthorization?: string, context?: DomainReadContext): Promise<boolean> {
    return this.growthWrite(async () => {
    if (!this.db) throw new Error('Database not initialized');
    const row = await this.db.get<any>(`SELECT from_id, to_id, label, weight FROM edges WHERE id = ?`, [edgeId]);
    if (!row) return false;
    const source = await this.getNodeById(row.from_id, { trackAccess: false, context });
    if (!source) return false;
    if (context) await this.getNodeById(row.to_id, { trackAccess: false, context });
    await this.assertTeamWrite(source.domain, teamAuthorization, 'association');
    await this.db.run(`DELETE FROM edges WHERE id = ?`, [edgeId]);
    await this.db.run(`DELETE FROM memory_associations WHERE id = ?`, [`legacy-assoc:${edgeId}`]);
    await this.logAction({
      action: 'edge_deleted', edgeId, fromId: row.from_id, toId: row.to_id,
      label: row.label, weight: row.weight, reason,
    });
    return true;
    });
  }

  /**
   * Delete all edges with the given labels flowing out of a node — used when a
   * new fact contradicts old associations. Returns the deleted edge ids.
   */
  async deleteEdgesFrom(nodeId: string, labels: string[], reason?: string): Promise<string[]> {
    return this.growthWrite(async () => {
    if (!this.db) throw new Error('Database not initialized');
    if (labels.length === 0) return [];
    const placeholders = labels.map(() => '?').join(',');
    const rows = await this.db.all<any>(
      `SELECT id FROM edges WHERE from_id = ? AND label IN (${placeholders})`,
      [nodeId, ...labels]
    );
    for (const r of rows as Array<{ id: string }>) {
      await this.deleteEdge(r.id, reason ?? 'contradiction supersession');
    }
    return (rows as Array<{ id: string }>).map(r => r.id);
    });
  }

  /** Preserve a contradicted fact for audit while removing it from ordinary
   * recall. The caller has already obtained an LLM judgement for the relation. */
  async supersedeNode(oldNodeId: string, replacementNodeId: string): Promise<boolean> {
    return this.growthWrite(async () => {
    if (!this.db) return false;
    if (oldNodeId === replacementNodeId) return false;
    const old=await this.getNodeById(oldNodeId,{trackAccess:false}),replacement=await this.getNodeById(replacementNodeId,{trackAccess:false});
    if(!old || !replacement)return false;
    if(!sameDomain(old.domain,replacement.domain))throw new MindPondError('scope_denied','Supersession cannot cross memory domains');
    if(replacement.supersededBy)throw new MindPondError('invalid_input','Replacement must be current; supersession cycles are forbidden');
    const result = await this.db.run(
      `UPDATE nodes SET superseded_by = ?, updated_at = ? WHERE id = ?`,
      [replacementNodeId, Date.now(), oldNodeId]
    );
    const changed = (result.changes ?? 0) > 0;
    if (changed) {
      await this.db.run('UPDATE memory_memberships SET active=0,version=version+1,updated_at=? WHERE memory_id=? AND active=1',[Date.now(),oldNodeId]);
      await this.logAction({ action: 'node_superseded', nodeId: oldNodeId, toId: replacementNodeId });
      await this.bumpIndexGeneration();
    }
    return changed;
    });
  }

  /**
   * Recent nodes (L1/L2 only, L0 excluded) created after sinceMs, newest first.
   * Feeds nightly edge weaving with "what happened today" material.
   */
  async getRecentNodes(sinceMs: number, limit = 100): Promise<MemoryNode[]> {
    if (!this.db) throw new Error('Database not initialized');
    const rows = await this.db.all<any>(
      `SELECT ${NODE_COLUMNS_NO_EMBEDDING} FROM nodes
       WHERE created_at > ? AND layer IN ('L1','L2') AND superseded_by IS NULL
       ORDER BY created_at DESC LIMIT ?`,
      [sinceMs, limit]
    );
    return rows.map((r: any) => this.rowToNode(r, false));
  }

  async getNodeById(nodeId: string, opts: { trackAccess?: boolean; context?: DomainReadContext } = {}): Promise<MemoryNode | null> {
    if (!this.db) throw new Error('Database not initialized');
    const row = await this.db.get<any>(`SELECT * FROM nodes WHERE id = ?`, [nodeId]);
    if (!row) return null;

    const node:MemoryNode = { ...this.rowToNode(row, true), ...(this.growth ? await this.growth.metadata(nodeId) : {}) };
    // M02.b: bounded entries enforcing a host context reject before any
    // side effect (access tracking included).
    if (opts.context) await this.assertNodeInReadableDomains(node, opts.context);
    node.anchors=await this.anchors.list(nodeId);

    // Access tracking defaults ON for direct lookups (preserves historical
    // behavior); hot read paths (search seeds/BFS) explicitly opt out.
    // The bump intentionally leaves updated_at alone — updated_at marks
    // content changes, not reads.
    if (opts.trackAccess ?? true) {
      await this.db.run(`UPDATE nodes SET access_count = access_count + 1 WHERE id = ?`, [nodeId]);
      // Explicit expand/direct agent reads are visible too. Internal graph and
      // operator inspection paths pass trackAccess:false and stay silent.
      await this.logAction({ action: 'memory_read', nodeId, reason: stableJSON({ mode: 'expand' }) });
    }
    return node;
  }

  async deleteNode(nodeId: string, reason?: string, teamAuthorization?: string, context?: DomainReadContext, authorize?:()=>Promise<void>): Promise<void> {
    return this.growthWrite(async () => {
    await authorize?.();
    if (!this.db) throw new Error('Database not initialized');
    const node = await this.getNodeById(nodeId, { trackAccess: false });
    if (node && context) await this.assertNodeInReadableDomains(node, context);
    if (node) await this.assertTeamWrite(node.domain, teamAuthorization, 'delete');
    // ON DELETE SET NULL alone would resurrect obsolete facts. Preserve their
    // excluded state without inventing a replacement or retaining deleted text.
    const dependents=await this.db.all<Array<{id:string;domain_kind:string;domain_id:string}>>('SELECT id,domain_kind,domain_id FROM nodes WHERE superseded_by=? AND id!=?',[nodeId,nodeId]);
    for(const dependent of dependents) {
      await this.db.run('UPDATE nodes SET superseded_by=id,updated_at=? WHERE id=?',[Date.now(),dependent.id]);
      await this.db.run('UPDATE memory_memberships SET active=0,version=version+1,updated_at=? WHERE memory_id=? AND active=1',[Date.now(),dependent.id]);
      await this.logAction({action:'memory_repair_quarantined',nodeId:dependent.id,domain:{kind:dependent.domain_kind as MemoryDomainRef['kind'],id:dependent.domain_id},reason:stableJSON({reason:'replacement_deleted',previousTarget:nodeId,requiresSemanticReview:true})});
    }
    // FK CASCADE removes incident edges; log them explicitly so the audit
    // trail shows the full blast radius of the deletion.
    const edges = await this.db.all<any>(
      `SELECT id, from_id, to_id, label, weight FROM edges WHERE from_id = ? OR to_id = ?`, [nodeId, nodeId]
    );
    for (const e of edges as Array<{ id: string; from_id: string; to_id: string; label: string; weight: number }>) {
      await this.logAction({
        action: 'edge_deleted', edgeId: e.id, fromId: e.from_id, toId: e.to_id,
        label: e.label, weight: e.weight, reason: `cascade: node ${nodeId.slice(0, 8)} deleted`,
      });
    }
    await this.db.run(`DELETE FROM nodes WHERE id = ?`, [nodeId]);
    this.vectorIndex.remove(nodeId);
    if (this.zhVectorIndex) {
      this.zhVectorIndex.remove(nodeId);
      await this.db.run(`DELETE FROM nodes_zh WHERE id = ?`, [nodeId]);
    }
    await this.logAction({ action: 'node_deleted', nodeId, domain:node?.domain, reason });
    await this.bumpIndexGeneration();
    });
  }

  /** Update metadata (importance/tags/verified) in-place. No embedding regeneration. */
  async updateNodeMeta(nodeId: string, patch: { importance?: number; tags?: string[]; verified?: boolean }): Promise<boolean> {
    return this.growthWrite(async () => {
    if (!this.db) throw new Error('Database not initialized');
    const current=await this.db.get<{updated_at:number}>('SELECT updated_at FROM nodes WHERE id=?',[nodeId]);
    if(!current)return false;
    const sets: string[] = ['updated_at = ?'];
    const params: unknown[] = [Math.max(Date.now(),current.updated_at+1)];
    const applied: string[] = []; // audit trail records what ACTUALLY landed
    if (patch.importance !== undefined) {
      const clamped = Math.min(10, Math.max(1, Math.round(patch.importance)));
      sets.push('importance = ?');
      params.push(clamped);
      applied.push(`importance=${clamped}`);
    }
    if (patch.tags !== undefined) {
      sets.push('tags = ?');
      params.push(JSON.stringify(patch.tags));
      applied.push(`tags=[${patch.tags.join(',')}]`);
    }
    if (patch.verified !== undefined) {
      sets.push('verified = ?');
      params.push(patch.verified ? 1 : 0);
      applied.push(`verified=${patch.verified}`);
    }
    if (sets.length === 1) return false; // nothing to patch
    params.push(nodeId);
    const result = await this.db.run(`UPDATE nodes SET ${sets.join(', ')} WHERE id = ?`, params as any[]);
    const changed = (result.changes ?? 0) > 0;
    if (changed) {
      await this.logAction({
        action: 'node_updated', nodeId,
        reason: `meta: ${applied.join(' ')}`,
      });
      const node = await this.getNodeById(nodeId, { trackAccess: false });
      if (node) this.refreshIndexedNode(node);
      await this.bumpIndexGeneration();
    }
    return changed;
    });
  }

  /** Update a node's content in-place. Regenerates embedding and refreshes vector index. */
  async updateNodeContent(nodeId: string, content: string, teamAuthorization?:string): Promise<void> {
    const before=await this.getNodeById(nodeId,{trackAccess:false});
    if(!before)throw new MindPondError('invalid_input','Memory not found');
    await this.editMemory(nodeId,{content,expectedUpdatedAt:before.updatedAt,reason:'legacy content rewrite',teamAuthorization});
  }

  // ============================================
  // P3: Layer queries + maintenance (consolidation support)
  // ============================================

  /** Get nodes by layer, ordered by created_at desc. Embeddings excluded. */
  async getNodesByLayer(layer: MemoryLayer, limit = 100): Promise<MemoryNode[]> {
    if (!this.db) throw new Error('Database not initialized');
    const rows = await this.db.all<any>(
      `SELECT ${NODE_COLUMNS_NO_EMBEDDING} FROM nodes WHERE layer = ? ORDER BY created_at DESC LIMIT ?`,
      [layer, limit]
    );
    return rows.map((r: any) => this.rowToNode(r, false));
  }

  /** Global nodes only. Scoped memories must not silently become one shared
   * persona merely because a background job has no session argument. */
  async getUnscopedNodesByLayer(layer: MemoryLayer, limit = 100): Promise<MemoryNode[]> {
    if (!this.db) throw new Error('Database not initialized');
    const rows = await this.db.all<any>(
      `SELECT ${NODE_COLUMNS_NO_EMBEDDING} FROM nodes
        WHERE layer = ? AND session_id IS NULL AND superseded_by IS NULL
        ORDER BY created_at DESC LIMIT ?`,
      [layer, limit]
    );
    return rows.map((row: NodeRow) => this.rowToNode(row, false));
  }

  /** Get L1 nodes created since timestamp (for L2 aggregation). */
  async getL1NodesSince(sinceMs: number, limit = 200): Promise<MemoryNode[]> {
    if (!this.db) throw new Error('Database not initialized');
    const rows = await this.db.all<any>(
      `SELECT ${NODE_COLUMNS_NO_EMBEDDING} FROM nodes WHERE layer = 'L1' AND created_at >= ? ORDER BY created_at ASC LIMIT ?`,
      [sinceMs, limit]
    );
    return rows.map((r: any) => this.rowToNode(r, false));
  }

  /** Generic paged listing with optional filters. Embeddings excluded. */
  async listNodes(opts: { layer?: MemoryLayer; dimension?: Dimension; sessionId?: string; domains?: MemoryDomainRef[]; operatorAll?: boolean; spaceId?: string; memoryType?: string; activeOnly?: boolean; limit?: number; offset?: number } = {}): Promise<{ nodes: MemoryNode[]; total: number }> {
    if (!this.db) throw new Error('Database not initialized');
    const where: string[] = [];
    const params: unknown[] = [];
    if (opts.layer) { where.push('layer = ?'); params.push(opts.layer); }
    if (opts.dimension === 'event') { where.push("dimension='event'"); }
    else if (opts.dimension) { where.push('(EXISTS (SELECT 1 FROM json_each(nodes.dimensions) WHERE value=?) OR (nodes.dimensions IS NULL AND dimension=?))'); params.push(opts.dimension,opts.dimension); }
    // M02.b: shared read-domain derivation — session entries require the
    // matching sessionId (normalizeDomain), default is personal + current
    // session. operatorAll is the human workbench whole-graph view.
    if (!opts.operatorAll) {
      const domains = resolveReadDomains({ domains: opts.domains, sessionId: opts.sessionId });
      where.push('(' + domains.map(() => "(domain_kind=? AND domain_id=? AND (domain_kind!='session' OR EXISTS (SELECT 1 FROM memory_domains d WHERE d.kind=nodes.domain_kind AND d.id=nodes.domain_id AND d.status IN ('active','paused'))))").join(' OR ') + ')');
      for (const domain of domains) params.push(domain.kind, domain.id);
    }
    if (opts.spaceId || opts.memoryType || opts.activeOnly) {
      const scope = ['m.memory_id = nodes.id'];
      if (opts.spaceId) { scope.push('m.space_id = ?'); params.push(opts.spaceId); }
      if (opts.memoryType) { scope.push('m.memory_type = ?'); params.push(opts.memoryType); }
      if (opts.activeOnly) scope.push('m.active = 1');
      where.push('EXISTS (SELECT 1 FROM memory_memberships m WHERE ' + scope.join(' AND ') + ')');
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const limit = Math.min(500, Math.max(1, opts.limit ?? 50));
    const offset = Math.max(0, opts.offset ?? 0);
    const total = (await this.db.get<any>(`SELECT COUNT(*) as c FROM nodes ${whereSql}`, params as any[]))?.c ?? 0;
    const rows = await this.db.all<any>(
      `SELECT ${NODE_COLUMNS_NO_EMBEDDING} FROM nodes ${whereSql} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
      [...params, limit, offset] as any[]
    );
    const descriptors=await this.growth.metadataMany(rows.map((r:any)=>r.id));
    return { nodes: rows.map((r: any) => ({...this.rowToNode(r, false),...descriptors.get(r.id)})), total };
  }

  /**
   * Near-duplicate detection: cosine similarity over the in-memory vector index.
   * Groups of nodes with similarity >= threshold are returned; each group picks
   * a "keep" candidate (highest importance, then access count, then newest).
   * O(n·k) via index search — cheap at MindPond scale (hundreds~thousands).
   */
  async findDuplicates(threshold = 0.92): Promise<Array<{ keep: MemoryNode; duplicates: Array<{ node: MemoryNode; similarity: number }> }>> {
    if (!this.db) throw new Error('Database not initialized');
    await this.refreshIndexIfStale();
    const items = this.vectorIndex.getAll().filter(item=>!item.metadata?.supersededBy&&item.metadata?.layer!=='L0');
    const currentIds=new Set(items.map(item=>item.id));
    const parent = new Map<string, string>();
    const find = (x: string): string => {
      let r = x;
      while (parent.get(r) !== r) r = parent.get(r)!;
      parent.set(x, r);
      return r;
    };
    const union = (a: string, b: string) => {
      const ra = find(a), rb = find(b);
      if (ra !== rb) parent.set(rb, ra);
    };

    for (const item of items) {
      parent.set(item.id, item.id);
    }
    for (const item of items) {
      const hits = this.vectorIndex.search(item.vector, { topK: 6, minScore: threshold,
        filter:other=>currentIds.has(other.id)&&sameDomain(item.metadata!.domain,other.metadata!.domain) });
      for (const hit of hits) {
        if (hit.id !== item.id && hit.score >= threshold) union(item.id, hit.id);
      }
    }
    const byRoot = new Map<string, string[]>();
    for (const item of items) {
      const root = find(item.id);
      const arr = byRoot.get(root) ?? [];
      arr.push(item.id);
      byRoot.set(root, arr);
    }

    const out: Array<{ keep: MemoryNode; duplicates: Array<{ node: MemoryNode; similarity: number }> }> = [];
    for (const ids of byRoot.values()) {
      if (ids.length < 2) continue;
      const nodes = (await Promise.all(ids.map(id => this.getNodeById(id, { trackAccess: false })))).filter((n): n is MemoryNode => n !== null);
      if (nodes.length < 2) continue;
      nodes.sort((a, b) => (b.importance - a.importance) || (b.accessCount - a.accessCount) || (b.createdAt - a.createdAt));
      const keep = nodes[0];
      const keepVec = this.vectorIndex.get(keep.id)?.vector;
      // Similarity is not transitive. A≈B and B≈C does not justify merging A
      // and C, so only return candidates that individually clear the keeper
      // threshold for an explicit caller-approved merge.
      const duplicates = nodes.slice(1).map(node => {
        const vec = this.vectorIndex.get(node.id)?.vector;
        const similarity = keepVec && vec ? cosineSimilarity(keepVec, vec) : 0;
        return { node, similarity };
      }).filter(candidate => candidate.similarity >= threshold);
      if (duplicates.length > 0) out.push({ keep, duplicates });
    }
    return out;
  }

  /** Compatibility dedupe retains source bodies and evidence. Rich profile
   * integration requires a leased organization plan, never a destructive merge. */
  async mergeDuplicates(keepId: string, deleteIds: string[], reason = 'dedupe merge'): Promise<{ merged: number; edgesMoved: number }> {
    if (!this.db) throw new Error('Database not initialized');
    return this.growthWrite(async()=>{
      const keep=await this.getNodeById(keepId,{trackAccess:false});
      if(!keep || keep.supersededBy)throw new MindPondError('invalid_input','Keeper must be a current memory');
      const sources:MemoryNode[]=[];
      for(const id of [...new Set(deleteIds)].filter(id=>id!==keepId)) {
        const node=await this.getNodeById(id,{trackAccess:false});
        if(!node)continue;
        if(!sameDomain(keep.domain,node.domain))throw new MindPondError('scope_denied','dedupe merge cannot cross memory domains');
        if(node.supersededBy===keepId)continue;
        if(node.supersededBy)throw new MindPondError('invalid_input','Source is already superseded by another memory');
        sources.push(node);
      }
      // Preflight the entire input before any mutation. The legacy endpoint
      // has no team authorization argument and cannot rewrite team knowledge.
      if(keep.domain.kind==='team')throw new MindPondError('scope_denied','Team dedupe requires an authorized organization plan');
      if(keep.domain.kind==='session')await this.assertSessionWritable(keep.domain.id);
      if(!sources.length)return {merged:0,edgesMoved:0};
      if([keep,...sources].some(node=>node.profiles?.length))throw new MindPondError('invalid_input','Profile integration requires an organization synthesize plan');
      const refs=normalizeSources([...new Map([keep,...sources].flatMap(n=>n.sourceRefs??[]).map(ref=>[stableJSON(ref),ref])).values()]);
      const anchors=await this.db!.all<any[]>('SELECT * FROM memory_anchors WHERE memory_id IN ('+[keep,...sources].map(()=>'?').join(',')+')',[keepId,...sources.map(n=>n.id)]);
      const distinctAnchors=new Map<string,any>();
      for(const anchor of anchors)distinctAnchors.set(stableJSON([anchor.space_id,anchor.memory_type,anchor.text]),anchor);
      if(distinctAnchors.size>6)throw new MindPondError('invalid_input','Combined anchors exceed six; use an organization plan to select anchors');
      const memberMap=new Map<string,string>();
      for(const node of sources)for(const member of await this.getMemberships(node.id,{activeOnly:true})) {
        const target=await this.addMembershipLocked(keepId,member.spaceId,member.memoryType);
        if(!target.active)throw new MindPondError('invalid_input','Keeper has an archived placement; organize this scope explicitly');
        memberMap.set(member.id,target.id);
      }
      const associations=await this.listAssociations(undefined,{membershipIds:[...memberMap.keys()]});
      for (const source of sources) {
        await this.db!.run('UPDATE memory_memberships SET active=0,version=version+1,updated_at=? WHERE memory_id=? AND active=1',[Date.now(),source.id]);
        await this.db!.run('UPDATE nodes SET superseded_by=?,updated_at=? WHERE id=?',[keepId,Date.now(),source.id]);
      }
      for(const edge of associations.sort((a,b)=>b.weight-a.weight || a.id.localeCompare(b.id))) {
        const a=memberMap.get(edge.memberAId)??edge.memberAId,b=memberMap.get(edge.memberBId)??edge.memberBId;
        if(a!==b) {
          const [left,right]=[a,b].sort();
          const previous=await this.db!.get<any>('SELECT weight FROM memory_associations WHERE member_a_id=? AND member_b_id=?',[left,right]);
          const weight=Math.max(edge.weight,previous?.weight??0);
          const endpoints=await this.db!.all<Array<{memory_id:string}>>('SELECT memory_id FROM memory_memberships WHERE id IN (?,?)',[a,b]);
          if(!(await admitDegreeNeighbour(this.db!,endpoints[0].memory_id,endpoints[1].memory_id,weight,this.maxAssociationDegree))) {
            await this.logAction({action:'association_carry_rejected',edgeId:edge.id,reason:stableJSON({reason:'degree cap',limit:this.maxAssociationDegree})});
            continue;
          }
          const carried=await this.upsertAssociationLocked(a,b,edge.spaceId,edge.memoryType,weight);
          for(const evidence of edge.evidence??[])await this.db!.run('INSERT OR IGNORE INTO association_evidence(association_id,id,payload) VALUES (?,?,?)',[carried.id,evidence.id,stableJSON(evidence)]);
          await this.logAction({action:'association_carried',edgeId:carried.id,reason:stableJSON({previousAssociation:edge,status:'needs_review',reason})});
        }
        // Original endpoint/evidence rows remain attached to archived members
        // for trace and audit. Ordinary recall uses active members only.
      }
      await this.db!.run('DELETE FROM memory_sources WHERE memory_id=?',[keepId]);
      if(refs.length)await this.db!.run('INSERT INTO memory_sources(memory_id,payload) VALUES (?,?)',[keepId,stableJSON(refs)]);
      for(const anchor of distinctAnchors.values())if(anchor.memory_id!==keepId) {
        const existing=await this.db!.get('SELECT 1 FROM memory_anchors WHERE memory_id=? AND space_id=? AND memory_type=? AND text=?',[keepId,anchor.space_id,anchor.memory_type,anchor.text]);
        if(!existing)await this.db!.run(`INSERT INTO memory_anchors(id,memory_id,text,basis,space_id,memory_type,content_hash,status,embedding,embedding_model,zh_embedding,zh_model) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
          [crypto.randomUUID(),keepId,anchor.text,anchor.basis,anchor.space_id,anchor.memory_type,crypto.createHash('sha256').update(keep.content).digest('hex'),keep.content.includes(anchor.basis)&&anchor.status==='active'?'active':'needs_review',anchor.embedding,anchor.embedding_model,anchor.zh_embedding,anchor.zh_model]);
      }
      let edgesMoved=0;
      for(const source of sources) {
        const incident=await this.db!.all<any[]>('SELECT * FROM edges WHERE from_id=? OR to_id=?',[source.id,source.id]);
        for(const edge of incident) {
          const from=edge.from_id===source.id?keepId:edge.from_id,to=edge.to_id===source.id?keepId:edge.to_id;
          if(from===to || sources.some(n=>n.id===from || n.id===to))continue;
          const previous=await this.db!.get<any>('SELECT * FROM edges WHERE from_id=? AND to_id=? AND label=?',[from,to,edge.label]);
          if(previous)await this.db!.run('UPDATE edges SET weight=MAX(weight,?) WHERE id=?',[edge.weight,previous.id]);
          else {
            if(!(await this.enforceDegreeCap(from,to,edge.label,edge.weight)))continue;
            await this.db!.run('INSERT INTO edges(id,from_id,to_id,label,weight,created_at) VALUES (?,?,?,?,?,?)',[crypto.randomUUID(),from,to,edge.label,edge.weight,Date.now()]);
          }
          edgesMoved++;
        }
        await this.db!.run("INSERT INTO edges(id,from_id,to_id,label,weight,created_at) VALUES (?,?,?,'derived_from',1,?)",[crypto.randomUUID(),keepId,source.id,Date.now()]);
        await this.logAction({action:'node_deduplicated',nodeId:source.id,toId:keepId,reason});
      }
      await this.db!.run('UPDATE nodes SET dimensions=?,updated_at=? WHERE id=?',[stableJSON([...new Set([keep,...sources].flatMap(n=>n.dimensions??[]))]),Date.now(),keepId]);
      await this.bumpIndexGeneration();
      this.indexGeneration=-1;
      return {merged:sources.length,edgesMoved};
    });
  }

  /** Get node IDs already targeted by edges with given label from a source set (dedup helper). */
  async getEdgeTargets(fromIds: string[], label: string): Promise<Set<string>> {
    if (!this.db) return new Set();
    if (fromIds.length === 0) return new Set();
    const placeholders = fromIds.map(() => '?').join(',');
    const rows = await this.db.all<any>(
      `SELECT to_id FROM edges WHERE from_id IN (${placeholders}) AND label = ?`,
      [...fromIds, label]
    );
    return new Set(rows.map((r: any) => r.to_id));
  }

  /** Inverse of getEdgeTargets: structural aggregation is L1 → L2, so callers
   * asking whether an L1 atom is already grouped need edge sources. */
  async getEdgeSources(toIds: string[], label: string): Promise<Set<string>> {
    if (!this.db || toIds.length === 0) return new Set();
    const placeholders = toIds.map(() => '?').join(',');
    const rows = await this.db.all<any>(
      `SELECT from_id FROM edges WHERE to_id IN (${placeholders}) AND label = ?`,
      [...toIds, label]
    );
    return new Set(rows.map((row: any) => row.from_id));
  }

  /** Decay importance for stale nodes. Returns count of affected nodes. */
  async decayStaleNodes(olderThanMs: number, factor = 0.9, floor = 1): Promise<number> {
    return this.growthWrite(async()=>{
    if (!this.db) throw new Error('Database not initialized');
    const cutoff = Date.now() - olderThanMs;
    // Never decay L3 (persona) or high-access nodes. With an integer scale,
    // ROUND(importance * 0.9) leaves values 1–5 unchanged forever; guarantee
    // at least one-step decay whenever a stale node is eligible.
    const result = await this.db.run(
      `UPDATE nodes
          SET importance = MAX(MIN(ROUND(importance * ?), importance - 1), ?)
       WHERE created_at < ? AND layer IN ('L0','L1') AND access_count < 3 AND importance > ?`,
      [factor, floor, cutoff, floor]
    );
    const changed = result.changes || 0;
    if (changed) await this.logAction({ action: 'nodes_decayed', reason: `count=${changed} factor=${factor} floor=${floor}` });
    return changed;
    });
  }

  /** Count nodes by layer (stats for maintenance reporting). */
  async countByLayer(): Promise<Record<string, number>> {
    if (!this.db) return {};
    const rows = await this.db.all<any>(`SELECT layer, COUNT(*) as cnt FROM nodes GROUP BY layer`);
    const out: Record<string, number> = {};
    for (const r of rows) out[r.layer] = r.cnt;
    return out;
  }

  /** Archive near-forgotten L0 nodes: mark importance=0 (cold storage, no delete). */
  async archiveColdL0(olderThanMs: number, minCount = 50): Promise<number> {
    return this.growthWrite(async()=>{
    if (!this.db) throw new Error('Database not initialized');
    // Safety threshold: keep at least minCount L0 nodes active
    const { cnt } = await this.db.get<any>(`SELECT COUNT(*) as cnt FROM nodes WHERE layer = 'L0' AND importance > 0`) || { cnt: 0 };
    if (cnt <= minCount) return 0;
    const cutoff = Date.now() - olderThanMs;
    const allowance = cnt - minCount;
    const result = await this.db.run(
      `UPDATE nodes SET importance = 0
        WHERE id IN (
          SELECT id FROM nodes
           WHERE layer = 'L0' AND created_at < ? AND importance > 0 AND access_count = 0
           ORDER BY created_at ASC LIMIT ?
        )`,
      [cutoff, allowance]
    );
    const changed = result.changes || 0;
    if (changed) await this.logAction({ action: 'l0_archived', reason: `count=${changed} retain=${minCount}` });
    return changed;
    });
  }

  async clearAll(sessionId?: string): Promise<number> {
    return this.growthWrite(async()=>{
    if (!this.db) throw new Error('Database not initialized');
    if (sessionId) {
      const nodes = await this.db.all<any>(`SELECT id FROM nodes WHERE session_id = ?`, [sessionId]);
      for (const n of nodes) this.vectorIndex.remove(n.id);
      if (this.zhVectorIndex) {
        for (const n of nodes) this.zhVectorIndex.remove(n.id);
        await this.db.run(`DELETE FROM nodes_zh WHERE id IN (SELECT id FROM nodes WHERE session_id = ?)`, [sessionId]);
      }
      const result = await this.db.run(`DELETE FROM nodes WHERE session_id = ?`, [sessionId]);
      await this.bumpIndexGeneration();
      return result.changes || 0;
    }
    this.vectorIndex.clear();
    if (this.zhVectorIndex) {
      this.zhVectorIndex.clear();
      await this.db.exec(`DELETE FROM nodes_zh;`);
    }
    await this.db.exec(`DELETE FROM nodes; DELETE FROM edges;`);
    await this.bumpIndexGeneration();
    return 0; // exec doesn't return changes easily
    });
  }

  // ============================================
  // Search — Hybrid: ANN + Ngram text search (always combined)
  // ============================================

  async search(query: MemoryQuery): Promise<SearchResults> {
    if (!this.db) throw new Error('Database not initialized');

    // M02.b: validate the read context up front. A session entry that does not
    // match the declared sessionId is a widening attempt and must be rejected
    // explicitly before any channel is eligible to return scoped candidates.
    this.queryDomains(query);
    this.profileRetrieval.validateSelection(query);
    const time=recallWindow(query,this.clock());
    if(time)query={...query,preferTime:time};

    await this.refreshIndexIfStale();
    const limit = Math.min(500, Math.max(1, Math.floor(query.limit || 20)));
    const minScore = query.minScore ?? this.DEFAULT_MIN_SCORE;
    const maxDepth = Math.min(5, Math.max(0, Math.floor(query.maxDepth ?? this.DEFAULT_MAX_DEPTH)));

    const retrieval:RetrievalDiagnostics={degraded:false,channels:[],...(time?{preferredTime:time}:{})};
    const delivered=(hits:SearchResult[]):SearchResults=>Object.assign(hits,{retrieval});
    // Step 1: Get seeds via hybrid search (ANN + text) or ID lookup
    let seeds: Array<{routes?:string[];node:MemoryNode;score:number;spaceId?:string;memoryType?:string;matchedAnchors?:AnchorMatch[]}> = [];

    if (query.nodeId) {
      const node = await this.getNodeById(query.nodeId, { trackAccess: false });
      if (node && await this.isNodeReadable(node, query)) seeds.push({ node, score: 1.0 });
    } else if (query.query || query.queries?.length) {
      if (query.queries && (!Array.isArray(query.queries) || query.queries.length > 4 || query.queries.some(text => typeof text !== 'string' || !text.trim() || text.length > 10000)))
        throw new MindPondError('invalid_input', 'queries must contain at most four nonempty alternate entrances');
      const entrances = [...new Set([query.query, ...(query.queries ?? [])].filter((text): text is string => !!text))];
      const selection=await this.profileRetrieval.select(query.retrievalProfile);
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

    const seedPlacements=await this.activePlacements(routes.keys());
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
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (current.score !== bestByMembership.get(stateKey(current.membership.id, current.depth))) continue;
      const rendered: SearchResult = {
        dimensionBridges:current.dimensionBridges,matchedAnchors:current.matchedAnchors,
        node: current.node, score: current.score, depth: current.depth, path: current.path,
        membershipPath: current.membershipPath, spaceId: current.membership.spaceId,
        memoryType: current.membership.memoryType,
      };
      const previous = bestByNode.get(current.node.id);
      if (!previous || rendered.score > previous.score ||
          (rendered.score === previous.score && rendered.depth < previous.depth)) {
        bestByNode.set(current.node.id, rendered);
      }
      if (current.depth >= maxDepth) continue;
      // Events are terminal evidence. Being mentioned in the same log is not
      // grounds to propagate from one piece of knowledge to another.
      if(current.node.kind==='event')continue;
      const dimensions=current.node.dimensions ?? [];
      if(dimensions.length>1 && dimensions.includes(current.membership.memoryType as KnowledgeDimension)) {
        for(const bridge of await this.getMemberships(current.node.id,{activeOnly:true})) {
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
        const neighbor = this.rowToNode(row);
        const membership = this.rowToMembership({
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
        // The DB constraints and this guard make crossing dimensions/types
        // impossible even if a future migration writes a malformed row.
        if (membership.spaceId !== current.membership.spaceId || membership.memoryType !== current.membership.memoryType) continue;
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
      const ranked=await this.profileRetrieval.rerank(query.reranker,query.query,results);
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
    const descriptors=await this.growth.metadataMany(top.map(hit=>hit.node.id));
    // Carry the original situational basis to the host, not just a score.
    for (const hit of top) {
      Object.assign(hit.node, descriptors.get(hit.node.id));
      const memberId = hit.membershipPath?.at(-1);
      if (memberId) hit.freshness = !hit.node.sourceRefs?.length && !hit.node.profiles?.some(p=>p.membershipId===memberId) ? {status:'unknown',reasons:['no_source_evidence']} : await this.growth.freshness(memberId,query.sourceContext);
      hit.associationPath = [];
      for (let i = 1; i < (hit.membershipPath?.length ?? 0); i++) {
        const [a, b] = [hit.membershipPath![i - 1], hit.membershipPath![i]].sort();
        const r = await this.db.get<any>('SELECT * FROM memory_associations WHERE member_a_id = ? AND member_b_id = ?', [a, b]);
        if (r) hit.associationPath.push({ id: r.id, spaceId: r.space_id, memoryType: r.memory_type,
          memberAId: a, memberBId: b, weight: r.weight, createdAt: r.created_at, updatedAt: r.updated_at,
          ...await this.associationEvidence(r.id, a, b) });
        else {
          const reference=await this.db.get<any>('SELECT r.*,m.space_id,m.memory_type,m.version current_source_version,t.version current_target_version FROM memory_team_references r JOIN memory_memberships m ON m.id=r.source_member_id JOIN memory_memberships t ON t.id=r.target_member_id WHERE r.source_member_id=? AND r.target_member_id=?',[hit.membershipPath![i-1],hit.membershipPath![i]]);
          if(reference)hit.associationPath.push({id:reference.id,spaceId:reference.space_id,memoryType:reference.memory_type,memberAId:reference.source_member_id,memberBId:reference.target_member_id,weight:reference.weight,createdAt:reference.created_at,updatedAt:reference.created_at,evidenceStatus:reference.source_version===reference.current_source_version && reference.target_version===reference.current_target_version?'supported':'needs_review',evidence:[{id:reference.id,reason:reference.reason,context:reference.context,createdAt:reference.created_at,memberAId:reference.source_member_id,memberBId:reference.target_member_id,versionA:reference.source_version??0,versionB:reference.target_version??0}]});
        }
      }
    }
    this.markDuplicatesWithin(top);
    return delivered(top);
  }

  retrievalCoverage(){return {indexedVectors:this.vectorIndex.getStats().totalItems,collectionCutoff:null,auditProcessWriteFailures:this.auditWriteFailures,text:this.textIndexReady?'fts5-trigram-with-complete-short-query-fallback':'paged-like',outputBounded:true};}
  async retrievalReadiness(){
    const profile=await this.profileRetrieval.select();
    const {primary,chinese,localInference}=retrievalStatus();
    const vector=profile.id!=='legacy'?'configured':
      [primary.state,chinese.state].includes('ready')?'ready':
      !localInference.enabled?'unavailable':
      [primary.state,chinese.state].includes('uninitialized')?'unverified':'unavailable';
    return {profile:profile.id,requestedProfile:profile.requested??profile.id,
      fallbackReason:profile.reason??(vector==='unavailable'?localInference.reason:null)??null,
      textAvailable:true,vector};
  }
  async semanticIndexStatus(){
    return {enabled:this.semanticIndex.enabled,background:this.semanticIndex.enabled&&process.env.MINDPOND_SEMANTIC_BUILD!=='off',
      spaces:this.semanticIndex.enabled?await this.semanticIndex.coverage(await this.profileRetrieval.activeFactorModel()):[]};
  }

  async retrievalProfiles(){return this.profileRetrieval.catalog();}
  async retrievalDevices(){return this.profileRetrieval.devices();}
  async buildRetrievalProfile(profileId:string,maxItems=64){
    const result=await this.profileRetrieval.build(profileId,maxItems);
    await this.logAction({action:'embedding_profile_build',reason:JSON.stringify(result)});return result;
  }
  async activateRetrievalProfile(profileId:string){
    const result=await this.profileRetrieval.activate(profileId);
    await this.logAction({action:'embedding_profile_activated',reason:JSON.stringify(result)});
    if(profileId!=='legacy')this.scheduleProfileBuild(profileId);
    return result;
  }
  private profileBuildScheduled=new Set<string>();
  private scheduleProfileBuild(id:string){
    if(this.closing||this.profileBuildScheduled.has(id))return;
    this.profileBuildScheduled.add(id);
    this.later(async()=>{
      let maintain=true;
      try{
        maintain=(await this.profileRetrieval.startupProfiles()).includes(id);
        if(!maintain)return;
        const result=await this.profileRetrieval.build(id,64) as {completed:number;skipped:number;failures:unknown[]};
        if(result.completed||result.skipped||result.failures.length)await this.logAction({action:'embedding_profile_build',reason:JSON.stringify(result)});
      }catch{/* Discovery reports unavailable models; never block the host task. */}
      finally{this.profileBuildScheduled.delete(id);if(maintain&&!this.closing)this.scheduleProfileBuild(id);}
    },5000);
  }

  /** Workflow receipt replay still checks the current host grant and lifecycle.
   * Semantic writes recheck these inside their own transaction as well. */
  async assertMemoryWriteDomain(domain:MemoryDomainRef,context:DomainReadContext,authorization?:string,operation:'save'|'edit'='save') {
    if(!resolveReadDomains(context).some(d=>sameDomain(d,domain)))throw new MindPondError('scope_denied','Write outside current readable domains');
    if(domain.kind==='session')await this.assertSessionWritable(domain.id);
    await this.assertTeamWrite(domain,authorization,operation);
  }
  private workflow() {return new MemoryWorkflow(this,this.db!,work=>this.withWriteLock(work));}
  exportMemory(context:DomainReadContext,options?:Parameters<MemoryWorkflow['exportMarkdown']>[1]) {return this.workflow().exportMarkdown(context,options);}
  memoryDirectory(context:DomainReadContext={},limit=24) {return this.workflow().memoryDirectory(context,limit);}
  memoryHistory(nodeId:string,context:DomainReadContext={},before?:number,limit=30,includeContent=false) {return this.workflow().memoryHistory(nodeId,context,before,limit,includeContent);}
  eventRecall(query:MemoryQuery & {runId?:string;hostId?:string}) {return this.workflow().eventRecall(query);}
  finishMemoryStage(input:MemoryFinishInput,execute?: (operation:MemoryFinishInput['operations'][number],operationKey:string)=>Promise<unknown>) {return this.workflow().finishMemoryStage(input,execute);}
  async taskBrief(task:string, options:Omit<MemoryQuery,'query'> & {query?:string;runId?:string;hostId?:string;sinceDimensionRevision?:number;includeDirectory?:boolean}={}) {
    textField(task,'task',1000);
    const {sinceDimensionRevision,...queryOptions}=options;
    const result=await this.recallPresented({...queryOptions,view:options.view??'compact',query:options.query??task,limit:options.limit??8,
      maxDepth:options.maxDepth??2},async hit=>recallEntry(hit),undefined,12000);
    return {directory:options.includeDirectory ? await this.memoryDirectory(options,12) : undefined,recallId:result.recallId,results:result.results,...(result.expansionHint?{expansionHint:result.expansionHint}:{}),nextCursor:result.nextCursor,remaining:result.remaining,suggestions:result.suggestions,contextBudget:result.contextBudget,retrieval:result.retrieval,...await this.dimensionPolicyDelta(sinceDimensionRevision)};
  }

  /** Search plus a durable, privacy-preserving recall receipt for host feedback. */
  async recall(query: MemoryQuery & { runId?: string; hostId?: string }): Promise<RecallResult> {
    const {candidates,resultLimit}=await this.recallCandidates(query);
    const {cursor,contextBudgetBytes,...scope}=query;
    const {selected:results,nextCursor,remaining,contextBudget}=await assemblePresentedRecall(candidates,contextBudgetBytes,resultLimit,
      async hit=>recallEntry(hit),{cursor,scope:digest(scope)});
    const recallId=await this.recordRecall(query,results);
    return {recallId,results,nextCursor,remaining,retrieval:candidates.retrieval,...(contextBudget?{contextBudget}:{})};
  }

  async recallPresented<T>(
    query:MemoryQuery & {runId?:string; hostId?:string},
    present:(result:SearchResult)=>Promise<T>,
    authorize?:()=>Promise<void>,
    defaultBudget?:number,
  ) {
    const {cursor,contextBudgetBytes,...scope}=query;
    const budget=contextBudgetBytes??defaultBudget;
    const {candidates,resultLimit}=await this.recallCandidates({...query,contextBudgetBytes:budget});
    const {selected,results,contextBudget,nextCursor,remaining}=await assemblePresentedRecall(candidates,budget,resultLimit,present,
      {cursor,scope:digest(scope),excerpts:query.view==='excerpts',cards:query.view==='compact'?await this.anchors.recallCards(candidates):undefined,
       query:[query.query,...(query.queries??[])].join(' '),softLimit:contextBudgetBytes===undefined&&defaultBudget!==undefined});
    const suggestions=evidenceNotes(selected);
    const recallId=await this.recordRecall(query,selected,authorize,results);
    return {recallId,results,...(results.some(r=>r.representation==='summary'||r.representation==='excerpts')?{expansionHint:EXPANSION_HINT}:{}),
      nextCursor,remaining,retrieval:candidates.retrieval,...(suggestions.length?{suggestions}:{}),...(contextBudget?{contextBudget}:{})};
  }

  private async recallCandidates(query:MemoryQuery) {
    if(query.asOf!==undefined&&!asOfSchema.safeParse(query.asOf).success)throw new MindPondError('invalid_input','asOf requires YYYY-MM-DD.');
    validateContextBudget(query.contextBudgetBytes);
    if(query.candidateLimit!==undefined && (!Number.isInteger(query.candidateLimit)||query.candidateLimit<1||query.candidateLimit>500))throw new MindPondError('invalid_input','candidateLimit requires 1–500');
    const resultLimit=Math.min(500,Math.max(1,Math.floor(query.limit??20)));
    const exploration=query.candidateLimit??Math.max(resultLimit,40);
    const candidates=await this.search({...query,limit:exploration});
    if(query.asOf!==undefined)for(const hit of candidates){
      const windows=sourceWindows(hit.node.sourceRefs,query.asOf);
      if(windows)hit.sourceWindows=windows;
    }
    return {candidates,resultLimit};
  }

  private async recordRecall(query:MemoryQuery & {runId?:string;hostId?:string},results:SearchResult[],authorize?:()=>Promise<void>,presented?:Array<{evidence?:string[];representation?:string;content?:unknown}>) {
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
    await this.growthWrite(async () => {
      await authorize?.();
      await this.db!.run(
        'INSERT INTO memory_recalls(id,run_id,host_id,query_hash,result_ids,created_at) VALUES (?,?,?,?,?,?)',
        [recallId, query.runId ?? null, query.hostId ?? null, queryHash, stableJSON(resultIds), Date.now()]
      );
      await this.logAction({ action: 'memory_recalled', reason: stableJSON({ recallId, runId: query.runId ?? null, resultCount: resultIds.length }) });
      // Log only delivered records, after the context budget has been applied.
      // The action log records ids and ranking metadata, never a second copy of
      // private memory text. The operator UI fetches the current node on demand.
      for (const result of results) {
        await this.logAction({ action: 'memory_read', nodeId: result.node.id, reason: stableJSON({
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
    return this.growthWrite(async () => { await this.authorizeRecall(input.recallId,context); return this.recordRecallFeedbackLocked(input); });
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
    const recall = await this.db!.get<any>('SELECT run_id,host_id,result_ids FROM memory_recalls WHERE id=?', [input.recallId]);
    if (!recall) throw new MindPondError('not_found', 'Recall not found');
    if ((recall.run_id ?? null) !== (input.runId ?? null)) throw new MindPondError('scope_denied', 'Recall run identity mismatch', {field:'runId',nextAction:'Use the runId recorded by the original recall; a different run cannot submit its feedback.'});
    if ((recall.host_id ?? null) !== (input.hostId ?? null)) throw new MindPondError('scope_denied', 'Recall host identity mismatch', {field:'hostId',nextAction:'Use the hostId recorded by the original recall; a different host cannot submit its feedback.'});
    const returned = new Set((JSON.parse(recall.result_ids) as Array<{ id: string }>).map(entry => entry.id));
    let recorded = 0, replayed = 0;
    for (const decision of input.decisions) {
      if (!returned.has(decision.memoryId)) throw new MindPondError('invalid_input', 'Feedback may only address a memory returned by this recall', {field:'decisions'});
      const existing = await this.db!.get<any>('SELECT disposition,reason FROM memory_recall_feedback WHERE recall_id=? AND memory_id=?', [input.recallId, decision.memoryId]);
      if (existing) {
        if (existing.disposition !== decision.disposition || (existing.reason ?? null) !== (decision.reason ?? null)) throw new MindPondError('idempotency_conflict', 'Recall feedback conflict');
        replayed += 1;
        continue;
      }
      await this.db!.run('INSERT INTO memory_recall_feedback(recall_id,memory_id,disposition,reason,run_id,host_id,created_at) VALUES (?,?,?,?,?,?,?)',
        [input.recallId, decision.memoryId, decision.disposition, decision.reason ?? null, recall.run_id, recall.host_id, Date.now()]);
      recorded += 1;
    }
    await this.logAction({ action: 'recall_feedback_recorded', reason: stableJSON({ recallId: input.recallId, recorded, replayed }) });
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
    return this.growthWrite(async () => {
      await authorize?.();
      await this.authorizeRecall(input.recallId,context);
      const prior = await this.db!.get<any>('SELECT request_hash,receipt FROM memory_use_reports WHERE id=?',[input.reportId]);
      if (prior) {
        if (prior.request_hash !== requestHash) throw new Error('idempotency_conflict');
        return JSON.parse(prior.receipt);
      }
      const recall = await this.db!.get<any>('SELECT run_id,host_id,result_ids FROM memory_recalls WHERE id=?',[input.recallId]);
      if (!recall) throw new MindPondError('not_found', 'Recall not found');
      if ((recall.run_id ?? null) !== (input.runId ?? null) || (recall.host_id ?? null) !== (input.hostId ?? null))
        throw new MindPondError('scope_denied', 'Recall identity mismatch', {nextAction:'Submit the original recallId, runId and hostId together. A different run or host cannot report use for this recall.'});
      const returned = new Set((JSON.parse(recall.result_ids) as Array<{id:string}>).map(r=>r.id));
      for (const id of observedIds) if (!returned.has(id)) throw new MindPondError('invalid_input', 'Report may only address returned memories', {field:'observations'});
      const signalRows: Array<{id:string;kind:'review_memory'|'review_association';domain:MemoryDomainRef;spaceId:string|null;memoryType:string|null;memoryAId:string;memoryBId:string|null;reason:string;context:string;sourceRefs:SourceReference[]}> = [];
      for (const item of observations) {
        if (!item.issue) continue;
        const node = await this.db!.get<any>('SELECT domain_kind,domain_id FROM nodes WHERE id=?',[item.memoryId]);
        if (!node) throw new Error('Memory to review no longer exists');
        signalRows.push({id:crypto.randomUUID(),kind:'review_memory',domain:{kind:node.domain_kind,id:node.domain_id},spaceId:null,memoryType:null,
          memoryAId:item.memoryId,memoryBId:null,reason:`${item.issue}: ${item.reason}`,context:item.context!,sourceRefs:item.sourceRefs});
      }
      for (const pair of coUses) {
        const rows = await this.db!.all<any>(`SELECT DISTINCT n.id,n.domain_kind,n.domain_id FROM nodes n JOIN memory_memberships m ON m.memory_id=n.id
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
      await this.db!.run('INSERT INTO memory_use_reports(id,recall_id,request_hash,payload,receipt,created_at) VALUES (?,?,?,?,?,?)',
        [input.reportId,input.recallId,requestHash,stableJSON(normalized),stableJSON(receipt),now]);
      for (const row of signalRows) await this.db!.run(`INSERT INTO memory_improvement_signals
        (id,report_id,kind,domain_kind,domain_id,space_id,memory_type,memory_a_id,memory_b_id,reason,context,source_refs,status,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'pending',?,?)`,
        [row.id,input.reportId,row.kind,row.domain.kind,row.domain.id,row.spaceId,row.memoryType,row.memoryAId,row.memoryBId,
          row.reason,row.context,stableJSON(row.sourceRefs),now,now]);
      await this.logAction({action:'memory_use_reported',reason:stableJSON({reportId:input.reportId,recallId:input.recallId,signals:signalRows.length})});
      return receipt;
    });
  }

  /** Pending suggestions are domain-scoped and carry no authority to edit. */
  async listImprovementSignals(context: DomainReadContext|undefined, limit=10) {
    if (!Number.isInteger(limit) || limit<1 || limit>50) throw new Error('limit must be 1..50');
    const domains=context?resolveReadDomains(context):undefined;
    if (domains&&!domains.length) return [];
    const where=domains?domains.map(()=>'(s.domain_kind=? AND s.domain_id=?)').join(' OR '):'1=1';
    const rows=await this.db!.all<any>(`SELECT s.* FROM memory_improvement_signals s WHERE s.status='pending' AND (${where})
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
    return this.growthWrite(async()=>{
      await authorize?.();
      const row=await this.db!.get<any>('SELECT * FROM memory_improvement_signals WHERE id=?',[input.signalId]);
      if(!row)throw new Error('Improvement signal not found');
      const domains=input.context?resolveReadDomains(input.context):undefined;
      if(domains&&!domains.some(d=>d.kind===row.domain_kind&&d.id===row.domain_id))throw new Error('Improvement signal outside readable domains');
      if(row.domain_kind==='session'){
        const session=await this.db!.get<any>("SELECT status FROM memory_domains WHERE kind='session' AND id=?",[row.domain_id]);
        if(!session||!['active','paused'].includes(session.status))throw new Error('Session is closed');
      }
      if(row.status!=='pending'){
        if(row.status===input.status&&row.resolution===input.reason)return{id:input.signalId,status:input.status,replayed:true};
        throw new Error('Improvement signal already resolved differently');
      }
      await this.db!.run('UPDATE memory_improvement_signals SET status=?,resolution=?,updated_at=? WHERE id=?',
        [input.status,input.reason,Date.now(),input.signalId]);
      await this.logAction({action:'memory_improvement_resolved',reason:stableJSON({signalId:input.signalId,status:input.status})});
      return{id:input.signalId,status:input.status,replayed:false};
    });
  }

  async recallFeedbackSummary(): Promise<RecallFeedbackSummary> {
    const counts = await this.db!.get<{recalls:number;returned:number;decisions:string}>(`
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

  private async isNodeReadable(node: MemoryNode, query: MemoryQuery, enforceDimension = true): Promise<boolean> {
    if (!this.matchesNodeScope(node, query, enforceDimension)) return false;
    if (query.operatorAll || node.domain.kind !== 'session') return true;
    const status = await this.db!.get<any>("SELECT status FROM memory_domains WHERE kind='session' AND id=?", [node.domain.id]);
    return status?.status === 'active' || status?.status === 'paused';
  }

  private matchesMembershipScope(membership: MemoryMembership, query: MemoryQuery): boolean {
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

  /** Eligibility shared by every ranked seed channel. SQL refers to the canonical node as n. */
  private seedScope(query: MemoryQuery) {
    const domains = this.queryDomains(query);
    const clauses: string[] = [];
    const params: string[] = [];
    if (!query.operatorAll) {
      clauses.push(`(n.domain_kind,n.domain_id) IN (SELECT json_extract(value,'$.kind'),json_extract(value,'$.id') FROM json_each(?))`,
        "(n.domain_kind!='session' OR EXISTS (SELECT 1 FROM memory_domains d WHERE d.kind='session' AND d.id=n.domain_id AND d.status IN ('active','paused')))");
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
      const a = this.vectorIndex.get(source.id)?.vector;
      if (!a) continue;
      for (let j = i + 1; j < results.length; j++) {
        const target = results[j].node;
        if (target.supersededBy || target.layer === 'L0' || !sameDomain(source.domain,target.domain)) continue;
        const b = this.vectorIndex.get(target.id)?.vector;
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
    let profileHits:Awaited<ReturnType<GraphMemory['profileSearch']>>|undefined;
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
      run('body-zh',selection.id==='legacy'&&!!this.zhVectorIndex,()=>getZhEmbeddingService().status().state==='ready',()=>this.zhAnnSearch(queryText,query,limit)),
      run('literal',!!literals.length,()=>true,()=>this.literalSearch(literals,query,limit)),
      run('time',!!query.preferTime,()=>true,async()=>{
        const t=query.preferTime!,column=t.field==='updatedAt'?'updated_at':'created_at';
        const scope=this.seedScope(query);
        const rows=await this.db!.all<NodeRow[]>(`SELECT ${NODE_COLUMNS_NO_EMBEDDING_N} FROM nodes n
          WHERE n.${column}>=? AND n.${column}<? AND ${scope.where} ORDER BY n.${column} DESC,n.id LIMIT ?`,
          [t.from,t.until,...scope.params,Math.min(limit,40)]);
        return rows.map(row=>this.rowToNode(row)).filter(n=>this.matchesNodeScope(n,query))
          .map((node,i)=>({node,score:1/(i+1)}));
      }),
    ]);
    const auxiliary=await run('semantic-index',(selection.id==='legacy'||!!profileHits)&&vectorEnabled&&!query.embedding?.length&&this.semanticIndex.enabled,()=>true,async()=>{
        const scope=this.seedScope(query);
        const {windows,factors}=await this.semanticIndex.search(queryText,scope,limit,
          this.profileRetrieval.factorModel(selection.id),profileHits?.queryVector);
        const ids=[...new Set([...windows,...factors].map(hit=>hit.id))];
        if(!ids.length)return [];
        const rows=await this.db!.all<Array<NodeRow & {version:number}>>(
          `SELECT ${NODE_COLUMNS_NO_EMBEDDING_N},COALESCE(v.version,0) version FROM nodes n
           LEFT JOIN memory_profile_body_versions v ON v.memory_id=n.id
           WHERE n.id IN (SELECT value FROM json_each(?)) AND ${scope.where}`,[JSON.stringify(ids),...scope.params]);
        const current=new Map(rows.map(row=>[row.id,{node:this.rowToNode(row),version:row.version}]));
        return [['body-window',windows] as const,['factor',factors] as const].flatMap(([channel,hits])=>hits.flatMap(hit=>{
          const record=current.get(hit.id);
          return record?.version===hit.version&&this.matchesNodeScope(record.node,query)?[{channel,node:record.node,score:hit.score,exactFactor:hit.exactFactor}]:[];
        }));
    });
    const hits=await run('anchors',query.useAnchors!==false,()=>false,async()=>{
      const rows=await this.anchors.candidates();
      const eligible=await this.eligibleNodeIds([...new Set(rows.map(r=>r.memory_id))],query);
      const scoped=rows.filter(r=>eligible.has(r.memory_id) && this.matchesMembershipScope({active:true,spaceId:r.space_id,memoryType:r.memory_type} as MemoryMembership,query));
      return [...await this.anchors.search(queryText,scoped,0.3,selection.id==='legacy',true),...(profileHits?.anchors??[])];
    });
    diagnostic.channels.push(...states);
    diagnostic.degraded ||= states.some(s=>s.status==='failed' || (s.status==='unavailable' && s.channel!=='anchors'));
    if(states.some(s=>s.status==='failed') && !states.some(s=>s.status==='available'))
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
          const row=await this.db!.get<any>(`SELECT ${NODE_COLUMNS_NO_EMBEDDING} FROM nodes WHERE id=?`,[h.memoryId]);
          if(row)nodes.set(h.memoryId,this.rowToNode(row));
        }
        const node=nodes.get(h.memoryId);
        if(node && this.matchesNodeScope(node,query))candidates.push({node,score:h.match.similarity,spaceId:h.spaceId,memoryType:h.memoryType,match:h.match});
      }
      channels.set(channel,candidates);
    }
    const merged=new Map<string,{node:MemoryNode;spaceId:string;memoryType:string;strengths:Map<string,number>;matches:Map<string,AnchorMatch>}>();
    const placements=await this.activePlacements([...channels.values()].flatMap(list=>list.map(hit=>hit.node.id)));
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
    const eligible=await this.eligibleNodeIds(await this.profileRetrieval.ownerIds(profileId),query);
    const rows=query.useAnchors===false ? [] : await this.anchors.candidates();
    const scoped=rows.filter(row=>eligible.has(row.memory_id)&&this.matchesMembershipScope({active:true,spaceId:row.space_id,memoryType:row.memory_type} as MemoryMembership,query));
    const hits=await this.profileRetrieval.search(profileId,text,eligible,new Set(scoped.map(row=>row.id)),limit,query.vectorAlgorithm);
    const best=new Map<string,{score:number;version:string|undefined}>();
    for(const hit of hits.body)if(hit.score>(best.get(hit.ownerId)?.score??-1))best.set(hit.ownerId,{score:hit.score,version:hit.version});
    const ids=[...best].sort((a,b)=>b[1].score-a[1].score).slice(0,limit).map(([id])=>id);
    const body:Array<{node:MemoryNode;score:number}>=[];
    if(ids.length){
      const nodes=await this.db!.all<Array<NodeRow & {profile_version:number}>>(`SELECT ${NODE_COLUMNS_NO_EMBEDDING},COALESCE((SELECT version FROM memory_profile_body_versions v WHERE v.memory_id=n.id),0) profile_version FROM nodes n WHERE n.id IN (${ids.map(()=>'?').join(',')})`,ids);
      for(const node of nodes){const memory=this.rowToNode(node);if(best.get(memory.id)?.version===String(node.profile_version)&&eligible.has(memory.id)&&this.matchesNodeScope(memory,query))body.push({node:memory,score:best.get(memory.id)!.score});}
      body.sort((a,b)=>b.score-a.score);
    }
    const anchors:Array<{memoryId:string;spaceId:string;memoryType:string;match:AnchorMatch}>=[];
    const latest=hits.anchors.length ? await this.anchors.candidates() : [];
    const byId=new Map(latest.filter(row=>eligible.has(row.memory_id)&&this.matchesMembershipScope({active:true,spaceId:row.space_id,memoryType:row.memory_type} as MemoryMembership,query)).map(row=>[row.id,row]));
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
    if (!this.db || !this.zhVectorIndex || this.zhVectorIndex.size === 0) return [];
    if (!isChineseText(queryText)) return [];

    const embedding = await getZhEmbeddingService().generateEmbedding(queryText);
    if (embedding.length === 0) return [];

    return this.searchVectorIndex(this.zhVectorIndex, embedding, query, limit);
  }

  private async approximateSearch(index:VectorIndex,query:number[],eligible:Set<string>,limit:number){
    let cached=this.approximateIndexes.get(index);
    if(!cached||cached.generation!==this.indexGeneration){
      const promise=(async()=>{
        const accelerated=new ProfileVectorIndex();
        await accelerated.load(index.getAll().map(item=>({id:item.id,ownerId:item.id,vector:Array.from(item.vector)})),embeddingRuntimeSchema.parse({algorithm:'hnsw'}));
        return accelerated;
      })();
      cached={generation:this.indexGeneration,index:promise};this.approximateIndexes.set(index,cached);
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
    const hits=await this.searchVectorIndex(this.vectorIndex, embedding, query, limit);
    if (query.vectorAlgorithm==='hnsw') {
      const index=await this.approximateIndexes.get(this.vectorIndex)?.index;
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
    const rows = await this.db!.all<NodeRow[]>(
      `SELECT ${NODE_COLUMNS_NO_EMBEDDING} FROM nodes WHERE id IN (${placeholders})`,
      results.map(r => r.id)
    );
    const nodesById = new Map<string, MemoryNode>(rows.map((r: NodeRow) => [r.id, this.rowToNode(r)]));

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
    const trigram=this.textIndexReady?trigramExpression(terms):undefined;
    const filter=trigram?'n.rowid IN (SELECT rowid FROM memory_text WHERE memory_text MATCH ?)':
      terms.map(()=>"(instr(lower(n.content),?)>0 OR instr(lower(n.tags),?)>0)").join(' OR ');
    const params=trigram?[trigram]:terms.flatMap(t=>[t,t]);
    let cursor=0;
    for(;;){
      const rows=await this.db!.all<(NodeRow&{rid:number})[]>(`SELECT n.rowid rid,${NODE_COLUMNS_NO_EMBEDDING_N}
        FROM nodes n WHERE n.rowid>? AND (${filter}) AND ${scope.where} ORDER BY n.rowid LIMIT 256`,[cursor,...params,...scope.params]);
      if(!rows.length)break;
      cursor=rows.at(-1)!.rid;
      for(const row of rows){
        const node=this.rowToNode(row);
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

  private async ngramSearch(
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
    const expression=this.textIndexReady?trigramExpression(discriminative):undefined;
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
          const node = this.rowToNode(row);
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
      const rows=await this.db!.all<NodeRow[]>(`SELECT ${NODE_COLUMNS_NO_EMBEDDING_N} FROM nodes n
        WHERE n.id IN (SELECT value FROM json_each(?)) AND ${scope.where}`,[JSON.stringify(ids),...scope.params]);
      return rows.map(row=>this.rowToNode(row)).filter(node=>this.matchesNodeScope(node,query));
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

  /**
   * Save a raw chat message as an L0 node (append-only, no embedding, no truncation).
   * L0 = raw conversation record. Structured L1 atoms are extracted later by the pipeline.
   *
   * Idempotency: when `messageId` is provided, a durable receipt scoped by session and message
   * is committed atomically with the node and extraction job. This survives restarts
   * and the 5s window below — a host saving the same logical message from multiple
   * call sites (fast-path + task-end capture, retry after interruption) yields one
   * L0 record, not duplicates.
   */
  /** Dedup window: same message within 5s from multiple call sites → skip duplicate */
  private recentSaves = new Map<string, { nodeId: string; ts: number }>();

  async saveMessage(sessionId: string, content: string, role: string, messageId?: string): Promise<string> {
    if (messageId !== undefined) {
      textField(messageId,'messageId',256);textField(sessionId,'sessionId',256);
      textField(role,'role',64);textField(content,'message content',1000000);
      const transcript=`[${role}] ${content}`;
      const key='message:'+digest([sessionId,messageId]);
      const hash=digest({transcript,sessionId});
      return (await this.growthWrite(() => this.ingestTranscriptLocked(transcript,sessionId,key,hash,{messageId,role}))).l0Id;
    }

    // Legacy heuristic: same session+role+content within 5s → return existing node
    const key = digest([sessionId,role,content]);
    const existing = this.recentSaves.get(key);
    if (existing && Date.now() - existing.ts < 5000) {
      return existing.nodeId;
    }

    const node = await this.createNode({
      dimension: 'event',
      layer: 'L0',
      content: `[${role}] ${content}`,
      tags: [role, `session:${sessionId}`],
      sessionId,
      importance: 3,
      source: 'conversation',
    });

    // Track for dedup, prune old entries
    this.recentSaves.set(key, { nodeId: node.id, ts: Date.now() });
    if (this.recentSaves.size > 50) {
      const cutoff = Date.now() - 10000;
      for (const [k, v] of this.recentSaves) {
        if (v.ts < cutoff) this.recentSaves.delete(k);
      }
    }

    return node.id;
  }

  /**
   * Save a decision case — includes root cause and outcome.
   */
  async saveDecision(params: {
    context: string;
    decision: string;
    outcome: string;
    rootCause?: string;
    sessionId?: string;
  }): Promise<MemoryNode> {
    const content = [
      `Context: ${params.context}`,
      `Decision: ${params.decision}`,
      `Outcome: ${params.outcome}`,
      params.rootCause ? `Root Cause: ${params.rootCause}` : null,
    ].filter(Boolean).join('\n');

    return this.createNode({
      dimension: (await this.getDimensionConfiguration()).definitions.some(d=>d.id==='decision'&&d.enabled)?'decision':(await this.getDimensionConfiguration()).defaultDimension,
      content,
      importance: 8,
      tags: ['decision', 'diagnosis'],
      sessionId: params.sessionId,
    });
  }


  // ============================================
  // Connections
  // ============================================

  /**
   * All connections of a node — BOTH outgoing and incoming edges.
   * `direction` is from the queried node's perspective: 'out' = node → neighbor,
   * 'in' = neighbor → node. Results sorted by edge weight desc.
   */
  async getConnections(nodeId: string, context?: DomainReadContext): Promise<{ node: MemoryNode; edge: MemoryEdge; direction: 'out' | 'in' }[]> {
    if (!this.db) throw new Error('Database not initialized');
    if (context) {
      const target = await this.getNodeById(nodeId, { trackAccess: false, context });
      if (!target) throw new Error(`node not found: ${nodeId}`);
    }
    // NOTE: edge columns are explicitly aliased — bare `e.*, n.*` would let
    // n.id clobber e.id in the row object (duplicate column names).
    const rows = await this.db.all<any>(
      `SELECT e.id AS edge_id, e.from_id, e.to_id, e.label, e.weight, e.created_at AS edge_created_at, n.*, 'out' AS direction
         FROM edges e JOIN nodes n ON e.to_id = n.id WHERE e.from_id = ?
       UNION ALL
       SELECT e.id AS edge_id, e.from_id, e.to_id, e.label, e.weight, e.created_at AS edge_created_at, n.*, 'in' AS direction
         FROM edges e JOIN nodes n ON e.from_id = n.id WHERE e.to_id = ?`,
      [nodeId, nodeId]
    );
    const readable = context ? resolveReadDomains(context) : null;
    const mapped: { node: MemoryNode; edge: MemoryEdge; direction: 'out' | 'in' }[] = rows.map((r: any) => ({
      node: this.rowToNode(r),
      edge: {
        id: r.edge_id,
        fromId: r.from_id,
        toId: r.to_id,
        label: r.label,
        weight: r.weight,
        createdAt: r.edge_created_at,
      },
      direction: r.direction as 'out' | 'in',
    }));
    // M02.b: bounded entries never expose neighbors outside the readable set
    // (associations are same-domain by construction; legacy dimension edges are not).
    const filtered = readable ? mapped.filter(c => readable.some(d => sameDomain(d, c.node.domain))) : mapped;
    filtered.sort((a, b) => b.edge.weight - a.edge.weight);
    return filtered;
  }

  /** Get all nodes and edges for graph visualization (excludes embeddings).
   *  Optional layer filter keeps edges whose BOTH endpoints survive the filter —
   *  otherwise L0 raw records drown the structured graph (43% of rpbot's nodes). */
  /** Operator visualization uses the SAME semantic edges as ripple. Provenance
   * is available separately/on demand and never masquerades as co-recall. */
  async getFullGraph(limit=200,layer?:MemoryLayer,options:{spaceId?:string;memoryType?:string;includeEvents?:boolean;context?:DomainReadContext;humanOnly?:boolean;associationsOnly?:boolean;keyword?:string;semanticLayout?:boolean}={}) {
    const where=["n.superseded_by IS NULL","EXISTS(SELECT 1 FROM memory_memberships m WHERE m.memory_id=n.id AND m.active=1"+(options.spaceId?' AND m.space_id=?':'')+(options.memoryType?' AND m.memory_type=?':'')+")"];
    const args:unknown[]=[...(options.spaceId?[options.spaceId]:[]),...(options.memoryType?[options.memoryType]:[])];
    if (options.humanOnly) where.push(GraphMemory.HUMAN_OWNED_NODE_SQL);
    if(options.context) {
      const domains=resolveReadDomains(options.context);
      where.push(domains.length ? '('+domains.map(()=>'(n.domain_kind=? AND n.domain_id=?)').join(' OR ')+')' : '0');
      where.push("(n.domain_kind!='session' OR EXISTS(SELECT 1 FROM memory_domains d WHERE d.kind='session' AND d.id=n.domain_id AND d.status IN ('active','paused')))");
      args.push(...domains.flatMap(d=>[d.kind,d.id]));
    }
    if(!options.includeEvents)where.push("n.dimension!='event' AND n.layer!='L0'");
    if(layer){where.push('n.layer=?');args.push(layer);}
    // Keyword browsing is read-only. Never emit agent recall events for
    // operator searches. Match literal terms, including "%" and "_".
    const terms = options.keyword?.trim().toLowerCase().split(/\s+/).filter(Boolean) ?? [];
    if (terms.length > 12 || (options.keyword?.length ?? 0) > 256)
      throw new MindPondError('invalid_input','搜索最多支持 12 个关键词，共 256 个字符。');
    const match = terms.map(()=> " AND instr(lower(n.content || ' ' || COALESCE(n.tags,'')),?)>0").join('');
    let rows=await this.db!.all<any[]>(`SELECT ${NODE_COLUMNS_NO_EMBEDDING_N} FROM nodes n WHERE ${where.join(' AND ')}${match} ORDER BY n.created_at DESC,n.id LIMIT ?`,[...args,...terms,limit]);
    const matchIds = terms.length ? rows.map(row=>row.id as string) : undefined;
    const activeEvidence = `(NOT EXISTS(SELECT 1 FROM association_evidence e WHERE e.association_id=a.id)
      OR EXISTS(SELECT 1 FROM association_evidence e WHERE e.association_id=a.id AND COALESCE(json_extract(e.payload,'$.review.decision'),'')!='retire'))`;
    if (matchIds?.length && rows.length < limit) {
      // Fill only unused slots with direct, in-scope neighbors. Re-apply
      // every node and edge predicate, even for the all-owners view.
      const adjacent = await this.db!.all<any[]>(`
        WITH hits(id) AS (SELECT value FROM json_each(?))
        SELECT ${NODE_COLUMNS_NO_EMBEDDING_N} FROM nodes n
        JOIN memory_memberships t ON t.memory_id=n.id
        JOIN memory_associations a ON a.member_a_id=t.id OR a.member_b_id=t.id
        JOIN memory_memberships m ON m.id=CASE WHEN a.member_a_id=t.id THEN a.member_b_id ELSE a.member_a_id END
        JOIN nodes other ON other.id=m.memory_id AND n.domain_kind=other.domain_kind AND n.domain_id=other.domain_id
        WHERE m.memory_id IN hits AND n.id NOT IN hits AND m.active=1 AND t.active=1
          AND ${where.join(' AND ')} AND ${activeEvidence}
          ${options.spaceId?' AND a.space_id=?':''} ${options.memoryType?' AND a.memory_type=?':''}
        GROUP BY n.id ORDER BY MAX(a.weight) DESC,n.id LIMIT ?`,
        [JSON.stringify(matchIds),...args,...(options.spaceId?[options.spaceId]:[]),...(options.memoryType?[options.memoryType]:[]),limit-rows.length]);
      rows.push(...adjacent);
    }
    // A recent-only slice can erase an entire rare dimension from the graph.
    // Reserve one readable representative of every identity present in scope;
    // a multi-dimension memory counts for each identity it actually carries.
    if(!matchIds && limit>=1) {
      const hasDimension=(row:any,dimension:string)=>{
        const parsed=safeParse(row.dimensions,[]);
        return Array.isArray(parsed)&&parsed.length?parsed.includes(dimension):row.dimension===dimension;
      };
      const reserved=new Map<string,any>();
      for(const {id:dimension} of (await this.getDimensionConfiguration()).definitions) {
        let representative=rows.find(row=>hasDimension(row,dimension));
        if(!representative) representative=await this.db!.get<any>(
          `SELECT ${NODE_COLUMNS_NO_EMBEDDING_N} FROM nodes n WHERE ${where.join(' AND ')}
           AND ((COALESCE(json_array_length(n.dimensions),0)=0 AND n.dimension=?) OR EXISTS(SELECT 1 FROM json_each(CASE WHEN json_valid(n.dimensions) THEN n.dimensions ELSE '[]' END) d WHERE d.value=?))
           ORDER BY n.created_at DESC LIMIT 1`,[...args,dimension,dimension]);
        if(representative)reserved.set(representative.id,representative);
      }
      if(reserved.size) rows=[...reserved.values(),...rows.filter(row=>!reserved.has(row.id))]
        .slice(0,limit).sort((a,b)=>b.created_at-a.created_at);
    }
    const ids=JSON.stringify(rows.map(r=>r.id));
    const edges=await this.db!.all<any[]>(`SELECT a.*,m.memory_id from_id,t.memory_id to_id FROM memory_associations a
      JOIN memory_memberships m ON m.id=a.member_a_id JOIN memory_memberships t ON t.id=a.member_b_id
      JOIN nodes ax ON ax.id=m.memory_id JOIN nodes bx ON bx.id=t.memory_id
      WHERE ax.domain_kind=bx.domain_kind AND ax.domain_id=bx.domain_id AND m.active=1 AND t.active=1 AND m.memory_id IN (SELECT value FROM json_each(?)) AND t.memory_id IN (SELECT value FROM json_each(?))
      ${options.spaceId?' AND a.space_id=?':''} ${options.memoryType?' AND a.memory_type=?':''}
      AND ${activeEvidence}
      ORDER BY a.weight DESC LIMIT ?`,[ids,ids,...(options.spaceId?[options.spaceId]:[]),...(options.memoryType?[options.memoryType]:[]),limit*4]);
    const references=options.associationsOnly ? [] : await this.db!.all<any[]>(`SELECT r.*,m.memory_id from_id,t.memory_id to_id,m.space_id FROM memory_team_references r
      JOIN memory_memberships m ON m.id=r.source_member_id JOIN memory_memberships t ON t.id=r.target_member_id
      WHERE m.active=1 AND t.active=1 AND m.memory_id IN (SELECT value FROM json_each(?)) AND t.memory_id IN (SELECT value FROM json_each(?))
      ${options.spaceId?' AND m.space_id=?':''} ${options.memoryType?' AND m.memory_type=?':''} LIMIT ?`,[ids,ids,...(options.spaceId?[options.spaceId]:[]),...(options.memoryType?[options.memoryType]:[]),limit]);
    const nodes=rows.map(r=>this.rowToNode(r));
    const similarity=options.semanticLayout ? await this.profileRetrieval.layoutHints(nodes).catch(error=>{
      logger.debug('Layout vectors unavailable',getErrorMessage(error));
      return undefined;
    }) : undefined;
    return {nodes,...(similarity?{similarity}:{}),edges:[...edges.map(r=>({...this.rowToEdge({...r,label:r.memory_type}),kind:'semantic' as const,spaceId:r.space_id})),...references.map(r=>({...this.rowToEdge({...r,label:'team-reference'}),kind:'semantic' as const,directed:true,spaceId:r.space_id}))],
      edgeSource:'memory_associations',...(matchIds ? {matchIds} : {}),window:{limit,returned:rows.length,neighborsOnDemand:true}};
  }

  async graphNeighborhood(nodeId:string,context?:DomainReadContext,limit=60,scope:{spaceId?:string;memoryType?:string;associationsOnly?:boolean}={}) {
    const own=await this.getNodeById(nodeId,{trackAccess:false,context});if(!own)throw new MindPondError('not_found','Memory not found');
    const neighbors=new Map<string,MemoryNode>([[own.id,own]]);const edges:MemoryEdge[]=[];
    const associations=own.kind==='event'?[]:await this.listAssociations(nodeId,{context});
    let total=0;
    for(const a of associations) {
      if(a.evidenceStatus==='retired' || (scope.spaceId && a.spaceId!==scope.spaceId) || (scope.memoryType && a.memoryType!==scope.memoryType))continue;
      const id=a.memoryA?.id===nodeId?a.memoryB?.id:a.memoryA?.id;if(!id)continue;
      const node=await this.getNodeById(id,{trackAccess:false});if(!node)continue;
      if(context && !await this.isNodeReadable(node,{...context,includeEvents:true,includeL0:true},false))continue;
      total++;if(neighbors.size>limit)continue;
      neighbors.set(id,node);edges.push({id:a.id,fromId:nodeId,toId:id,label:a.memoryType,weight:a.weight,createdAt:a.createdAt,kind:'semantic'});
    }
    const references=scope.associationsOnly ? [] : await this.db!.all<any[]>(`SELECT r.*,t.memory_id FROM memory_team_references r JOIN memory_memberships m ON m.id=r.source_member_id JOIN memory_memberships t ON t.id=r.target_member_id WHERE m.memory_id=? AND m.active=1 AND t.active=1 ${scope.spaceId?' AND m.space_id=?':''} ${scope.memoryType?' AND m.memory_type=?':''}`,[nodeId,...(scope.spaceId?[scope.spaceId]:[]),...(scope.memoryType?[scope.memoryType]:[])]);
    for(const reference of references) {
      const node=await this.getNodeById(reference.memory_id,{trackAccess:false});if(!node)continue;
      if(context && !await this.isNodeReadable(node,{...context,includeEvents:true,includeL0:true},false))continue;
      total++;if(neighbors.size>limit)continue;
      neighbors.set(node.id,node);edges.push({id:reference.id,fromId:nodeId,toId:node.id,label:'team-reference',kind:'semantic',directed:true,weight:reference.weight,createdAt:reference.created_at});
    }
    for(const c of await this.getConnections(nodeId,context)) {
      if(!['derived_from','distills','aggregates'].includes(c.edge.label))continue;
      total++;if(neighbors.size>limit)continue;
      neighbors.set(c.node.id,c.node);edges.push({...c.edge,kind:'provenance'});
    }
    return {nodes:[...neighbors.values()].map(({embedding,...n})=>n),edges,total,truncated:total>edges.length};
  }

  /** Explicit evidence traversal; not called by ordinary ripple. */
  async traceMemory(nodeId:string,context?:DomainReadContext,maxDepth=3,limit=50) {
    const first=await this.getNodeById(nodeId,{trackAccess:false,context});if(!first)throw new Error('Memory not found');
    const nodes=new Map<string,MemoryNode>([[nodeId,first]]),edges:MemoryEdge[]=[];
    const queue=[{id:nodeId,depth:0}];let truncated=false;
    while(queue.length) {
      const current=queue.shift()!;
      const links=(await this.getConnections(current.id,context)).filter(c=>c.direction==='out' && ['derived_from','distills','aggregates'].includes(c.edge.label));
      if(current.depth>=maxDepth){if(links.length)truncated=true;continue;}
      for(const link of links) {
        if(!nodes.has(link.node.id)) {
          if(nodes.size>=limit){truncated=true;continue;}
          nodes.set(link.node.id,link.node);queue.push({id:link.node.id,depth:current.depth+1});
        }
        edges.push({...link.edge,kind:'provenance'});
      }
    }
    return {nodes:[...nodes.values()].map(({embedding,...n})=>n),edges,truncated};
  }

  /** Historical edge view for diagnostics; not the knowledge/ripple graph. */
  async getLegacyGraph(limit = 200, layer?: MemoryLayer): Promise<{ nodes: MemoryNode[]; edges: MemoryEdge[] }> {
    if (!this.db) throw new Error('Database not initialized');
    const layerSql = layer ? `WHERE layer = ?` : ``;
    const nodeRows = await this.db.all<any>(
      `SELECT ${NODE_COLUMNS_NO_EMBEDDING} FROM nodes ${layerSql} ORDER BY created_at DESC LIMIT ?`,
      layer ? [layer, limit] : [limit]
    );
    if (nodeRows.length === 0) return { nodes: [], edges: [] };
    // 知识网络补全（2026-09-18）：窗口=最新 N 节点，但新知识节点的知识-知识边多连向窗外老知识，
    // 边查询要求两端都在窗口内 → 全被裁掉，画布 0 边。把窗外知识对端拉进窗口（上限 limit/3）。
    const ids = nodeRows.map((r: any) => r.id);
    const ph = ids.map(() => '?').join(',');
    const partnerRows = await this.db.all<any>(
      `SELECT DISTINCT ${NODE_COLUMNS_NO_EMBEDDING_N}
       FROM nodes n
       WHERE n.id IN (
         SELECT CASE WHEN e.from_id IN (${ph}) THEN e.to_id ELSE e.from_id END
         FROM edges e WHERE e.from_id IN (${ph}) OR e.to_id IN (${ph})
       )
       AND n.id NOT IN (${ph})
       AND n.dimension != 'event' AND COALESCE(n.layer, 'L1') != 'L0'
       ORDER BY n.created_at DESC LIMIT ?`,
      [...ids, ...ids, ...ids, ...ids, Math.floor(limit / 3)]
    );
    const allRows = [...nodeRows, ...partnerRows];
    const allIds = allRows.map((r: any) => r.id);
    const ph2 = allIds.map(() => '?').join(',');
    const edgeRows = await this.db.all<any>(
      `SELECT id, from_id, to_id, label, weight, created_at FROM edges
       WHERE from_id IN (${ph2}) AND to_id IN (${ph2})
       ORDER BY created_at DESC LIMIT ?`,
      [...allIds, ...allIds, limit * 2]
    );
    return {
      nodes: allRows.map((r: any) => this.rowToNode(r)),
      edges: edgeRows.map((r: any) => this.rowToEdge(r)),
    };
  }

  async getStats(context?:DomainReadContext): Promise<{ total: number; byDimension: Record<Dimension, number>; byLayer: Record<string, number>; bySession: Record<string, number> }> {
    if (!this.db) throw new Error('Database not initialized');
    const domains=context?resolveReadDomains(context):undefined;
    const where=domains?' WHERE ('+domains.map(()=>'(n.domain_kind=? AND n.domain_id=?)').join(' OR ')+") AND (n.domain_kind!='session' OR EXISTS(SELECT 1 FROM memory_domains d WHERE d.kind='session' AND d.id=n.domain_id AND d.status IN ('active','paused')))":'';
    const parameters=domains?.flatMap(d=>[d.kind,d.id])??[];
    const total = await this.db.get<{ c: number }>(`SELECT COUNT(*) as c FROM nodes n${where}`,parameters);
    const dims = await this.db.all<any>(`SELECT j.value AS dimension, COUNT(*) AS c FROM nodes n, json_each(CASE WHEN n.dimensions IS NULL OR n.dimension='event' THEN json_array(n.dimension) ELSE n.dimensions END) j${where} GROUP BY j.value`,parameters);
    const layers = await this.db.all<any>(`SELECT layer, COUNT(*) as c FROM nodes n${where} GROUP BY layer`,parameters);
    const byDim: Record<string, number> = {};
    for (const d of dims) byDim[d.dimension] = d.c;
    const byLayer: Record<string, number> = {};
    for (const l of layers) byLayer[l.layer || 'L1'] = l.c;
    return {
      total: total?.c || 0,
      byDimension: byDim as Record<Dimension, number>,
      byLayer,
      bySession: {},
    };
  }

  async pondIdentity(): Promise<string> {
    return (await this.getMeta('pond_instance_id'))!;
  }

  /** Receipts contain only offsets. Resolve against the same authorized version. */
  async recallExcerpts(recallId:string,authorized:ReadonlyMap<string,MemoryNode>){
    const row=await this.db!.get<{result_ids:string}>('SELECT result_ids FROM memory_recalls WHERE id=?',[recallId]);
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
    const row=await this.db!.get<{result_ids:string}>('SELECT result_ids FROM memory_recalls WHERE id=?',[recallId]);
    if(!row)throw new MindPondError('scope_denied','Recall unavailable in current scope');
    for(const entry of JSON.parse(row.result_ids) as Array<{id:string}>) {
      const node=await this.getNodeById(entry.id,{trackAccess:false});
      if(!node)throw new MindPondError('scope_denied','Recall target no longer available in current scope');
      await this.assertNodeInReadableDomains(node,context);
    }
  }

  async close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closing = true;
    for (const timer of this.backgroundTimers) clearTimeout(timer);
    this.backgroundTimers.clear();
    this.closePromise = (async () => {
      await this.artifacts?.close();
      await this.discussions?.close();
      await this.building?.close();
      await this.offices?.close();
      await this.collaboration?.closeWaits();
      await this.profileRetrieval?.close();
      this.profileBuildScheduled.clear();
      await this.coordinator.shutdown(async () => {
        await Promise.allSettled([...this.backgroundWork]);
        if (this.db) { await this.db.close(); this.db = null; }
      });
    })();
    return this.closePromise;
  }

  // ============================================
  // Internal
  // ============================================

  /**
   * Row → MemoryNode.
   * `includeEmbedding` decodes the 768-dim BLOB into a JS array — only used
   * by single-node reads (getNodeById). Search/BFS rows don't even SELECT
   * the embedding column, so the vector stays [] on those paths.
   */
  private rowToNode(row: NodeRow, includeEmbedding = false): MemoryNode {
    const dimensions:KnowledgeDimension[]=row.dimensions ? safeParse(row.dimensions,[]) : normalizeDimensions(undefined,row.dimension);
    return {
      dimensions,kind:row.dimension==='event'?'event':'knowledge',
      id: row.id,
      dimension: (row.dimension==='event' ? 'event' : row.primary_dimension&&dimensions.includes(row.primary_dimension)?row.primary_dimension: dimensions.includes(row.dimension as KnowledgeDimension) ? row.dimension : dimensions[0] ?? row.dimension) as Dimension,
      layer: (row.layer || 'L1') as MemoryLayer,
      content: row.content || '',
      embedding: includeEmbedding && row.embedding
        ? this.bufferToVector(row.embedding)
        : [],
      importance: row.importance ?? 5,
      tags: safeParse(row.tags, []),
      verified: row.verified === 1,
      source: row.source || undefined,
      domain: storedDomain(row),
      sessionId: row.session_id || undefined,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      accessCount: row.access_count ?? 0,
      supersededBy: row.superseded_by ?? undefined,
      ...(row.superseded_by===row.id?{quarantined:true}:{}),
    };
  }

  private rowToEdge(row: any): MemoryEdge {
    return {
      id: row.id,
      fromId: row.from_id,
      toId: row.to_id,
      label: row.label,
      weight: row.weight,
      createdAt: row.created_at,
    };
  }
}

function safeParse(str: string | null, fallback: any): any {
  if (!str) return fallback;
  try { return JSON.parse(str); } catch { return fallback; }
}

// Singleton
export const graphMemory = new GraphMemory();
