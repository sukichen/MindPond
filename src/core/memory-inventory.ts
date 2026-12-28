import type {Database} from 'sqlite';
import {DAY} from './usage-report.js';

// Count a usable long-term body once, independent of how many entrances,
// revisions, access events or links it has. Publications are a separate stock.
const eligible=(n:string)=>`(${n}.domain_kind<>'session' AND ${n}.layer<>'L0'
  AND ${n}.dimension<>'event' AND ${n}.superseded_by IS NULL)`;
const placed=(n:string)=>`EXISTS(SELECT 1 FROM memory_memberships m
  WHERE m.memory_id=${n}.id AND m.active=1)`;
const sole=(m:string)=>`${m}.active=1 AND EXISTS(SELECT 1 FROM nodes n
  WHERE n.id=${m}.memory_id AND ${eligible('n')})
  AND NOT EXISTS(SELECT 1 FROM memory_memberships peer WHERE peer.memory_id=${m}.memory_id
    AND peer.id<>${m}.id AND peer.active=1)`;
const day='unixepoch()/86400';
const delta=(bodies:string,assets='0')=>`INSERT INTO memory_inventory_daily(day,bodies,assets)
  VALUES(${day},${bodies},${assets}) ON CONFLICT(day) DO UPDATE SET
  bodies=bodies+excluded.bodies,assets=assets+excluded.assets;`;

// Install once in the graph write transaction, after legacy migrations.
// Use wall time, never authored dates. Keep just two net changes per UTC
// day, no identifiers or historical copies of deleted documents.
export async function initMemoryInventory(db:Database){
  await db.exec(`CREATE TABLE IF NOT EXISTS memory_inventory_daily(
    day INTEGER PRIMARY KEY,bodies INTEGER NOT NULL,assets INTEGER NOT NULL)`);
  if(!await db.get('SELECT 1 FROM memory_inventory_daily LIMIT 1')){
    await db.exec(`INSERT INTO memory_inventory_daily SELECT ${day},
      (SELECT COUNT(*) FROM nodes n WHERE ${eligible('n')} AND ${placed('n')}),
      (SELECT COUNT(*) FROM knowledge_assets WHERE active=1)`);
  }
  await db.exec(`
    CREATE TRIGGER IF NOT EXISTS stock_first_placement AFTER INSERT ON memory_memberships
      WHEN ${sole('NEW')} BEGIN ${delta('1')} END;
    CREATE TRIGGER IF NOT EXISTS stock_last_placement AFTER DELETE ON memory_memberships
      WHEN ${sole('OLD')} BEGIN ${delta('-1')} END;
    CREATE TRIGGER IF NOT EXISTS stock_entrance_open AFTER UPDATE OF active,memory_id ON memory_memberships
      WHEN (OLD.active=0 OR OLD.memory_id<>NEW.memory_id) AND ${sole('NEW')}
      BEGIN ${delta('1')} END;
    CREATE TRIGGER IF NOT EXISTS stock_entrance_closed AFTER UPDATE OF active,memory_id ON memory_memberships
      WHEN (NEW.active=0 OR OLD.memory_id<>NEW.memory_id) AND ${sole('OLD')}
      BEGIN ${delta('-1')} END;
    -- The node is already absent when its placements cascade, so its
    -- final placement cannot decrement this a second time.
    CREATE TRIGGER IF NOT EXISTS stock_body_deleted BEFORE DELETE ON nodes
      WHEN ${eligible('OLD')} AND ${placed('OLD')} BEGIN ${delta('-1')} END;
    CREATE TRIGGER IF NOT EXISTS stock_body_changed
      AFTER UPDATE OF superseded_by,layer,dimension,domain_kind ON nodes
      WHEN ${eligible('OLD')}<>${eligible('NEW')} AND ${placed('NEW')}
      BEGIN ${delta('CASE WHEN '+eligible('NEW')+' THEN 1 ELSE -1 END')} END;
    CREATE TRIGGER IF NOT EXISTS stock_publish AFTER INSERT ON knowledge_assets
      WHEN NEW.active=1 BEGIN ${delta('0','1')} END;
    CREATE TRIGGER IF NOT EXISTS stock_retire AFTER UPDATE OF active ON knowledge_assets
      WHEN OLD.active<>NEW.active BEGIN ${delta('0','NEW.active-OLD.active')} END;
    CREATE TRIGGER IF NOT EXISTS stock_remove AFTER DELETE ON knowledge_assets
      WHEN OLD.active=1 BEGIN ${delta('0','-1')} END;
  `);
}

export async function inventoryAt(db:Database,endDays:number[]){
  const rows=await db.all<{day:number;bodies:number;assets:number}[]>(`SELECT day,
    SUM(bodies) OVER(ORDER BY day) bodies,SUM(assets) OVER(ORDER BY day) assets
    FROM memory_inventory_daily ORDER BY day DESC`);
  return {since:rows[rows.length-1].day*DAY,stocks:endDays.map(end=>{
    const row=rows.find(r=>r.day<=end);
    return row?{bodies:row.bodies,assets:row.assets}:null;
  })};
}
