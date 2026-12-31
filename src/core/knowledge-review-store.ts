import type {Database} from 'sqlite';
import {randomUUID} from 'node:crypto';
import type {GraphMemory} from './graph-memory.js';
import type {memoryAccess} from './memory-access.js';
import {digest,stableJSON} from './growth.js';
import {MindPondError} from './errors.js';
import {denied,invalid,scopeOf,stale} from './knowledge-policy.js';

export type Access=ReturnType<typeof memoryAccess>;
export type Chat={access:Access,guard:()=>Promise<void>};
export type Operation='publication'|'office_save'|'office_update'|'office_link'|'collection'|'profile';
export type Review={
  id:string,space:string,author:string,op:Operation,request:string,fence:string,signature:string,
  state:'pending'|'approved'|'rejected',title:string,created:number,decision:string|null,decided:number|null,receipt:string|null
};
export type Authority={assignments?:string[],stamp:string};

// The legacy table has a three-state CHECK. Automatic closure is a
// non-publication with an explicit cause, never a human rejection signal.
const expire=(role:string)=>`UPDATE knowledge_reviews SET state='rejected',
  receipt='{"closedAs":"expired"}',decided=CAST(unixepoch('subsec')*1000 AS INTEGER)
  WHERE op='profile' AND state='pending' AND space='role:'||${role};`;

export async function initReview(db:Database){
  await db.exec(`
    CREATE TABLE IF NOT EXISTS knowledge_observations(
      id TEXT PRIMARY KEY,space TEXT NOT NULL,author TEXT NOT NULL,token TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,detail TEXT NOT NULL,created_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS observations_by_space ON knowledge_observations(space,created_at);
    CREATE TABLE IF NOT EXISTS knowledge_reviews(
      id TEXT PRIMARY KEY,space TEXT NOT NULL,author TEXT NOT NULL,op TEXT NOT NULL,request TEXT NOT NULL,
      fence TEXT NOT NULL,signature TEXT NOT NULL,token TEXT UNIQUE,title TEXT NOT NULL,created INTEGER NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('pending','approved','rejected')),decision TEXT,decided INTEGER,receipt TEXT);
    CREATE INDEX IF NOT EXISTS reviews_by_status ON knowledge_reviews(state,space,created);
    CREATE UNIQUE INDEX IF NOT EXISTS review_open ON knowledge_reviews(signature) WHERE state='pending';
    CREATE TABLE IF NOT EXISTS knowledge_review_aliases(
      token TEXT PRIMARY KEY,signature TEXT NOT NULL,review_id TEXT NOT NULL REFERENCES knowledge_reviews(id) ON DELETE CASCADE);
    CREATE INDEX IF NOT EXISTS review_alias_owner ON knowledge_review_aliases(review_id);
    CREATE UNIQUE INDEX IF NOT EXISTS one_open_profile ON knowledge_reviews(space)
      WHERE op='profile' AND state='pending';
    CREATE INDEX IF NOT EXISTS profile_history ON knowledge_reviews(space) WHERE op='profile';
    CREATE TRIGGER IF NOT EXISTS profile_role_changed AFTER UPDATE OF revision,state,introduction,name ON character_roles
      WHEN OLD.revision<>NEW.revision OR OLD.state<>NEW.state OR OLD.introduction<>NEW.introduction OR OLD.name<>NEW.name
      BEGIN ${expire('OLD.id')} END;
    CREATE TRIGGER IF NOT EXISTS profile_binding_changed AFTER UPDATE OF role_id,state,epoch ON role_bindings
      WHEN OLD.state='active' AND (NEW.role_id<>OLD.role_id OR NEW.state<>'active' OR NEW.epoch<>OLD.epoch)
      BEGIN ${expire('OLD.role_id')} END;
    CREATE TRIGGER IF NOT EXISTS profile_binding_removed AFTER DELETE ON role_bindings WHEN OLD.state='active'
      BEGIN ${expire('OLD.role_id')} END;
    CREATE TRIGGER IF NOT EXISTS profile_host_changed AFTER UPDATE OF revision,state ON office_agents
      WHEN NEW.revision<>OLD.revision OR NEW.state<>OLD.state
      BEGIN UPDATE knowledge_reviews SET state='rejected',receipt='{"closedAs":"expired"}',
        decided=CAST(unixepoch('subsec')*1000 AS INTEGER) WHERE op='profile' AND state='pending'
        AND author IN (SELECT role_id FROM role_bindings WHERE connector_id=OLD.id AND state='active'); END;
    CREATE TABLE IF NOT EXISTS knowledge_endorsements(
      asset TEXT PRIMARY KEY REFERENCES knowledge_assets(id) ON DELETE CASCADE,revision INTEGER NOT NULL,
      review_id TEXT REFERENCES knowledge_reviews(id),at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS knowledge_practice_decisions(
      space TEXT NOT NULL,source TEXT NOT NULL,revision TEXT NOT NULL,tier TEXT NOT NULL,
      review_id TEXT REFERENCES knowledge_reviews(id),decided INTEGER NOT NULL,
      PRIMARY KEY(space,source,revision,tier));
    CREATE TABLE IF NOT EXISTS knowledge_field_jobs(
      id TEXT PRIMARY KEY,space TEXT NOT NULL,pins TEXT NOT NULL,role_id TEXT NOT NULL,
      binding TEXT NOT NULL,epoch INTEGER NOT NULL,grant_until INTEGER NOT NULL,created INTEGER NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('assigned','proposed','skipped','cancelled')),
      review_id TEXT REFERENCES knowledge_reviews(id),reason TEXT);
    CREATE INDEX IF NOT EXISTS field_jobs_by_chat ON knowledge_field_jobs(binding,epoch,grant_until,state);
    CREATE TRIGGER IF NOT EXISTS field_release AFTER UPDATE OF binding,epoch,expires ON memory_curator
      BEGIN UPDATE knowledge_field_jobs SET state='cancelled',reason='整理授权已变更'
        WHERE state='assigned' AND binding=OLD.binding; END;
    CREATE TRIGGER IF NOT EXISTS field_binding_release AFTER UPDATE OF state,epoch ON role_bindings
      WHEN NEW.state!='active' OR NEW.epoch!=OLD.epoch
      BEGIN UPDATE knowledge_field_jobs SET state='cancelled',reason='聊天绑定已变更'
        WHERE state='assigned' AND binding=OLD.id; END;
    CREATE TRIGGER IF NOT EXISTS field_binding_remove AFTER DELETE ON role_bindings
      BEGIN UPDATE knowledge_field_jobs SET state='cancelled',reason='聊天绑定已删除'
        WHERE state='assigned' AND binding=OLD.id; END;
  `);
  // Space owners live in three different tables. Match the hard-delete
  // lifecycle of knowledge_assets without erasing another space's history.
  for(const [kind,table] of [['role','character_roles'],['office','offices'],['project','office_projects'],['shared','knowledge_shared']]){
    await db.exec(`
      CREATE TRIGGER IF NOT EXISTS review_${kind}_remove AFTER DELETE ON ${table} BEGIN
        DELETE FROM knowledge_field_jobs WHERE space='${kind}:'||OLD.id;
        DELETE FROM knowledge_practice_decisions WHERE space='${kind}:'||OLD.id;
        DELETE FROM knowledge_reviews WHERE space='${kind}:'||OLD.id;
        DELETE FROM knowledge_observations WHERE space='${kind}:'||OLD.id;
      END;
    `);
  }
}

