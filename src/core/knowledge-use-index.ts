import type {Database} from 'sqlite';

// One reference per reported observation and exact returned version. Keep the
// task, explanation and body in their original stores. A label is normalized
// when counting, so the index never needs to copy any free-form work text.
const project=`INSERT OR IGNORE INTO knowledge_use_index
  SELECT p.id,j.key,'role:'||substr(r.host_id,7),'memory:'||(j.value->>'memoryId'),
    h.value->>'updatedAt',h.value->>'contentHash',j.value->>'disposition'='used',
    j.value->>'disposition'='used' AND p.payload->>'outcome'='completed' AND j.value->>'issue' IS NULL,
    j.value->>'disposition'='rejected' OR j.value->>'issue' IS NOT NULL OR
      (j.value->>'disposition'='used' AND p.payload->>'outcome' IN ('partial','failed'))
  FROM memory_use_reports p JOIN memory_recalls r ON r.id=p.recall_id
    JOIN json_each(CASE WHEN json_valid(p.payload) THEN p.payload END,'$.observations') j
    JOIN json_each(CASE WHEN json_valid(r.result_ids) THEN r.result_ids END) h
      ON CASE WHEN h.type='object' AND j.type='object' THEN
        h.value->>'id'=j.value->>'memoryId' AND h.value->>'updatedAt' IS NOT NULL
        AND length(h.value->>'contentHash')=64 END
  WHERE r.host_id GLOB 'agent:*' AND CASE WHEN json_valid(p.payload) THEN p.payload->>'hostId'=r.host_id END`;

/** Called in one write transaction. Roll back an interrupted first build.
 * Use the same projection for existing evidence and future reports. */
export async function initUseIndex(db:Database){
  const present=await db.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='knowledge_use_index'");
  await db.exec(`
    -- Reports belong to an active run, before its delivery exists. Pin the
    -- next version now so a later rework cannot borrow the earlier evidence.
    CREATE INDEX IF NOT EXISTS knowledge_native_receipt ON knowledge_events(receipt)
      WHERE kind='native' AND source='role_report';
    CREATE TABLE IF NOT EXISTS knowledge_run_delivery(
      run_id TEXT PRIMARY KEY REFERENCES task_runs(id) ON DELETE CASCADE,
      version INTEGER NOT NULL CHECK(version>0));
    CREATE TRIGGER IF NOT EXISTS knowledge_pin_delivery AFTER INSERT ON knowledge_events
      WHEN NEW.source='role_report' AND NEW.stage IN ('used','rejected')
      BEGIN
        INSERT OR IGNORE INTO knowledge_run_delivery
          SELECT r.id,1+coalesce((SELECT max(d.version) FROM task_deliveries d WHERE d.uid=r.uid),0)
          FROM task_runs r WHERE r.id=NEW.run_id AND r.state='active' AND NEW.space='role:'||r.role_id;
      END;
    CREATE TABLE IF NOT EXISTS knowledge_use_index(
      report TEXT REFERENCES memory_use_reports(id) ON DELETE CASCADE,slot INTEGER NOT NULL,
      space TEXT NOT NULL,source TEXT NOT NULL,version INTEGER NOT NULL,hash TEXT NOT NULL,
      used INTEGER NOT NULL,positive INTEGER NOT NULL,contrary INTEGER NOT NULL,PRIMARY KEY(report,slot));
    CREATE INDEX IF NOT EXISTS role_use_evidence ON knowledge_use_index(space,source,version,hash);
    CREATE TRIGGER IF NOT EXISTS knowledge_report_index AFTER INSERT ON memory_use_reports
      BEGIN ${project} AND p.id=NEW.id; END;
  `);
  if(!present)await db.exec(project);
}
