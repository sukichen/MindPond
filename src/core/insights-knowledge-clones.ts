import type {Database} from 'sqlite';
import type {GraphMemory} from './graph-memory.js';
import {digest} from './growth.js';
import {MindPondError} from './errors.js';
import {readUsage} from './task-usage.js';

type Change={action:string;roleId:string;fingerprint?:string;approved?:boolean;selected?:string[];onClaim?:boolean};
export async function cloneChanges(db:Database,graph:GraphMemory,i:Change,at:number){
  const id=i.roleId;
  const clone=await db.get(`SELECT c.revision,c.parent_id parentId,c.snapshot_hash snapshotHash,r.principal,f.report_id returnReport
    FROM role_clones c JOIN character_roles r ON c.role_id=r.id JOIN character_roles p ON p.id=c.parent_id
    LEFT JOIN role_clone_returns f ON f.role_id=c.role_id
    WHERE c.role_id=? AND f.archived_at IS NULL AND
      ((c.state='active' AND r.state='active' AND p.state='active') OR
       (c.state='revoked' AND f.report_id IS NOT NULL))`,[id]);
  if(!clone)throw new MindPondError('not_found','Select an active dispatch.');
  if(clone.returnReport&&i.action!=='preview')throw new MindPondError('scope_denied','Returned dispatches are read-only.');
  const offers=clone.returnReport?[]:await db.all(`SELECT a.id,a.kind,v.title,v.sha256,v.revision version,k.revision pinned
    FROM knowledge_assets a JOIN knowledge_versions v ON v.asset=a.id AND v.revision=a.revision
    LEFT JOIN knowledge_pins k ON k.asset=a.id AND k.role_id=?
    WHERE a.active=1 AND a.space='role:'||? ORDER BY a.id`,[id,clone.parentId]);
  const fingerprint=digest({id,clone,offers});
  if(i.action==='preview'){
    const policy=await db.get('SELECT * FROM task_recording_policy WHERE id=1');
    const work=policy.mode==='off'?[]:await db.all(`SELECT DISTINCT t.uid,t.title,t.status,
      (SELECT a.verdict FROM task_deliveries d LEFT JOIN task_assessments a USING(uid,version)
       WHERE d.uid=t.uid ORDER BY d.version DESC,a.revision DESC LIMIT 1) verdict
      FROM task_current t JOIN task_runs r ON t.uid=r.uid AND r.policy_revision=?
      WHERE t.role_id=? AND r.role_id=t.role_id GROUP BY t.uid ORDER BY max(r.at) DESC,t.uid LIMIT 51`,[policy.revision,id]);
    const outcomes=[];
    for(const t of work.slice(0,50)){
      const {direct}=await readUsage(db,t.uid);
      outcomes.push({...t,tokens:direct.completeTokens,reportedMicrousd:direct.reportedMicrousd,
        estimatedMicrousd:direct.estimatedMicrousd,missing:direct.missingCostEntries});
    }
    return {offers,fingerprint,...clone,outcomes,hasMore:work.length>50};
  }
  if(!i.approved||i.fingerprint!==fingerprint)throw new MindPondError('stale_version','Review this dispatch and explicitly approve the current preview.');
  if(i.action==='sync'){
    if(!i.selected||i.selected.some(asset=>!offers.some(o=>o.id===asset)))
      throw new MindPondError('invalid_input','Select the complete set of approved role publications for this dispatch.');
    await db.run('DELETE FROM knowledge_pending WHERE role_id=?',[id]);
    // Removing a pin takes effect now. Only newly approved versions may wait.
    await db.run('DELETE FROM knowledge_pins WHERE role_id=? AND asset NOT IN (SELECT value FROM json_each(?))',[id,JSON.stringify(i.selected)]);
    for(const asset of new Set(i.selected)){
      const table=i.onClaim?'knowledge_pending':'knowledge_pins';
      await db.run(`INSERT INTO ${table} VALUES(?,?,?) ON CONFLICT(role_id,asset)
        DO UPDATE SET revision=excluded.revision`,[id,asset,offers.find(o=>o.id===asset).version]);
    }
  }else{
    if(await graph.memoryOwners.roleBinding(id)||
      await db.get(`SELECT 1 FROM role_seats r JOIN office_seats s ON r.seat_id=s.id JOIN offices o ON o.id=s.office_id WHERE r.role_id=? AND s.enabled=1 AND o.state IN ('active','paused')
        UNION ALL SELECT 1 FROM task_current WHERE role_id=? AND status NOT IN ('cancelled','done')
        UNION ALL SELECT 1 FROM role_clone_reports r WHERE r.role_id=? AND NOT EXISTS
          (SELECT 1 FROM role_clone_report_ack a WHERE a.report_id=r.id)
        UNION ALL SELECT 1 FROM role_clones WHERE parent_id=? AND state<>'purged' LIMIT 1`,[id,id,id,id]))
      throw new MindPondError('invalid_input','Before promotion disconnect the chat, hand off active tasks and seats, and review pending returns and child dispatches.');
    await db.run('INSERT INTO knowledge_promotion VALUES(?,?,?,?)',[id,clone.parentId,clone.snapshotHash,at]);
    for(const name of ['knowledge_acl','knowledge_pending','knowledge_pins','role_clone_assets','role_clones'])
      await db.run('DELETE FROM '+name+' WHERE role_id=?',[id]);
    await graph.roleMemoryPermissions.revoke(id);
    await db.run("UPDATE memory_role_credentials SET state='revoked' WHERE role_id=?",[id]);
    await db.run('UPDATE character_roles SET revision=revision+1 WHERE id=?',[id]);
    // Inherited memory provenance stays read-only, including after promotion.
  }
  if(i.action==='sync')await db.run('UPDATE role_clones SET revision=revision+1 WHERE role_id=?',[id]);
  const receipt={id,at,action:i.action,fingerprint,selected:i.selected,onClaim:i.onClaim};
  await db.run('INSERT INTO role_events(role_id,kind,body,ts) VALUES(?,?,?,?)',[id,'knowledge_'+i.action,JSON.stringify(receipt),at]);
  return receipt;
}
