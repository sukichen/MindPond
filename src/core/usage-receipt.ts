import { type Database } from 'sqlite';
import { domainKey, resolveReadDomains } from './domain.js';
import { type MemoryQuery } from './graph-types.js';
import { digest } from './growth.js';
import { releaseInfo } from './release-info.js';
import {captureUsageContext,usageContextSchema,type RecallIntent} from './usage-context.js';

export const recallChannels = ['brief', 'search', 'conversation', 'api', 'workbench'] as const;
export type RecallChannel = typeof recallChannels[number];

// The receipt and the scope stamp are one transaction. Old receipts stay
// unversioned. Never attribute a previous install's history to this build.
export const usageSchema = `
  CREATE INDEX IF NOT EXISTS idx_recalls_by_date ON memory_recalls(created_at,id);
  CREATE INDEX IF NOT EXISTS idx_use_reports_by_recall ON memory_use_reports(recall_id);
  CREATE INDEX IF NOT EXISTS idx_signals_by_report ON memory_improvement_signals(report_id);

  CREATE TABLE IF NOT EXISTS memory_usage_items (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    recall_id TEXT UNIQUE REFERENCES memory_recalls(id) ON DELETE CASCADE,
    scope_hash TEXT NOT NULL,
    channel TEXT NOT NULL CHECK(channel IN ('brief','search','conversation','api','workbench','manual')),
    continuation INTEGER NOT NULL CHECK(continuation IN (0,1)),
    has_links INTEGER NOT NULL DEFAULT 0 CHECK(has_links IN (0,1)),
    build_id TEXT NOT NULL,
    CHECK((channel='manual' AND recall_id IS NULL AND id LIKE 'gap-%') OR
          (channel<>'manual' AND recall_id IS NOT NULL AND id=recall_id))
  );
  CREATE INDEX IF NOT EXISTS idx_usage_scope ON memory_usage_items(scope_hash,seq);
  ${usageContextSchema}

  -- Optional, local per-result observations. No writes on search, task
  -- resume or feedback from agents. The context and original own the row.
  CREATE TABLE IF NOT EXISTS memory_usage_impacts (
    seq INTEGER NOT NULL REFERENCES memory_usage_context(seq) ON DELETE CASCADE,
    memory_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    revision INTEGER NOT NULL CHECK(revision>0),
    marks TEXT NOT NULL CHECK(json_type(marks)='object'),
    PRIMARY KEY(seq,memory_id)
  );
  CREATE INDEX IF NOT EXISTS idx_usage_impacts_memory ON memory_usage_impacts(memory_id);

  -- A root has one initial verdict, then a chain of explicit human actions.
  -- A follow-up consumes a different receipt and may never be reused.
  CREATE TABLE IF NOT EXISTS memory_usage_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    root_id TEXT NOT NULL REFERENCES memory_usage_items(id) ON DELETE CASCADE,
    previous INTEGER NOT NULL,
    item_id TEXT UNIQUE REFERENCES memory_usage_items(id) ON DELETE CASCADE,
    action TEXT NOT NULL CHECK(action IN ('rate','gap','change','verify','dismiss')),
    value TEXT NOT NULL,
    note TEXT NOT NULL,
    after_seq INTEGER NOT NULL,
    build_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE(root_id, previous),
    CHECK((action IN ('rate','gap') AND previous=0 AND item_id IS NOT NULL AND item_id=root_id) OR
          (action='verify' AND previous>0 AND item_id IS NOT NULL AND item_id<>root_id) OR
          (action IN ('change','dismiss') AND previous>0 AND item_id IS NULL))
  );
  CREATE INDEX IF NOT EXISTS idx_usage_by_root ON memory_usage_events(root_id,id);
  CREATE INDEX IF NOT EXISTS idx_usage_changes ON memory_usage_events(root_id,id) WHERE action='change';
  CREATE INDEX IF NOT EXISTS idx_usage_by_date ON memory_usage_events(created_at);
  CREATE TRIGGER IF NOT EXISTS forget_usage_chain BEFORE DELETE ON memory_usage_items
  BEGIN
    DELETE FROM memory_usage_events WHERE root_id IN
      (SELECT root_id FROM memory_usage_events WHERE item_id=OLD.id);
  END;
  CREATE TRIGGER IF NOT EXISTS forget_manual_issue AFTER DELETE ON memory_usage_events WHEN OLD.action='gap'
  BEGIN
    DELETE FROM memory_usage_items WHERE id=OLD.root_id AND channel='manual';
  END;
`;

const asSet = (v?: string | string[]) => [...new Set(v === undefined ? [] : [v].flat())].sort();

export function usageScope(query: MemoryQuery) {
  // Equality is a prerequisite for a human comparison, never a read grant
  // or evidence that two tasks mean the same thing. No query text or host IDs.
  return digest({
    access: query.operatorAll ? 'operator' : asSet(resolveReadDomains(query).map(domainKey)),
    session: query.sessionId ?? null, spaces: asSet(query.spaceId), types: asSet(query.memoryType),
  });
}

export async function stampRecall(db: Database, recallId: string, query: MemoryQuery, channel: RecallChannel, hasLinks: boolean,intent:RecallIntent,presented?:readonly object[]) {
  const item=await db.run(`INSERT INTO memory_usage_items(id,recall_id,scope_hash,channel,continuation,build_id,has_links)
    VALUES(?,?,?,?,?,?,?)`, [recallId, recallId, usageScope(query), channel, query.cursor ? 1 : 0, releaseInfo().buildId, Number(hasLinks)]);
  return captureUsageContext(db,item.lastID!,query,intent,presented);
}
