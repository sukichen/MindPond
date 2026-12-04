import {createHash} from 'node:crypto';
import {readFileSync,existsSync,readdirSync} from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {parseEnv} from 'node:util';

const [root,backup,destination,roleId]=process.argv.slice(2);
const session=path.basename(backup||'').split('.')[0];
if(!root||!destination||!roleId||!/^qq_[a-z0-9]{16,}$/i.test(session)){
  throw Error('Usage: import-rpbot-history.mjs <rpbot root> <owner private QQ JSON backup> <Pondbridge SQLite> <role ID>');
}
const secrets=new Set();
for(const file of [path.join(root,'.env'),path.join(root,'server','.env'),path.join(path.dirname(destination),'..','.env')]){
  if(!existsSync(file))continue;
  for(const [name,value] of Object.entries(parseEnv(readFileSync(file,'utf8')))){
    if(value.length>=8&&/(?:KEY|PASSWORD|SECRET|TOKEN|PASSCODE)(?:_|$)/i.test(name))secrets.add(value);
  }
}
// Some legacy SSH credentials appeared as command arguments in tool logs.
// Collect them locally so a plain-text mention elsewhere is also redacted.
const logs=path.join(root,'logs');
if(existsSync(logs))for(const file of readdirSync(logs).filter(name=>/^rpbot-\d{4}-\d{2}-\d{2}\.log$/.test(name))){
  const content=readFileSync(path.join(logs,file),'utf8');
  for(const match of content.matchAll(/\bsshpass\s+-p\s+(?:'([^'\r\n]+)'|"([^"\r\n]+)"|([^\s;]+?))\s+(?=(?:\/usr\/bin\/)?ssh\s)/g)){
    const value=match[1]||match[2]||match[3];
    if(value.length>=5&&!/[<>[\]]/.test(value))secrets.add(value);
  }
}
function redact(text){
  for(const secret of secrets)text=text.replaceAll(secret,'[凭据已隐去]');
  return text.replace(/\b(?:sk|ark)-[a-z0-9_-]{15,}\b/gi,'[凭据已隐去]')
    .replace(/\bBearer\s+[a-z0-9._~+/-]{12,}={0,2}/gi,'Bearer [凭据已隐去]')
    .replace(/((?:api[_ -]?key|client[_ -]?secret|access[_ -]?token|password|密码|口令)\s*[=:：]\s*["'`]?)[^\s"'`\n，。]{5,}/gi,'$1[凭据已隐去]');
}

const original=new DatabaseSync(path.join(root,'server','data','runtime.db'),{readOnly:true});
const fromDb=original.prepare(`SELECT m.id,m.role,m.content,m.created_at AS at,m.run_id AS run,m.meta,m.seq,r.trigger
  FROM messages m LEFT JOIN runs r ON r.id=m.run_id
  WHERE m.session_id=? AND m.role IN ('user','assistant') ORDER BY m.seq`).all(session);
original.close();
const snapshot=JSON.parse(readFileSync(backup,'utf8')).messages;
if(!Array.isArray(snapshot)||snapshot.some(message=>message.sessionId!==session)||!fromDb.length)throw Error('Private source session mismatch');
const fromBackup=snapshot.map(({id,role,content,timestamp,metadata},seq)=>({id,role,content,at:timestamp,meta:metadata,seq}));
const messages=[...fromBackup,...fromDb].sort((a,b)=>a.at-b.at||a.seq-b.seq);
const seen=new Set(),byRun=new Map(),records=[];let open=null,retained=0;
const make=(id,at)=>({id,at,questions:[],answers:[]});
for(const message of messages){
  if(!['user','assistant'].includes(message.role)||typeof message.content!=='string'||!message.content.trim()||!Number.isSafeInteger(message.at))continue;
  const key=JSON.stringify([message.role,message.at,message.content]);if(seen.has(key))continue;seen.add(key);
  const meta=typeof message.meta==='string'?JSON.parse(message.meta):message.meta;
  if(meta?.command||meta?.excludeFromContext||meta?.notificationId||meta?.outboxId||['scheduled_task','subagent'].includes(message.trigger)||
    message.role==='user'&&(/^(?:\/|\[⏰\s*Scheduled Task\])/i.test(message.content.trim()))){
    if(message.role==='user')open=null;
    continue;
  }
  const text=redact(message.content);
  if(message.role==='user'){
    open=message.run&&byRun.get(message.run)||null;
    if(!open){open=make(message.id,message.at);records.push(open);if(message.run)byRun.set(message.run,open);}
    open.questions.push(text);
  }else{
    const attached=message.run?byRun.get(message.run):open;
    if(attached)attached.answers.push(text);
    else{const standalone=make(message.id,message.at);standalone.answers.push(text);records.push(standalone);}
  }
  retained++;
}

const db=new DatabaseSync(destination);db.exec('PRAGMA busy_timeout=3000; BEGIN IMMEDIATE');
try{
  const found=db.prepare('SELECT data FROM bridge_roles WHERE id=?').get(roleId),role=found&&JSON.parse(found.data);
  const scope='role:'+roleId;
  if(role?.name.toLowerCase()!=='rpbot'||role.status!=='active'||role.desktop||role.internal)throw Error('Destination must be the active private rpbot role');
  if(db.prepare("SELECT 1 FROM role_jobs WHERE role_id=? AND status IN ('sending','running','answer_ready')").get(roleId))throw Error('Target role is busy');
  const insert=db.prepare(`INSERT INTO runs(id,conversation,input_id,engine,prompt,status,started,text) VALUES(?,?,?,'rpbot',?,'archived',?,?)
    ON CONFLICT(conversation,input_id) DO UPDATE SET prompt=excluded.prompt,text=excluded.text
    WHERE runs.status='archived' AND (runs.prompt<>excluded.prompt OR runs.text<>excluded.text)`);
  const retainedInputs=new Set();let written=0,removed=0;
  for(const record of records){
    const digest=createHash('sha256').update(JSON.stringify([scope,session,record.id])).digest('hex');
    const input='rpbot-legacy:'+digest;retainedInputs.add(input);
    written+=Number(insert.run('T'+digest.slice(0,24).toUpperCase(),scope,input,record.questions.join('\n\n'),record.at,record.answers.join('\n\n')).changes);
  }
  const obsolete=db.prepare("SELECT input_id FROM runs WHERE conversation=? AND status='archived' AND input_id GLOB 'rpbot-legacy:*'").all(scope);
  const remove=db.prepare("DELETE FROM runs WHERE conversation=? AND input_id=? AND status='archived'");
  for(const {input_id} of obsolete)if(!retainedInputs.has(input_id))removed+=Number(remove.run(scope,input_id).changes);
  role.legacyRpbotHistory=true;
  db.prepare('UPDATE bridge_roles SET data=? WHERE id=?').run(JSON.stringify(role),roleId);
  db.exec('COMMIT');
  console.log(JSON.stringify({role:role.name,sourceMessages:messages.length,retainedMessages:retained,archiveEntries:records.length,written,removed,first:new Date(records[0].at).toISOString(),last:new Date(records.at(-1).at).toISOString()}));
}catch(error){db.exec('ROLLBACK');throw error;}
finally{db.close();}
