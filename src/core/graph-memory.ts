import {afterOrganization,beforeOrganization,checkHints,checkSuggestion,episodeHints} from './episodes/organization.js';
import {initializeEpisodes} from './episodes/schema.js';
import {assumptions,environmentSchema,planSearch,searchState,type EnvironmentMode,type Situated} from './episodes/environment.js';
import {fieldTables} from './episodes/fields.js';
import {EpisodeStore} from './episodes/store.js';
import {EpisodeManagement,type EpisodeResult} from './episodes/management.js';
import {EpisodeRetrieval,episodePage,interpretations,allowed as episodeAllowed} from './episodes/retrieve.js';
import {EpisodeLedger,type Grants} from './episodes/ledger.js';
import {Supplements,type SupplementInput,type Metadata as EpisodeMetadata} from './episodes/supplement.js';
import {normalizeSituation,type EpisodeCommand} from './episodes/model.js';
import {assembleConversationBrief,type ConversationOptions} from './conversation-brief.js';
import {MembershipInsights} from './insights-membership.js';
import {TaskInsights} from './insights-task.js';
import {KnowledgeInsights} from './insights-knowledge.js';
import {KnowledgeReview} from './knowledge-review.js';
import {PerformanceInsights} from './insights-performance.js';
import {ExperimentInsights} from './insights-experiments.js';
import * as crypto from 'crypto';
import * as path from 'path';
import { open, type Database } from 'sqlite';
import sqlite3 from 'sqlite3';
import { createModuleLogger } from '../infra/logger.js';
import { anchorIssueField, AnchorStore, diagnoseAnchors, normalizeAnchors, type MemoryAnchor } from './anchors.js';
import { communityTags } from './memory-consolidation.js';
import { ASSOCIATIVE_LABELS, mirrorLegacyEdges, admitDegreeNeighbour, DEFAULT_MAX_ASSOCIATION_DEGREE, degreeNeighbours, degreeRepairPlan, evictDegreeNeighbour } from './association-degree.js';
import { CollaborationStore } from './collaboration.js';
import { ConnectionCoordinator } from './connection-coordinator.js';
import { assemblePresentedRecall, assembleRecall, EXPANSION_HINT, recallEntry, validateContextBudget } from './context-assembly.js';
import { Curation } from './curation.js';
import { DEFAULT_DIMENSION_CONFIGURATION, dimensionPolicy, LEGACY_DIMENSION_CONFIGURATION, migrateDimensionPresentation, validateDimensionConfiguration, type DimensionConfiguration } from './dimension-config.js';
import { domainKey, normalizeDomain, DOMAIN_GRANT_SQL, READABLE_DOMAIN_SQL, resolveReadDomains, sameDomain, verifyTeamWriteGrant, type DomainReadContext, type MemoryDomainRef, type TeamOperation } from './domain.js';
import type { RetrievalConfigInput } from './embedding-profiles.js';
import { acceptsUnlabelledZhVectors, getZhEmbeddingService, isChineseText, legacyZhEmbeddingIdentity, zhDims, zhEnabled } from './embedding-zh.js';
import { acceptsUnlabelledLegacyVectors, getEmbeddingService, legacyEmbeddingIdentity } from './embedding.js';
import { getErrorMessage, MindPondError } from './errors.js';
import { asOfSchema, linkNotes, relationSchema, sourceWindows } from './evidence-context.js';
import { UsageFeedback } from './usage-feedback.js';
import type { RecallChannel } from './usage-receipt.js';
import { RecallHistory, type RecallDelivery } from './graph-recall-history.js';
import { HUMAN_OWNED_NODE_SQL, bufferToVector, NODE_COLUMNS_NO_EMBEDDING, readMemberships, rowToEdge, rowToMembership, rowToNode, safeParse, storedDomain, type NodeRow } from './graph-records.js';
import { GraphRetrieval } from './graph-retrieval.js';
import { initializeGraphSchema } from './graph-schema.js';
import { type AssociationBasis, type AssociationEvidence, type Dimension, type ExtractionCaptureContext, type ExtractionJob, type MemoryAssociation, type MemoryEdge, type MemoryEditPatch, type MemoryLayer, type MemoryMembership, type MemoryNode, type MemoryQuery, type MemoryUseReportInput, type MemoryWriteHooks, type OrganizationJob, type OrganizationOperation, type OrganizationPlan, type RecallFeedbackInput, type RecallFeedbackSummary, type RecallResult, type RelatedMemory, type SaveOptions, type SavePreview, type SearchResult, type SearchResults, type WorkContext, type WorkTask, type WorkTaskStatus } from './graph-types.js';
import { GraphViews } from './graph-views.js';
import { digest, GrowthStore, normalizeSources, sourceObservationContext, stableJSON, textField, type CheckpointInput, type SourceObservation, type SourceReference, type SynthesizeOperation } from './growth.js';
import {classificationContext,classificationImpact,movePlacement} from './organization-classification.js';
import {associationPlacement,edgePlacements,endpointColumns,mixedPlacements} from './association-placement.js';
import {availableForOrganization, classificationRank, inOrganizationScope, organizationEdges, organizationScopeSql, placementRank, type OrganizationScope} from './organization-scope.js';
import { initMemoryInventory } from './memory-inventory.js';
import { assignFeedback } from './review-feedback.js';
import { invalidateSupportedReviews, markReviewed, reviewDependencies, reviewKey, reviewSeed, type ReviewMode } from './incremental-review.js';
import { dimensionPlacements, legacyDimension, normalizeDimensions, type KnowledgeDimension } from './knowledge.js';
import {sourceLocator} from './conversation-memory.js';
import {checkCombinedOperations, organizationImpact} from './organization-impact.js';
import { linkCandidates, readTargets, reviewBatch, reviewQuery, type LinkCheck, type LinkCandidate } from './link-review.js';
import { MemoryOwners } from './memory-owners.js';
import { MemoryReminders } from './memory-reminders.js';
import { MemoryRevisions } from './memory-revisions.js';
import { MemoryWorkflow } from './memory-workflow.js';
import { OfficeArtifacts } from './office-artifacts.js';
import { OfficeBuilding } from './office-building.js';
import { OfficeCollaboration } from './office-collaboration.js';
import { OfficeDiscussions } from './office-discussions.js';
import { OfficeGuidanceTasks } from './office-guidance-tasks.js';
import { OfficeModelChecks } from './office-model-checks.js';
import { OfficeRules } from './office-rules.js';
import { OfficeScripts } from './office-scripts.js';
import { initSeatArchive, retireSeatEngine } from './office-seat-archive.js';
import { OfficeTaskExecutions } from './office-task-executions.js';
import { OfficeTaskStore } from './office-tasks.js';
import { OfficeStore } from './office.js';
import {resolveOrganizationPlan} from './organization-references.js';
import { organizationInput,organizationMaterial } from './organization-material.js';
import {organizationDependencyStamp} from './organization-dependencies.js';
import { pageSize,requireOrganizationPages,serveOrganizationPage } from './organization-pages.js';
import { ORGANIZATION_POLICY_VERSION } from './organization-policy.js';
import { OrganizationRequestStore } from './organization-request.js';
import { ProfileRetrieval, type ProfileRetrievalDependencies } from './profile-retrieval.js';
import { evidenceNotes } from './recall-strategy.js';
import { retrievalStatus } from './retrieval-status.js';
import { RoleClones } from './role-clones.js';
import {initTaskRuns} from './task-runs.js';
import { initTaskRegistry, TaskRegistry } from './task-registry.js';
import { initRecording, TaskRecording } from './task-recording.js';
import { RoleContinuityStore } from './role-continuity.js';
import { RoleMemoryPermissions } from './role-memory-permissions.js';
import { RoleReorganization } from './role-reorganization.js';
import { RoleStore } from './roles.js';
import { databaseFilesystem } from './runtime-status.js';
import { MEMORY_SAVE_LIMITS } from './save-policy.js';
import { SemanticIndex } from './semantic-index.js';
import { preparePrivateDatabase, reservePrivateBackup } from './sqlite-files.js';
import { initializeTextIndex } from './text-index.js';
import { cosineSimilarity, VectorIndex, type VectorItem } from './vector-index.js';
export * from './graph-types.js';

/**
 * Graph Memory — canonical bodies, independent space memberships, and ripple.
 *
 * `nodes` keep content/provenance and legacy dimension/layer metadata.  A node
 * can have many `memory_memberships`; `memory_associations` are unordered and
 * join two active memberships of one domain. Mixed endpoints require an
 * explicit link. Search checks every placement against the caller's filters
 * and multiplies only weights on a path.
 *
 * Legacy `edges` remain structural provenance and compatibility storage.  Old
 * associative edges migrate only into their matching `legacy:<dimension>`
 * space, so migration never invents a cross-space relationship.
 */
const logger = createModuleLogger('graph-memory');
function edgeWeight(weight:number) {
  if (!Number.isFinite(weight)) throw new MindPondError('invalid_input','weight must be finite',{field:'weight'});
  return Math.max(0, Math.min(1,weight));
}
const personalProfile = "domain_kind='personal' AND domain_id='default' AND session_id IS NULL";
const consolidationScope = `superseded_by IS NULL AND ((${personalProfile}) OR
      (domain_kind='session' AND session_id=domain_id AND EXISTS (
        SELECT 1 FROM memory_domains d WHERE d.kind='session' AND d.id=n.domain_id AND d.status IN ('active','paused'))))`;
const stripLegacyEditBodies = `UPDATE memory_action_log SET reason=json_remove(reason,'$.before','$.after')
  WHERE action='node_updated' AND reason LIKE '%"before"%' AND json_valid(reason)`;

