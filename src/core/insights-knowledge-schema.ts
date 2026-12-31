import type {Database} from 'sqlite';

/** Assets shared outside the original private graph are explicit publications.
 * Pointers never confer permission or clone a body by following a link. */
export async function initKnowledge(db:Database){
  await db.exec(`
    CREATE TABLE IF NOT EXISTS knowledge_shared(id TEXT PRIMARY KEY,title TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS knowledge_acl(
      space TEXT NOT NULL,role_id TEXT NOT NULL REFERENCES character_roles(id) ON DELETE CASCADE,
      level TEXT NOT NULL,revision INTEGER NOT NULL,PRIMARY KEY(space,role_id));
    CREATE TABLE IF NOT EXISTS knowledge_assets(
      id TEXT PRIMARY KEY,space TEXT NOT NULL,kind TEXT NOT NULL,creator TEXT NOT NULL,
      revision INTEGER NOT NULL,active INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS knowledge_inventory ON knowledge_assets(space,active,id);
    -- Opaque change marker, not a document revision or a grant. Existing
    -- projects need no backfill. Ignore historical orphan assets and deletes
    -- triggered by project removal. Never make an asset depend on this index.
    CREATE TABLE IF NOT EXISTS knowledge_project_catalog(
      project TEXT PRIMARY KEY REFERENCES office_projects(id) ON DELETE CASCADE,edition TEXT NOT NULL);
    ${[
      ['publish','INSERT','NEW','NEW.active=1'],
      ['change','UPDATE OF revision,active','NEW','OLD.active<>NEW.active OR NEW.active=1 AND NEW.revision<>OLD.revision'],
      ['remove','DELETE','OLD','OLD.active=1']
    ].map(([name,action,row,changed])=>`
    CREATE TRIGGER IF NOT EXISTS knowledge_catalog_${name} AFTER ${action} ON knowledge_assets
      WHEN ${row}.space GLOB 'project:*' AND (${changed}) BEGIN
        INSERT INTO knowledge_project_catalog SELECT id,lower(hex(randomblob(8)))
          FROM office_projects WHERE id=substr(${row}.space,9)
          ON CONFLICT(project) DO UPDATE SET edition=excluded.edition;
      END;`).join('\n')}
    CREATE TABLE IF NOT EXISTS knowledge_versions(
      asset TEXT REFERENCES knowledge_assets(id) ON DELETE CASCADE,revision INTEGER NOT NULL,
      title TEXT NOT NULL,body TEXT NOT NULL,sha256 TEXT NOT NULL,author TEXT NOT NULL,
      created_at INTEGER NOT NULL,PRIMARY KEY(asset,revision));
    CREATE TRIGGER IF NOT EXISTS knowledge_versions_frozen BEFORE UPDATE ON knowledge_versions
      BEGIN SELECT RAISE(ABORT,'Publish a new knowledge revision'); END;
    CREATE TABLE IF NOT EXISTS knowledge_links(
      a TEXT REFERENCES knowledge_assets(id) ON DELETE CASCADE,
      b TEXT REFERENCES knowledge_assets(id) ON DELETE CASCADE,
      creator TEXT NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(a,b),CHECK(a<>b));
    CREATE INDEX IF NOT EXISTS knowledge_backlinks ON knowledge_links(b);
    CREATE TABLE IF NOT EXISTS knowledge_pins(
      role_id TEXT REFERENCES character_roles(id) ON DELETE CASCADE,
      asset TEXT NOT NULL,revision INTEGER NOT NULL,PRIMARY KEY(role_id,asset),
      FOREIGN KEY(asset,revision) REFERENCES knowledge_versions(asset,revision) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS knowledge_pending(
      role_id TEXT REFERENCES character_roles(id) ON DELETE CASCADE,
      asset TEXT NOT NULL,revision INTEGER NOT NULL,PRIMARY KEY(role_id,asset),
      FOREIGN KEY(asset,revision) REFERENCES knowledge_versions(asset,revision) ON DELETE CASCADE);
    CREATE TRIGGER IF NOT EXISTS knowledge_apply_next AFTER INSERT ON task_runs
      WHEN EXISTS(SELECT 1 FROM knowledge_pending WHERE role_id=NEW.role_id)
      BEGIN
        INSERT INTO knowledge_pins SELECT role_id,asset,revision FROM knowledge_pending WHERE role_id=NEW.role_id
          ON CONFLICT(role_id,asset) DO UPDATE SET revision=excluded.revision;
        DELETE FROM knowledge_pending WHERE role_id=NEW.role_id;
      END;
    CREATE TABLE IF NOT EXISTS knowledge_promotion(
      role_id TEXT PRIMARY KEY REFERENCES character_roles(id) ON DELETE CASCADE,
      parent_id TEXT NOT NULL,snapshot_hash TEXT NOT NULL,created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS knowledge_events(
      run_id TEXT REFERENCES task_runs(id) ON DELETE CASCADE,space TEXT NOT NULL,kind TEXT NOT NULL,
      asset TEXT NOT NULL,revision INTEGER NOT NULL,fingerprint TEXT NOT NULL,stage TEXT NOT NULL,
      source TEXT NOT NULL,receipt TEXT NOT NULL,bytes INTEGER,created_at INTEGER NOT NULL,
      PRIMARY KEY(run_id,space,kind,asset,stage,receipt));
    CREATE INDEX IF NOT EXISTS knowledge_effect ON knowledge_events(space,kind,asset,revision,created_at);
    CREATE INDEX IF NOT EXISTS knowledge_receipt ON knowledge_events(receipt,asset,stage);
    -- Retire the previous unrestricted trigger in the same transaction.
    -- IF NOT EXISTS alone would silently keep its previous receipt rules.
    DROP TRIGGER IF EXISTS knowledge_experience;
    ${['recalled','expanded'].map(stage=>`
    CREATE TRIGGER IF NOT EXISTS ${stage==='recalled'?'knowledge_recall_experience':'knowledge_expansion_experience'}
      AFTER INSERT ON memory_recall_feedback
      WHEN NEW.disposition IN ('used','rejected','unassessed') BEGIN
        INSERT OR IGNORE INTO knowledge_events
          SELECT e.run_id,e.space,e.kind,e.asset,e.revision,e.fingerprint,NEW.disposition,'role_report',e.receipt,NULL,NEW.created_at
          FROM knowledge_events e JOIN task_runs t ON t.id=e.run_id JOIN task_recording_policy p ON p.revision=t.policy_revision
          WHERE e.stage='${stage}' AND e.asset=NEW.memory_id AND e.receipt=NEW.recall_id
            AND e.kind='native' AND e.source='memory'
            AND NEW.host_id='agent:'||t.role_id AND p.mode='deep';
      END;`).join('\n')}
    CREATE TABLE IF NOT EXISTS knowledge_script_versions(
      script TEXT NOT NULL,revision INTEGER NOT NULL,record TEXT NOT NULL,PRIMARY KEY(script,revision));
    CREATE TRIGGER IF NOT EXISTS knowledge_script_archive BEFORE UPDATE ON office_scripts
      WHEN NEW.revision<>OLD.revision AND NEW.role_id IS OLD.role_id AND NEW.office_id IS OLD.office_id BEGIN
        INSERT OR IGNORE INTO knowledge_script_versions VALUES(OLD.id,OLD.revision,
          json_object('id',OLD.id,'role_id',OLD.role_id,'office_id',OLD.office_id,
            'filename',OLD.filename,'description',OLD.description,'usage',OLD.usage,'language',OLD.language,
            'content',OLD.content,'sha256',OLD.sha256,'revision',OLD.revision,'locked',OLD.locked,
            'updated_by',OLD.updated_by,'updated_at',OLD.updated_at));
      END;
    CREATE TRIGGER IF NOT EXISTS knowledge_script_deleted AFTER DELETE ON office_scripts BEGIN
      DELETE FROM knowledge_script_versions WHERE script=OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS knowledge_script_transfer AFTER UPDATE ON office_scripts
      WHEN NEW.role_id IS NOT OLD.role_id OR NEW.office_id IS NOT OLD.office_id BEGIN
        DELETE FROM knowledge_script_versions WHERE script=OLD.id;
      END;
    CREATE TRIGGER IF NOT EXISTS knowledge_role_remove AFTER DELETE ON character_roles BEGIN
      DELETE FROM knowledge_assets WHERE space='role:'||OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS knowledge_office_remove AFTER DELETE ON offices BEGIN
      DELETE FROM knowledge_assets WHERE space='office:'||OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS knowledge_project_remove AFTER DELETE ON office_projects BEGIN
      DELETE FROM knowledge_acl WHERE space='project:'||OLD.id;
      DELETE FROM knowledge_assets WHERE space='project:'||OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS knowledge_grants_fence AFTER UPDATE OF principal,state ON character_roles
      WHEN NEW.principal<>OLD.principal OR NEW.state='merged' BEGIN
        DELETE FROM knowledge_acl WHERE role_id=OLD.id;
        DELETE FROM knowledge_pending WHERE role_id=OLD.id;
        DELETE FROM knowledge_pins WHERE role_id=OLD.id;
      END;
    CREATE TRIGGER IF NOT EXISTS knowledge_copy_expire AFTER UPDATE OF active ON knowledge_assets
      WHEN NEW.active=0 BEGIN DELETE FROM knowledge_pending WHERE asset=NEW.id; DELETE FROM knowledge_pins WHERE asset=NEW.id; END;
  `);
}

/** Called inside the authorized Office read transaction, after paging. It
 * records which version was shown, never that a script ran or a rule was obeyed. */
export async function officeKnowledgeRead(db:Database,roleId:string,at:number,items:{
  space:string;kind:'script'|'guidance'|'policy';id:string;version:number;sha256:string;bytes:number
}[]){
  if(!items.length)return;
  const runs=await db.all(`SELECT t.id FROM task_runs t JOIN task_recording_policy p ON t.policy_revision=p.revision
    JOIN role_bindings b ON b.id=t.binding_id AND b.epoch=t.binding_epoch AND b.state='active' AND b.role_id=t.role_id
    WHERE p.mode='deep' AND t.role_id=? AND t.state='active' LIMIT 2`,[roleId]);
  if(runs.length!==1)return;
  for(const item of items)await db.run(`INSERT OR IGNORE INTO knowledge_events VALUES(?,?,?,?,?,?,'presented','office',lower(hex(randomblob(16))),?,?)`,
    [runs[0].id,item.space,item.kind,item.id,item.version,item.sha256,item.bytes,at]);
}
