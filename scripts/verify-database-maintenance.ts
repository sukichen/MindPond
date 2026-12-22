import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { open } from 'sqlite';
import sqlite3 from 'sqlite3';
import { GraphMemory } from '../src/core/graph-memory.js';
import { configureSQLite } from '../src/core/sqlite-files.js';
import { auditDatabase,quarantineDatabaseIssues } from '../src/core/database-maintenance.js';
const dir=await fs.mkdtemp(path.join(os.tmpdir(),'mindpond-repair-'));
const filename=path.join(dir,'memory.db');
process.env.EMBEDDING_MODEL_DIR=path.join(dir,'missing');
process.env.EMBEDDING_ZH_ENABLED='false';
const graph=new GraphMemory('.', {dbPath:filename});
let db:Awaited<ReturnType<typeof open>>|undefined;
async function verifySharedStartup(){
  const file=path.join(dir,'concurrent-start.db');
  const holder=await open({filename:file,driver:sqlite3.Database});
  const starter=await open({filename:file,driver:sqlite3.Database});
  try{
    // Old queues did not carry an owner or payload hash. Hold a real rollback
    // journal write lock until this connection has seen its first BUSY.
    await holder.exec(`CREATE TABLE host_work(id TEXT PRIMARY KEY,space_id TEXT NOT NULL,memory_type TEXT NOT NULL,
      status TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,available_at INTEGER NOT NULL,lease_until INTEGER,
      lease_token TEXT,payload TEXT NOT NULL,receipt TEXT);
      INSERT INTO host_work(id,space_id,memory_type,status,available_at,payload) VALUES('old','memory','fact','done',0,'{}');
      BEGIN IMMEDIATE;`);
    let busy=0;
    await configureSQLite({async exec(sql){
      try{await starter.exec(sql);}
      catch(error){
        if((error as NodeJS.ErrnoException).code==='SQLITE_BUSY'){
          busy++;
          if(busy===1)await holder.exec('ROLLBACK');
        }
        throw error;
      }
    }});
    assert.equal(busy,1);
    assert.equal((await starter.get('PRAGMA journal_mode')).journal_mode,'wal');
    assert.equal((await starter.get('PRAGMA foreign_keys')).foreign_keys,1);
    assert.equal((await starter.get('PRAGMA busy_timeout')).timeout,5000);
    let attempts=0;
    const failure=Object.assign(new Error('read-only database'),{code:'SQLITE_READONLY'});
    await assert.rejects(configureSQLite({async exec(sql){
      if(String(sql).includes('journal_mode')){attempts++;throw failure;}
    }}),err=>err===failure);
    assert.equal(attempts,1,'other failures must propagate without retry');
  }finally{await starter.close();await holder.close();}

  const peers=Array.from({length:3},()=>new GraphMemory('.',{dbPath:file}));
  try{
    const results=await Promise.allSettled(peers.map(peer=>peer.init()));
    for(const result of results)if(result.status==='rejected')throw result.reason;
    const check=await open({filename:file,driver:sqlite3.Database});
    try{
      assert.deepEqual(await check.get('SELECT domain_kind,domain_id,payload_hash,payload FROM host_work WHERE id=?',['old']),
        {domain_kind:'personal',domain_id:'default',payload_hash:null,payload:'{}'});
      assert(await check.get("SELECT 1 FROM sqlite_master WHERE type='index' AND name='host_work_queue'"));
      const available=!!await check.get("SELECT 1 FROM sqlite_master WHERE name='memory_text'");
      for(const peer of peers)assert.equal(peer.retrievalCoverage().text.startsWith('fts5-'),available);
      assert.deepEqual(await check.all('PRAGMA foreign_key_check'),[]);
    }finally{await check.close();}
  }finally{await Promise.all(peers.map(peer=>peer.close()));}
  console.log('PASS WAL contention, bounded error handling, concurrent legacy queue migration and text index readiness');
}
try {
  await verifySharedStartup();
  await graph.init();
  const a=await graph.createNode({dimension:'fact',content:'Archived fixture claim, not known to be true',embedding:[1,...Array(383).fill(0)]});
  const b=await graph.createNode({dimension:'fact',content:'Other owner fixture claim',domain:{kind:'personal',id:'other'},embedding:[1,...Array(383).fill(0)]});
  const sourceDb=(graph as any).db;
  for(const id of ['role-a','role-b'])await sourceDb.run("INSERT INTO character_roles VALUES(?,'human','张三','Fictional','active',1,NULL,1)",[id]);
  await sourceDb.run("INSERT INTO memory_role_namespaces VALUES('role-a','other')");
  const owners=await graph.memoryOwners.roles();assert.equal(owners.length,2);assert.equal(owners.find((r:any)=>r.id==='role-a').memoryCount,1);assert.equal(owners.find((r:any)=>r.id==='role-b').memoryCount,0);
  // Concurrent readiness calls use one bounded read and immediately recheck
  // on the next call. Full integrity findings remain in the operation below.
  const ownGet=Object.getOwnPropertyDescriptor(sourceDb,'get');
  const originalGet=sourceDb.get.bind(sourceDb);
  let release!:()=>void,entered!:()=>void,reads=0;
  const gate=new Promise<void>(resolve=>{release=resolve});
  const started=new Promise<void>(resolve=>{entered=resolve});
  sourceDb.get=async(sql:string,...params:any[])=>{
    if(sql==='SELECT id FROM nodes LIMIT 1'){reads++;entered();await gate;}
    return originalGet(sql,...params);
  };
  try {
    const probes=Array.from({length:8},()=>graph.databaseReadiness());
    await Promise.race([started,probes[0].then(()=>{throw Error('Readiness skipped the bounded read');})]);
    assert.equal(reads,1);
    release();
    assert.deepEqual(await Promise.all(probes),Array.from({length:8},()=>({ready:true})));
    assert.equal(reads,1);
    assert.deepEqual(await graph.databaseReadiness(),{ready:true});
    assert.equal(reads,2);
  } finally {
    release();
    if(ownGet)Object.defineProperty(sourceDb,'get',ownGet);else delete sourceDb.get;
  }
  console.log('PASS readiness shares one bounded read and leaves database auditing separate');
  const admin={v:1 as const,principal:'human',operator:true,issuedAt:0,expiresAt:Number.MAX_SAFE_INTEGER};
  assert.equal((await graph.roles.registry(admin)).roles.length,owners.length,'Memory and Office project the same role identities');
  assert.equal((await auditDatabase(sourceDb)).duplicateRoleNames.length,2,'same-name diagnostic is read-only, never an instruction to merge');
  await graph.roles.deleteRole({roleId:'role-b',expectedRevision:1},admin);
  assert.equal((await graph.memoryOwners.roles()).length,1,'deleted role must leave the live owner catalog');
  assert.equal((await graph.roles.registry(admin)).roles.length,1);
  assert(await graph.getNodeById(b.id),'role catalog changes never remove knowledge');
  const ma=(await graph.getMemberships(a.id))[0],mb=(await graph.getMemberships(b.id))[0];
  await graph.close();
  assert.deepEqual(await graph.databaseReadiness(),{ready:false});
  db=await open({filename,driver:sqlite3.Database});
  await db.exec('PRAGMA foreign_keys=OFF');
  await db.run('UPDATE nodes SET superseded_by=? WHERE id=?',['missing-target',a.id]);
  await db.run('INSERT INTO memory_associations(id,space_id,memory_type,member_a_id,member_b_id,weight,created_at,updated_at) VALUES (?,?,?,?,?,.9,1,1)',['invalid',ma.spaceId,ma.memoryType,...[ma.id,mb.id].sort()]);
  const before=await auditDatabase(db);assert(!before.healthy);assert.equal(before.dangling.length,1);assert.equal(before.foreignAssociations.length,1);
  // The historical ALTER TABLE migration added superseded_by without a foreign key.
  const legacy=path.join(dir,'legacy.db');
  const legacyDb=await open({filename:legacy,driver:sqlite3.Database});
  try {
    const schema=(await db.get("SELECT sql FROM sqlite_master WHERE name='nodes'")).sql;
    const oldSchema=schema.replace('superseded_by TEXT REFERENCES nodes(id) ON DELETE SET NULL','superseded_by TEXT');
    assert.notEqual(oldSchema,schema);
    await legacyDb.exec(oldSchema);
  } finally { await legacyDb.close(); }
  const legacyGraph=new GraphMemory('.',{dbPath:legacy});
  try {
    await legacyGraph.init();
    const obsolete=await legacyGraph.createNode({dimension:'fact',content:'Legacy supersession fixture',embedding:[1,...Array(383).fill(0)]});
    await (legacyGraph as any).db.run('UPDATE nodes SET superseded_by=? WHERE id=?',['missing',obsolete.id]);
  } finally { await legacyGraph.close(); }
  const cli=(...args:string[])=>promisify(execFile)(process.execPath,['dist/maintenance.js','--db',legacy,...args]);
  await assert.rejects(cli('--check'),(error:any)=>error.code===2 && JSON.parse(error.stdout).dangling.length===1);
  for(const args of [['--check','--repair'],['--repair','--repair'],['--unknown','--repair']])
    await assert.rejects(cli(...args));
  assert(!(await fs.readdir(dir)).some(name=>name.includes('pre-integrity-repair')));
  const repair=JSON.parse((await cli('--repair')).stdout);
  assert.equal(repair.quarantinedMemories,1);
  assert.equal(JSON.parse((await cli()).stdout).healthy,true);
  console.log('PASS legacy dangling references fail checks; ambiguous commands cannot repair; explicit repair is effective');
  const backup=path.join(dir,'backup.db');await db.run('VACUUM INTO ?',[backup]);
  await db.exec('PRAGMA foreign_keys=ON; BEGIN IMMEDIATE');
  const result=await quarantineDatabaseIssues(db);await db.exec('COMMIT');
  assert.equal(result.quarantinedMemories,1);assert.equal(result.quarantinedAssociations,1);assert((await auditDatabase(db)).healthy);
  assert.equal((await db.get('SELECT superseded_by FROM nodes WHERE id=?',[a.id])).superseded_by,a.id);
  assert.equal((await db.get('SELECT active FROM memory_memberships WHERE id=?',[ma.id])).active,0);
  assert.equal((await db.get('SELECT COUNT(*) n FROM nodes')).n,2,'No fabricated memory, no removed original');
  const q=await db.get("SELECT payload FROM memory_repair_quarantine WHERE kind='missing_replacement'");assert.equal(JSON.parse(q.payload).node.superseded_by,'missing-target');
  await db.exec('BEGIN IMMEDIATE');const retry=await quarantineDatabaseIssues(db);await db.exec('COMMIT');assert.equal(retry.quarantinedMemories+retry.quarantinedAssociations,0);
  const restored=await open({filename:backup,driver:sqlite3.Database});
  try {const original=await auditDatabase(restored);assert.equal(original.dangling[0].superseded_by,'missing-target');assert.equal(original.foreignAssociations.length,1);}finally{await restored.close();}
  console.log('PASS integrity quarantine: original facts/evidence retained, no resurrection, valid FKs, idempotence and consistent backup restore');
}finally{await graph.close();await db?.close();await fs.rm(dir,{recursive:true,force:true});}
