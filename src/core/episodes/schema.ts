import type {Database} from 'sqlite';
import {contextJoin} from '../usage-context.js';

// A work cue may be attached to personal originals yet derive its condition
// from a logical session. Follow *all* of its witnesses, including those
// retained across rebinds and merges. A temporary close must be reversible.
// These are read filters, not persistent copies or destructive migrations.
export const hiddenWitnesses=`(SELECT w.episode FROM episode_witnesses w
  LEFT JOIN memory_usage_items c ON c.recall_id=w.receipt ${contextJoin}
  WHERE x.seq IS NULL)`;
export const visibleEpisodes=`(SELECT ep.* FROM memory_episodes ep
  WHERE NOT EXISTS (SELECT 1 FROM ${hiddenWitnesses} hidden WHERE hidden.episode=ep.id))`;
// A vote is attached to the last link, but depends on every point in the
// route that earned it. The voting task can outlive a witness on an earlier
// hop. Keep independent votes on the same link visible during that closure.
export const visibleVotes=`(SELECT v.* FROM episode_votes v
  JOIN memory_usage_items c ON c.recall_id=v.receipt ${contextJoin} WHERE x.seq IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM episode_vote_path p JOIN episode_links l ON l.id=p.link
      JOIN ${hiddenWitnesses} h ON h.episode IN (l.src,l.dst)
      WHERE p.vote=v.id))`;

/**
 * Derived state only. An episode never owns a copy of a canonical body.
 * The membership, version and owner are part of every association. Even
 * writers in another process invalidate the index in the source transaction.
 */
