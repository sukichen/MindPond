// Aggregate-only inventory for planning. Never open a GraphMemory instance here:
// normal initialization can migrate the source before it has been inventoried.
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {open} from 'sqlite';
import sqlite3 from 'sqlite3';

export async function inventory(filename) {
  const db = await open({filename: resolve(filename), driver: sqlite3.Database, mode: sqlite3.OPEN_READONLY});
  try {
    await db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=3000; BEGIN');
    const counts = await db.get(`
      WITH seats AS (
        SELECT DISTINCT r.role_id, s.office_id
        FROM role_seats r JOIN office_seats s ON s.id=r.seat_id
          JOIN offices o ON o.id=s.office_id
        WHERE s.enabled=1 AND o.state IN ('active','paused')
      ), current_roles AS (
        SELECT r.id, COUNT(s.office_id) offices
        FROM character_roles r
          LEFT JOIN role_clones c ON c.role_id=r.id
          LEFT JOIN role_clone_returns f ON f.role_id=r.id
          LEFT JOIN seats s ON s.role_id=r.id
        WHERE r.state IN ('active','disabled') AND f.role_id IS NULL
          AND (c.role_id IS NULL OR c.state<>'purged')
        GROUP BY r.id
      ), unfinished AS (
        SELECT owner_id, office_id FROM office_guided_tasks WHERE status NOT IN ('done','cancelled')
      )
      SELECT
        (SELECT COUNT(*) FROM current_roles WHERE offices=0) AS independent,
        (SELECT COUNT(*) FROM current_roles WHERE offices=1) AS singleOffice,
        (SELECT COUNT(*) FROM current_roles WHERE offices>1) AS multipleOffices,
        (SELECT COUNT(*) FROM role_clones c JOIN role_clones p ON p.role_id=c.parent_id
          LEFT JOIN role_clone_returns f ON f.role_id=c.role_id
          WHERE c.state<>'purged' AND f.archived_at IS NULL) AS nestedUnarchived,
        (SELECT COUNT(*) FROM role_clone_returns WHERE archived_at IS NULL) AS returnsPendingArchive,
        (SELECT COUNT(*) FROM unfinished) AS unfinishedGuided,
        (SELECT COUNT(*) FROM unfinished t WHERE NOT EXISTS (
          SELECT 1 FROM seats s JOIN current_roles r ON r.id=s.role_id
          WHERE s.role_id=t.owner_id AND s.office_id=t.office_id
        )) AS unfinishedWithoutCurrentSeat,
        (SELECT COUNT(*) FROM office_guided_usage) AS legacyUsageEntries,
        (SELECT COUNT(*) FROM offices WHERE state IS NULL OR state NOT IN
          ('active','paused','completed','cancelled')) AS unknownOfficeStates
    `);
    await db.exec('ROLLBACK');
    return counts;
  } finally {
    await db.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 4 || process.argv[2] !== '--db' || !process.argv[3].trim()) {
    console.error('Usage: node scripts/insights-preflight.mjs --db <existing MindPond database>');
    process.exitCode = 1;
  } else {
    try {
      const counts = await inventory(process.argv[3]);
      console.log(JSON.stringify(counts, null, 2));
      if (counts.multipleOffices || counts.nestedUnarchived ||
          counts.unfinishedWithoutCurrentSeat || counts.unknownOfficeStates) process.exitCode = 2;
    } catch (error) {
      console.error('Inventory unavailable. Check the database path, schema and read access.', error.code || '');
      process.exitCode = 1;
    }
  }
}