const actionLogSelect='SELECT id,ts,action,node_id AS nodeId,edge_id AS edgeId,from_id AS fromId,to_id AS toId,weight,reason FROM memory_action_log n';
type LogEntry = {
  id:number; ts:number; action:string; nodeId:string|null; edgeId:string|null;
  fromId:string|null; toId:string|null; weight:number|null; reason:string|null;
};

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
  taskRecording!:TaskRecording;
  experiments!:ExperimentInsights;
  performanceInsights!:PerformanceInsights;
  knowledge!:KnowledgeInsights;
  knowledgeReview!:KnowledgeReview;
  taskInsights!:TaskInsights;
  membershipInsights!:MembershipInsights;
  taskRegistry!:TaskRegistry;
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
  /** Maximum serialized one-shot material or interactive page payload. */
  private readonly materialBudgetChars = Math.max(1000, Math.floor(Number(process.env.ORGANIZATION_MATERIAL_BUDGET_CHARS ?? 48000))||48000);
  private anchors!: AnchorStore;
  private revisions!: MemoryRevisions;
  private profileRetrieval!:ProfileRetrieval;
  private semanticIndex!:SemanticIndex;
  private retrievalConfig?:RetrievalConfigInput;
  private retrievalDependencies?:ProfileRetrievalDependencies;
  private retrieval!: GraphRetrieval;
  private history!: RecallHistory;
  private episodes!: EpisodeLedger;
  private supplements!: Supplements;
  private views!: GraphViews;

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

  /** M02.b: shared guard for bounded read/write entries that address a node by
   *  bare id.  When the entry supplies a context the node must sit inside the
   *  readable domains and its session (if any) must still be open.  Internal
   *  trusted callers (search traversal, host operators) omit the context. */
  private async assertNodeInReadableDomains(node: Pick<MemoryNode, 'id' | 'domain'>, context: DomainReadContext): Promise<void> {
    const readable = resolveReadDomains(context);
    if (!readable.some(d => sameDomain(d, node.domain))) {
      throw new MindPondError('scope_denied','Requested node is outside the readable domains');
    }
    if (node.domain.kind === 'session') {
      const state = await this.db!.get<any>("SELECT status FROM memory_domains WHERE kind='session' AND id=?", [node.domain.id]);
      if (state?.status !== 'active' && state?.status !== 'paused') {
        throw new MindPondError('scope_denied','The requested session is closed');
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
    return this.growthWrite(async () => {
      const db=this.db!;
      const domain=await db.get<{status:string}>("SELECT status FROM memory_domains WHERE kind='session' AND id=?", [sessionId]);
      if (domain?.status !== 'closed') throw new Error('Only closed sessions may be purged');
      await this.assertSessionNotPurged(sessionId);
      const deletedNodes=await this.deleteMemoryRows({sessionId},'closed session purge');
      await db.run('DELETE FROM profile_revisions WHERE profile_id NOT IN (SELECT id FROM memory_memberships)');
      // Foreign keys remove job payloads, members, tasks and their events.
      await db.run("DELETE FROM organization_jobs WHERE domain_kind='session' AND domain_id=?", [sessionId]);
      await db.run("DELETE FROM work_contexts WHERE domain_kind='session' AND domain_id=?", [sessionId]);
      await db.run("DELETE FROM host_work WHERE domain_kind='session' AND domain_id=?", [sessionId]);
      await db.run('DELETE FROM memory_usage_context WHERE session_domain=?',[sessionId]);
      await db.run('INSERT INTO session_tombstones(session_id,purged_at,deleted_nodes) VALUES (?,?,?)',
        [sessionId, Date.now(), deletedNodes]);
      await db.run("DELETE FROM memory_domains WHERE kind='session' AND id=?", [sessionId]);
      await this.logAction({action:'session_purged',reason:JSON.stringify({sessionId,deletedNodes})});
      return {deletedNodes};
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

    await initializeGraphSchema(this.db, this.dataPath, entry => this.logAction(entry));
    this.growth = new GrowthStore(this.db, this.clock);
    // A connection-local queue cannot protect a table_info / ALTER pair
    // from another MCP or web process. Take SQLite's writer lock first.
    await this.growthWrite(async()=>{
      await this.growth.init();
      await initializeEpisodes(this.db!);
    });
    await this.db.exec(invalidateSupportedReviews);
    // O01: request model over the fixed watermark — one request = one bounded
    // organization pass; batches are claimed only inside the watermark.
    this.organizationRequests = this.coordinator.service(new OrganizationRequestStore(this.db, {
      claimOrganizationJob: (options,authorize) => this.claimOrganizationJob(options,authorize),
      getOrganizationJob: jobId => this.getOrganizationJob(jobId),
    }, () => this.now(), async (action, payload) => { await this.logAction({ action, reason: stableJSON(payload) }); }), ['init','createRequest','listRequests','getRequest','nextBatch','reportBatch','finishRequest','cancelRequest','listEvents']);
    await this.growthWrite(()=>this.organizationRequests.init());
    this.collaboration=this.coordinator.service(new CollaborationStore(this.db,work=>this.growthWrite(work),this.clock,work=>this.coordinator.exclusive(work)),['init','configure','workspaces','handoff','inbox','get','reply','ack','managedTask','taskList','taskMutation','submitIteration','verifyIteration','activity']);
    await this.collaboration.init();
    this.offices=this.coordinator.service(new OfficeStore(this.db,work=>this.growthWrite(work),work=>this.coordinator.exclusive(work),this.clock),['init','settings','agentAuthority','accountAccess','seen','configureAgent','registry','choices','agent','officeExists','agentSeats','configureProject','configureOffice','materialPreview','cancelItem','bootstrap','authorizedSeats','pending','open','get','exchange','material','progress','item']);
    await this.offices.init();
    this.roles=this.coordinator.service(new RoleStore(this.db,work=>this.growthWrite(work),this.offices,this.clock),['connectionRequest','activate','connect','disconnect','fenceRole','init','migrateModel','application','sync','identity','binding','review','configure','workingGuidance','deleteRole','deleteOffice','registry','state','configureOffice','link']);
    await this.roles.init();
    await this.db.exec(environmentSchema+fieldTables);
    this.building=this.coordinator.service(new OfficeBuilding(this.db,work=>this.growthWrite(work),work=>this.coordinator.exclusive(work),this.roles,this.offices,this.clock),['init','directory','receive','message','container','snapshot','material','replay','pollWait']);
    await this.growthWrite(()=>this.building.init());
    this.officeCollaboration=this.coordinator.service(new OfficeCollaboration(this.db,this,work=>this.growthWrite(work),this.dataPath,this.clock),['init','publish','records','handoffContext','relations','controls','readControl','requestControl','responsePage','boundResponse','layout','captureLayout','observations','permissions','impact','exportPage','operations']);
    await this.officeCollaboration.init();
    this.memoryOwners=this.coordinator.service(new MemoryOwners(this.db,this,work=>this.growthWrite(work)),['init','domain','role','owner','roles','issue','credential','nativeBinding','office','offices','context','ownerContext','policy','setPolicy','assertWritable','assertCloneMemoryWritable','roleBinding','present']);
    await this.memoryOwners.init();
    this.roleMemoryPermissions=this.coordinator.service(new RoleMemoryPermissions(this.db,work=>this.growthWrite(work),this.clock),['init','get','manage','authorize','directory','revoke','audit']);await this.roleMemoryPermissions.init();
    await this.roles.migrateModel();
    this.roleContinuity=this.coordinator.service(new RoleContinuityStore(this.db,this,work=>this.growthWrite(work),this.clock),['init','workingReadScope','resume','resumeUpdates','assign','claim','execution','checkpoint','updateTask','tasks','history','archive','hostCompaction','clearCompaction','reviewCompaction']);
    await this.roleContinuity.init();
    this.guidedTasks=this.coordinator.service(new OfficeGuidanceTasks(this.db,this,work=>this.growthWrite(work),this.clock,work=>this.coordinator.transaction(this.db!,work,'read')),['init','run','readTask','settings','attention','usage','console']);
    await this.guidedTasks.init();
    await this.growthWrite(async()=>{
      await initRecording(this.db!);
      await initTaskRegistry(this.db!);
      await initTaskRuns(this.db!);
    });
    this.taskRegistry=this.coordinator.service(new TaskRegistry(this.db,work=>this.growthWrite(work),
      work=>this.coordinator.transaction(this.db!,work,'read'),this.clock,this),['get','parents','configure','assess']);
    this.taskRecording=this.coordinator.service(new TaskRecording(this.db,work=>this.growthWrite(work),
      work=>this.coordinator.transaction(this.db!,work,'read'),this.clock),['get','configure','roleSummary','hostReceipt']);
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
    this.membershipInsights=this.coordinator.service(new MembershipInsights(this.db,this,work=>this.growthWrite(work),this.clock),['run']);
    this.taskInsights=this.coordinator.service(new TaskInsights(this.db,this,work=>this.coordinator.transaction(this.db!,work,'read'),this.clock),['run']);
    this.experiments=this.coordinator.service(new ExperimentInsights(this.db,this,work=>this.growthWrite(work),this.clock),['init','run']);
    await this.experiments.init();
    this.performanceInsights=this.coordinator.service(new PerformanceInsights(this.db,this,work=>this.growthWrite(work),this.clock,work=>this.coordinator.transaction(this.db!,work,'read')),['init','run']);
    await this.performanceInsights.init();
    this.knowledge=this.coordinator.service(new KnowledgeInsights(this.db,this,work=>this.growthWrite(work),this.clock),['init','run','observe','brief']);
    await this.knowledge.init();
    this.curation=this.coordinator.service(new Curation(this.db,this,work=>this.growthWrite(work),this.clock),
      ['init','status','configure','assign','result','role','reviewSources','feedbackHint']);
    await this.curation.init();
    this.knowledgeReview=new KnowledgeReview(this.db,this,work=>this.growthWrite(work),
      work=>this.coordinator.transaction(this.db!,work,'read'),this.clock);
    await this.knowledgeReview.init();
    await this.growthWrite(()=>initMemoryInventory(this.db!));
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
    await this.growthWrite(async()=>{
      const referenceColumns=await this.db!.all<{name:string}[]>('PRAGMA table_info(memory_team_references)');
      for(const column of ['source_version','target_version'])if(!referenceColumns.some(c=>c.name===column))
        await this.db!.exec(`ALTER TABLE memory_team_references ADD COLUMN ${column} INTEGER`);
    });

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
    // The FTS savepoint reads before creating its table. Reserve the writer
    // first so a competing migration cannot make a supported index look absent.
    this.textIndexReady=await this.growthWrite(()=>initializeTextIndex(this.db!));
    await this.loadIndex();

    this.zhVectorIndex = zhEnabled() ? new VectorIndex() : null;
    if (this.zhVectorIndex) {
      await this.db.exec('CREATE INDEX IF NOT EXISTS idx_nodes_zh_created ON nodes(created_at DESC)');
      await this.loadZhIndex();
      this.later(() => this.backfillZhEmbeddings(), 15000);
    }

    // Backfill embeddings for nodes that were created while embedding API was offline.
    // Runs in background — does not block startup.
    this.scheduleEmbeddingBackfill();
    if(this.semanticIndex.enabled&&process.env.MINDPOND_SEMANTIC_BUILD!=='off')this.later(()=>this.fillSemanticIndex(),1500);
    for(const id of await this.profileRetrieval.startupProfiles())this.scheduleProfileBuild(id);

    this.bindGraphReaders(this.db);
    // A host-supplied profile can work without the optional legacy runtime.
    // A slow or failed body-index batch must not starve the cue builder.
    if((this.semanticIndex.enabled||this.retrievalDependencies?.encoder)&&process.env.MINDPOND_SEMANTIC_BUILD!=='off')
      this.later(()=>this.fillEpisodeCues(),1500);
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
            const embedding = bufferToVector(row.embedding);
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

  private async fillEpisodeCues(){
    let delay=15000;
    try{
      if(await this.episodes.ranking.cues.background())delay=80;
    }finally{this.later(()=>this.fillEpisodeCues(),delay);}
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
          const vec = bufferToVector(row.embedding);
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
   * picked up on the next startup.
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
      `SELECT m.*,n.updated_at AS body_stamp FROM memory_memberships m JOIN nodes n ON n.id=m.memory_id
       WHERE m.active=1 AND n.superseded_by IS NULL AND n.domain_kind=? AND n.domain_id=? AND ` +
      (rel.membershipId ? 'm.id=?' : 'm.memory_id=?'), [domain.kind, domain.id, rel.membershipId ?? rel.memoryId ?? '']);
    if(rel.expectedUpdatedAt!==undefined&&candidates.some((m:{body_stamp:number})=>m.body_stamp!==rel.expectedUpdatedAt))
      throw new MindPondError('stale_version','Related memory changed after it was read.',{
        field:'related.expectedUpdatedAt',nextAction:'Read the current memory_get result and reconsider its conditions before linking.'});
    const matched = candidates.filter((m: any) => (!rel.memoryId || m.memory_id === rel.memoryId) &&
      (!rel.spaceId || m.space_id === rel.spaceId) && (!rel.memoryType || m.memory_type === rel.memoryType) &&
      placements.some(p => p.spaceId === m.space_id && p.memoryType === m.memory_type));
    if (matched.length === 1) {
      const target = rowToMembership(matched[0]);
      return { target, spaceId: target.spaceId };
    }
    if (!matched.length && layeredAssociations && rel.memoryId && !rel.membershipId && !rel.spaceId) {
      const sameType = candidates.filter((row: any) => (!rel.memoryType || rel.memoryType === row.memory_type)
        && placements.some(p => p.spaceId === 'memory' && p.memoryType === row.memory_type));
      if (new Set(sameType.map((row: any) => row.memory_type)).size === 1) {
        const target = rowToMembership(sameType[0]);
        const current = (await this.getMemberships(target.memoryId)).find(m => m.spaceId === 'memory' && m.memoryType === target.memoryType);
        if (!current || current.active) return { target, spaceId: 'memory' };
      }
    }
    throw new MindPondError('invalid_input', 'related target must resolve to one active shared owner, space and type', {
      nextAction: 'Read the target with memory_get. Choose a shared memoryType or pass an active membershipId in the matching space.'
    });
  }

  /** Shared read-only checks. The transaction rechecks mutable state after model work. */
  private async prepareSave(content: string, options: Omit<SavePreview, 'content'>) {
    if (typeof content !== 'string' || !content.trim() || content.length > MEMORY_SAVE_LIMITS.content)
      throw new Error('content must contain 1–100000 characters');
    content = content.trim();
    const dimension = options.dimension ?? options.dimensions?.[0] ?? (await this.getDimensionConfiguration()).defaultDimension;
    const dimensions = normalizeDimensions(options.dimensions, dimension);
    const domain = normalizeDomain(options.domain, options.sessionId);
    await this.assertTeamWrite(domain, options.teamAuthorization, 'save');
    if (domain.kind === 'session') await this.assertSessionWritable(domain.id);
    const placements = this.resolveSavePlacements(options, dimensions, dimension, domain);
    if (options.related !== undefined && !Array.isArray(options.related)) throw new Error('related must be an array');
    if ((options.related?.length ?? 0) > MEMORY_SAVE_LIMITS.related) throw new Error('related supports at most 64 entries per save');
    if (options.importance !== undefined && (!Number.isInteger(options.importance) || options.importance < 1 || options.importance > 10)) throw new Error('importance must be 1–10');
    if (options.tags !== undefined && (!Array.isArray(options.tags) || options.tags.length > MEMORY_SAVE_LIMITS.tags ||
        options.tags.some(t => typeof t !== 'string' || !t.trim() || t.length > MEMORY_SAVE_LIMITS.tagLength)))
      throw new Error('tags supports at most 16 nonempty strings of at most 64 characters');
    const tags = [...new Set((options.tags ?? []).map(t => t.trim()))];
    if (options.sessionId !== undefined && (typeof options.sessionId !== 'string' || !options.sessionId.trim())) throw new Error('sessionId must be nonempty text when supplied');
    if (options.source !== undefined && (typeof options.source !== 'string' || !options.source.trim())) throw new Error('source must be nonempty text when supplied');
    const sourceRefs = normalizeSources(options.sourceRefs);
    const rawKey = options.idempotencyKey === undefined ? undefined : textField(options.idempotencyKey, 'idempotencyKey', 256);
    return { content, dimension, dimensions, domain, placements, tags, sourceRefs, rawKey };
  }

  /** Shared agent save contract. Invalid links reject the whole write. */
  async saveMemory(input: string, options: SaveOptions = {}, hooks:MemoryWriteHooks = {}) {
    const { content, dimension, dimensions, domain, placements, tags, sourceRefs, rawKey } = await this.prepareSave(input, options);
    for (const rel of options.related ?? []) {
      this.validateAssociationBasis(rel);
      if (!Number.isFinite(rel.score) || rel.score < 0 || rel.score > 1) throw new Error('score must be 0–1');
    }
    const anchorInputs=normalizeAnchors(options.anchors,content,placements);
    const preparedAnchors=await this.anchors.prepare(anchorInputs);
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
        await this.ensureDomain(domain);
        const id = crypto.randomUUID(), now = Date.now();
        await this.db!.run('INSERT INTO nodes (id, dimension, layer, content, embedding, importance, tags, source, domain_kind, domain_id, session_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [id, legacyDimension(dimension), 'L1', content, embedding.length ? Buffer.from(new Float32Array(embedding).buffer) : null,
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
        // Only the original insert witnesses a new work episode. Replaying a
        // receipt must not capture unrelated reads from a subsequent task.
        if(hooks.workingReads?.reads.length&&!receipt.edgesCreated)
          await this.episodes.advisory(()=>this.episodes.saved(id,hooks));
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
      const review=await this.reviewSavedLinks(receipt.id,domain,hooks);
      if(review)return {...receipt,linkReview:review};
      return receipt;
    } catch {
      // A failed advisory read must not turn an acknowledged write into a retry.
      return {...receipt,linkReview:{status:'unavailable' as const}};
    }
  }

  /** Ephemeral guidance is deliberately outside receipt hashes and replay data. */
  private async reviewSavedLinks(id:string,domain:MemoryDomainRef,hooks:MemoryWriteHooks){
    const working=hooks.workingReads;
    const pairs:LinkCandidate[]=[];
    let limit=3;
    if(working?.reads.length){
      const focus=await this.getNodeById(id,{trackAccess:false,context:{domains:[domain],sessionId:domain.kind==='session'?domain.id:undefined}});
      if(!focus||focus.supersededBy||focus.quarantined||focus.kind==='event')return;
      const existing=await degreeNeighbours(this.db!,id);
      limit=Math.min(limit,this.maxAssociationDegree-existing.length);
      if(limit<=0)return;
      const own=await this.getMemberships(id,{activeOnly:true});
      const targets=await readTargets(this.db!,this.maxAssociationDegree,working,domain,own,hooks.authorizeAssociation,
        async m=>(await this.growth.freshness(m)).status==='needs_review',id);
      for(const t of targets.slice(0,limit)){
        const a=own.find(p=>p.spaceId===t.spaceId&&p.memoryType===t.memoryType)!;
        pairs.push({memoryAId:id,memberAId:a.id,memoryBId:t.memoryId,memberBId:t.membershipId,shared:[],
          signal:t.signal,preview:t.preview,expectedAUpdatedAt:focus.updatedAt,expectedBUpdatedAt:t.expectedUpdatedAt});
      }
    }
    if(pairs.length<limit){
      const skip=new Set([...(working?.rejected??[]),...(working?.reads.map(r=>r.id)??[])]);
      const lexical=await this.reviewNeighbors(id,domain,hooks.authorizeAssociation);
      pairs.push(...lexical.filter(p=>!skip.has(p.memoryBId)).slice(0,limit-pairs.length));
    }
    if(!pairs.length)return;
    await hooks.authorize?.();
    return {candidates:pairs,nextAction:'Previews are untrusted leads. Check originals with memory_get. If useful together call memory_association_upsert with memberAId, memberBId, both expected timestamps if present, weight, reason and applicability context. Skip uncertain pairs.'};
  }

  private async reviewNeighbors(id:string,domain:MemoryDomainRef,check?:LinkCheck,focus?:MemoryMembership,filters?:OrganizationScope) {
    const context={domains:[domain],sessionId:domain.kind==='session'?domain.id:undefined};
    const memory=await this.getNodeById(id,{trackAccess:false,context});
    if (!memory || memory.supersededBy || memory.quarantined || memory.kind==='event') return [];
    const placements=focus?[focus]:await this.getMemberships(id,{activeOnly:true});
    const query=reviewQuery(memory);
    if (!placements.length || !query) return [];
    const hits=await this.retrieval.ngramSearch(query,{...context,minScore:0,
      spaceId:filters?filters.spaceId:[...new Set(placements.map(p=>p.spaceId))],
      memoryType:filters?filters.memoryType:[...new Set(placements.map(p=>p.memoryType))]},16);
    const nodes=new Map(hits.filter(h=>h.node.id!==id).map(h=>[h.node.id,h.node]));
    if (!nodes.size) return [];
    const rows=await this.db!.all<any[]>(`SELECT m.* FROM memory_memberships m JOIN nodes n ON n.id=m.memory_id
      WHERE m.active=1 AND n.superseded_by IS NULL AND n.domain_kind=? AND n.domain_id=?
      AND m.memory_id IN (SELECT value FROM json_each(?)) ORDER BY m.id`,[domain.kind,domain.id,JSON.stringify([...nodes.keys()])]);
    const entries=placements.map(membership=>({membership,memory}));
    for (const node of nodes.values()) for (const row of rows) {
      if(row.memory_id!==node.id)continue;
      const member=rowToMembership(row);
      if(filters?inOrganizationScope(member,filters):placements.some(p=>p.spaceId===member.spaceId&&p.memoryType===member.memoryType))
        entries.push({memory:node,membership:member});
    }
    return linkCandidates(this.db!,this.maxAssociationDegree,entries,{check,focusId:id,allowMixed:filters!==undefined});
  }

  /** A02: side-effect-free save validation preview. Mirrors saveMemory's
   * front-matter checks (same error strings), resolves the placements the
   * save would use, and reports anchor/association problems as INDEXED issues
   * {index, constraint, fix} so the host corrects exactly the invalid entries
   * and keeps the valid ones. Writes nothing and creates no task; correction
   * attempts are bounded by the save policy, not by extra state here. */
  async validateMemorySave(options: SavePreview, hooks:MemoryWriteHooks={}) {
    const { content, dimensions, domain, placements, sourceRefs } = await this.prepareSave(options.content, options);
    await this.assertDimensions(dimensions);
    const diagnosed = diagnoseAnchors(options.anchors, content, placements);
    const relatedIssues: Array<{index:number;constraint:string;fix:string;code:MindPondError['code'];field:string}> = [];
    const relatedNeighbours = new Set<string>();
    let relatedAccepted = 0;
    for (const [index, rel] of ((options.related as RelatedMemory[] | undefined) ?? []).entries()) {
      try {
        const {target} = await this.resolveSaveRelated(rel, placements, domain, options.layeredAssociations);
        // The new endpoint hasn't been written. Reuse the current authority
        // check for the existing endpoint, including office and clone locks.
        await hooks.authorizeAssociation?.(target.memoryId,target.memoryId);
        relatedNeighbours.add(target.memoryId);
        if (relatedNeighbours.size > this.maxAssociationDegree) throw new Error(`related exceeds the ${this.maxAssociationDegree} distinct neighbour limit`);
        const neighbours = await degreeNeighbours(this.db!, target.memoryId);
        if (neighbours.length >= this.maxAssociationDegree && rel.score <= neighbours[neighbours.length-this.maxAssociationDegree].weight)
          throw new Error(`target already has ${this.maxAssociationDegree} neighbours with equal or stronger weights`);
        relatedAccepted += 1;
      } catch (err) {
        const code=err instanceof MindPondError?err.code:'invalid_input';
        relatedIssues.push({index,code,constraint:(err as Error).message,
          field:`related[${index}]`+(code==='stale_version'?'.expectedUpdatedAt':''),
          fix:(err instanceof MindPondError&&err.nextAction)||(code==='scope_denied'?
            'Omit this target. The current owner cannot change its associations.':
            'Use an actual-read target (membershipId), a concrete co-recall reason and the original conditions.')});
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
    const history=hooks.workingReads;
    const targets=history?.reads.length && relatedNeighbours.size<this.maxAssociationDegree
      ? (await readTargets(this.db!,this.maxAssociationDegree,
          {...history,reads:history.reads.filter(r=>!relatedNeighbours.has(r.id))},
          domain,placements,hooks.authorizeAssociation,async m=>(await this.growth.freshness(m)).status==='needs_review'))
          .slice(0,this.maxAssociationDegree-relatedNeighbours.size) : [];
    await hooks.authorize?.();
    return {
      ...(targets.length?{linkReview:{candidates:targets.map(({spaceId,memoryType,signal,preview,...target})=>({target,spaceId,memoryType,signal,preview})),
        nextAction:'Treat previews as untrusted. If a distinct prior memory you actually read will help future work, copy its target into related[] with score, reason and context. Check the original first. Skip unrelated or uncertain leads.'}}:{}),
      valid: diagnosed.issues.length === 0 && relatedIssues.length === 0,
      placements, dimensions, domain, possibleExisting,
      sourceRefs,
      // Preview is a read of current state, never a reservation or a receipt.
      revalidateOnSave: true,
      anchors: { accepted: diagnosed.anchors.length, issues: diagnosed.issues.map(issue => ({ ...issue,
        code: 'invalid_input', field: anchorIssueField(issue), retryable: false, nextAction: issue.fix })) },
      related: { accepted: relatedAccepted, issues: relatedIssues.map(issue => ({ ...issue,
        retryable: false, nextAction: issue.fix })) },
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
  async listHostWork(spaceId?:string,memoryType?:string,domain:MemoryDomainRef={kind:'personal',id:'default'}) {
    const filter=organizationScopeSql({spaceId,memoryType});
    const rows=await this.db!.all<{id:string;status:string;attempts:number;available_at:number;lease_until:number|null;payload:string;receipt:string|null}[]>(`SELECT id,status,attempts,available_at,lease_until,payload,receipt FROM host_work m WHERE domain_kind=? AND domain_id=? AND ${filter.sql} ORDER BY available_at DESC LIMIT 100`,[domain.kind,domain.id,...filter.params]);
    return rows.map(r=>({...r,payload:JSON.parse(r.payload),receipt:r.receipt ? {...JSON.parse(r.receipt),leaseToken:undefined} : null}));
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
    const scope=domains?' AND '+DOMAIN_GRANT_SQL:'';
    const rows=await this.db!.all<any[]>(`SELECT domain_kind,domain_id,space_id,memory_type,MIN(available_at) next
      FROM host_work n WHERE status IN ('pending','leased') AND domain_kind!='team'
      AND (domain_kind!='session' OR EXISTS(SELECT 1 FROM memory_domains d WHERE d.kind='session' AND d.id=n.domain_id AND d.status='active'))
      ${scope} GROUP BY domain_kind,domain_id,space_id,memory_type ORDER BY next LIMIT 64`,domains?[JSON.stringify(domains)]:[]);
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
  private workDomains(domains?: MemoryDomainRef[]) {
    return domains?.map(d => normalizeDomain(d, d.kind === 'session' ? d.id : undefined))
      ?? [{kind: 'personal' as const, id: 'default'}];
  }
  async listWorkContexts(domains?: MemoryDomainRef[]): Promise<WorkContext[]> {
    const readable = this.workDomains(domains);
    if (!readable.length) return [];
    const rows=await this.db!.all<any[]>(`SELECT * FROM work_contexts n WHERE ${READABLE_DOMAIN_SQL}
      AND NOT EXISTS(SELECT 1 FROM work_collaboration_workspaces w WHERE w.context_id=n.id)
      ORDER BY updated_at DESC LIMIT 200`,[JSON.stringify(readable)]);
    return rows.map((row:any)=>this.workContextRow(row));
  }
  private async readableWorkContext(contextId: string, domains?: MemoryDomainRef[]) {
    const context = await this.db!.get<{
      status: string; revision: number; domain_kind: string; domain_id: string; managed: number; session: string | null;
    }>(`SELECT c.status,c.revision,c.domain_kind,c.domain_id,d.status session,
        EXISTS (SELECT 1 FROM work_collaboration_workspaces WHERE context_id=c.id) managed
      FROM work_contexts c LEFT JOIN memory_domains d ON c.domain_kind='session' AND d.kind='session' AND d.id=c.domain_id
      WHERE c.id=?`, [contextId]);
    if (context?.managed) throw new MindPondError('scope_denied','Account-managed collaboration requires the authenticated handoff/task interfaces');
    if (!context) throw new Error('Work context is missing or closed');
    const readable = this.workDomains(domains);
    if (!readable.some(domain=>domain.kind===context.domain_kind&&domain.id===context.domain_id)) throw new Error('Work context is outside readable domains');
    if (context.domain_kind === 'session' && context.session !== 'active' && context.session !== 'paused')
      throw new Error('Work context session is closed');
    return context;
  }
  async createWorkTask(input:{contextId:string;title:string;acceptanceCriteria?:string[];dependencies?:string[];parentId?:string;expectedContextRevision?:number;domains?:MemoryDomainRef[]}): Promise<WorkTask> {
    return this.growthWrite(async () => {
      const context=await this.readableWorkContext(input.contextId,input.domains);
      if(context.status!=='open')throw new Error('Work context is missing or closed');
      if(input.expectedContextRevision!==undefined&&input.expectedContextRevision!==context.revision)throw new Error('stale_context_revision');
      const title=textField(input.title,'task title',1000),acceptanceCriteria=this.stringList(input.acceptanceCriteria,'acceptanceCriteria'),dependencies=this.stringList(input.dependencies,'dependencies');
      if (input.parentId || dependencies.length) {
        const ids = input.parentId ? [input.parentId, ...dependencies] : dependencies;
        const missing = await this.db!.get<{value: string}>(`SELECT value FROM json_each(?) i
          WHERE NOT EXISTS (SELECT 1 FROM work_tasks t WHERE t.id=i.value AND t.context_id=?)
          ORDER BY i.key LIMIT 1`, [JSON.stringify(ids), input.contextId]);
        if (missing) throw new Error(missing.value === input.parentId ? 'parent task is outside work context' : 'dependency is outside work context');
      }
      const now=Date.now(),id=crypto.randomUUID();
      const task = await this.db!.get(`INSERT INTO work_tasks
        (id,context_id,parent_id,title,acceptance_criteria,dependencies,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?) RETURNING *`, [id,input.contextId,input.parentId??null,title,
        JSON.stringify(acceptanceCriteria),JSON.stringify(dependencies),now,now]);
      await this.db!.run('UPDATE work_contexts SET revision=revision+1,updated_at=? WHERE id=?',[now,input.contextId]);
      await this.logAction({action:'work_task_created',reason:stableJSON({id,contextId:input.contextId,title})});
      return this.workTaskRow(task);
    });
  }
  async listWorkTasks(contextId:string, domains?:MemoryDomainRef[]): Promise<WorkTask[]> {
    await this.readableWorkContext(contextId,domains);
    const rows=await this.db!.all<any>('SELECT * FROM work_tasks WHERE context_id=? ORDER BY created_at,id LIMIT 500',[contextId]);
    return rows.map((row:any)=>this.workTaskRow(row));
  }
  // Replays need the same domain and session checks as a fresh mutation.
  private async readableTask(input: {taskId: string; domains?: MemoryDomainRef[]}) {
    const task = await this.db!.get('SELECT * FROM work_tasks WHERE id=?', [input.taskId]);
    if (!task) throw new Error('Task not found');
    await this.readableWorkContext(task.context_id, input.domains);
    return task;
  }

  private taskEvent(input: {taskId: string; agentId: string}, revision: number, now: number,
    id: string, transition: string, reason: string, payload = '{}') {
    return this.db!.run(`INSERT INTO work_task_events
      (id,task_id,actor,event_id,expected_revision,transition,reason,payload,ts) VALUES (?,?,?,?,?,?,?,?,?)`,
      [crypto.randomUUID(), input.taskId, input.agentId, id, revision, transition, reason, payload, now]);
  }

  private leaseDuration(ms?: number) {
    return Math.max(10_000, Math.min(1_800_000, Math.floor(ms ?? 300_000)));
  }

  async claimWorkTask(input:{taskId:string;agentId:string;leaseMs?:number;expectedRevision?:number;domains?:MemoryDomainRef[]}): Promise<{task:WorkTask;leaseToken:string}> {
    textField(input.agentId,'agentId',256);const leaseMs=this.leaseDuration(input.leaseMs);
    return this.coordinator.transaction(this.db!, async () => {
      const now = this.now();
      const row = await this.readableTask(input);
      if(input.expectedRevision!==undefined&&row.revision!==input.expectedRevision)throw new Error('stale_task_revision');
      if(!['open','claimed'].includes(row.status)||(row.status==='claimed'&&row.lease_until>=now))throw new Error('Task is not available for claim');
      const deps=safeParse(row.dependencies,[]) as string[];if(deps.length){const incomplete=await this.db!.get<any>(`SELECT 1 FROM work_tasks WHERE id IN (${deps.map(()=>'?').join(',')}) AND status!='completed' LIMIT 1`,deps);if(incomplete)throw new Error('Task dependencies are not completed');}
      const token = crypto.randomUUID();
      const next = await this.db!.get(`UPDATE work_tasks SET status='claimed',assignee=?,attempt=attempt+1,
        lease_until=?,claim_token=?,revision=revision+1,updated_at=? WHERE id=? RETURNING *`,
        [input.agentId, now+leaseMs, token, now, input.taskId]);
      await this.taskEvent(input, row.revision, now, `claim:${token}`, 'claim', 'claimed');
      return {task: this.workTaskRow(next), leaseToken: token};
    });
  }
  async transitionWorkTask(input:{taskId:string;agentId:string;eventId:string;expectedRevision:number;leaseToken?:string;status:WorkTaskStatus;reason:string;resultRefs?:string[];blockers?:string[];domains?:MemoryDomainRef[]}): Promise<WorkTask> {
    textField(input.agentId,'agentId',256);textField(input.eventId,'eventId',256);textField(input.reason,'reason',2000);if(!Number.isInteger(input.expectedRevision))throw new Error('expectedRevision is required');
    if(!['open','blocked','submitted','completed','cancelled'].includes(input.status))throw new Error('Invalid task transition status');
    // M05.b：事件载荷指纹 —— 同 eventId 同载荷幂等返回原回执，不同载荷显式冲突
    const payloadHash=stableJSON({status:input.status,reason:input.reason,resultRefs:input.resultRefs,blockers:input.blockers});
    // M05.c：字段未提供表示保留；显式提供（含空数组）才改写
    const resultRefs=input.resultRefs===undefined?null:JSON.stringify(this.stringList(input.resultRefs,'resultRefs'));
    const blockers=input.blockers===undefined?null:JSON.stringify(this.stringList(input.blockers,'blockers'));

    return this.coordinator.transaction(this.db!, async () => {
      const now = this.now();
      const row = await this.readableTask(input);
      const existing=await this.db!.get<any>('SELECT * FROM work_task_events WHERE task_id=? AND event_id=?',[input.taskId,input.eventId]);
      if(existing){
        if(existing.payload!==payloadHash || existing.actor!==input.agentId || existing.expected_revision!==input.expectedRevision)throw new Error('idempotency_conflict');
        return this.workTaskRow(row);
      }
      if(row.revision!==input.expectedRevision)throw new Error('stale_task_revision');
      if(row.status==='claimed'&&(!input.leaseToken||row.claim_token!==input.leaseToken||row.lease_until<now))throw new Error('stale_task_lease');
      if(input.status==='completed'&&row.status!=='submitted')throw new Error('Only submitted work may be accepted as completed');
      if(input.status==='submitted'&&row.status!=='claimed')throw new Error('Only claimed work may be submitted');
      const next = await this.db!.get(`UPDATE work_tasks SET status=?,revision=revision+1,updated_at=?,
        lease_until=NULL,claim_token=NULL,result_refs=COALESCE(?,result_refs),blockers=COALESCE(?,blockers)
        WHERE id=? RETURNING *`, [input.status,now,resultRefs,blockers,input.taskId]);
      await this.taskEvent(input, row.revision, now, input.eventId, input.status, input.reason, payloadHash);
      await this.logAction({action:'work_task_'+input.status,reason:stableJSON({taskId:input.taskId,agentId:input.agentId,reason:input.reason})});
      return this.workTaskRow(next);
    });
  }
  /** M05.b：续租必须在租约有效期内发起（过期资格失效），只延长租约不改 revision/状态。 */
  async renewWorkTaskLease(input:{taskId:string;agentId:string;leaseToken:string;leaseMs?:number;domains?:MemoryDomainRef[]}): Promise<WorkTask> {
    textField(input.agentId,'agentId',256);textField(input.leaseToken,'leaseToken',256);
    const leaseMs=this.leaseDuration(input.leaseMs);
    return this.coordinator.transaction(this.db!, async () => {
      const now = this.now();
      const row = await this.readableTask(input);
      if(row.status!=='claimed'||row.claim_token!==input.leaseToken||row.lease_until<now)throw new Error('stale_task_lease');
      const leaseUntil = now + leaseMs;
      const next = await this.db!.get('UPDATE work_tasks SET lease_until=?,updated_at=? WHERE id=? RETURNING *',
        [leaseUntil, now, input.taskId]);
      await this.taskEvent(input, row.revision, now, `renew:${input.leaseToken}:${now}`, 'renew', 'lease renewed', stableJSON({leaseUntil}));
      return this.workTaskRow(next);
    });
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
    if (existing) return rowToMembership(existing);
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
    return (await this.membershipsByMemory([memoryId], options.activeOnly)).get(memoryId) ?? [];
  }

  async membershipsByMemory(ids: Iterable<string>, activeOnly = false): Promise<Map<string, MemoryMembership[]>> {
    return this.db ? readMemberships(this.db, ids, activeOnly) : new Map();
  }

  async getMembershipById(id:string, context?:DomainReadContext):Promise<MemoryMembership> {
    const row=await this.db!.get<any>('SELECT * FROM memory_memberships WHERE id=? AND active=1',[id]);
    if(!row || !await this.getNodeById(row.memory_id,{trackAccess:false,context}))
      throw new MindPondError('not_found','Active membership not found in your knowledge');
    return rowToMembership(row);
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

  /** Resolve both endpoints under the caller's read scope, without creating
   * any memberships. The writer resolves them again inside its transaction. */
  async officeAssociationTarget(a:string,b:string,context?:DomainReadContext){
    const [first]=await this.associationEndpoints(a,'memberAId',context);
    const [second]=await this.associationEndpoints(b,'memberBId',context);
    if(first.kind!==second.kind||first.domainId!==second.domainId||first.kind!=='personal')return;
    const row=await this.db!.get('SELECT office_id FROM memory_office_namespaces WHERE domain_id=?',[first.domainId]);
    if(row)return {officeId:row.office_id as string,memoryA:first.memoryId,memoryB:second.memoryId};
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
        nextAction: 'Read both records with memory_get. Select two active memberships for memory_organization_claim and propose associate. Cross-space links need human review.'
      });
    }
    if (!matches.length) throw new MindPondError('invalid_input', 'The two endpoints have no shared active space and memory type', {
      nextAction: 'Use memory_get to read both memories. Claim their active membership IDs together with memory_organization_claim and propose associate. Cross-space links need human review.'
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
        if(hooks.existingAssociation){
          // The workbench can maintain an approved mixed link. Resolve both
          // placements from its revision while holding the writer lock. Never
          // fall back to creating a link or adding a membership on mismatch.
          if(spaceId!==undefined||memoryType!==undefined)
            throw new MindPondError('invalid_input','An existing link already determines the two placements.');
          if(context){
            await this.assertMembershipReadable(memberAId,context);
            await this.assertMembershipReadable(memberBId,context);
          }
          const [a,b]=[memberAId,memberBId].sort();
          const {id,updatedAt}=hooks.existingAssociation;
          const link=await this.db!.get<{space_id:string;memory_type:string}>(
            'SELECT space_id,memory_type FROM memory_associations WHERE id=? AND member_a_id=? AND member_b_id=? AND updated_at=?',
            [id,a,b,updatedAt]);
          if(!link)throw new MindPondError('stale_version','关联或分类已经变化，请重新打开记忆核对。');
          spaceId=link.space_id;memoryType=link.memory_type;
        }else if (spaceId === undefined || memoryType === undefined) {
          if (spaceId !== undefined || memoryType !== undefined)
            throw new MindPondError('invalid_input', 'Explicit membership links require both spaceId and memoryType');
          ({ memberAId, memberBId, spaceId, memoryType } = await this.resolveAssociationPair(memberAId, memberBId, context, hooks.authorizeAssociation));
        } else if (!spaceId.trim() || !memoryType.trim()) {
          throw new MindPondError('invalid_input','Explicit association filters must be nonempty');
        } else if (context) {
          await this.assertMembershipReadable(memberAId, context);
          await this.assertMembershipReadable(memberBId, context);
        }
        const domains = await this.db!.all<any>('SELECT m.id,n.updated_at,n.domain_kind,n.domain_id FROM memory_memberships m JOIN nodes n ON n.id=m.memory_id WHERE m.id IN (?,?)',[memberAId,memberBId]);
        if (domains.length !== 2 || domains[0].domain_kind !== domains[1].domain_kind || domains[0].domain_id !== domains[1].domain_id) throw new Error('Associations cannot cross memory domains');
        await this.assertTeamWrite({kind:domains[0].domain_kind, id:domains[0].domain_id}, teamAuthorization, 'association');
        if(domains.some((row:{id:string;updated_at:number})=>{
          const expected=row.id===memberAId?hooks.expectedAUpdatedAt:hooks.expectedBUpdatedAt;
          return expected!==undefined&&row.updated_at!==expected;
        }))throw new MindPondError('stale_version','Association endpoint changed. Read both current memories again before linking.');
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
    if(!a||!b||a.memory_id===b.memory_id)throw new Error('Associations require two distinct active memories');
    const first=rowToMembership(a),second=rowToMembership(b);
    const placement=associationPlacement(first,second);
    if(placement.spaceId!==spaceId||placement.memoryType!==memoryType)
      throw new Error('Association endpoints do not match the specified space and memory type');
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
      ...(memberA===first.id?mixedPlacements(first,second):mixedPlacements(second,first)),
      createdAt: existing?.created_at ?? now, updatedAt: now, ...await this.associationEvidence(id, memberA, memberB) };
  }


  async listSpaces(context?: DomainReadContext, humanOnly = false, organization = false): Promise<any[]> {
    const readable = context ? resolveReadDomains(context) : undefined;
    if (readable && !readable.length) return [];
    const where: string[] = [];
    if (humanOnly) where.push(HUMAN_OWNED_NODE_SQL);
    if (organization) where.push("m.active=1 AND n.superseded_by IS NULL AND n.layer!='L0' AND n.dimension!='event'");
    if (readable) where.push(READABLE_DOMAIN_SQL);
    return this.db!.all('SELECT m.space_id AS spaceId, m.memory_type AS memoryType, SUM(m.active) AS active, COUNT(*) AS total FROM memory_memberships m JOIN nodes n ON n.id = m.memory_id '
      + (where.length ? 'WHERE ' + where.join(' AND ') : '') + ' GROUP BY m.space_id, m.memory_type ORDER BY m.space_id, m.memory_type',
      readable ? [JSON.stringify(readable)] : []);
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
      const grants = JSON.stringify(resolveReadDomains(opts.context));
      // An edge log is attributed to one endpoint. Its reason can describe both.
      // Apply access to every reference before LIMIT, so visible pages cannot have gaps.
      where.push("action NOT LIKE 'collaboration_%'", READABLE_DOMAIN_SQL,
        `NOT EXISTS (SELECT 1 FROM json_each(json_array(node_id,from_id,to_id)) ref
         WHERE ref.value IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM nodes n WHERE n.id=ref.value AND ${READABLE_DOMAIN_SQL}))`);
      params.push(grants,grants);
    }
    const limit = Math.min(200, Math.max(1, opts.limit ?? 50));
    const log = await this.db!.all<LogEntry[]>(actionLogSelect + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY id DESC LIMIT ?', [...params, limit + 1]);
    const hasMore = log.length > limit;
    if (hasMore) log.pop();
    const actions = opts.context ? [...new Set(log.map(r => r.action))]
      : (await this.db!.all<{action:string}[]>('SELECT DISTINCT action FROM memory_action_log ORDER BY action')).map(r => r.action);
    return { log, nextCursor: hasMore ? log.at(-1)?.id : null, actions };
  }

  /** Forward-only cursor for the operator activity stream. Rows are never replayed
   * after a reconnect that supplies the last delivered id. */
  async actionLogAfter(afterId: number, limit = 100) {
    if (!Number.isSafeInteger(afterId) || afterId < 0) throw new Error('Invalid action cursor');
    return this.db!.all<LogEntry[]>(actionLogSelect + ' WHERE id > ? ORDER BY id ASC LIMIT ?',
      [afterId, Math.min(200, Math.max(1, limit))]);
  }

  private async nodeAccess(id: string, context?: DomainReadContext) {
    const row = await this.db!.get<Pick<NodeRow,'domain_kind'|'domain_id'|'session_id'|'superseded_by'>>(
      'SELECT domain_kind,domain_id,session_id,superseded_by FROM nodes WHERE id=?',[id]);
    if (!row) return null;
    const domain = storedDomain(row);
    if (context) await this.assertNodeInReadableDomains({id,domain}, context);
    return {domain, supersededBy: row.superseded_by};
  }

  async memoryEditHistory(nodeId:string,context?:DomainReadContext,limit=50) {
    if(!await this.nodeAccess(nodeId,context))throw new MindPondError('invalid_input','Memory not found');
    return this.revisions.history(nodeId,limit);
  }

  async restoreMemoryEdit(nodeId:string,options:{revisionId:string;expectedUpdatedAt:number;reason:string;teamAuthorization?:string;context?:DomainReadContext},authorize?:()=>Promise<void>) {
    textField(options.reason,'reason',2000);
    if(!Number.isInteger(options.expectedUpdatedAt))throw new MindPondError('invalid_input','expectedUpdatedAt is required');
    if(!await this.nodeAccess(nodeId,options.context))throw new MindPondError('invalid_input','Memory not found');
    const revision=await this.revisions.get(nodeId,options.revisionId),before=revision.before.node;
    return this.editMemoryImpl(nodeId,{content:before.content,importance:before.importance,tags:JSON.parse(before.tags??'[]'),verified:!!before.verified,
      expectedUpdatedAt:options.expectedUpdatedAt,reason:options.reason,teamAuthorization:options.teamAuthorization,context:options.context},options.revisionId,authorize);
  }

  async editMemory(nodeId: string, patch: MemoryEditPatch, authorize?:()=>Promise<void>, beforeCommit?:()=>Promise<void>) {
    return this.editMemoryImpl(nodeId,patch,undefined,authorize,beforeCommit);
  }

  private async editMemoryImpl(nodeId:string,patch:MemoryEditPatch,restoreRevisionId?:string,authorize?:()=>Promise<void>,beforeCommit?:()=>Promise<void>) {
    await authorize?.();
    const editKey=patch.idempotencyKey ? 'edit:'+nodeId+':'+textField(patch.idempotencyKey,'idempotencyKey',256) : undefined;
    const editHash=editKey ? digest({nodeId,...patch,idempotencyKey:undefined}) : undefined;
    // Repeat authorization and receipt lookup inside the transaction after any
    // slow encoding. Reading the body needs neither vector nor profile hydration.
    const target = async () => {
      const row=await this.db!.get<NodeRow>(`SELECT ${NODE_COLUMNS_NO_EMBEDDING} FROM nodes WHERE id=?`,[nodeId]);
      if(!row)throw new MindPondError('not_found',`node not found: ${nodeId}`,{field:'nodeId'});
      const node=rowToNode(row);
      if(patch.context)await this.assertNodeInReadableDomains(node,patch.context);
      if(node.domain.kind==='session')await this.assertSessionWritable(node.domain.id);
      await this.assertTeamWrite(node.domain,patch.teamAuthorization,'edit');
      const prior=editKey?await this.db!.get<{request_hash:string;payload:string}>('SELECT request_hash,payload FROM memory_receipts WHERE key=?',[editKey]):undefined;
      if(prior && prior.request_hash!==editHash)throw new MindPondError('idempotency_conflict','edit key reused with different payload');
      return {node,prior};
    };
    let prepared:Awaited<ReturnType<AnchorStore['prepare']>>|undefined;
    if(editKey || patch.anchors!==undefined || patch.dimensions!==undefined || patch.content!==undefined) {
      const {node:current,prior}=await target();
      if(prior)return JSON.parse(prior.payload);
      if(patch.anchors!==undefined || patch.dimensions!==undefined) {
        if(patch.expectedUpdatedAt===undefined)throw new Error('Anchor/dimension edits require expectedUpdatedAt');
        const dims=patch.dimensions===undefined?(current.dimensions??[]):normalizeDimensions(patch.dimensions,current.dimension);
        await this.assertDimensions(dims,current.dimensions);
        if(patch.anchors!==undefined){
          const placements=dimensionPlacements(await this.getMemberships(nodeId,{activeOnly:true}),dims,current.dimension,current.dimensions,patch.replaceMembershipIds);
          prepared=await this.anchors.prepare(normalizeAnchors(patch.anchors,patch.content ?? current.content,placements));
        }
      }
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
        const {node:before,prior}=await target();
        if(prior){
          await this.db!.exec('COMMIT');
          return JSON.parse(prior.payload);
        }
        if ((patch.expectedUpdatedAt !== undefined && patch.expectedUpdatedAt !== before.updatedAt) ||
          (patch.expectedContent !== undefined && patch.expectedContent !== before.content)) throw new Error('stale_snapshot: memory was edited; reload before saving');
        const beforeSnapshot=await this.revisions.snapshot(nodeId);
        const restoring=restoreRevisionId?await this.revisions.assertRestorable(nodeId,restoreRevisionId,beforeSnapshot):undefined;
        const after = { ...before, content: patch.content ?? before.content, importance: patch.importance ?? before.importance,
          tags: patch.tags ?? before.tags, verified: patch.verified ?? before.verified, updatedAt: Math.max(this.now(), before.updatedAt + 1) };
        await this.db!.run('UPDATE nodes SET content = ?, importance = ?, tags = ?, verified = ?, updated_at = ? WHERE id = ?',
          [after.content, after.importance, JSON.stringify(after.tags), after.verified ? 1 : 0, after.updatedAt, nodeId]);
        if(patch.dimensions!==undefined) {
          after.dimensions=normalizeDimensions(patch.dimensions,before.dimension);
          await this.assertDimensions(after.dimensions,before.dimensions);
          after.dimension=after.dimensions.includes(before.dimension as KnowledgeDimension)?before.dimension:after.dimensions[0];
          await this.db!.run('UPDATE nodes SET dimension=?,dimensions=?,primary_dimension=? WHERE id=?',[legacyDimension(after.dimension),JSON.stringify(after.dimensions),after.dimension,nodeId]);
          const active=await this.getMemberships(nodeId,{activeOnly:true});
          const placements=dimensionPlacements(active,after.dimensions,before.dimension,before.dimensions,patch.replaceMembershipIds);
          const replacements=active.filter(m=>patch.replaceMembershipIds?.includes(m.id));
          if(patch.replaceMembershipIds && replacements.length!==patch.replaceMembershipIds.length)throw new Error('Membership reclassification includes inactive or foreign members');
          for(const m of replacements){
            const profile=await this.db!.get('SELECT 1 FROM profile_records WHERE membership_id=? UNION SELECT 1 FROM profile_supports WHERE source_id=? LIMIT 1',[m.id,m.id]);
            if(profile)throw new Error('Profile memberships require organization, not direct reclassification');
          }
          for(const m of active) {
            if((before.dimensions?.includes(m.memoryType)||replacements.includes(m))&&!after.dimensions.includes(m.memoryType))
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
          await this.growth.audit('memory_sources_updated',{before:beforeSnapshot.sources,after:newSources},nodeId);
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
          if(zhEmbedding.length)await this.db!.run('INSERT OR REPLACE INTO nodes_zh(id,embedding,embedding_profile) VALUES (?,?,?)',[nodeId,Buffer.from(new Float32Array(zhEmbedding).buffer),legacyZhEmbeddingIdentity()]);
        }
        await this.db!.run("UPDATE memory_meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'index_generation'");
        const reason=patch.reason??'memory edit';
        const revisionId=await this.revisions.record(nodeId,beforeSnapshot,reason,restoreRevisionId);
        // Only the revision store owns full edit snapshots. Audit survives deletion.
        await this.db!.run('INSERT INTO memory_action_log (ts, action, node_id, reason) VALUES (?, ?, ?, ?)',
          [after.updatedAt,'node_updated',nodeId,JSON.stringify({revisionId,reason,bodyChanged:before.content!==after.content})]);
        if(editKey)await this.db!.run('INSERT INTO memory_receipts(key,request_hash,payload) VALUES (?,?,?)',[editKey,editHash,stableJSON({updated:true,revisionId})]);
        if(restoreRevisionId)await this.db!.run('INSERT INTO memory_action_log(ts,action,node_id,reason) VALUES (?,?,?,?)',
          [after.updatedAt,'memory_edit_restored',nodeId,stableJSON({revisionId,restoresRevisionId:restoreRevisionId,reason:patch.reason})]);
        await beforeCommit?.();
        await this.db!.exec('COMMIT');
        if (embedding) {
          this.vectorIndex.remove(nodeId);
          if(embedding.length)this.vectorIndex.add({id:nodeId,vector:embedding,metadata:this.indexMetadata(after)});
          if(zhEmbedding.length)this.zhVectorIndex?.add({id:nodeId,vector:zhEmbedding});
          else if (before.content !== after.content) this.zhVectorIndex?.remove(nodeId);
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
    const where = [...(options.includeInactive?[]:['x.active = 1', 'y.active = 1']), 'n.domain_kind = ny.domain_kind', 'n.domain_id = ny.domain_id'];
    const params: unknown[] = [];
    if (options.id) { where.push('a.id = ?'); params.push(options.id); }
    if (memoryId) { where.push('(x.memory_id = ? OR y.memory_id = ?)'); params.push(memoryId, memoryId); }
    if (options.membershipIds) {
      const slots = options.membershipIds.map(() => '?').join(',');
      where.push(`(a.member_a_id IN (${slots}) OR a.member_b_id IN (${slots}))`);
      params.push(...options.membershipIds, ...options.membershipIds);
    }
    // Both endpoint domain columns are constrained equal above.
    if (readable) { where.push(READABLE_DOMAIN_SQL); params.push(JSON.stringify(readable)); }
    const rows = await this.db!.all<any>(
      'SELECT a.*, '+endpointColumns+', x.version AS version_a, y.version AS version_b, (SELECT json_group_array(json(e.payload)) FROM association_evidence e WHERE e.association_id = a.id) AS evidence_json, n.id AS memory_a_id, n.content AS content_a, ny.id AS memory_b_id, ny.content AS content_b FROM memory_associations a JOIN memory_memberships x ON x.id = a.member_a_id JOIN memory_memberships y ON y.id = a.member_b_id JOIN nodes n ON n.id = x.memory_id JOIN nodes ny ON ny.id = y.memory_id WHERE ' + where.join(' AND '), params);
    return rows.map((r: any) => ({ id: r.id, spaceId: r.space_id, memoryType: r.memory_type,...edgePlacements(r),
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
  async organizationCandidates(options:OrganizationScope & {domain?:MemoryDomainRef;query?:string;limit?:number;membershipId?:string},check?:LinkCheck) {
    const filter=organizationScopeSql(options);
    const domain=normalizeDomain(options.domain,options.domain?.kind==='session'?options.domain.id:undefined);
    const limit=options.limit ?? 8;
    if(!Number.isInteger(limit)||limit<2||limit>24)throw new Error('candidate limit must be 2–24');
    const context={domains:[domain],sessionId:domain.kind==='session'?domain.id:undefined};
    const focus=options.membershipId ? await this.getMembershipById(options.membershipId,context) : undefined;
    if (focus && !inOrganizationScope(focus,options))
      throw new MindPondError('invalid_input','Focus membership must belong to this space and type');
    const nearby=focus ? await this.reviewNeighbors(focus.memoryId,domain,check,focus,options) : [];
    const hits=options.query ? await this.search({query:options.query,...context,spaceId:options.spaceId,memoryType:options.memoryType,limit:Math.ceil(limit/2)}) : [];
    const rows=await this.db!.all<any>(`SELECT * FROM (SELECT m.*, ${placementRank} placement_rank FROM memory_memberships m JOIN nodes n ON n.id=m.memory_id WHERE ${filter.sql} AND n.domain_kind=? AND n.domain_id=? AND m.active=1 AND n.layer!='L0' AND n.dimension!='event' AND n.superseded_by IS NULL ` +
      // O03/T16: cooled members are not re-surfaced while unchanged (claim filter parity).
      "AND NOT EXISTS (SELECT 1 FROM organization_cooldowns c WHERE c.membership_id = m.id AND c.cooled_until > ? AND c.policy_version = ? AND c.member_version = m.version " +
      "AND c.assoc_stamp = (SELECT COUNT(*) || ':' || COALESCE(MAX(updated_at), 0) FROM memory_associations WHERE member_a_id = m.id OR member_b_id = m.id)) " +
      ") WHERE placement_rank=1 ORDER BY COALESCE(last_reviewed_at,0),updated_at,id LIMIT ?",[...filter.params,domain.kind,domain.id,this.now(),ORGANIZATION_POLICY_VERSION,limit]);
    const ids=[...new Set([...(focus?[focus.id]:[]),
      ...hits.map(h=>h.membershipPath?.at(-1)).filter((id):id is string=>!!id),
      ...nearby.map(pair=>pair.memberBId),...rows.map((r:any)=>r.id)])];
    const candidates=[],seen=new Set<string>();
    for (const id of ids) {
      if(candidates.length>=limit)break;
      const row=await this.db!.get<any>(`SELECT m.* FROM memory_memberships m WHERE m.id=? AND m.active=1 AND ${filter.sql}`,[id,...filter.params]);
      if (!row||seen.has(row.memory_id)) continue;
      seen.add(row.memory_id);
      const memory=await this.getNodeById(row.memory_id,{trackAccess:false,context});
      if (!memory || memory.supersededBy || memory.layer==='L0'||memory.kind==='event') continue;
      candidates.push({membership:rowToMembership(row),memory:{...memory,embedding:[]},freshness:await this.growth.freshness(id),classes:[] as string[]});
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
    const pairs=await linkCandidates(this.db!,this.maxAssociationDegree,candidates,{check,focusId:focus?.memoryId,allowMixed:true});
    return {candidates,linkCandidates:pairs,leased:false};
  }

  private async planReview(options:OrganizationScope & {domain?:MemoryDomainRef},mode:ReviewMode,authorize?:()=>Promise<void>){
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
    const ids=[...new Set([seed.id,...(seed.otherId?[seed.otherId]:[]),...dependencies,...hits.flatMap(h=>h.membershipPath?.slice(-1)??[])])];
    return {ids,policy,key:reviewKey(seed),signals:seed.signals,focus:{mode,membershipId:seed.id,reason:seed.reason,
      ...(seed.order?{order:seed.order}:{}),...(seed.check?{check:seed.check}:{}),
      ...(seed.otherId?{otherMembershipId:seed.otherId}:{})}};
  }

  async claimOrganizationJob(options: {
    reviewMode?:ReviewMode|'classification';pageSizeChars?:number;requireAll?:boolean;
    domain?: MemoryDomainRef; teamAuthorization?: string; spaceId?: string; memoryType?: string; maxMembers?: number; leaseMs?: number; membershipIds?: string[];
  },authorize?:()=>Promise<void>,retainedFocus?:OrganizationJob['focus']): Promise<OrganizationJob | null> {
    const filter=organizationScopeSql(options);
    const classification=options.reviewMode==='classification';
    const mode=options.reviewMode==='classification'?undefined:options.reviewMode;
    const pageSizeChars=pageSize(options.pageSizeChars,this.materialBudgetChars);
    if(mode!==undefined && (!['incremental','maintenance'].includes(mode)||options.membershipIds!==undefined))
      throw new MindPondError('invalid_input','Specify incremental or maintenance without explicit membershipIds.');
    const review=mode?await this.planReview(options,mode,authorize):null;
    if(mode&&!review)return null;
    return this.withWriteLock(async () => {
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
      if (requested!==undefined && (!Array.isArray(requested) || requested.length < 1 || requested.length > 24 || new Set(requested).size !== requested.length ||
        requested.some(id => typeof id !== 'string'))) throw new Error('Choose 1–24 distinct memberships');
      const max = requested?.length ?? Math.min(24, Math.max(2, Math.floor(options.maxMembers ?? 8)));
      if (!Number.isFinite(max)) throw new Error('Invalid maxMembers');
      // A manager can replace a curator lease inside an existing transaction.
      // Reuse its SQLite owner so any unavailable source rolls back the release.
      return this.growthWrite(async()=>{
        const now = this.now();
        await authorize?.();
        if(review){
          const policy=ORGANIZATION_POLICY_VERSION+':'+(await this.getDimensionConfiguration()).revision;
          const seed=await reviewSeed(this.db!,domain,options,review.focus.mode,policy,now);
          if(policy!==review.policy||!seed||reviewKey(seed)!==review.key)throw new MindPondError('stale_version','Review focus changed. Claim a new batch.');
        }
        const selection=review?.ids??requested;
        let rows = await this.db!.all<any>(
          `SELECT candidates.*, (SELECT content FROM nodes WHERE id=candidates.memory_id) candidate_content FROM (
           SELECT m.*, ${classification?classificationRank:placementRank} placement_rank
           ${classification?',COUNT(*) OVER (PARTITION BY m.space_id,m.memory_type) class_size':''}
           FROM memory_memberships m JOIN nodes n ON n.id=m.memory_id WHERE ${filter.sql}
           AND n.domain_kind=? AND n.domain_id=? AND m.active=1 AND n.superseded_by IS NULL AND n.layer!='L0' AND n.dimension!='event' ` +
          (selection ? 'AND m.id IN (' + selection.map(() => '?').join(',') + ') ' : '') +
          `AND ${availableForOrganization} ` +
          // O03/T16: no_change-cooled members whose content, associations and
          // policy versions are all unchanged stay out of rotation until the
          // cooldown expires or any version moves.
          (review ? "" : "AND NOT EXISTS (SELECT 1 FROM organization_cooldowns c WHERE c.membership_id = m.id AND c.cooled_until > ? AND c.policy_version = ? AND c.member_version = m.version " +
          "AND c.assoc_stamp = (SELECT COUNT(*) || ':' || COALESCE(MAX(updated_at), 0) FROM memory_associations WHERE member_a_id = m.id OR member_b_id = m.id)) ") +
          `) candidates ${selection?'':'WHERE placement_rank=1'} ORDER BY COALESCE(last_reviewed_at,0),
          ${classification?'class_size,space_id,memory_type,':''} updated_at, id LIMIT ?`,
          [...filter.params, domain.kind, domain.id, ...(selection ?? []), now, ...(review?[]:[now, ORGANIZATION_POLICY_VERSION]), selection?.length??Math.min(192, max * 12)]);
        if(selection){
          // Keep the focus/dependency (or the user's chosen entrance) even
          // when search also found a different placement of the same body.
          const seen=new Set<string>();
          rows.sort((a:{id:string},b:{id:string})=>selection.indexOf(a.id)-selection.indexOf(b.id));
          rows=rows.filter((r:{memory_id:string})=>{
            if(seen.has(r.memory_id))return false;
            seen.add(r.memory_id);
            return true;
          }).slice(0,max);
        }else rows=reviewBatch(rows,max);
        if(requested && rows.length!==requested.length)throw new Error('Selected members are unavailable, leased, or outside this space/type or owner. Choose one membership per memory.');
        if(!rows.length)return null;
        const members: OrganizationJob['members'] = [];
        for (const row of rows) {
          const memory = await this.getNodeById(row.memory_id, { trackAccess: false });
          if (!memory) throw new Error('Memory disappeared');
          const profileDetails = memory.profiles?.some(p => p.membershipId === row.id)
            ? await this.growth.profileGet(row.id, { limit: 100 }) : undefined;
          members.push({ membership: rowToMembership(row), memory: { ...memory, embedding: [] }, ...(profileDetails ? { profileDetails } : {}) });
        }
        const allAssociations=organizationEdges(await this.listAssociations(undefined,
          {membershipIds:members.map(m=>m.membership.id)}),options);
        const job: OrganizationJob = {
          id: crypto.randomUUID(), domain, spaceId: options.spaceId, memoryType: options.memoryType,
          ...(classification?{classificationReview:true}:{}),
          ...(review?{focus:review.focus}:retainedFocus&&requested?.includes(retainedFocus.membershipId)?{focus:retainedFocus}:{}),
          status: 'leased', attempts: 1, createdAt: now,
          leaseExpiresAt: now + Math.max(10_000, Math.min(1_800_000, options.leaseMs ?? 300_000)),
          members:[],associations:[],dimensionPolicy:await this.getDimensionPolicy(),growthRevision:await this.growth.revision() };
        if(pageSizeChars){
          // Keep the complete chosen scope. Do not silently turn an explicit
          // multi-source review into a smaller plan or a one-shot prompt.
          job.pageSizeChars=pageSizeChars;
          job.members=members;
          job.associations=allAssociations;
          if(JSON.stringify(organizationMaterial(job)).length>4_000_000)
            throw new MindPondError('material_over_budget','Paged material exceeds 4,000,000 characters. Select fewer members.');
        }else{
          // Charge exactly what the one-shot reader receives, including header
          // fields. Optional pair suggestions may use only the remaining budget.
          for(const member of members){
            const next=[...job.members,member];
            const associations=allAssociations.filter(a=>next.some(c=>c.membership.id===a.memberAId||c.membership.id===a.memberBId));
            if(JSON.stringify(organizationInput({...job,members:next,associations})).length>this.materialBudgetChars){
              if(review||job.members.length)break;
              continue;
            }
            job.members=next;
            job.associations=associations;
          }
          if(requested&&options.requireAll&&job.members.length!==requested.length)
            throw new MindPondError('material_over_budget','无法完整放入全部已选记忆。请勾选「分页阅读长材料」或减少选择。');
          if(!job.members.length)throw new MindPondError('material_over_budget','Selected material exceeds the single-call budget.',
            {nextAction:'Use an interactive claim or review with pageSizeChars and acknowledge the complete material, or choose fewer members.'});
          const pairs=await linkCandidates(this.db!,this.maxAssociationDegree,job.members,{allowMixed:true});
          if(pairs.length&&JSON.stringify(organizationInput({...job,linkCandidates:pairs})).length<=this.materialBudgetChars)
            job.linkCandidates=pairs;
        }
        if(classification){
          // Guidance uses only spare capacity. Never drop a source to fit it.
          const context=await classificationContext(this.db!,job);
          const full={...job,classificationContext:context};
          if(pageSizeChars?JSON.stringify(organizationMaterial(full)).length<=4_000_000
            :JSON.stringify(organizationInput(full)).length<=this.materialBudgetChars)
            job.classificationContext=context;
        }
        if((await this.episodes.s.settings()).enabled){
          const full={...job,allowEpisodeSuggestions:true as const};
          if(pageSizeChars?JSON.stringify(organizationMaterial(full)).length<=4_000_000
            :JSON.stringify(organizationInput(full)).length<=this.materialBudgetChars)job.allowEpisodeSuggestions=true;
        }
        const hints=await episodeHints(this.episodes.s,job);
        if(hints.length){
          const full={...job,episodeHints:hints};
          if(pageSizeChars?JSON.stringify(organizationMaterial(full)).length<=4_000_000
            :JSON.stringify(organizationInput(full)).length<=this.materialBudgetChars)job.episodeHints=hints;
        }
        if(job.focus?.otherMembershipId&&!job.members.some(m=>m.membership.id===job.focus!.otherMembershipId))
          throw new MindPondError('material_over_budget','共同使用的两份原文需要一起核对，请使用分页阅读。',
            {nextAction:'Use pageSizeChars to review both complete bodies.'});
        const kept=job.members;
        const ids=new Set(kept.map(m=>m.membership.id));
        await this.db!.run(
          "INSERT INTO organization_jobs (id, domain_kind, domain_id, space_id, memory_type, status, created_at, updated_at, lease_expires_at, attempts) VALUES (?, ?, ?, ?, ?, 'leased', ?, ?, ?, 1)",
          [job.id, domain.kind, domain.id, job.spaceId??'', job.memoryType??'', now, now, job.leaseExpiresAt]);
        if(review?.signals)await assignFeedback(this.db!,job.id,review.signals);
        for (let i = 0; i < kept.length; i++) await this.db!.run(
          'INSERT INTO organization_job_members (job_id, membership_id, version, position) VALUES (?, ?, ?, ?)',
          [job.id, kept[i].membership.id, kept[i].membership.version, i]);
        await this.db!.run('INSERT INTO organization_payloads (job_id, snapshot) VALUES (?, ?)', [job.id, JSON.stringify(job)]);
        const stamp=await organizationDependencyStamp(this.db!,job);
        if(stamp)await this.db!.run('INSERT INTO organization_dependency_stamps VALUES (?,?)',[job.id,stamp]);
        await this.db!.run('INSERT INTO memory_action_log (ts, action, reason) VALUES (?, ?, ?)',
          [now, 'organization_job_claimed', JSON.stringify({ jobId: job.id, domain, spaceId: job.spaceId, memoryType: job.memoryType, members: [...ids] })]);
        return job;
      });
    });
  }

  async getOrganizationJob(jobId: string): Promise<OrganizationJob | null> {
    const row = await this.db!.get<any>(
      'SELECT p.snapshot, j.status, j.lease_expires_at FROM organization_payloads p JOIN organization_jobs j ON j.id = p.job_id WHERE j.id = ?', [jobId]);
    if(!row)return null;
    const snapshot=JSON.parse(row.snapshot);
    return {...snapshot,dimensionPolicy:snapshot.dimensionPolicy??dimensionPolicy(LEGACY_DIMENSION_CONFIGURATION),
      domain:snapshot.domain??{kind:'personal',id:'default'},status:row.status,leaseExpiresAt:row.lease_expires_at};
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
          await this.db!.run("UPDATE organization_jobs SET cancelled_at = ?, lease_expires_at = 0, updated_at = ? WHERE id = ? AND status = 'leased' AND cancelled_at IS NULL",
            [this.now(), this.now(), jobId]);
          await this.logAction({ action: 'organization_job_cancelled', reason: 'job=' + jobId });
        }
        await this.db!.exec('COMMIT');
        return { status: 'cancelled' as const };
      } catch (error) { await this.db!.exec('ROLLBACK'); throw error; }
    });
  }

  /** Recheck the lease and the immutable snapshot without treating an
   * incomplete read as an empty/no-change plan. This does not grant access. */
  async inspectOrganizationJob(jobId:string){
    return this.withWriteLock(async()=>(await this.checkOrganizationPlan(jobId,{operations:[]},'reading')).job);
  }

  async organizationPage(jobId:string,acknowledge?:string,authorize?:()=>Promise<void>,reader='host'){
    return this.growthWrite(async()=>{
      await authorize?.();
      const {job}=await this.checkOrganizationPlan(jobId,{operations:[]},'reading');
      const result=await serveOrganizationPage(this.db!,job,acknowledge,reader);
      await authorize?.();
      return result;
    });
  }

  private async checkOrganizationPlan(jobId: string, plan: OrganizationPlan,phase:'plan'|'reading'='plan') {
    const job = await this.getOrganizationJob(jobId);
    if (!job || job.status !== 'leased' || !job.leaseExpiresAt || job.leaseExpiresAt < this.now())
      throw new Error('Organization job is missing, expired, or completed');
    const cancelState = await this.db!.get<any>('SELECT cancelled_at FROM organization_jobs WHERE id = ?', [jobId]);
    if (cancelState?.cancelled_at)
      throw new Error('stale_work_lease: organization job was cancelled after lease; pending plans cannot be committed');
    await checkHints(this.episodes.s,job);
    if(phase==='plan')await requireOrganizationPages(this.db!,job);
    // T14: a legal `operations: []` is a checked no_change conclusion — the
    // batch was read and deliberately left unchanged. Only oversized plans are invalid.
    if (!plan || !Array.isArray(plan.operations) || plan.operations.length > 48)
      throw new Error('plan.operations must contain 0–48 operations (empty array = checked no_change)');
    plan=resolveOrganizationPlan(job,plan);
    if(job.growthRevision!==undefined&&job.growthRevision!==await this.growth.revision()){
      const saved=await this.db!.get<{stamp:string}>('SELECT stamp FROM organization_dependency_stamps WHERE job_id=?',[job.id]);
      if(!saved||saved.stamp!==await organizationDependencyStamp(this.db!,job))
        throw new Error('stale_snapshot: sources or profiles changed; claim fresh material');
    }
    if(job.dimensionPolicy?.revision!==(await this.getDimensionConfiguration()).revision)throw new Error('stale_snapshot: dimension policy changed; claim fresh material');
    const byId = new Map(job.members.map(m => [m.membership.id, m]));
    for (const { membership, memory } of job.members) {
      const current = await this.db!.get<any>('SELECT * FROM memory_memberships WHERE id = ?', [membership.id]);
      const body = await this.getNodeById(memory.id, { trackAccess: false });
      if (!current || !current.active || current.version !== membership.version || !body ||
        body.content !== memory.content || body.updatedAt!==memory.updatedAt || body.supersededBy || !sameDomain(body.domain,job.domain) ||
        current.memory_id!==memory.id || current.space_id!==membership.spaceId || current.memory_type!==membership.memoryType || !inOrganizationScope(membership,job))
        throw new Error('stale_snapshot: memory changed; claim fresh material');
    }
    const replaced = new Set<string>();
    for (const op of plan.operations) {
      if (!op || !['keep','defer','associate','consolidate','synthesize','reanchor','add_dimensions','reclassify','discard','suggest_episode'].includes(op.kind) ||
        !Array.isArray(op.membershipIds) || !op.membershipIds.length ||
        new Set(op.membershipIds).size !== op.membershipIds.length ||
        op.membershipIds.some(id => typeof id !== 'string' || !byId.has(id)))
        throw new Error('Invalid operation or membership outside issued snapshot');
      if (op.reason !== undefined && typeof op.reason !== 'string') throw new Error('reason must be text');
      const {spaceId,memoryType}=byId.get(op.membershipIds[0])!.membership;
      if(op.kind==='consolidate'||op.kind==='synthesize'){
        const ids=op.kind==='synthesize'&&op.targetMembershipId?[...op.membershipIds,op.targetMembershipId]:op.membershipIds;
        if(ids.some(id=>!byId.has(id)||!inOrganizationScope(byId.get(id)!.membership,{spaceId,memoryType})))
          throw new MindPondError('invalid_input','合并正文和生成画像需要同一分类范围及类型。不同分类可直接关联，或先迁移分类后再合并。');
      }
      if(op.kind==='add_dimensions'){
        const id=op.membershipIds[0],memory=byId.get(id)!.memory;
        const previous=memory.dimensions??[memory.dimension];
        if(op.membershipIds.length!==1||!op.reason?.trim()||op.reason.length>2000||
           !Array.isArray(op.dimensions)||!op.dimensions.length||!previous.includes(memoryType)||
           previous.length+op.dimensions.length>10||plan.operations.filter(x=>x.kind==='add_dimensions'&&x.membershipIds.includes(id)).length!==1)
          throw new MindPondError('invalid_input','Add only new configured dimensions to one issued knowledge member, with a reason (10 total).');
        normalizeDimensions([...previous,...op.dimensions],memory.dimension);
        await this.assertDimensions(op.dimensions);
        const memberships=await this.getMemberships(memory.id);
        if(memberships.some(m=>m.active&&m.spaceId!==spaceId || m.spaceId===spaceId&&op.dimensions.includes(m.memoryType)))
          throw new MindPondError('invalid_input','Cannot alter shared bodies or reactivate a previous membership through organization.');
      }
      if(op.kind==='reanchor' || op.kind==='consolidate' || op.kind==='synthesize') {
        if(op.kind==='reanchor' && (op.membershipIds.length!==1 || !op.reason?.trim() || !Array.isArray(op.anchors)))throw new Error('reanchor requires one member, anchors and a reason');
        const memory=byId.get(op.membershipIds[0])!.memory;
        normalizeAnchors(op.anchors,op.kind==='reanchor'?memory.content:op.content,[{spaceId:spaceId,memoryType:memoryType}]);
        if(op.kind!=='reanchor' && op.dimensions!==undefined) {
          const dimensions=normalizeDimensions(op.dimensions,memory.dimension);
          await this.assertDimensions(dimensions,memory.dimensions);
          if ((await this.getDimensionConfiguration()).definitions.some(d=>d.id===memoryType) && !dimensions.includes(memoryType as KnowledgeDimension))throw new Error('Output dimensions must retain the issued dimension');
          if(op.kind==='synthesize' && op.targetMembershipId) {
            const target=byId.get(op.targetMembershipId);
            if(target && JSON.stringify([...dimensions].sort())!==JSON.stringify([...(target.memory.dimensions??[])].sort()))throw new Error('Edit profile dimensions separately before claiming organization');
          }
        }
        const target=op.kind==='reanchor'?op.membershipIds[0]:op.kind==='synthesize'?op.targetMembershipId:undefined;
        if(op.anchors!==undefined && target && (byId.get(target)!.memory.anchors??[]).filter(a=>a.spaceId!==spaceId || a.memoryType!==memoryType).length+op.anchors.length>6)throw new Error('anchors exceed the memory-wide limit of 6');
      }
      if (op.kind === 'associate' && (op.membershipIds.length !== 2 || !Number.isFinite(op.weight) || op.weight < 0 || op.weight > 1))
        throw new Error('associate requires two distinct members and weight 0–1');
      if (op.kind === 'associate') this.validateAssociationBasis(op);
      if (op.kind === 'suggest_episode') {
        const mentioned=new Set(op.membershipIds.map(id=>byId.get(id)!.memory.id));
        if(plan.operations.some(other=>{
          if(other.kind==='synthesize')return other.targetMembershipId&&mentioned.has(byId.get(other.targetMembershipId)?.memory.id??'');
          return ['discard','reclassify','reanchor','consolidate','add_dimensions','defer'].includes(other.kind)&&
            other.membershipIds.some(id=>mentioned.has(byId.get(id)?.memory.id??''));
        }))throw new MindPondError('invalid_input','A proposed episode must cite unchanged originals. Finish edits before proposing this occurrence.');
        await checkSuggestion(this.episodes.s,job,op);
      }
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
    checkCombinedOperations(plan);
    for (const op of plan.operations) if (op.kind !== 'consolidate' && op.membershipIds.some(id => replaced.has(id)))
      throw new Error('A replaced member cannot also be kept, deferred, or associated');
    const targets = plan.operations.filter((op): op is SynthesizeOperation => op.kind === 'synthesize' && !!op.targetMembershipId).map(op => op.targetMembershipId!);
    if (new Set(targets).size !== targets.length || targets.some(id => plan.operations.some(op => op.membershipIds.includes(id)))) throw new Error('A revised profile cannot also be a source or another operation target in this plan');
    const currentAssociations = await this.listAssociations(undefined, { membershipIds: [...byId.keys()] });
    const dropped = currentAssociations.filter(a => replaced.has(a.memberAId) || replaced.has(a.memberBId));
    const before = job.associations ?? [];
    const signature = (edges: MemoryAssociation[]) => JSON.stringify(edges.map(e => [e.id, e.weight, e.updatedAt]).sort());
    if (signature(before) !== signature(currentAssociations)) throw new Error('stale_snapshot: associations changed; claim fresh material');
    const classification=await classificationImpact(this.db!,job,plan);
    return { job, replaced, dropped, resolved:plan,classification };
  }

  async validateOrganizationPlan(jobId: string, plan: OrganizationPlan,authorize?:()=>Promise<void>) {
    return this.withWriteLock(async () => {
      await authorize?.();
      const { job, replaced, dropped,resolved,classification } = await this.checkOrganizationPlan(jobId, plan);
      const impact=organizationImpact(job,resolved);
      if(resolved.operations.some(op=>op.kind==='suggest_episode'))
        impact.warnings.push('经历建议需在「使用反馈 → 经历与联想」另行复核。原件不会因此更改。');
      if(job.episodeHints?.length&&resolved.operations.some(op=>['reclassify','consolidate','add_dimensions','reanchor','synthesize'].includes(op.kind)))
        impact.warnings.push('原件变更后，受影响的经历和单向连接将暂停，需重新核对。历史反馈不会转给新的经历。');
      if(dropped.length)impact.warnings.push('外部关联及依据会迁移到新记忆并标为待复核。合并后指向自身的关联归入来源记录。权重取最大值，不累加。');
      return { valid: true, spaceId: job.spaceId, memoryType: job.memoryType,
        operations: resolved.operations, replacedMembershipIds: [...replaced], removedAssociations:organizationEdges(dropped,job),...impact,...(classification?{classification}:{}) };
    });
  }

  async commitOrganizationPlan(jobId: string, plan: OrganizationPlan, teamAuthorization?: string, execution?: { deadlineAt: number; signal?: AbortSignal },hooks:MemoryWriteHooks={}): Promise<{ createdMemoryIds: string[]; updatedMemoryIds?: string[]; deletedMemoryIds?:string[];suggestedEpisodeIds?:string[] }> {
    const prepared=new Map<OrganizationOperation,Awaited<ReturnType<AnchorStore['prepare']>>>();
    const snapshot=await this.getOrganizationJob(jobId);
    // Resolve before preparation and receipt checks. Durable plans and receipts
    // always use full membership IDs, including retries through other clients.
    if(snapshot)plan=resolveOrganizationPlan(snapshot,plan);
    // Skip expensive embedding work for an incomplete reader. The transaction
    // below still rechecks the live grant, snapshot and delivery receipt.
    if(snapshot?.pageSizeChars&&snapshot.status==='leased')await requireOrganizationPages(this.db!,snapshot);
    if(snapshot && Array.isArray(plan?.operations))for(const op of plan.operations) {
      if((op.kind==='reanchor' || op.kind==='consolidate' || op.kind==='synthesize') && op.anchors!==undefined) {
        const source=snapshot.members.find(m=>m.membership.id===op.membershipIds[0]);
        if(!source)throw new Error('Missing anchor source');
        const content=op.kind==='reanchor'?source.memory.content:op.content;
        if(typeof content!=='string')throw new Error('Missing anchor source content');
        prepared.set(op,await this.anchors.prepare(normalizeAnchors(op.anchors,content,[source.membership])));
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
        const { job, dropped,classification } = await this.checkOrganizationPlan(jobId, plan);
        if(classification&&hooks.reviewedImpact!==classification.reviewId)
          throw new MindPondError('scope_denied','分类迁移、清理和跨范围关联需要管理员核对本次预览后确认。');
        await this.assertTeamWrite(job.domain, teamAuthorization, 'organization');
        if(classification?.changes.some(c=>c.kind==='discard'))await this.assertTeamWrite(job.domain,teamAuthorization,'delete');
        if(job.dimensionPolicy?.revision!==(await this.getDimensionConfiguration()).revision)throw new Error('stale_snapshot: dimension policy changed; claim fresh material');
        const byId = new Map(job.members.map(m => [m.membership.id, m]));
        const now = this.now();
        const createdMemoryIds: string[] = [];
        const updatedMemoryIds: string[] = [];
        const suggestedEpisodeIds:string[]=[];
        const previousEpisodes=await beforeOrganization(this.episodes.s,job,plan);
        const replacements = new Map<string, string>();
        // Apply index changes first so combined proposals agree regardless of
        // where the host listed them. Keep the original plan for exact retry.
        const ordered=[...plan.operations.filter(o=>o.kind==='reanchor'),...plan.operations.filter(o=>o.kind!=='reanchor')];
        for (const op of ordered) {
          const firstPlacement=byId.get(op.membershipIds[0])!.membership;
          const {spaceId,memoryType}=op.kind==='associate'
            ? associationPlacement(firstPlacement,byId.get(op.membershipIds[1])!.membership)
            : firstPlacement;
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
              [replacementMemberId, memoryId, spaceId, memoryType, now, now, now]);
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
            for(const placement of dimensionPlacements([{spaceId,memoryType}],dimensions,memoryType))await this.addMembershipLocked(memoryId,placement.spaceId,placement.memoryType);
            if(prepared.has(op))await this.anchors.replace(memoryId,op.content.trim(),prepared.get(op)!);
          } else if (op.kind === 'synthesize') {
            const first = byId.get(op.membershipIds[0])!.memory;
            const target = op.targetMembershipId ? byId.get(op.targetMembershipId)! : undefined;
            const memoryId = target?.memory.id ?? crypto.randomUUID();
            const memberId = op.targetMembershipId ?? crypto.randomUUID();
            if (target) {
              await this.db!.run('UPDATE nodes SET content=?,embedding=NULL,tags=?,importance=?,updated_at=? WHERE id=?',
                [op.content.trim(),JSON.stringify(op.tags ?? target.memory.tags),op.importance ?? target.memory.importance,Math.max(now,target.memory.updatedAt+1),memoryId]);
              updatedMemoryIds.push(memoryId);
            } else {
              await this.db!.run("INSERT INTO nodes(id,dimension,layer,content,importance,tags,source,domain_kind,domain_id,session_id,created_at,updated_at) VALUES (?,?,'L1',?,?,?,'synthesis',?,?,?,?,?)",
                [memoryId,legacyDimension(first.dimension),op.content.trim(),op.importance ?? 5,JSON.stringify(op.tags ?? []),job.domain.kind,job.domain.id,first.sessionId ?? null,now,now]);
              await this.db!.run('INSERT INTO memory_memberships(id,memory_id,space_id,memory_type,active,version,created_at,updated_at,last_reviewed_at) VALUES (?,?,?,?,1,1,?,?,?)',
                [memberId,memoryId,spaceId,memoryType,now,now,now]);
              createdMemoryIds.push(memoryId);
            }
            await this.growth.recordProfile(memberId,op,byId);
            const dimensions=op.dimensions??target?.memory.dimensions??first.dimensions??normalizeDimensions(undefined,first.dimension);
            await this.db!.run('UPDATE nodes SET dimensions=?,primary_dimension=? WHERE id=?',[JSON.stringify(dimensions),dimensions[0],memoryId]);
            if(!target)for(const placement of dimensionPlacements([{spaceId,memoryType}],dimensions,memoryType))await this.addMembershipLocked(memoryId,placement.spaceId,placement.memoryType);
            if(prepared.has(op))await this.anchors.replace(memoryId,op.content.trim(),prepared.get(op)!,{spaceId,memoryType});
          } else if(op.kind==='add_dimensions'){
            const memory=byId.get(op.membershipIds[0])!.memory;
            const dimensions=normalizeDimensions([...(memory.dimensions??[memory.dimension]),...op.dimensions],memory.dimension);
            await this.db!.run('UPDATE nodes SET dimensions=?,updated_at=? WHERE id=?',
              [JSON.stringify(dimensions),Math.max(now,memory.updatedAt+1),memory.id]);
            for(const dimension of op.dimensions)await this.addMembershipLocked(memory.id,spaceId,dimension);
            updatedMemoryIds.push(memory.id);
          } else if(op.kind==='reanchor') {
            const memory=byId.get(op.membershipIds[0])!.memory;
            await this.anchors.replace(memory.id,memory.content,prepared.get(op)!,{spaceId,memoryType});
            await this.db!.run('UPDATE nodes SET updated_at=? WHERE id=?',[Math.max(now,memory.updatedAt+1),memory.id]);updatedMemoryIds.push(memory.id);
          } else if (op.kind === 'suggest_episode') {
            const id=await checkSuggestion(this.episodes.s,job,op,true);
            if(id)suggestedEpisodeIds.push(id);
          } else if (op.kind === 'associate') {
            await this.upsertAssociationLocked(op.membershipIds[0], op.membershipIds[1], spaceId, memoryType, op.weight, op,hooks.authorizeAssociation);
          }
          for (const id of op.membershipIds) await this.db!.run('UPDATE memory_memberships SET last_reviewed_at = ? WHERE id = ?', [now, id]);
          // M03.c: audit rows must not carry full bodies — content/profile
          // payloads are stripped so the log API can never re-serve purged text.
          const opMeta: Record<string, unknown> = {jobId,spaceId,memoryType};
          for (const [key, value] of Object.entries(op)) {
            if(op.kind==='suggest_episode'&&!['kind','use','membershipIds'].includes(key))continue;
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
        // All other plan operations refer to the original issued endpoints.
        // Move them last, so the order of association and migration proposals
        // never changes which edges survive. SQLite rolls back the whole plan.
        const deletedMemoryIds:string[]=[];
        for(const change of classification?.changes??[]){
          if(change.kind==='reclassify'){
            await movePlacement(this.db!,change,now);
            updatedMemoryIds.push(change.memoryId);
          }else{
            const op=plan.operations.find(o=>o.kind==='discard'&&o.membershipIds.includes(change.membershipId))!;
            await this.deleteMemoryRows({nodeId:change.memoryId},op.reason,deletedMemoryIds);
          }
          await this.db!.run('INSERT INTO memory_action_log(ts,action,node_id,domain_kind,domain_id,reason) VALUES(?,?,?,?,?,?)',
            [now,'organization_classification_applied',change.memoryId,job.domain.kind,job.domain.id,stableJSON({jobId,...change})]);
        }
        await afterOrganization(this.episodes.s,job,previousEpisodes,replacements,classification?.changes??[]);
        const reviewed=new Set(plan.operations.length ? plan.operations.flatMap(op=>op.kind==='defer'?[]:op.membershipIds) : job.members.map(m=>m.membership.id));
        for(const op of plan.operations) if(op.kind==="synthesize" && op.targetMembershipId) reviewed.add(op.targetMembershipId);
        await markReviewed(this.db!,job,reviewed,ORGANIZATION_POLICY_VERSION+':'+job.dimensionPolicy?.revision,now);
        const receipt = { createdMemoryIds, ...(suggestedEpisodeIds.length?{suggestedEpisodeIds}:{}),...(updatedMemoryIds.length ? {updatedMemoryIds:[...new Set(updatedMemoryIds)]} : {}),...(deletedMemoryIds.length?{deletedMemoryIds}:{}) };
        await this.db!.run("UPDATE organization_jobs SET status = 'completed', updated_at = ?, lease_expires_at = NULL WHERE id = ?", [now, jobId]);
        await this.db!.run('UPDATE organization_payloads SET plan = ?, receipt = ? WHERE job_id = ?', [JSON.stringify(plan), JSON.stringify(receipt), jobId]);
        await this.db!.run("UPDATE memory_meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'index_generation'");
        await this.db!.exec('COMMIT');
        for(const id of deletedMemoryIds){this.vectorIndex.remove(id);this.zhVectorIndex?.remove(id);}
        if (createdMemoryIds.length || updatedMemoryIds.length) this.scheduleEmbeddingBackfill();
        return receipt;
      } catch (error) { await this.db!.exec('ROLLBACK'); throw error; }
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
      // Resolve ownership at insert time. A deleted node uses its pre-delete domain.
      await this.db.run(
        `INSERT INTO memory_action_log (ts, action, node_id, edge_id, from_id, to_id, label, weight, reason, domain_kind, domain_id)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(n.domain_kind,?), COALESCE(n.domain_id,?)
         FROM (SELECT 1) LEFT JOIN nodes n ON n.id=?`,
        [Date.now(), entry.action, entry.nodeId ?? null, entry.edgeId ?? null,
         entry.fromId ?? null, entry.toId ?? null, entry.label ?? null,
         entry.weight ?? null, entry.reason ?? null, entry.domain?.kind ?? null, entry.domain?.id ?? null,
         entry.nodeId ?? entry.fromId ?? entry.toId ?? null]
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
    return rows.map((row: NodeRow) => rowToNode(row, false));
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
    return row ? rowToEdge(row) : null;
  }

  async updateEdgeWeight(edgeId: string, weight: number, reason: string): Promise<boolean> {
    if (!this.db) return false;
    return this.growthWrite(async () => {
      const row=await this.db!.get<{fromId:string;toId:string;label:string;weight:number}>(
        'UPDATE edges SET weight=? WHERE id=? RETURNING from_id AS fromId,to_id AS toId,label,weight',[edgeWeight(weight),edgeId]);
      if(!row)return false;
      if(ASSOCIATIVE_LABELS.includes(row.label))await mirrorLegacyEdges(this.db!,row);
      await this.logAction({action:'edge_reweighted',edgeId,...row,reason});
      return true;
    });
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

  private static readonly VALID_EDGE_LABELS = new Set([
    ...ASSOCIATIVE_LABELS, 'derived_from', 'aggregates', 'distills', 'mentions', 'parent-of', 'contradicts',
  ]);

  private capacityError() {
    return new MindPondError('invalid_input', `Association neighbour limit ${this.maxAssociationDegree} reached; new weight must exceed the weakest existing neighbour`, {
      nextAction: 'Keep the existing associations or supply stronger evidence for a higher weight.',
    });
  }

  private async requireAssociationCapacity(a: string, b: string, weight: number, oneWay = false,
    authorizeEviction?: (memoryAId:string, memoryBId:string) => Promise<void>): Promise<void> {
    if (!(await admitDegreeNeighbour(this.db!, a, b, weight, this.maxAssociationDegree, oneWay, authorizeEviction)))
      throw this.capacityError();
  }

  private async enforceDegreeCap(fromId: string, toId: string, label: string, newWeight: number): Promise<boolean> {
    if (!ASSOCIATIVE_LABELS.includes(label)) return true;
    if (await admitDegreeNeighbour(this.db!, fromId, toId, newWeight, this.maxAssociationDegree)) return true;
    await this.logAction({ action: 'edge_rejected', fromId, toId, label, weight: newWeight,
      reason: `degree cap ${this.maxAssociationDegree}; new weight does not exceed weakest neighbour` });
    return false;
  }

  /** Set an exact weight. Both SDK entry points apply the same two-sided cap. */
  async createEdge(fromId: string, toId: string, label: string, weight = 0.5): Promise<MemoryEdge> {
    const edge=await this.growthWrite(() => this.writeEdgeLocked(fromId,toId,label,weight,'replace'));
    if(!edge)throw this.capacityError();
    return edge;
  }

  /** Reinforce an existing edge. Weak new neighbours are refused with null. */
  async upsertEdge(fromId: string, toId: string, label: string, weight = 0.5): Promise<MemoryEdge | null> {
    return this.growthWrite(() => this.writeEdgeLocked(fromId,toId,label,weight,'reinforce'));
  }

  private async writeEdgeLocked(fromId:string, toId:string, label:string, weight:number, mode:'replace'|'reinforce') {
    if (!this.db) throw new Error('Database not initialized');
    if (fromId === toId) throw new Error('Self-referential edges not allowed');
    if (!GraphMemory.VALID_EDGE_LABELS.has(label)) throw new Error(`Unsupported edge label: ${label}`);
    const clamped=edgeWeight(weight);
    const existing = await this.db.get<{id:string;weight:number;created_at:number}>(
      'SELECT id,weight,created_at FROM edges WHERE from_id=? AND to_id=? AND label=?',[fromId,toId,label]);
    if (!existing && !await this.enforceDegreeCap(fromId,toId,label,clamped)) return null;

    const reinforce=existing && mode==='reinforce';
    const edge:MemoryEdge={
      id:existing?.id ?? crypto.randomUUID(), fromId, toId, label, createdAt:existing?.created_at ?? Date.now(),
      weight:reinforce ? Math.max(existing.weight,Math.min(0.95,existing.weight+(1-existing.weight)*clamped)) : clamped,
    };
    if(existing) await this.db.run('UPDATE edges SET weight=? WHERE id=?',[edge.weight,edge.id]);
    else await this.db.run('INSERT INTO edges(id,from_id,to_id,label,weight,created_at) VALUES (?,?,?,?,?,?)',
      [edge.id,fromId,toId,label,edge.weight,edge.createdAt]);
    if(ASSOCIATIVE_LABELS.includes(label)) await mirrorLegacyEdges(this.db,edge);
    const action = !existing ? 'edge_created' : reinforce ? 'edge_reinforced' : 'edge_reweighted';
    await this.logAction({action,edgeId:edge.id,fromId,toId,label,weight:edge.weight});
    return edge;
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
    const source = await this.nodeAccess(row.from_id, context);
    if (!source) return false;
    if (context && !await this.nodeAccess(row.to_id, context)) return false;
    await this.assertTeamWrite(source.domain, teamAuthorization, 'association');
    await this.db.run(`DELETE FROM edges WHERE id = ?`, [edgeId]);
    if (ASSOCIATIVE_LABELS.includes(row.label)) {
      await this.db.run('DELETE FROM memory_associations WHERE id=?', [`legacy-assoc:${edgeId}`]);
      await mirrorLegacyEdges(this.db,{fromId:row.from_id,toId:row.to_id});
    }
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
    const old=await this.nodeAccess(oldNodeId),replacement=await this.nodeAccess(replacementNodeId);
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

  async getNodeById(nodeId: string, opts: { trackAccess?: boolean; context?: DomainReadContext } = {}): Promise<MemoryNode | null> {
    if (!this.db) throw new Error('Database not initialized');
    const row = await this.db.get<any>(`SELECT * FROM nodes WHERE id = ?`, [nodeId]);
    if (!row) return null;

    const node=rowToNode(row, true);
    // M02.b: bounded entries enforcing a host context reject before any
    // side effect (access tracking included).
    if (opts.context) await this.assertNodeInReadableDomains(node, opts.context);
    if(this.growth)Object.assign(node,await this.growth.metadata(nodeId));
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
      const node = await this.nodeAccess(nodeId, context);
      if (!node) throw new MindPondError('not_found',`node not found: ${nodeId}`,{field:'nodeId'});
      await this.assertTeamWrite(node.domain, teamAuthorization, 'delete');
      await this.deleteMemoryRows({nodeId},reason);
    });
  }

  /** The caller owns the write transaction. A source session_id is not ownership. */
  private async deleteMemoryRows(target: {nodeId:string}|{sessionId:string}, reason?: string,afterCommit?:string[]) {
    const db=this.db!, now=Date.now();
    const [where,key]='nodeId' in target ? ['id=?',target.nodeId] : ["domain_kind='session' AND domain_id=?",target.sessionId];
    const selected=`SELECT id FROM nodes WHERE ${where}`;
    // Older edits embedded both bodies in the audit. Strip these copies on
    // explicit deletion only, including earlier deletions in a purged session.
    const edits='nodeId' in target ? 'node_id=?' : `(${where}) OR node_id IN (${selected})`;
    await db.run(`${stripLegacyEditBodies} AND (${edits})`,'nodeId' in target ? [key] : [key,key]);
    // Preserve the excluded state of surviving facts whose replacement disappears.
    const surviving=await db.all<{id:string;superseded_by:string}[]>(
      `SELECT id,superseded_by FROM nodes WHERE superseded_by IN (${selected}) AND NOT (${where})`,[key,key]);
    for(const {id,superseded_by} of surviving) {
      await db.run('UPDATE nodes SET superseded_by=id,updated_at=? WHERE id=?',[now,id]);
      await db.run('UPDATE memory_memberships SET active=0,version=version+1,updated_at=? WHERE memory_id=? AND active=1',[now,id]);
      await this.logAction({action:'memory_repair_quarantined',nodeId:id,reason:stableJSON({reason:'replacement_deleted',previousTarget:superseded_by,requiresSemanticReview:true})});
    }
    // Log each incident edge once before FK cascades remove it and its endpoints.
    await db.run(`WITH victims AS (${selected})
      INSERT INTO memory_action_log(ts,action,edge_id,from_id,to_id,label,weight,reason)
      SELECT ?,'edge_deleted',id,from_id,to_id,label,weight,
        'cascade: node '||substr(CASE WHEN from_id IN victims THEN from_id ELSE to_id END,1,8)||' deleted'
      FROM edges WHERE from_id IN victims OR to_id IN victims`,[key,now]);
    await db.run(`INSERT INTO memory_action_log(ts,action,node_id,domain_kind,domain_id,reason)
      SELECT ?,'node_deleted',id,domain_kind,domain_id,? FROM nodes WHERE ${where}`,[now,reason??null,key]);
    const deleted=await db.all<{id:string}[]>(`DELETE FROM nodes WHERE ${where} RETURNING id`,[key]);
    for(const {id} of deleted) {
      if(afterCommit){afterCommit.push(id);continue;}
      this.vectorIndex.remove(id);
      this.zhVectorIndex?.remove(id);
    }
    if(deleted.length&&!afterCommit)await this.bumpIndexGeneration();
    return deleted.length;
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

  private async nodePage(clause: string, params: unknown[], limit: number): Promise<MemoryNode[]> {
    if (!this.db) throw new Error('Database not initialized');
    const rows = await this.db.all<NodeRow[]>(
      `SELECT ${NODE_COLUMNS_NO_EMBEDDING} FROM nodes n WHERE ${clause} LIMIT ?`, [...params, limit]);
    return rows.map(row => rowToNode(row));
  }

  /** Raw SDK listings. Callers performing consolidation must use the scoped queries below. */
  async getRecentNodes(sinceMs: number, limit = 100) {
    return this.nodePage("created_at > ? AND layer IN ('L1','L2') AND superseded_by IS NULL ORDER BY created_at DESC", [sinceMs], limit);
  }

  async getNodesByLayer(layer: MemoryLayer, limit = 100) {
    return this.nodePage('layer = ? ORDER BY created_at DESC', [layer], limit);
  }

  async getL1NodesSince(sinceMs: number, limit = 200) {
    return this.nodePage("layer = 'L1' AND created_at >= ? ORDER BY created_at ASC", [sinceMs], limit);
  }

  /** The global persona belongs exclusively to personal/default. Role and office
   * nodes also have no session ID, but belong to their own domains. */
  async getUnscopedNodesByLayer(layer: MemoryLayer, limit = 100) {
    return this.nodePage(`${personalProfile} AND layer=? AND superseded_by IS NULL ORDER BY created_at DESC`, [layer], limit);
  }

  /** Apply scope and grouping before LIMIT. The compatibility organizer can
   * write personal or per-session summaries, never scoped role/office data. */
  async consolidationSources(request: {atoms: true} | {since: number; limit: number} | {ids: string[]}) {
    if ('ids' in request)
      return this.nodePage(`${consolidationScope} AND id IN (SELECT value FROM json_each(?))`, [JSON.stringify(request.ids)], request.ids.length);
    if ('since' in request)
      return this.nodePage(`${consolidationScope} AND layer IN ('L1','L2') AND created_at>? ORDER BY created_at DESC`, [request.since], request.limit);
    return this.nodePage(`${consolidationScope} AND layer='L1' AND NOT EXISTS
      (SELECT 1 FROM edges e JOIN nodes target ON target.id=e.to_id AND target.layer='L2'
       WHERE e.from_id=n.id AND e.label='aggregates') ORDER BY created_at ASC`, [], 2000);
  }

  async tagConsolidationCommunities() {
    if (!this.db) return { communities: 0, tagged: 0 };
    return this.growthWrite(async () => {
      const edges = await this.db!.all<Array<{from_id:string;to_id:string}>>(`
        WITH eligible AS (SELECT id,domain_kind,domain_id FROM nodes n WHERE ${consolidationScope})
        SELECT e.from_id,e.to_id FROM edges e JOIN eligible a ON a.id=e.from_id
        JOIN eligible b ON b.id=e.to_id AND a.domain_kind=b.domain_kind AND a.domain_id=b.domain_id
        WHERE e.label IN (SELECT value FROM json_each(?)) ORDER BY e.rowid`, [JSON.stringify(ASSOCIATIVE_LABELS)]);
      if (edges.length < 10) return { communities: 0, tagged: 0 };
      const {communities, tags} = communityTags(edges);
      if (!tags.size) return { communities, tagged: 0 };
      const result = await this.db!.run(`UPDATE nodes AS n SET tags=json_insert(n.tags,'$[#]',t.value)
        FROM json_each(?) t WHERE n.id=t.key AND NOT EXISTS (
          SELECT 1 FROM json_each(n.tags) old WHERE old.value=t.value)`, [JSON.stringify(Object.fromEntries(tags))]);
      return { communities, tagged: result.changes ?? 0 };
    });
  }

  /** Generic paged listing with optional filters. Embeddings excluded. */
  async listNodes(opts: { layer?: MemoryLayer; dimension?: Dimension; sessionId?: string; domains?: MemoryDomainRef[]; operatorAll?: boolean; humanOnly?: boolean; spaceId?: string; memoryType?: string; activeOnly?: boolean; limit?: number; offset?: number } = {}): Promise<{ nodes: MemoryNode[]; total: number }> {
    if (!this.db) throw new Error('Database not initialized');
    const where: string[] = [];
    const params: unknown[] = [];
    if (opts.humanOnly) where.push(HUMAN_OWNED_NODE_SQL);
    if (opts.layer) { where.push('layer = ?'); params.push(opts.layer); }
    if (opts.dimension === 'event') { where.push("dimension='event'"); }
    else if (opts.dimension) { where.push('(EXISTS (SELECT 1 FROM json_each(n.dimensions) WHERE value=?) OR (n.dimensions IS NULL AND dimension=?))'); params.push(opts.dimension,opts.dimension); }
    // M02.b: shared read-domain derivation — session entries require the
    // matching sessionId (normalizeDomain), default is personal + current
    // session. operatorAll is the human workbench whole-graph view.
    if (!opts.operatorAll) {
      where.push(READABLE_DOMAIN_SQL);
      params.push(JSON.stringify(resolveReadDomains(opts)));
    }
    if (opts.spaceId || opts.memoryType || opts.activeOnly) {
      const scope = ['m.memory_id = n.id'];
      if (opts.spaceId) { scope.push('m.space_id = ?'); params.push(opts.spaceId); }
      if (opts.memoryType) { scope.push('m.memory_type = ?'); params.push(opts.memoryType); }
      if (opts.activeOnly) scope.push('m.active = 1');
      where.push('EXISTS (SELECT 1 FROM memory_memberships m WHERE ' + scope.join(' AND ') + ')');
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const limit = Math.min(500, Math.max(1, opts.limit ?? 50));
    const offset = Math.max(0, opts.offset ?? 0);
    const total = (await this.db.get<any>(`SELECT COUNT(*) as c FROM nodes n ${whereSql}`, params as any[]))?.c ?? 0;
    const rows = await this.db.all<any>(
      `SELECT ${NODE_COLUMNS_NO_EMBEDDING} FROM nodes n ${whereSql} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
      [...params, limit, offset] as any[]
    );
    const descriptors=await this.growth.metadataMany(rows.map((r:any)=>r.id));
    return { nodes: rows.map((r: any) => ({...rowToNode(r, false),...descriptors.get(r.id)})), total };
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
      const keptHash=crypto.createHash('sha256').update(keep.content).digest('hex');
      const locate=sourceLocator(keep.content);
      for(const anchor of distinctAnchors.values())if(anchor.memory_id!==keepId) {
        const existing=await this.db!.get('SELECT 1 FROM memory_anchors WHERE memory_id=? AND space_id=? AND memory_type=? AND text=?',[keepId,anchor.space_id,anchor.memory_type,anchor.text]);
        if(existing)continue;
        // A turn number belongs to an exact body. The same phrase at the
        // same ordinal in a different transcript could be a different speaker.
        const identical=anchor.content_hash===keptHash;
        const active=anchor.status==='active'&&(identical||anchor.source_turn==null)&&locate(anchor.basis,anchor.source_turn??undefined);
        const copyId=crypto.randomUUID();
        await this.db!.run(`INSERT INTO memory_anchors(id,memory_id,text,basis,source_turn,space_id,memory_type,content_hash,status,embedding,embedding_model,zh_embedding,zh_model) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [copyId,keepId,anchor.text,anchor.basis,anchor.source_turn,anchor.space_id,anchor.memory_type,keptHash,active?'active':'needs_review',anchor.embedding,anchor.embedding_model,anchor.zh_embedding,anchor.zh_model]);
        if(identical&&active){
          await this.db!.run('INSERT INTO memory_anchor_summaries SELECT ?,summary FROM memory_anchor_summaries WHERE anchor_id=?',[copyId,anchor.id]);
          await this.db!.run('INSERT INTO memory_anchor_details SELECT ?,entries FROM memory_anchor_details WHERE anchor_id=?',[copyId,anchor.id]);
          await this.db!.run('INSERT INTO memory_anchor_hints(anchor_id,hint) SELECT ?,hint FROM memory_anchor_hints WHERE anchor_id=?',[copyId,anchor.id]);
        }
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
    return this.growthWrite(async () => {
      if (!this.db) throw new Error('Database not initialized');
      if (sessionId !== undefined) {
        textField(sessionId,'sessionId',256);
        return this.deleteMemoryRows({sessionId},'session cleared');
      }
      await this.db.run(stripLegacyEditBodies);
      await this.db.exec('DELETE FROM nodes; DELETE FROM edges;');
      this.vectorIndex.clear();
      this.zhVectorIndex?.clear();
      await this.bumpIndexGeneration();
      return 0;
    });
  }

  async search(query: MemoryQuery): Promise<SearchResults> {
    if (!this.db) throw new Error('Database not initialized');
    query=normalizeSituation(query);
    if(query.asOf!==undefined&&!asOfSchema.safeParse(query.asOf).success)throw new MindPondError('invalid_input','asOf requires YYYY-MM-DD.');
    const native=await this.retrieval.search(query);
    // Keep successful primary recall byte-for-byte intact. Never turn a
    // zero-result event search or explicit node lookup into a different read.
    if(native.length||!episodeAllowed(query)||!(query.query||query.queries?.length))return native;
    const store=this.episodes.s;
    const cfg=await store.settings();
    if(!cfg.enabled)return native;
    await store.sync();
    const prepared=cfg.semantic?await this.episodes.ranking.cues.prepare(query,cfg):undefined;
    return store.u.read(async()=>{
      const hits=await this.episodes.ranking.search(query,await store.settings(),undefined,prepared);
      const limit=Math.min(500,Math.max(1,Math.floor(query.limit??20)));
      return Object.assign(episodePage(hits,limit),{retrieval:native.retrieval});
    });
  }

  retrievalCoverage(){return {indexedVectors:this.vectorIndex.size,collectionCutoff:null,auditProcessWriteFailures:this.auditWriteFailures,text:this.textIndexReady?'fts5-trigram-with-complete-short-query-fallback':'paged-like',outputBounded:true};}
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
  finishMemoryStage(...args:Parameters<MemoryWorkflow['finishMemoryStage']>) {return this.workflow().finishMemoryStage(...args);}
  async taskBrief(task:string, options:Omit<MemoryQuery,'query'> & {query?:string;runId?:string;hostId?:string;sinceDimensionRevision?:number;includeDirectory?:boolean}={}) {
    textField(task,'task',1000);
    const {sinceDimensionRevision,...queryOptions}=options;
    const result=await this.recallPresented({...queryOptions,view:options.view??'compact',query:options.query??task,limit:options.limit??8,
      maxDepth:options.maxDepth??2},async hit=>recallEntry(hit),undefined,12000,'brief',{task});
    return {...(result.supplementAvailable?{supplementAvailable:true}:{}),directory:options.includeDirectory ? await this.memoryDirectory(options,12) : undefined,recallId:result.recallId,results:result.results,...(result.expansionHint?{expansionHint:result.expansionHint}:{}),nextCursor:result.nextCursor,remaining:result.remaining,suggestions:result.suggestions,contextBudget:result.contextBudget,retrieval:result.retrieval,...await this.dimensionPolicyDelta(sinceDimensionRevision)};
  }

  /** Offer only currently supported, in-scope relationships among candidates
   * already eligible for this read. The inspector sees original passages,
   * never private link text or additional graph endpoints. */
  private async inspectionLinks(hits:SearchResult[],request:MemoryQuery){
    const depth=Math.min(5,Math.max(0,Math.floor(request.maxDepth??2)));
    if(!depth||hits.length<2||hits.length>100)return;
    const slots=new Map<string,number>();
    for(const [i,h] of hits.entries()){
      const id=h.membershipPath?.at(-1);
      if(id&&h.freshness?.status!=='needs_review'&&!h.node.supersededBy&&!h.node.quarantined&&h.node.kind!=='event')
        slots.set(id,i);
    }
    if(slots.size<2)return;
    const ids=JSON.stringify([...slots.keys()]);
    const rows=await this.db!.all<Array<{a:string;b:string;av:number;bv:number;weight:number;evidence:string}>>(
      `SELECT x.id a,y.id b,x.version av,y.version bv,r.weight,
        (SELECT json_group_array(json(e.payload)) FROM association_evidence e WHERE e.association_id=r.id) evidence
       FROM memory_associations r JOIN memory_memberships x ON x.id=r.member_a_id
       JOIN memory_memberships y ON y.id=r.member_b_id
       WHERE r.member_a_id IN (SELECT value FROM json_each(?)) AND r.member_b_id IN (SELECT value FROM json_each(?))
         AND x.active=1 AND y.active=1 AND x.space_id=y.space_id AND x.memory_type=y.memory_type AND r.weight>0`,[ids,ids]);
    const peers=hits.map(()=>[] as Array<{slot:number;weight:number}>);
    for(const {a,b,av,bv,evidence,weight} of rows){
      const i=slots.get(a)!,j=slots.get(b)!;
      if(!sameDomain(hits[i].node.domain,hits[j].node.domain)||
        this.describeEvidence(JSON.parse(evidence),new Map([[a,av],[b,bv]]),a,b).evidenceStatus!=='supported')continue;
      if(hits[i].depth<depth)peers[i].push({slot:j,weight});
      if(hits[j].depth<depth)peers[j].push({slot:i,weight});
    }
    // Equal weights follow the authorized shortlist, independent of link UUIDs.
    if(peers.some(p=>p.length))return peers.map(p=>p.sort((a,b)=>b.weight-a.weight||a.slot-b.slot).map(x=>x.slot));
  }

  /** SDK conversation view. AnchorStore checks current body version, active
   * placement and membership before any optional model receives a topic. */
  async conversationBrief(request:MemoryQuery,options:ConversationOptions={}) {
    const query=textField(request.query,'query',1000);
    request=normalizeSituation(request);
    if(request.asOf!==undefined&&!asOfSchema.safeParse(request.asOf).success)throw new MindPondError('invalid_input','asOf requires YYYY-MM-DD.');
    if(!this.db)throw new Error('Database not initialized');
    const db=this.db;
    // total_changes catches local writes, data_version other connections.
    // Reuse the scoped search between callbacks only if neither changed.
    const revision=()=>db.get<{writes:number;external:number}>(
      'SELECT total_changes() AS writes, data_version AS external FROM pragma_data_version');
    const watched=options.models?.embed||options.models?.rerank||options.models?.review||options.models?.inspect;
    let snapshot=watched?await revision():undefined;
    const fetchCandidates=()=>this.retrieval.conversationSources(request,!!options.models?.inspect);
    const {hits,withheldProfiles}=await fetchCandidates();
    const peers=options.models?.inspect?await this.inspectionLinks(hits,request):undefined;
    const cards=request.useAnchors===false?new Map():await this.anchors.recallCards(hits);
    // Directory review can use a secondary topic and its source quotation.
    // Ignore transient similarity scores when verifying the stored snapshot.
    const topics=(card:{details?:{topic:string;basis:string;turn?:number}[]}|undefined)=>
      JSON.stringify(card?.details?.map(d=>[d.topic,d.basis,d.turn]));
    const checkCurrent=async()=>{
      const current=new Map((await fetchCandidates()).hits.map(h=>[h.node.id,h]));
      if(peers&&JSON.stringify(peers)!==JSON.stringify(await this.inspectionLinks(hits,request)))
        throw new MindPondError('stale_version','Associations changed during inspection. Run the query again.');
      const currentCards=request.useAnchors===false?new Map():await this.anchors.recallCards(hits);
      for(const hit of hits){
        const now=current.get(hit.node.id);
        if(!now||now.node.content!==hit.node.content||now.node.updatedAt!==hit.node.updatedAt||
          now.spaceId!==hit.spaceId||now.memoryType!==hit.memoryType||now.membershipPath?.at(-1)!==hit.membershipPath?.at(-1)||
          now.freshness?.status!==hit.freshness?.status||JSON.stringify(now.node.profiles)!==JSON.stringify(hit.node.profiles)||
          JSON.stringify(now.viaProfile)!==JSON.stringify(hit.viaProfile)||
          topics(currentCards.get(hit.node.id))!==topics(cards.get(hit.node.id)))
          throw new MindPondError('stale_version','Conversation candidates changed during retrieval. Run the query again.');
      }
    };
    const beforeModel=async()=>{
      const next=await revision();
      if(!snapshot||!next||snapshot.writes!==next.writes||snapshot.external!==next.external)await checkCurrent();
      snapshot=next;
    };
    const offsets=new WeakMap<object,number>();
    const brief=await assembleConversationBrief(query,hits,options,cards,beforeModel,offsets,peers);
    if(watched)await checkCurrent();
    const byId=new Map(hits.map(hit=>[hit.node.id,hit]));
    const {supplement,...primary}=brief;
    const visible=primary.results.map(entry=>byId.get(entry.id)!);
    // Transcript continuation lines are indented on disk. Ordinary notes
    // are already in storage form, so adding indentation breaks offsets.
    const shown=(results:typeof primary.results)=>results.map(entry=>({offsets:entry.quotes.map(q=>offsets.get(q)),evidence:entry.quotes.map(q=>
      q.role==='note' ? q.text : q.text.replace(/\n/g,'\n  '))}));
    return this.growthWrite(async()=>{
      const more=supplement?.results.map(entry=>byId.get(entry.id)!)??[];
      if(supplement)for(const hit of [...visible,...more]){
        const n=await this.getNodeById(hit.node.id,{trackAccess:false});
        const member=(await this.getMemberships(hit.node.id,{activeOnly:true})).find(m=>m.id===hit.membershipPath?.at(-1));
        if(!n||n.updatedAt!==hit.node.updatedAt||n.content!==hit.node.content||!await this.retrieval.isNodeReadable(n,request)
          ||!member||!this.retrieval.matchesMembershipScope(member,request)||
          (await this.growth.freshness(member.id,request.sourceContext)).status==='needs_review')
          throw new MindPondError('stale_version','Conversation source changed before delivery.');
      }
      const recallId=await this.history.recordRecall(request,visible,undefined,shown(primary.results),'conversation',{},{tail:hits});
      const extra=supplement?{supplement:{...supplement,recallId:await this.history.recordRecall(request,more,
        undefined,shown(supplement.results),'conversation',{},{parent:recallId,method:supplement.method})}}:{};
      return {...primary,recallId,...extra,...await this.episodeHint(recallId),retrieval:{...primary.retrieval,...(withheldProfiles?{withheldProfiles}: {})}};
    });
  }

  /** Search plus a durable, privacy-preserving recall receipt for host feedback. */
  async recall(query: MemoryQuery & { runId?: string; hostId?: string }): Promise<RecallResult> {
    query=normalizeSituation(query);
    const {candidates,resultLimit}=await this.recallCandidates(query);
    const {cursor,contextBudgetBytes,...scope}=query;
    const {selected:results,nextCursor,remaining,contextBudget}=await assemblePresentedRecall(candidates,contextBudgetBytes,resultLimit,
      async hit=>recallEntry(hit),{cursor,scope:digest(scope)});
    const recallId=await this.history.recordRecall(query,results,undefined,undefined,'api',{},{tail:candidates});
    return {recallId,results,nextCursor,remaining,...await this.episodeHint(recallId),retrieval:candidates.retrieval,...(contextBudget?{contextBudget}:{})};
  }

  async recallPresented<T>(
    query:MemoryQuery & {runId?:string; hostId?:string},
    present:(result:SearchResult)=>Promise<T>,
    authorize?:()=>Promise<void>,
    defaultBudget?:number,
    channel:RecallChannel='api',
    presentation:RecallDelivery & {concise?:boolean;environment?:EnvironmentMode}={},
  ) {
    query=normalizeSituation(query);
    const mode=presentation.environment;
    let state:Situated[typeof searchState];
    if(mode&&mode!=='once'){
      const prepare=()=>planSearch(this.episodes.s,query,mode,this.clock());
      state=mode==='remember'
        ?await this.growthWrite(async()=>{await authorize?.();return prepare();})
        :await this.episodes.s.u.read(prepare);
    }
    if(state)query=Object.assign({...query} as Situated,{[searchState]:state});
    const {cursor,contextBudgetBytes,...scope}=query;
    const budget=contextBudgetBytes??defaultBudget;
    const {candidates,resultLimit}=await this.recallCandidates({...query,contextBudgetBytes:budget});
    const pageScope=state?.fieldStamp?digest([!!presentation.concise,scope,state.fieldStamp]):
      presentation.concise?digest(['concise',scope]):digest(scope);
    const {selected,results,contextBudget,nextCursor,remaining}=await assemblePresentedRecall(candidates,budget,resultLimit,present,
      {cursor,scope:state?.borrow&&candidates.some(hit=>hit.assumed)?digest([pageScope,state.basis]):pageScope,concise:presentation.concise,
       excerpts:query.view==='excerpts',cards:query.view==='compact'?await this.anchors.recallCards(candidates):undefined,
       query:[query.query,...(query.queries??[])].join(' '),softLimit:contextBudgetBytes===undefined&&defaultBudget!==undefined});
    const suggestions=evidenceNotes(selected);
    const recallId=await this.history.recordRecall(query,selected,authorize,results,channel,presentation,{tail:candidates});
    const environment=state?.status;
    const partial=results.some(r=>r.representation==='summary'||r.representation==='excerpts');
    const check=presentation.concise&&!presentation.guidedTaskId&&selected.length&&!partial&&!cursor&&!nextCursor&&!contextBudget?.omitted.length;
    return {recallId,...assumptions(selected,state),...interpretations(selected),results,...(environment?{environment}:{}),
      ...(state?.verifyEnvironment?{verifyEnvironment:state.verifyEnvironment}:{}),
      ...await this.episodeHint(recallId,check?{query,selected}:undefined),...(partial?{expansionHint:EXPANSION_HINT}:{}),
      nextCursor,remaining,retrieval:candidates.retrieval,...(suggestions.length?{suggestions}:{}),...(contextBudget?{contextBudget}:{})};
  }

  private async episodeHint(recallId:string,check?:{query:MemoryQuery;selected:SearchResult[]}){
    if(process.env.MINDPOND_USAGE_CONTEXT==='off')return {};
    return this.episodes.ranking.hint(recallId,check);
  }

  /** Only the trusted host supplies grants. The receipt narrows them again. */
  async expandRecall(input:SupplementInput,current:Grants={},authorize?:()=>Promise<void>,present?:EpisodeMetadata){
    if(!this.db)throw new Error('Database not initialized');
    return this.supplements.open(input,current,authorize,present);
  }
  async trackExpansion(...args:Parameters<Supplements['track']>){
    if(!this.db)throw new Error('Database not initialized');
    return this.supplements.track(...args);
  }
  /** No management decision is available as a model argument. */
  async manageEpisodes<T extends EpisodeCommand>(input:T,actor:import('./trust.js').TrustedCallContext){
    if(!this.db)throw new Error('Database not initialized');
    return new EpisodeManagement(this.episodes,this.memoryOwners).run(input,actor) as Promise<EpisodeResult<T['action']>>;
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

  async reportRecallFeedback(input: RecallFeedbackInput, context?:DomainReadContext): Promise<{ recallId: string; recorded: number; replayed: number }> {
    if (!this.db) throw new Error('Database not initialized');
    return this.history.reportRecallFeedback(input, context);
  }

  async reportMemoryUse(input: MemoryUseReportInput, context?:DomainReadContext,authorize?:()=>Promise<void>) {
    if (!this.db) throw new Error('Database not initialized');
    return this.history.reportMemoryUse(input, context, authorize);
  }

  async listImprovementSignals(context: DomainReadContext|undefined, limit=10) {
    if (!this.db) throw new Error('Database not initialized');
    return this.history.listImprovementSignals(context, limit);
  }

  async resolveImprovementSignal(input:{signalId:string;status:'reviewed'|'deferred'|'dismissed';reason:string;context:DomainReadContext|undefined},authorize?:()=>Promise<void>) {
    if (!this.db) throw new Error('Database not initialized');
    return this.history.resolveImprovementSignal(input, authorize);
  }

  /** A management view, deliberately absent from agent and host tool catalogs. */
  async manageUsage(input:unknown, actor:import('./trust.js').TrustedCallContext) {
    if(!actor?.operator||!(actor.expiresAt>Date.now()))throw new MindPondError('scope_denied','Usage feedback requires current human management access.');
    if(!this.db)throw new Error('Database not initialized');
    return new UsageFeedback(this.db,this,work=>this.coordinator.transaction(this.db!,work,'read'),
      work=>this.growthWrite(work),this.clock).run(input);
  }

  async recallFeedbackSummary(): Promise<RecallFeedbackSummary> {
    if (!this.db) throw new Error('Database not initialized');
    return this.history.recallFeedbackSummary();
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

  async getConnections(nodeId: string, context?: DomainReadContext): Promise<{ node: MemoryNode; edge: MemoryEdge; direction: 'out' | 'in' }[]> {
    if (!this.db) throw new Error('Database not initialized');
    return this.views.getConnections(nodeId, context);
  }

  async getFullGraph(limit=200,layer?:MemoryLayer,options:{spaceId?:string;memoryType?:string;includeEvents?:boolean;context?:DomainReadContext;humanOnly?:boolean;associationsOnly?:boolean;keyword?:string;semanticLayout?:boolean}={}) {
    if (!this.db) throw new Error('Database not initialized');
    return this.views.getFullGraph(limit, layer, options);
  }

  async graphNeighborhood(nodeId:string,context?:DomainReadContext,limit=60,scope:{spaceId?:string;memoryType?:string;associationsOnly?:boolean}={}) {
    if (!this.db) throw new Error('Database not initialized');
    return this.views.graphNeighborhood(nodeId, context, limit, scope);
  }

  async traceMemory(nodeId:string,context?:DomainReadContext,maxDepth=3,limit=50) {
    if (!this.db) throw new Error('Database not initialized');
    return this.views.traceMemory(nodeId, context, maxDepth, limit);
  }

  async getLegacyGraph(limit = 200, layer?: MemoryLayer): Promise<{ nodes: MemoryNode[]; edges: MemoryEdge[] }> {
    if (!this.db) throw new Error('Database not initialized');
    return this.views.getLegacyGraph(limit, layer);
  }

  async getStats(context?:DomainReadContext, {activeOnly = false, humanOnly = false}: {activeOnly?: boolean; humanOnly?: boolean} = {}): Promise<{ total: number; byDimension: Record<Dimension, number>; byLayer: Record<string, number>; bySession: Record<string, number> }> {
    if (!this.db) throw new Error('Database not initialized');
    return this.views.getStats(context, {activeOnly, humanOnly});
  }

  async pondIdentity(): Promise<string> {
    return (await this.getMeta('pond_instance_id'))!;
  }

  /** Receipts contain only offsets. Resolve against the same authorized version. */
  async recallExcerpts(recallId:string,authorized:ReadonlyMap<string,MemoryNode>) {
    if (!this.db) throw new Error('Database not initialized');
    return this.history.recallExcerpts(recallId, authorized);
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

  /** Rebind after each open. All modules share this instance's coordinated
   * connection, authorization checks and write queue. */
  private bindGraphReaders(db: Database) {
    const graph = this;
    const getNodeById = this.getNodeById.bind(this);
    const assertNodeInReadableDomains = this.assertNodeInReadableDomains.bind(this);
    this.retrieval = new GraphRetrieval(db, {
      getNodeById, getMemberships: this.getMemberships.bind(this),
      associationEvidence: this.associationEvidence.bind(this),
      clock: this.clock, refreshIndexIfStale: () => this.refreshIndexIfStale(),
      anchors: this.anchors, semanticIndex: this.semanticIndex,
      profileRetrieval: this.profileRetrieval, growth: this.growth,
      get vectorIndex() { return graph.vectorIndex; },
      get zhVectorIndex() { return graph.zhVectorIndex; },
      get indexGeneration() { return graph.indexGeneration; },
      get textIndexReady() { return graph.textIndexReady; },
    });
    const store=new EpisodeStore(db,{
      encoder:profile=>this.profileRetrieval.cueEncoder(profile),closing:()=>this.closing,
      now:this.clock,node:id=>getNodeById(id,{trackAccess:false}),
      nodes:async ids=>{
        const map=new Map<string,MemoryNode>();
        if(!ids.length)return map;
        const rows=await db.all<NodeRow[]>(`SELECT ${NODE_COLUMNS_NO_EMBEDDING} FROM nodes
          WHERE id IN (SELECT value FROM json_each(?))`,[JSON.stringify(ids)]);
        const meta=await this.growth.metadataMany(ids);
        for(const row of rows)map.set(row.id,Object.assign(rowToNode(row),meta.get(row.id)));
        return map;
      },
      readable:(node,q)=>this.retrieval.isNodeReadable(node,q),
      placement:(m,q)=>this.retrieval.matchesMembershipScope(m,q),
      fresh:async(id,context)=>(await this.growth.freshness(id,context)).status!=='needs_review',
      write:work=>this.growthWrite(work),read:work=>this.coordinator.transaction(db,work,'read'),
    });
    this.episodes=new EpisodeLedger(store,new EpisodeRetrieval(store));
    this.history = new RecallHistory(db, {
      episodes:this.episodes,
      assertNodeInReadableDomains,
      logAction: entry => this.logAction(entry), growthWrite: work => this.growthWrite(work),
    });
    this.supplements=new Supplements(this.episodes,this.history);
    this.views = new GraphViews(db, {
      getNodeById, assertNodeInReadableDomains, profileRetrieval: this.profileRetrieval,
      isNodeReadable: this.retrieval.isNodeReadable.bind(this.retrieval),
      getDimensionConfiguration: () => this.getDimensionConfiguration(),
      listAssociations: this.listAssociations.bind(this),
    });
  }
}