// Pin this request's actual grant ceiling, role binding, seats and ACL. Revoking
// then re-granting a seat must not silently revive its old publication request.
export async function authority(db:Database,graph:GraphMemory,space:string,access?:Access):Promise<Authority>{
  const kind=scopeOf(space),id=space.slice(kind.length+1);
  const actor=access?.owner,role=actor?.kind==='agent'?actor.id:undefined;
  const owner=kind==='office'?await graph.memoryOwners.office(id):
    kind==='project'?await db.get('SELECT id,title,enabled,revision FROM office_projects WHERE id=? AND enabled=1',[id]):
    await db.get("SELECT id,name,revision FROM character_roles WHERE id=? AND state='active'",[id]);
  if(!owner||kind==='office'&&owner.state!=='active')denied();
  if(!role)return {stamp:digest({owner})};
  await graph.memoryOwners.role(role);
  const binding=await graph.memoryOwners.roleBinding(role);
  const assignments=access!.assignmentIds();
  if(kind==='role'){
    if(id!==role)denied();
    return {assignments,stamp:digest({owner,binding})};
  }
  const acl=kind==='project'?await db.get(`SELECT level,revision FROM knowledge_acl WHERE role_id=? AND space=?
    AND level IN ('contribute','maintain')`,[role,space]):undefined;
  if(kind==='project'&&!acl)denied();
  const rooms=kind==='office'?[id]:(await db.all('SELECT office_id FROM office_project_links WHERE project_id=?',[id])).map(r=>r.office_id);
  const seats=(await access!.offices()).filter(r=>rooms.includes(r.id)&&r.state==='active');
  if(!seats.length||!binding)denied();
  return {assignments,stamp:digest({owner,binding,acl,seats})};
}

