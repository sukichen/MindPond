import {mkdirSync,openSync,closeSync,readFileSync,writeFileSync,fstatSync,constants} from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {attachmentMime} from './attachments.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
export const MAX_ARTIFACT=25*1024*1024;
export class Artifacts{
  constructor({runtime,store,bridge,transport=null}){
    Object.assign(this,{store,bridge,transport});this.publishing=new Set();this.root=path.join(runtime,'artifacts');mkdirSync(this.root,{recursive:true,mode:0o700});
    store.db.exec(`CREATE TABLE IF NOT EXISTS artifacts(id TEXT PRIMARY KEY,role_id TEXT NOT NULL,run_id TEXT NOT NULL,created INTEGER NOT NULL,data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS artifact_deliveries(input_id TEXT NOT NULL,artifact_id TEXT NOT NULL,status TEXT NOT NULL,detail TEXT,updated INTEGER NOT NULL,PRIMARY KEY(input_id,artifact_id));
      UPDATE artifact_deliveries SET status='unknown',detail='宿主重启，发送结果未确认，不自动重发' WHERE status='sending';`);
  }
  get(id){const row=this.store.db.prepare('SELECT data FROM artifacts WHERE id=?').get(id);return row?JSON.parse(row.data):null;}
  public(f){return {id:f.id,roleId:f.roleId,name:f.name,size:f.size,sha256:f.sha256,mime:f.mime,created:f.created,...(f.remote?{artifactId:f.remote.artifactId,expiresAt:f.remote.expiresAt,storage:'mindpond'}:{}),download:'./api/artifacts/'+f.id+'/download'};}
  recent(roleId){return this.store.db.prepare('SELECT data FROM artifacts WHERE role_id=? ORDER BY created DESC,rowid DESC LIMIT 10').all(roleId).map(r=>JSON.parse(r.data)).filter(f=>!f.pendingRemote).map(f=>this.public(f));}
  forRun(run){if(typeof run!=='string'||!run)return [];return this.store.db.prepare('SELECT data FROM artifacts WHERE run_id=? ORDER BY created,rowid').all(run).map(row=>JSON.parse(row.data)).filter(f=>!f.pendingRemote).map(f=>this.public(f));}
  async publish(role,runId,relative,{recipients=[],signal}={}){
    const current=this.bridge.roles.get(role.id);if(!current||current.status!=='active'||!current.permissions?.read||current.desktop)throw Error('当前角色未授权读取与交付文件');
    const tools=this.bridge.roleTools,file=tools.safe(tools.root(current),relative),fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW);
    let data;try{const stat=fstatSync(fd);if(!stat.isFile()||stat.nlink!==1)throw Error('只允许交付角色目录内的普通文件');if(!stat.size||stat.size>MAX_ARTIFACT)throw Error('交付文件需为 1 字节–25 MB');data=readFileSync(fd);if(data.length!==stat.size)throw Error('文件正在变化，请生成完毕后交付');}finally{closeSync(fd);}
    const sha256=hash(data),old=this.store.db.prepare('SELECT data FROM artifacts WHERE run_id=? AND role_id=? ORDER BY rowid').all(runId,current.id).map(row=>JSON.parse(row.data)).find(f=>f.sha256===sha256&&f.name===path.basename(relative));if(old){if(old.pendingRemote)await this.sync(old,current,signal);return{queued:true,sent:false,file:this.public(this.get(old.id))};}
    const pending=this.store.db.prepare('SELECT data FROM artifacts WHERE run_id=?').all(runId).map(row=>JSON.parse(row.data));if(pending.length>=3||pending.reduce((n,f)=>n+f.size,0)+data.length>50*1024*1024)throw Error('每次最多交付 3 个文件、合计 50 MB；请分批');
    const id='A'+randomUUID().replaceAll('-',''),name=path.basename(relative).replace(/[\x00-\x1f\x7f]/g,'_').slice(0,160),ext=path.extname(name).toLowerCase();
    const mime=({'.pdf':'application/pdf','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.txt':'text/plain','.md':'text/markdown','.mp3':'audio/mpeg'})[ext]||'application/octet-stream';
    const f={id,roleId:current.id,runId,name,size:data.length,sha256,mime,created:Date.now(),...(this.transport?{pendingRemote:true,remoteRecipients:[...new Set(recipients)].sort()}: {})};
    writeFileSync(path.join(this.root,id),data,{mode:0o600,flag:'wx'});
    this.store.db.prepare('INSERT INTO artifacts VALUES(?,?,?,?,?)').run(id,current.id,runId,f.created,JSON.stringify(f));
    if(this.transport)await this.sync(f,current,signal);
    return{queued:true,sent:false,file:this.public(f),notice:'文件已核验并加入本轮交付队列。QQ 平台接收后才算发送成功；网页会显示下载卡片。'};
  }
  localBytes(f){const data=readFileSync(path.join(this.root,f.id));if(data.length!==f.size||hash(data)!==f.sha256)throw Error('交付文件校验失败');return data;}
  async sync(f,role,signal){
    if(this.publishing.has(f.id))throw Error('文件正在同步到 MindPond，请稍后重试');this.publishing.add(f.id);
    try{
      f.remote=await this.transport.upload(role,{...f,data:this.localBytes(f),key:'pondbridge:output:'+f.id,recipients:f.remoteRecipients||[]},signal);
      f.pendingRemote=false;this.store.db.prepare('UPDATE artifacts SET data=? WHERE id=?').run(JSON.stringify(f),f.id);
    }finally{this.publishing.delete(f.id);}
  }
  async bytes(id){
    const f=this.get(id);if(!f)throw Error('没有这个交付文件');if(f.pendingRemote)throw Error('文件尚未同步到 MindPond，请重新交付');
    if(!f.remote)return this.localBytes(f); // Historical local snapshots retain their original behavior.
    if(!this.transport)throw Error('MindPond 文件通道未配置');
    const role=this.bridge.roles.get(f.roleId);if(!role||role.status!=='active')throw Error('文件所属角色已停用');
    const got=await this.transport.read(role,f.remote.artifactId,{filename:f.name,mime:f.mime,size:f.size,sha256:f.sha256});return got.data;
  }
  async incoming(sender,recipient,files,signal,jobId=''){
    if(!this.transport)return [];const refs=[];if(files.filter(f=>f.status!=='failed').length>8)throw Error('MindPond 每条消息最多 8 个附件；原件已保存在 Pondbridge，请分批交给角色');
    for(const f of files.filter(f=>f.status!=='failed')){
      if(refs.length>=8)throw Error('MindPond 每条消息最多 8 个附件；原件已保存在 Pondbridge，请分批交给角色');
      const data=readFileSync(f.path);if(data.length!==f.size||hash(data)!==f.sha256)throw Error('收到的原件校验失败，未转交模型');
      // Normalize again for originals saved before QQ MIME detection was fixed.
      const mime=attachmentMime(data,f.mime);
      const artifact=await this.transport.upload(sender,{name:f.name,mime,size:f.size,sha256:f.sha256,data,key:'pondbridge:input:'+hash(f.id+':'+recipient.mindpondId+':'+jobId),recipients:[recipient.mindpondId]},signal);
      refs.push({fileId:f.id,artifactId:artifact.artifactId,filename:f.name,mime,size:f.size,sha256:f.sha256});
    }
    return refs;
  }
  async verifyIncoming(role,refs,signal){for(const ref of refs)await this.transport.read(role,ref.artifactId,{filename:ref.filename,mime:ref.mime,size:ref.size,sha256:ref.sha256},signal);}
  async import(role,artifactId,signal){if(!this.transport)throw Error('MindPond 文件通道未配置');return this.transport.read(role,artifactId,{},signal);}

  accessible(c,id){this.bridge.roles.require(c);const f=this.get(id),role=this.bridge.roles.selected(c);if(!f||!role||role.id!==f.roleId)throw Error('请切回交付文件所属角色后下载');return f;}
  status(input,id,status,detail=''){this.store.db.prepare('INSERT INTO artifact_deliveries VALUES(?,?,?,?,?) ON CONFLICT(input_id,artifact_id) DO UPDATE SET status=excluded.status,detail=excluded.detail,updated=excluded.updated').run(input,id,status,detail.slice(0,600),Date.now());}
  delivery(input,id){return this.store.db.prepare('SELECT status,detail FROM artifact_deliveries WHERE input_id=? AND artifact_id=?').get(input,id);}
  async command({conversation,text,inputId,emit}){
    if(!/^\/(sendfile|outputs)(?:\s|$)/.test(text))return false;
    this.bridge.roles.require(conversation);const role=this.bridge.roles.selected(conversation);if(!role)throw Error('先 /role use 角色名称，再交付角色文件');
    if(/^\/outputs(?:\s|$)/.test(text)){
      const files=this.store.db.prepare('SELECT data FROM artifacts WHERE role_id=? ORDER BY created DESC,rowid DESC LIMIT 10').all(role.id).map(r=>JSON.parse(r.data));emit({type:'reply',text:files.length?files.map(f=>`${f.name} · ${(f.size/1024).toFixed(1)} KB\n${f.id}`).join('\n\n'):'还没有交付记录。用 /sendfile 相对路径 交付已有文件。'});return true;
    }
    const runId='file-command:'+hash(conversation+':'+inputId),saved=this.store.command(conversation,inputId);if(saved!==undefined){emit({type:'reply',text:saved,files:this.forRun(runId),replay:true});return true;}
    if(this.bridge.active.has('role:'+role.id)||this.bridge.roles.locks?.has(role.id))throw Error('角色正在生成文件，请等完成后再发送');
    const relative=text.replace(/^\/sendfile\s*/,'').trim();if(!relative)throw Error('用法：/sendfile 角色目录中的相对路径');
    const result=await this.publish(role,runId,relative),message='已准备交付：'+result.file.name+'。';this.store.command(conversation,inputId,message);emit({type:'reply',text:message,files:[result.file]});return true;
  }
}