const episodeSchema = `
CREATE TABLE IF NOT EXISTS episode_settings(
  id INTEGER PRIMARY KEY CHECK(id=1),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
  capture INTEGER NOT NULL DEFAULT 0 CHECK(capture IN (0,1)),
  hops INTEGER NOT NULL DEFAULT 1 CHECK(hops BETWEEN 0 AND 2),
  half_life INTEGER NOT NULL DEFAULT 0 CHECK(half_life BETWEEN 0 AND 3650),
  revision INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS memory_episodes(
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  origin TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK(kind IN ('association','experience','work','skill','rule','exception')),
  domain_kind TEXT NOT NULL, domain_id TEXT NOT NULL,
  cues TEXT NOT NULL, reason TEXT NOT NULL, conditions TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('active','pending','stale','retired')),
  revision INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  expires_at INTEGER, cause TEXT,
  association_id TEXT, evidence_id TEXT,
  receipt TEXT REFERENCES memory_recalls(id) ON DELETE CASCADE,
  FOREIGN KEY(association_id,evidence_id) REFERENCES association_evidence(association_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS episode_scope ON memory_episodes(domain_kind,domain_id,state);
CREATE INDEX IF NOT EXISTS episode_pending ON memory_episodes(state,seq);
CREATE INDEX IF NOT EXISTS episode_evidence ON memory_episodes(association_id,evidence_id);
CREATE INDEX IF NOT EXISTS episode_receipt ON memory_episodes(receipt);
CREATE TABLE IF NOT EXISTS episode_members(
  episode TEXT NOT NULL REFERENCES memory_episodes(id) ON DELETE CASCADE,
  node TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  placement TEXT NOT NULL REFERENCES memory_memberships(id) ON DELETE CASCADE,
  version INTEGER NOT NULL, body_version INTEGER NOT NULL, role TEXT NOT NULL,
  PRIMARY KEY(episode,node)
);
CREATE INDEX IF NOT EXISTS episode_by_placement ON episode_members(placement);
CREATE INDEX IF NOT EXISTS episode_by_node ON episode_members(node);
CREATE TABLE IF NOT EXISTS episode_quotes(
  episode TEXT NOT NULL, node TEXT NOT NULL, start INTEGER NOT NULL, size INTEGER NOT NULL,
  FOREIGN KEY(episode,node) REFERENCES episode_members(episode,node) ON DELETE CASCADE,
  PRIMARY KEY(episode,node)
);
CREATE TABLE IF NOT EXISTS episode_terms(
  term TEXT NOT NULL, episode TEXT NOT NULL REFERENCES memory_episodes(id) ON DELETE CASCADE,
  PRIMARY KEY(term,episode)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS episode_terms_by_id ON episode_terms(episode);
CREATE TABLE IF NOT EXISTS episode_cue_settings(
  id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL CHECK(enabled IN (0,1))
);
INSERT OR IGNORE INTO episode_cue_settings VALUES(1,0);
CREATE TABLE IF NOT EXISTS episode_cue_vectors(
  episode TEXT NOT NULL REFERENCES memory_episodes(id) ON DELETE CASCADE,
  space TEXT NOT NULL, revision INTEGER NOT NULL, vectors BLOB NOT NULL,
  PRIMARY KEY(episode,space)
);
CREATE INDEX IF NOT EXISTS episode_vectors_by_model ON episode_cue_vectors(space);
CREATE TRIGGER IF NOT EXISTS episode_cue_invalidated AFTER UPDATE OF state,revision,cues ON memory_episodes
WHEN NEW.state<>'active' OR NEW.revision<>OLD.revision OR NEW.cues<>OLD.cues
BEGIN DELETE FROM episode_cue_vectors WHERE episode=NEW.id; END;
CREATE TABLE IF NOT EXISTS episode_links(
  id TEXT PRIMARY KEY,
  src TEXT NOT NULL REFERENCES memory_episodes(id) ON DELETE CASCADE,
  dst TEXT NOT NULL REFERENCES memory_episodes(id) ON DELETE CASCADE,
  reason TEXT NOT NULL, conditions TEXT NOT NULL, relation TEXT NOT NULL,
  prior REAL NOT NULL CHECK(prior>0 AND prior<=1),
  state TEXT NOT NULL CHECK(state IN ('active','pending','stale','retired')),
  revision INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  CHECK(src<>dst)
);
CREATE UNIQUE INDEX IF NOT EXISTS episode_direction ON episode_links(src,dst,relation,conditions)
  WHERE state IN ('active','pending');
CREATE INDEX IF NOT EXISTS episode_forward ON episode_links(src,state);
CREATE INDEX IF NOT EXISTS episode_back ON episode_links(dst);

-- No second query log. The replay envelope holds narrow filters, IDs and
-- digests. A prior result/receipt is never itself a read or execution grant.
CREATE TABLE IF NOT EXISTS episode_reads(
  id TEXT PRIMARY KEY REFERENCES memory_recalls(id) ON DELETE CASCADE,
  parent TEXT REFERENCES episode_reads(id) ON DELETE CASCADE,
  fence TEXT NOT NULL, task_key TEXT NOT NULL, scenario TEXT NOT NULL,
  scope TEXT NOT NULL, pins TEXT NOT NULL, tail TEXT NOT NULL, method TEXT NOT NULL, routes TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS episode_parent ON episode_reads(parent);
CREATE TABLE IF NOT EXISTS episode_witnesses(
  episode TEXT NOT NULL REFERENCES memory_episodes(id) ON DELETE CASCADE,
  receipt TEXT NOT NULL REFERENCES episode_reads(id) ON DELETE CASCADE,
  PRIMARY KEY(episode,receipt)
);
CREATE INDEX IF NOT EXISTS episode_witness_by_read ON episode_witnesses(receipt);
CREATE TABLE IF NOT EXISTS episode_votes(
  id TEXT PRIMARY KEY,
  receipt TEXT NOT NULL REFERENCES episode_reads(id) ON DELETE CASCADE,
  link TEXT NOT NULL REFERENCES episode_links(id) ON DELETE CASCADE,
  scenario TEXT NOT NULL, task_key TEXT NOT NULL,
  vote INTEGER NOT NULL CHECK(vote IN (-1,1)),
  created_at INTEGER NOT NULL, withdrawn_at INTEGER, valid_until INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS episode_task_vote ON episode_votes(link,task_key) WHERE withdrawn_at IS NULL;
CREATE INDEX IF NOT EXISTS episode_voted ON episode_votes(receipt);
CREATE INDEX IF NOT EXISTS episode_weight ON episode_votes(link,scenario,withdrawn_at);
CREATE TABLE IF NOT EXISTS episode_vote_path(
  vote TEXT NOT NULL REFERENCES episode_votes(id) ON DELETE CASCADE,
  link TEXT NOT NULL REFERENCES episode_links(id) ON DELETE CASCADE,
  PRIMARY KEY(vote,link)
);
CREATE INDEX IF NOT EXISTS episode_vote_by_link ON episode_vote_path(link);
CREATE TABLE IF NOT EXISTS episode_changes(
  seq INTEGER PRIMARY KEY AUTOINCREMENT, subject TEXT NOT NULL,
  action TEXT NOT NULL, at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS episode_history ON episode_changes(subject,seq);
CREATE TABLE IF NOT EXISTS episode_suppressed(
  origin TEXT PRIMARY KEY, association_id TEXT NOT NULL, evidence_id TEXT NOT NULL,
  FOREIGN KEY(association_id,evidence_id) REFERENCES association_evidence(association_id,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS episode_projection_queue(
  association_id TEXT NOT NULL, evidence_id TEXT NOT NULL,
  PRIMARY KEY(association_id,evidence_id),
  FOREIGN KEY(association_id,evidence_id) REFERENCES association_evidence(association_id,id) ON DELETE CASCADE
);

CREATE TRIGGER IF NOT EXISTS episode_evidence_insert AFTER INSERT ON association_evidence
WHEN (SELECT enabled FROM episode_settings WHERE id=1)=1
BEGIN
  INSERT OR IGNORE INTO episode_projection_queue VALUES(NEW.association_id,NEW.id);
END;
CREATE TRIGGER IF NOT EXISTS episode_evidence_update AFTER UPDATE OF payload ON association_evidence
WHEN NEW.payload<>OLD.payload
BEGIN
  UPDATE memory_episodes SET state='stale',cause='evidence',revision=revision+1,updated_at=unixepoch()*1000
    WHERE association_id=NEW.association_id AND evidence_id=NEW.id AND state IN ('active','pending');
  INSERT OR IGNORE INTO episode_projection_queue SELECT NEW.association_id,NEW.id
    WHERE (SELECT enabled FROM episode_settings WHERE id=1)=1;
END;
CREATE TRIGGER IF NOT EXISTS episode_member_revision AFTER UPDATE OF version,active,memory_id,space_id,memory_type ON memory_memberships
WHEN NEW.version<>OLD.version OR NEW.active<>OLD.active OR NEW.memory_id<>OLD.memory_id
  OR NEW.space_id<>OLD.space_id OR NEW.memory_type<>OLD.memory_type
BEGIN
  UPDATE memory_episodes SET state='stale',cause='membership',revision=revision+1,updated_at=unixepoch()*1000
    WHERE id IN (SELECT episode FROM episode_members WHERE placement=OLD.id) AND state IN ('active','pending');
END;
CREATE TRIGGER IF NOT EXISTS episode_support_revision AFTER UPDATE OF version,active,memory_id ON memory_memberships
WHEN (NEW.version<>OLD.version OR NEW.active<>OLD.active OR NEW.memory_id<>OLD.memory_id)
  AND EXISTS (SELECT 1 FROM profile_supports WHERE source_id=OLD.id)
BEGIN
  UPDATE memory_episodes SET state='stale',cause='support',revision=revision+1,updated_at=unixepoch()*1000
    WHERE state IN ('active','pending') AND id IN (
      WITH RECURSIVE parents(id) AS (
        SELECT profile_id FROM profile_supports WHERE source_id=OLD.id
        UNION SELECT s.profile_id FROM profile_supports s JOIN parents p ON s.source_id=p.id
      ) SELECT episode FROM episode_members WHERE placement IN (SELECT id FROM parents));
END;
CREATE TRIGGER IF NOT EXISTS episode_owner_revision AFTER UPDATE OF domain_kind,domain_id,updated_at ON nodes
WHEN NEW.domain_kind<>OLD.domain_kind OR NEW.domain_id<>OLD.domain_id OR NEW.updated_at<>OLD.updated_at
BEGIN
  UPDATE memory_episodes SET state='stale',cause='original',revision=revision+1,updated_at=unixepoch()*1000
    WHERE id IN (SELECT episode FROM episode_members WHERE node=OLD.id) AND state IN ('active','pending');
END;
-- A missing participant must never turn a multi-part event into a different event.
CREATE TRIGGER IF NOT EXISTS episode_member_remove BEFORE DELETE ON memory_memberships
BEGIN
  UPDATE memory_episodes SET state='stale',cause='support',revision=revision+1,updated_at=unixepoch()*1000
    WHERE state IN ('active','pending') AND id IN (
      WITH RECURSIVE parents(id) AS (
        SELECT profile_id FROM profile_supports WHERE source_id=OLD.id
        UNION SELECT s.profile_id FROM profile_supports s JOIN parents p ON s.source_id=p.id
      ) SELECT episode FROM episode_members WHERE placement IN (SELECT id FROM parents));
  DELETE FROM memory_episodes WHERE id IN (SELECT episode FROM episode_members WHERE placement=OLD.id);
END;
CREATE TRIGGER IF NOT EXISTS episode_original_remove BEFORE DELETE ON nodes
BEGIN
  DELETE FROM memory_episodes WHERE id IN (SELECT episode FROM episode_members WHERE node=OLD.id);
END;
CREATE TRIGGER IF NOT EXISTS episode_closed AFTER UPDATE OF status ON memory_domains
WHEN NEW.kind='session' AND NEW.status='closed'
BEGIN
  DELETE FROM memory_episodes WHERE domain_kind='session' AND domain_id=NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS episode_unpublish AFTER UPDATE OF state ON memory_episodes
WHEN NEW.state IN ('retired','stale')
BEGIN
  DELETE FROM episode_terms WHERE episode=NEW.id;
  UPDATE episode_links SET state='stale',revision=revision+1,updated_at=NEW.updated_at
    WHERE (src=NEW.id OR dst=NEW.id) AND state IN ('active','pending');
END;
CREATE TRIGGER IF NOT EXISTS episode_freeze_weights AFTER UPDATE OF state ON episode_links
WHEN NEW.state IN ('retired','stale')
BEGIN
  UPDATE episode_votes SET withdrawn_at=NEW.updated_at WHERE withdrawn_at IS NULL AND
    id IN (SELECT vote FROM episode_vote_path WHERE link=NEW.id);
END;
CREATE TRIGGER IF NOT EXISTS episode_forget_path BEFORE DELETE ON episode_links
BEGIN
  DELETE FROM episode_votes WHERE id IN (SELECT vote FROM episode_vote_path WHERE link=OLD.id);
  DELETE FROM episode_changes WHERE subject=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS episode_forget_history AFTER DELETE ON memory_episodes
BEGIN
  DELETE FROM episode_changes WHERE subject=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS episode_forget_witness BEFORE DELETE ON episode_reads
BEGIN
  DELETE FROM memory_episodes WHERE id IN (SELECT episode FROM episode_witnesses WHERE receipt=OLD.id);
END;
CREATE TRIGGER IF NOT EXISTS episode_change_insert AFTER INSERT ON memory_episodes
BEGIN
  INSERT INTO episode_changes(subject,action,at) VALUES(NEW.id,NEW.state,NEW.created_at);
END;
CREATE TRIGGER IF NOT EXISTS episode_change_update AFTER UPDATE OF state ON memory_episodes
BEGIN
  INSERT INTO episode_changes(subject,action,at) VALUES(NEW.id,COALESCE(NEW.cause,NEW.state),NEW.updated_at);
END;
CREATE TRIGGER IF NOT EXISTS episode_link_insert AFTER INSERT ON episode_links
BEGIN
  INSERT INTO episode_changes(subject,action,at) VALUES(NEW.id,NEW.state,NEW.created_at);
END;
CREATE TRIGGER IF NOT EXISTS episode_link_update AFTER UPDATE OF state ON episode_links
BEGIN
  INSERT INTO episode_changes(subject,action,at) VALUES(NEW.id,NEW.state,NEW.updated_at);
END;
CREATE TRIGGER IF NOT EXISTS episode_clear_context AFTER DELETE ON memory_usage_context
BEGIN
  DELETE FROM memory_episodes WHERE receipt=(SELECT recall_id FROM memory_usage_items WHERE seq=OLD.seq);
  DELETE FROM episode_reads WHERE id=(SELECT recall_id FROM memory_usage_items WHERE seq=OLD.seq);
END;
`;

// Use the same queue and eligibility checks for first use, upgrades and
// explicit re-enabling. Do not resurrect retired or suppressed occurrences.
export const enqueueAssociationEvidence=(db:Database)=>db.exec(`INSERT OR IGNORE INTO episode_projection_queue
  SELECT association_id,id FROM association_evidence`);

/** Run under the schema writer lock. Configuration and purge have always
 * bumped revision, including an explicit save of the former off default.
 * Upgrading that untouched row also invalidates an old settings dialog. */
export async function initializeEpisodes(db:Database){
  await db.exec(episodeSchema);
  // Name the value explicitly: an older SQLite table still has DEFAULT 0.
  const inserted=await db.run('INSERT OR IGNORE INTO episode_settings(id,enabled) VALUES(1,1)');
  if(!inserted.changes){
    const migrated=await db.run(`UPDATE episode_settings SET enabled=1,revision=revision+1
      WHERE id=1 AND enabled=0 AND revision=1 AND capture=0 AND hops=1 AND half_life=0
        AND (SELECT enabled FROM episode_cue_settings WHERE id=1)=0`);
    if(!migrated.changes)return;
  }
  await enqueueAssociationEvidence(db);
}