// A shared library has its own ACL. It has no office seats, field jobs
// or implicit access from an office/project with the same name.
export async function publicationAuthority(db:Database,graph:GraphMemory,space:string,access:Access){
  if(!space.startsWith('shared:'))return authority(db,graph,space,access);
  const role=access.owner;
  if(role.kind!=='agent')denied();
  const actor=await graph.memoryOwners.role(role.id);
  const binding=await graph.memoryOwners.roleBinding(role.id);
  if(!binding)denied();
  const grant=await db.get(`SELECT s.id,a.level,a.revision,h.revision hostRevision
    FROM knowledge_shared s JOIN knowledge_acl a ON a.space='shared:'||s.id
    JOIN office_agents h ON h.id=? AND h.principal=? AND h.state='active'
    WHERE a.space=? AND a.role_id=? AND a.level IN ('contribute','maintain')`,
    [binding.connector_id,actor.principal,space,role.id]);
  if(!grant)denied();
  return {assignments:access.assignmentIds(),stamp:digest({binding,grant})};
}

export function reviewState(row:Pick<Review,'op'|'state'|'receipt'>){
  return row.op==='profile'&&row.state==='rejected'&&row.receipt?JSON.parse(row.receipt).closedAs??row.state:row.state;
}
export function reviewToken(space:string,author:string,op:Operation,key:string){return digest({space,author,op,key});}
export function reviewReceipt(row:Review){
  const {withdrawBase:_base,closedAs:_closure,...receipt}=row.receipt?JSON.parse(row.receipt):{};
  return {reviewId:row.id,space:row.space,state:reviewState(row),pendingReview:row.state==='pending',
    published:row.state==='approved',...receipt,
    ...(row.state==='pending'?{nextAction:'Wait for human review in 记忆审核. Do not treat this draft as published.'}:{})};
}
export async function enqueue(db:Database,now:number,space:string,author:string,op:Operation,
  title:string,body:unknown,auth:Authority,key?:string,validateNew?:()=>Promise<void>){
  const request=stableJSON(body),fence=stableJSON(auth);
  if(Buffer.byteLength(request)>512*1024)invalid('Split the proposal into smaller, independently reviewable changes.');
  const signature=digest({space,author,op,request,fence});
  const token=key?reviewToken(space,author,op,key):null;
  if(token){
    const prior=await db.get<Review&{submitted:string}>(`SELECT *,signature submitted FROM knowledge_reviews WHERE token=?
      UNION ALL SELECT r.*,k.signature submitted FROM knowledge_review_aliases k JOIN knowledge_reviews r ON r.id=k.review_id
      WHERE k.token=?`,[token,token]);
    if(prior){
      if(prior.submitted!==signature)throw new MindPondError('idempotency_conflict','This review key already identifies a different proposal or grant.');
      return reviewReceipt(prior);
    }
  }
  const same=await db.get<Review>("SELECT * FROM knowledge_reviews WHERE state='pending' AND signature=?",[signature]);
  if(same)return reviewReceipt(same);
  // A new retry key is not a new publication. Match only open, identical
  // changes by this author with the same grant and revision. Preserve each
  // caller's retry contract even after the operator decides. Never merge
  // observations, linked graph operations or similar-looking text.
  if(op==='publication'){
    const equivalent=await db.get<Review>(`SELECT * FROM knowledge_reviews
      WHERE state='pending' AND op='publication' AND space=? AND author=? AND title=? AND fence=?
        AND json_remove(request,'$.key')=json_remove(?,'$.key') ORDER BY rowid ASC LIMIT 1`,
      [space,author,title.slice(0,160),fence,request]);
    if(equivalent){
      if(token)await db.run('INSERT INTO knowledge_review_aliases VALUES(?,?,?)',[token,signature,equivalent.id]);
      return reviewReceipt(equivalent);
    }
  }
  // A lost-response retry may arrive after approval advanced the version.
  // The original authority and payload still have to match exactly.
  await validateNew?.();
  const id=randomUUID();
  await db.run(`INSERT INTO knowledge_reviews(id,space,author,op,request,fence,signature,token,title,created,state)
    VALUES(?,?,?,?,?,?,?,?,?,?,'pending')`,[id,space,author,op,request,fence,signature,token,title.slice(0,160),now]);
  return reviewReceipt((await db.get<Review>('SELECT * FROM knowledge_reviews WHERE id=?',[id]))!);
}

export async function decide(db:Database,row:Review,now:number,note:string,receipt?:object,reply?:string){
  const state=receipt?'approved':'rejected';
  const result=await db.run(`UPDATE knowledge_reviews SET state=?,decision=?,decided=?,receipt=?
     WHERE id=? AND state='pending' AND signature=?`,[state,note,now,receipt?stableJSON(receipt):reply?stableJSON({reply}):null,row.id,row.signature]);
  if(result.changes!==1)stale();
  return {reviewId:row.id,state,...receipt};
}

export async function endorse(db:Database,id:string,version:number,at:number,reviewId:string|null){
  await db.run(`INSERT INTO knowledge_endorsements VALUES(?,?,?,?)
    ON CONFLICT(asset) DO UPDATE SET revision=excluded.revision,review_id=excluded.review_id,at=excluded.at`,
    [id,version,reviewId,at]);
}
