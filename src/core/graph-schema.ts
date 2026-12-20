import * as crypto from 'crypto';
import { type Database } from 'sqlite';
import { getErrorMessage } from '../infra/errors.js';
import { createModuleLogger } from '../infra/logger.js';
import type { GraphMemory } from './graph-memory.js';
import { reviewSchema } from './incremental-review.js';
import { reservePrivateBackup } from './sqlite-files.js';

const logger = createModuleLogger('graph-memory');

/** Ordered migrations. The caller holds the connection's writer lock.
 * Install the domain backup before any legacy data is rewritten. */
export async function initializeGraphSchema(
  db: Database,
  dataPath: string,
  associationLabels: ReadonlySet<string>,
  logAction: GraphMemory['logAction'],
): Promise<void> {
  // Multi-process safety (host agent + mindpond-server may share one DB file):
  // WAL lets readers proceed during writes; busy_timeout makes concurrent
  // writers queue instead of throwing SQLITE_BUSY.
  await db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;`);

  // Schema v3 — 4-dimension model + L0-L3 layers (TencentDB-inspired)
  await db.exec(`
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
    await db.exec(`CREATE TABLE IF NOT EXISTS memory_action_log (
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
    const logCols = await db.all(`PRAGMA table_info(memory_action_log)`) as Array<{ name: string }>;
    if (!logCols.some(c => c.name === 'domain_kind')) await db.exec('ALTER TABLE memory_action_log ADD COLUMN domain_kind TEXT');
    if (!logCols.some(c => c.name === 'domain_id')) await db.exec('ALTER TABLE memory_action_log ADD COLUMN domain_id TEXT');
  } catch (e) {
    logger.warn('[GraphMemory] action-log domain migration failed', { error: getErrorMessage(e) });
  }
  await db.exec(`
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
    const cols = await db.all(`PRAGMA table_info(nodes)`);
    hasLayer = (cols as Array<{ name: string }>).some(c => c.name === 'layer');
    if (!hasLayer) {
      await db.exec(`ALTER TABLE nodes ADD COLUMN layer TEXT NOT NULL DEFAULT 'L1' CHECK(layer IN ('L0','L1','L2','L3'))`);
      hasLayer = true;
      logger.info('[GraphMemory] migrated: added layer column');
    }
  } catch (e) {
    logger.warn('[GraphMemory] layer migration check failed', { error: getErrorMessage(e) });
  }

  // Add supersession metadata to existing ponds without rewriting data.
  try {
    const cols = await db.all(`PRAGMA table_info(nodes)`);
    if (!(cols as Array<{ name: string }>).some(c => c.name === 'superseded_by')) {
      await db.exec(`ALTER TABLE nodes ADD COLUMN superseded_by TEXT`);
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
  const backupPath = `${dataPath}.pre-domain-v5.bak`;
  try {
    const versionRow = await db.get<{ user_version: number }>('PRAGMA user_version');
    if ((versionRow?.user_version ?? 0) < DOMAIN_SCHEMA_VERSION) {
      const preCols = await db.all(`PRAGMA table_info(nodes)`);
      const needsLegacyUpgrade = !(preCols as Array<{ name: string }>).some(c => c.name === 'domain_kind')
        || !(preCols as Array<{ name: string }>).some(c => c.name === 'domain_id');
      if (needsLegacyUpgrade) {
        // Restorable snapshot BEFORE any DDL.  Restore procedure: stop all
        // processes sharing the file, copy this backup over the database
        // (removing -wal/-shm siblings), restart.
        // Keep an earlier recovery snapshot if a previous attempt failed.
        // Replacing it on retry could overwrite the last pre-upgrade copy.
        await reservePrivateBackup(backupPath);
        try{await db.run('VACUUM INTO ?',[backupPath]);}
        catch(error){await (await import('node:fs/promises')).rm(backupPath,{force:true});throw error;}
        logger.info(`[GraphMemory] domain migration backup written: ${backupPath}`);
      }
      await db.exec('BEGIN IMMEDIATE');
      try {
        // Re-read inside the write lock: a concurrent first instance may
        // have committed the migration between our version check and here.
        const cols = await db.all(`PRAGMA table_info(nodes)`);
        const names = new Set((cols as Array<{ name: string }>).map(c => c.name));
        const addedDomainKind = !names.has('domain_kind');
        const addedDomainId = !names.has('domain_id');
        if (addedDomainKind) await db.exec("ALTER TABLE nodes ADD COLUMN domain_kind TEXT NOT NULL DEFAULT 'personal'");
        if (addedDomainId) await db.exec("ALTER TABLE nodes ADD COLUMN domain_id TEXT NOT NULL DEFAULT 'default'");
        // Backfill only when the columns are created here: a row that
        // already has explicit personal/default ownership and a session_id
        // carries SOURCE metadata, not a domain scope — rewriting it is
        // exactly the drift M01 forbids (source session ≠ ownership).
        if (addedDomainKind || addedDomainId) {
          await db.run("UPDATE nodes SET domain_kind='session', domain_id=session_id WHERE session_id IS NOT NULL AND domain_kind='personal' AND domain_id='default'");
        }
        const jobCols = await db.all(`PRAGMA table_info(organization_jobs)`);
        const jobNames = new Set((jobCols as Array<{ name: string }>).map(c => c.name));
        if (!jobNames.has('domain_kind')) await db.exec("ALTER TABLE organization_jobs ADD COLUMN domain_kind TEXT NOT NULL DEFAULT 'personal'");
        if (!jobNames.has('domain_id')) await db.exec("ALTER TABLE organization_jobs ADD COLUMN domain_id TEXT NOT NULL DEFAULT 'default'");
        if (!jobNames.has('cancelled_at')) await db.exec('ALTER TABLE organization_jobs ADD COLUMN cancelled_at INTEGER');
        await db.exec(`PRAGMA user_version=${DOMAIN_SCHEMA_VERSION}`);
        await db.exec('COMMIT');
        if (addedDomainKind || addedDomainId) logger.info('[GraphMemory] migrated: domain columns + one-time legacy backfill (schema v5)');
      } catch (txError) {
        try { await db.exec('ROLLBACK'); } catch { /* no active transaction */ }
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
    const edgeCols = await db.all(`PRAGMA table_info(edges)`);
    const colNames = (edgeCols as Array<{ name: string }>).map(c => c.name);
    if (colNames.includes('invalid_at')) {
      const stale = await db.all<any>(`SELECT id, from_id, to_id, label, weight FROM edges WHERE invalid_at IS NOT NULL`);
      for (const e of stale as Array<{ id: string; from_id: string; to_id: string; label: string; weight: number }>) {
        await db.run(`DELETE FROM edges WHERE id = ?`, [e.id]);
        await logAction({
          action: 'edge_deleted', edgeId: e.id, fromId: e.from_id, toId: e.to_id,
          label: e.label, weight: e.weight, reason: 'temporal tombstone removal (migration v4)',
        });
      }
      if (stale.length > 0) logger.info(`[GraphMemory] migrated: hard-deleted ${stale.length} tombstoned edge(s)`);
      try {
        await db.exec(`ALTER TABLE edges DROP COLUMN valid_at`);
        await db.exec(`ALTER TABLE edges DROP COLUMN invalid_at`);
        logger.info('[GraphMemory] migrated: dropped edges.valid_at/invalid_at');
      } catch { /* SQLite < 3.35: unused columns stay, harmless */ }
    }
  } catch (e) {
    logger.warn('[GraphMemory] edge temporal cleanup failed', { error: getErrorMessage(e) });
  }

  await db.exec(`
    CREATE INDEX IF NOT EXISTS idx_nodes_dimension ON nodes(dimension);
    CREATE INDEX IF NOT EXISTS idx_nodes_session ON nodes(session_id);
    CREATE INDEX IF NOT EXISTS idx_nodes_domain ON nodes(domain_kind,domain_id);
    CREATE INDEX IF NOT EXISTS idx_edges_from ON edges(from_id);
    CREATE INDEX IF NOT EXISTS idx_edges_to ON edges(to_id);
  `);

  // Existing node rows predate explicit lifecycle state.  Restore their
  // conservative ownership without granting access to an already closed ID.
  await db.run(
    "INSERT OR IGNORE INTO memory_domains(kind,id,status,created_at,updated_at) SELECT domain_kind,domain_id,CASE WHEN domain_kind='session' THEN 'paused' ELSE 'active' END,?,? FROM nodes",
    [Date.now(), Date.now()],
  );

  // Existing ponds get one legacy space member per node.  Old associative
  // edges are copied only when both endpoints share that legacy space; this
  // avoids inventing cross-dimension meaning during migration.
  const now = Date.now();
  await db.run(
    `INSERT OR IGNORE INTO memory_memberships
       (id, memory_id, space_id, memory_type, active, version, created_at, updated_at)
     SELECT 'legacy-member:' || id, id, 'legacy:' || dimension, dimension,
            CASE WHEN superseded_by IS NULL THEN 1 ELSE 0 END, 1, ?, ?
       FROM nodes WHERE NOT EXISTS (SELECT 1 FROM memory_memberships m WHERE m.memory_id = nodes.id)`,
    [now, now]
  );
  const oldAssociative = [...associationLabels].map(() => '?').join(',');
  await db.run(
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
    [...associationLabels]
  );
  if (hasLayer) {
    await db.exec(`CREATE INDEX IF NOT EXISTS idx_nodes_layer ON nodes(layer)`);
  }

  await db.exec(`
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

  await db.run('INSERT OR IGNORE INTO memory_meta(key,value) VALUES (?,?)',['pond_instance_id',crypto.randomUUID()]);
}
