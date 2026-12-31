import { type AnchorMatch, type MemoryAnchor, type StoredAnchor } from './anchors.js';
import { type RecallBudget } from './context-assembly.js';
import { dimensionPolicy } from './dimension-config.js';
import { type DomainReadContext, type MemoryDomainRef } from './domain.js';
import { sourceWindows, type LinkNote, type Relation } from './evidence-context.js';
import { GrowthStore, type SourceReference, type SynthesizeOperation } from './growth.js';
import { type ReviewFocus } from './incremental-review.js';
import { type KnowledgeDimension } from './knowledge.js';
import { type LinkCandidate } from './link-review.js';
import type {WorkingReads} from './working-reads.js';
import { type TimeWindow } from './recall-strategy.js';

export type { KnowledgeDimension, MemoryAnchor, StoredAnchor };
/** Trusted service callbacks run while the SQLite writer lock is held.
 * Kept outside model arguments and receipt hashes. */
export interface MemoryWriteHooks {
  authorize?: () => Promise<void>;
  /** Manager-approved, preview-specific receipt. Never read from a model plan. */
  reviewedImpact?: string;
  /** Revise this exact existing link without creating or redirecting one. */
  existingAssociation?: {id:string;updatedAt:number};
  authorizeAssociation?: (memoryAId:string, memoryBId:string) => Promise<void>;
  saved?: (id:string) => Promise<void>;
  workingReads?: WorkingReads;
  expectedAUpdatedAt?: number;
  expectedBUpdatedAt?: number;
}
export interface MemoryEditPatch {
  dimensions?:KnowledgeDimension[]; replaceMembershipIds?:string[]; anchors?:MemoryAnchor[]; content?:string; importance?:number;
  tags?:string[]; verified?:boolean; expectedUpdatedAt?:number; expectedContent?:string;
  sourceRefs?:SourceReference[]; teamAuthorization?:string; context?:DomainReadContext; reason?:string; idempotencyKey?:string;
}

export type Dimension = string;

/** @deprecated Legacy SQLite storage values only. Use getDimensionPolicy() for configured identities. */
export const VALID_DIMENSIONS: Dimension[] = ['fact', 'event', 'decision', 'lesson', 'skill'];

/** Memory layers (inspired by TencentDB Agent Memory L0-L3) */
export type MemoryLayer = 'L0' | 'L1' | 'L2' | 'L3';
export type { MemoryDomainKind, MemoryDomainRef, TeamOperation } from './domain.js';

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

/** An unordered, bidirectional association between two placements of one owner. */
export interface AssociationBasis { relation?: Relation; reason: string; context: string }
export interface AssociationEvidence extends AssociationBasis {
  id: string; createdAt: number;
  memberAId: string; memberBId: string; versionA: number; versionB: number;
  review?: { decision: 'confirm' | 'retire'; reason: string; at: number;
    memberAId: string; memberBId: string; versionA: number; versionB: number };
}
export interface RelatedMemory extends AssociationBasis {
  expectedUpdatedAt?: number;
  memoryId?: string; membershipId?: string; spaceId?: string; memoryType?: string;
  score: number;
}
export type SaveOptions = {
    dimensions?: KnowledgeDimension[]; anchors?: MemoryAnchor[];
    dimension?: Dimension; source?: string; tags?: string[]; importance?: number; sessionId?: string;
    domain?: MemoryDomainRef; teamAuthorization?: string;
    memberships?: Array<{ spaceId: string; memoryType?: string }>; related?: RelatedMemory[]; layeredAssociations?: boolean;
    sourceRefs?: SourceReference[]; idempotencyKey?: string;
  };
export type SavePreview = Omit<SaveOptions, 'anchors' | 'related'> & { content: string; anchors?: unknown; related?: unknown };
export interface MemoryAssociation {
  id: string;
  /** An empty common field means the two explicit placements differ. */
  spaceId: string;
  memoryType: string;
  placementA?: Pick<MemoryMembership,'spaceId'|'memoryType'>;
  placementB?: Pick<MemoryMembership,'spaceId'|'memoryType'>;
  outsideFilters?: boolean;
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
  /** False disables episode fallback and suggestions for this search. */
  episodes?:boolean;
  /** Descriptive conditions only. These never select permissions. */
  situation?:import('./episodes/model.js').Situation;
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
  embedding?: number[];      // optional pre-computed vector for the primary text query
  nodeId?: string;
  dimension?: Dimension | Dimension[];  // search bias filter
  /** Every step, including an explicitly reviewed link, must match the filter. */
  spaceId?: string | string[];
  /** Types permitted at every step of the search. */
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
  episodeUse?:'reference'|'check_conditions'|'check_exception';
  /** Retrieval hints only. Verify locally before using the original. */
  assumed?:Record<string,string>;
  viaProfile?:{membershipId:string;hops:number};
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
  supplementAvailable?:boolean;
  nextCursor?:string|null;remaining?:number;
  retrieval?:RetrievalDiagnostics;
  contextBudget?: RecallBudget;
  recallId: string;
  results: SearchResult[];
}

export const APPLICABILITY=['applies','excluded','unknown'] as const;
export const ACTION_CONDITIONS=['met','unmet','unknown'] as const;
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
    {id: string; kind: 'save'; input: {content: string} & SaveOptions} |
    {id: string; kind: 'update'; nodeId: string; input: MemoryEditPatch} |
    {id: string; kind: 'use_report'; input: Omit<MemoryUseReportInput, 'hostId'|'runId'|'reportId'>}
  >;
}
export interface MemoryUseReportInput {
  reportId: string;
  recallId: string;
  /** Only an originating role receipt can withdraw its exact assumption. */
  envMismatch?: boolean;
  runId?: string;
  hostId?: string;
  task: string;
  outcome: 'completed' | 'partial' | 'failed' | 'unknown';
  observations: Array<{
    memoryId: string;
    disposition: RecallDisposition;
    reason: string;
    /** Are the prerequisites of the action satisfied, even if a warning helped avoid it? */
    actionCheck?: {action:string;prerequisites:typeof ACTION_CONDITIONS[number]};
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
  allowEpisodeSuggestions?:true;
  episodeHints?:import('./episodes/organization.js').EpisodeHint[];
  id: string;
  domain: MemoryDomainRef;
  /** Optional selection filters. Actual placements are on each issued member. */
  spaceId?: string;
  memoryType?: string;
  status: 'leased' | 'completed';
  attempts: number;
  createdAt: number;
  leaseExpiresAt?: number;
  /** When present, deliver a directory then acknowledged pages from this snapshot. */
  pageSizeChars?: number;
  /** Complete source material and read versions; never an implicit corpus. */
  members: Array<{ membership: MemoryMembership; memory: MemoryNode; profileDetails?: Awaited<ReturnType<GrowthStore['profileGet']>> }>;
  associations?: MemoryAssociation[];
  focus?: ReviewFocus;
  classificationReview?: boolean;
  /** Bounded, filtered suggestions only. Never authorizes another source. */
  classificationContext?: {
    spaces: Array<{spaceId:string;active:number}>;
    types: Array<{memoryType:string;active:number}>;
    moreSpaces:boolean;moreTypes:boolean;
  };
  linkCandidates?: LinkCandidate[];
  dimensionPolicy?:Awaited<ReturnType<typeof dimensionPolicy>>;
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
  | import('./episodes/model.js').EpisodeSuggestion
  | {kind:'reclassify';membershipIds:string[];targetSpaceId?:string;targetMemoryType?:string;reason:string}
  | {kind:'discard';membershipIds:string[];reason:string}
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
