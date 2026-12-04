import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdirSync, chmodSync} from 'node:fs';
import path from 'node:path';
export class Store {
  constructor(directory) {
    mkdirSync(directory, {recursive:true, mode:0o700});
    this.db = new DatabaseSync(path.join(directory, 'bridge.sqlite'));
    chmodSync(path.join(directory, 'bridge.sqlite'), 0o600);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=1000;
      CREATE TABLE IF NOT EXISTS conversations(id TEXT PRIMARY KEY, engine TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS bindings(conversation TEXT, engine TEXT, session TEXT, model TEXT DEFAULT '', PRIMARY KEY(conversation,engine));
      CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, conversation TEXT NOT NULL, input_id TEXT NOT NULL, engine TEXT NOT NULL, prompt TEXT NOT NULL, status TEXT NOT NULL, started INTEGER NOT NULL, first_ms INTEGER, total_ms INTEGER, text TEXT DEFAULT '', error TEXT, UNIQUE(conversation,input_id));
      CREATE TABLE IF NOT EXISTS deliveries(input_id TEXT PRIMARY KEY, conversation TEXT NOT NULL, target TEXT, kind TEXT, content TEXT NOT NULL, status TEXT NOT NULL, platform_id TEXT, updated INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS qq_waiting(input_id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS qq_sequences(message_id TEXT PRIMARY KEY, seq INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS commands(conversation TEXT, input_id TEXT, response TEXT NOT NULL, PRIMARY KEY(conversation,input_id));
      CREATE TABLE IF NOT EXISTS run_progress(run_id TEXT PRIMARY KEY,revision INTEGER NOT NULL DEFAULT 0,phase TEXT NOT NULL,data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS runs_conversation_order ON runs(conversation,started);
      CREATE TABLE IF NOT EXISTS run_memory(run_id TEXT PRIMARY KEY,status TEXT NOT NULL,ids TEXT NOT NULL,ms INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS run_memory_details(run_id TEXT PRIMARY KEY,data TEXT NOT NULL);
      UPDATE runs SET status='interrupted',error='宿主重启；未自动重放推理。' WHERE status IN ('running','stopping');
      UPDATE deliveries SET status='interrupted' WHERE status='processing' OR (status='queued' AND input_id NOT IN (SELECT input_id FROM qq_waiting));
      UPDATE deliveries SET status='unknown' WHERE status='sending';`);
  }
  conversation(id, engine) {
    this.db.prepare('INSERT OR IGNORE INTO conversations VALUES(?,?)').run(id,engine);
    return this.db.prepare('SELECT * FROM conversations WHERE id=?').get(id);
  }
  select(id, engine) {this.db.prepare('UPDATE conversations SET engine=? WHERE id=?').run(engine,id);}
  binding(id,engine) {return this.db.prepare('SELECT * FROM bindings WHERE conversation=? AND engine=?').get(id,engine);}
  bind(id,engine,session,model='') {this.db.prepare('INSERT INTO bindings VALUES(?,?,?,?) ON CONFLICT(conversation,engine) DO UPDATE SET session=excluded.session,model=excluded.model').run(id,engine,session,model);}
  run(id,conversation) {return this.db.prepare('SELECT * FROM runs WHERE id=? AND conversation=?').get(id,conversation);}
  replay(conversation,input) {return this.db.prepare('SELECT * FROM runs WHERE conversation=? AND input_id=?').get(conversation,input);}
  latest(conversation) {return this.db.prepare('SELECT * FROM runs WHERE conversation=? ORDER BY started DESC,rowid DESC LIMIT 1').get(conversation);}
  start(r) {this.db.prepare('INSERT INTO runs(id,conversation,input_id,engine,prompt,status,started) VALUES(?,?,?,?,?,?,?)').run(r.id,r.conversation,r.input_id,r.engine,r.prompt,'running',r.started);}
  finish(id,status,text,error,first,total) {this.db.prepare('UPDATE runs SET status=?,text=?,error=?,first_ms=?,total_ms=? WHERE id=?').run(status,text,error||null,first??null,total,id);}
  progress(id,phase,timings={}) {this.db.prepare('INSERT INTO run_progress VALUES(?,1,?,?) ON CONFLICT(run_id) DO UPDATE SET revision=revision+1,phase=excluded.phase,data=excluded.data').run(id,phase,JSON.stringify(timings));}
  checkpoint(id,text,first) {this.db.prepare("UPDATE runs SET text=?,first_ms=? WHERE id=? AND status='running'").run(text,first,id);this.db.prepare('UPDATE run_progress SET revision=revision+1 WHERE run_id=?').run(id);}
  timing(id) {const r=this.db.prepare('SELECT phase,data FROM run_progress WHERE run_id=?').get(id);return r?{phase:r.phase,...JSON.parse(r.data)}:null;}
  timelineStamp(conversation) {return this.db.prepare(`SELECT r.id,r.status,r.first_ms,r.total_ms,p.revision FROM runs r LEFT JOIN run_progress p ON p.run_id=r.id WHERE r.conversation=?
    ORDER BY r.status='archived', CASE WHEN r.status='archived' THEN r.started ELSE r.rowid END DESC,r.rowid DESC LIMIT 30`).all(conversation);}
  recordMemory(id,r) {
    this.db.prepare('INSERT OR REPLACE INTO run_memory VALUES(?,?,?,?)').run(id,r.status,JSON.stringify(r.ids||[]),r.ms||0);
    let records=[];try{records=JSON.parse(r.context||'{}').records||[];}catch{}
    const versions=Object.fromEntries(records.filter(n=>typeof n.id==='string'&&typeof n.content==='string').slice(0,32).map(n=>[n.id,createHash('sha256').update(n.content).digest('hex')]));
    this.db.prepare('INSERT OR REPLACE INTO run_memory_details VALUES(?,?)').run(id,JSON.stringify({versions,provided:Boolean(r.provided),...(r.errorKind?{errorKind:r.errorKind}:{})}));
  }
  memoryReceipt(id) {return this.db.prepare('SELECT * FROM run_memory WHERE run_id=?').get(id);}
  command(conversation,input,response) {
    if (response!==undefined) this.db.prepare('INSERT OR IGNORE INTO commands VALUES(?,?,?)').run(conversation,input,response);
    return this.db.prepare('SELECT response FROM commands WHERE conversation=? AND input_id=?').get(conversation,input)?.response;
  }
  updateCommand(conversation,input,response) {this.db.prepare('UPDATE commands SET response=? WHERE conversation=? AND input_id=?').run(response,conversation,input);}
  history(conversation,ids){
    if(ids&&ids.length===0)return [];
    const filter=ids?' AND id IN ('+ids.map(()=>'?').join(',')+')':'';
    return this.db.prepare(`SELECT id,prompt,text,error,status,engine,started,first_ms,total_ms FROM
      (SELECT rowid,* FROM runs WHERE conversation=?${filter} ORDER BY status='archived', CASE WHEN status='archived' THEN started ELSE rowid END DESC,rowid DESC LIMIT 30)
      ORDER BY status<>'archived', CASE WHEN status='archived' THEN started ELSE rowid END,rowid`).all(conversation,...(ids||[]));
  }
  delivery(id) {return this.db.prepare('SELECT * FROM deliveries WHERE input_id=?').get(id);}
  putDelivery(d) {this.db.prepare('INSERT INTO deliveries(input_id,conversation,target,kind,content,status,updated) VALUES(?,?,?,?,?,?,?) ON CONFLICT(input_id) DO UPDATE SET content=excluded.content,status=excluded.status,updated=excluded.updated').run(d.input_id,d.conversation,d.target,d.kind,d.content,d.status,Date.now());}
  deliveryStatus(id,status,platformId=null) {this.db.prepare('UPDATE deliveries SET status=?,platform_id=?,updated=? WHERE input_id=?').run(status,platformId,Date.now(),id);}
  queueQQ(message){
    this.db.exec('BEGIN IMMEDIATE');
    try{
      this.db.prepare('INSERT INTO qq_waiting VALUES(?,?)').run(message.id,JSON.stringify(message));
      this.putDelivery({input_id:message.id,conversation:message.conversation,target:message.target,kind:message.kind,content:'',status:'queued'});
      this.db.exec('COMMIT');
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  waitingQQ(){return this.db.prepare('SELECT data FROM qq_waiting ORDER BY rowid').all().map(row=>JSON.parse(row.data));}
  finishQQWait(id,status){
    this.db.exec('BEGIN IMMEDIATE');
    try{
      this.deliveryStatus(id,status);
      this.db.prepare('DELETE FROM qq_waiting WHERE input_id=?').run(id);
      this.db.exec('COMMIT');
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  sequence(message) {return this.db.prepare('INSERT INTO qq_sequences VALUES(?,1) ON CONFLICT(message_id) DO UPDATE SET seq=seq+1 RETURNING seq').get(message).seq;}
  close() {this.db.close();}
}
