import {createHash,randomUUID} from 'node:crypto';
const hash=s=>createHash('sha256').update(s).digest('hex');
const validId=id=>typeof id==='string'&&id.length>0&&id.length<=160&&!/[\x00-\x20]/.test(id);
const content=value=>{if(typeof value!=='string'||!value.trim()||value.length>100000)throw Error('记忆正文应为 1–100000 字符');return value.trim();};
export const memoryLabel=status=>({recalled:'已召回',no_hits:'本轮未命中',cached:'检索未完成，使用身份缓存',unavailable:'本轮记忆读取不可用',timed_out:'本轮记忆读取超时',lexical_fallback:'已补充词面匹配的记忆',not_authorized:'本轮未授权读取',model_context_disabled:'向模型提供记忆未启用'}[status]||status);

// Only explicit, self-contained instructions become immediate writes. No model
// classifies normal chat, resolves an ambiguous "that", or selects an identity.
export function memoryIntent(text){
  const correction=/^(?:请)?更正(?:这条)?记忆[：:\s]*([^：:\s]+)[：:\s]+([\s\S]+)$/.exec(text);
  if(correction)return {command:'/memory update '+correction[1]+' '+correction[2]};
  const m=/^(?:请)?(?:帮我)?记住[：:，,\s]*([\s\S]+)$/.exec(text);
  if(!m||/[?？]$/.test(text)||/^(?:了吗|了么|吗|什么|我是谁|这(?:件事|个|些|段话)|上(?:面|述)|刚才)(?:[。！!\s]*)$/.test(m[1]))return null;
  return m[1].trim()?{command:'/remember '+m[1].trim()}:null;
}
export function suggestedMemory(text){
  if(text.length>2000||/[?？]/.test(text)||/api.?key|密码|口令|token|凭据|银行卡|身份证|\b(?:sk|ark)-[a-z0-9-]+/i.test(text))return null;
  return /^(?:以后(?:请|给我|回答|帮我)|我(?:更喜欢|偏好|习惯|希望你)|我(?:的)?(?:孩子|儿子|女儿).{0,20}(?:现在|今年|已经|上|读))/.test(text)?text:null;
}
export class MemoryManager{
  constructor(bridge){
    this.bridge=bridge;this.store=bridge.store;this.writes=new Set();
    this.store.db.exec(`CREATE TABLE IF NOT EXISTS memory_operations(id TEXT PRIMARY KEY,scope TEXT NOT NULL,digest TEXT NOT NULL,status TEXT NOT NULL,result TEXT);
      CREATE TABLE IF NOT EXISTS memory_suggestions(id TEXT PRIMARY KEY,scope TEXT NOT NULL,run_id TEXT NOT NULL,content TEXT NOT NULL,digest TEXT NOT NULL,status TEXT NOT NULL,saved_id TEXT,created INTEGER NOT NULL,UNIQUE(scope,digest));
      UPDATE memory_operations SET status='unknown' WHERE status='pending';`);
  }
  target(c,roleId){
    if(this.bridge.roles&&!c.startsWith('role:'))this.bridge.roles.require(c);else if(!this.bridge.memory?.authorized?.(c))throw Error('当前对话未授权管理记忆');
    roleId=roleId||(c.startsWith('role:')?c.slice(5):null);
    const role=roleId?this.bridge.roles?.resolve(roleId):null;
    if(roleId&&!role)throw Error('没有找到角色');
    if(role&&role.status!=='active')throw Error('请先恢复角色，再管理它的记忆');
    return {scope:role?'role:'+role.id:c,role,owner:role?{kind:'agent',id:role.mindpondId}:{kind:'user',id:'default'}};
  }
  selected(c){const r=this.bridge.roles?.selected(c);return this.target(c,r?.id);}
  own(node,target){return node.owner?.kind===target.owner.kind&&node.owner?.id===target.owner.id;}
  view(n,target){return {id:n.id,content:n.content,preview:n.preview,updatedAt:n.updatedAt,owner:n.owner,editable:this.own(n,target),sourceRefs:(n.sourceRefs||[]).slice(0,64),dimensions:n.dimensions};}
  async node(target,id){if(!validId(id))throw Error('记忆编号无效');const n=await this.bridge.memory.call('memory_get',{nodeId:id},target.scope);if(n.id!==id||typeof n.content!=='string')throw Error('MindPond 未返回完整记忆');return n;}
  async list(c,{roleId,query='',offset=0}={}){
    const target=this.target(c,roleId);
    if(typeof query!=='string'||query.length>500||!Number.isInteger(offset)||offset<0||offset>1000000)throw Error('检索词或页码无效');
    const q=query.trim(),r=await this.bridge.memory.call(q?'memory_search':'memory_directory',q?{query:q,limit:20,contextBudgetBytes:30000}:{offset,limit:20},target.scope);
    const rows=q?(r.results||[]).map(x=>x.memory||x.node||x):(r.memories||[]);
    return {scope:target.scope,memories:rows.map(n=>this.view(n,target)),total:q?null:r.total,nextOffset:q?null:r.nextOffset??null,offset,search:Boolean(q)};
  }
  async get(c,{roleId,id}){const target=this.target(c,roleId);return this.view(await this.node(target,id),target);}
  async write(target,action,key,payload,fn){
    if(typeof key!=='string'||!key||key.length>100)throw Error('记忆操作缺少有效请求编号');
    const id=hash(target.scope+':'+key),digest=hash(JSON.stringify([action,payload])),old=this.store.db.prepare('SELECT * FROM memory_operations WHERE id=?').get(id);
    if(old){if(old.digest!==digest)throw Error('此操作编号已用于其他内容，请刷新后重试');if(old.status==='completed')return JSON.parse(old.result);throw Error('上次记忆操作尚未确认，请刷新记忆列表核对；不会重复执行');}
    const {scope,role}=target;
    if(this.writes.has(scope)||this.bridge.active.has(scope)||this.bridge.tasks.get(scope)||role&&(this.bridge.roles.locks.has(role.id)||this.bridge.roles.provisioning.has(role.id)))throw Error('当前助手正在处理请求，请完成后再修改记忆');
    this.writes.add(scope);if(role)this.bridge.roles.locks.add(role.id);
    try{
      this.store.db.prepare('INSERT INTO memory_operations VALUES(?,?,?,?,NULL)').run(id,scope,digest,'pending');
      const result=await fn();
      this.store.db.prepare("UPDATE memory_operations SET status='completed',result=? WHERE id=?").run(JSON.stringify(result),id);
      const personal=this.bridge.roles?.personal||this.bridge.memory;
      if(!role&&personal.invalidate)personal.invalidate();
      return result;
    }catch(e){this.store.db.prepare("UPDATE memory_operations SET status='unknown' WHERE id=?").run(id);throw e;}
    finally{this.writes.delete(scope);if(role)this.bridge.roles.locks.delete(role.id);}
  }
  async change(c,input){
    const target=this.target(c,input.roleId),action=input.action;
    if(!['save','update','delete'].includes(action))throw Error('无效记忆操作');
    const body=action==='delete'?null:content(input.content);
    if(action!=='save'&&(!validId(input.id)||!Number.isInteger(input.expectedUpdatedAt)))throw Error('请重新读取记忆及版本后操作');
    if(action==='delete'&&input.confirmId!==input.id)throw Error('请先确认要删除的记忆编号');
    const payload={id:input.id||null,content:body,expectedUpdatedAt:input.expectedUpdatedAt??null};
    return this.write(target,action,input.inputId,payload,async()=>{
      if(action==='save'){
        const result=await this.bridge.memory.remember(target.scope,body,input.inputId);
        if(!validId(result?.id))throw Error('未收到有效保存回执，请刷新列表核对');
        return {id:result.id,saved:true};
      }
      const n=await this.node(target,input.id);
      if(!this.own(n,target))throw Error('只能在记忆所属角色或管家中修改自己的记录；共享知识请在 MindPond 管理');
      if(n.updatedAt!==input.expectedUpdatedAt)throw Error('记忆已在其他地方更新，请重新打开后再编辑');
      const r=await this.bridge.memory.call(action==='update'?'memory_update':'memory_delete',{nodeId:n.id,...(action==='update'?{content:body,expectedUpdatedAt:n.updatedAt}:{}),reason:action==='update'?'主人在 Pondbridge 更正记忆':'主人在 Pondbridge 明确删除此记忆'},target.scope);
      if(action==='delete'&&r.deleted!==true)throw Error('未收到有效删除回执，请刷新列表核对');
      if(action==='update'&&r.updated!==true&&r.id!==n.id&&r.node?.id!==n.id)throw Error('未收到有效更新回执，请刷新列表核对');
      return {id:n.id,updated:action==='update',deleted:action==='delete'};
    });
  }
  async inherit(c,input){
    const target=this.target(c,input.roleId);if(!target.role)throw Error('请选择需要继承记忆的角色');
    if(!Array.isArray(input.memoryIds)||!input.memoryIds.length||input.memoryIds.length>50||input.memoryIds.some(id=>!validId(id)))throw Error('请选择 1–50 条原记忆');
    const ids=[...new Set(input.memoryIds)].sort();
    return this.write(target,'inherit',input.inputId,{ids},async()=>{
      // Read each source through the existing, explicitly authorized human
      // connection before the management allocation. Never infer human access
      // from a worker's credential. Allocate preserves independent copies.
      for(let at=0;at<ids.length;at+=4)await Promise.all(ids.slice(at,at+4).map(async nodeId=>{const n=await this.bridge.roles.personal.call('memory_get',{nodeId},c);if(n.id!==nodeId)throw Error('原记忆读取不完整');}));
      const r=await this.bridge.roles.office.admin('/api/memory/assign',{roleId:target.role.mindpondId,memoryIds:ids});
      if(r.roleId!==target.role.mindpondId||!Array.isArray(r.copies)||ids.some(id=>!r.copies.some(copy=>copy.sourceId===id&&validId(copy.copyId))))throw Error('记忆分配回执不完整，请刷新核对');
      for(let at=0;at<r.copies.length;at+=4)await Promise.all(r.copies.slice(at,at+4).map(async copy=>{const n=await this.node(target,copy.copyId);if(!this.own(n,target))throw Error('角色副本归属未确认，请刷新核对');}));
      const role=this.bridge.roles.get(target.role.id);role.memoryIds=[...new Set([...(role.memoryIds||[]),...ids])];this.bridge.roles.save(role);
      return {assigned:r.copies.length,copies:r.copies.map(x=>({sourceId:x.sourceId,copyId:x.copyId,existing:Boolean(x.existing)})),independentCopies:true};
    });
  }
  summary(runId){
    const r=this.store.memoryReceipt(runId);if(!r)return null;
    const details=this.store.db.prepare('SELECT data FROM run_memory_details WHERE run_id=?').get(runId);
    const data=details?JSON.parse(details.data):{};
    return {status:r.status,label:memoryLabel(r.status),count:JSON.parse(r.ids).length,ms:r.ms,provided:data.provided??null,...(data.errorKind?{errorKind:data.errorKind}:{})};
  }
  receipt(c,runId){
    const target=this.selected(c),run=this.store.run(runId,target.scope);if(!run)throw Error('未找到当前助手的回答');
    const r=this.store.memoryReceipt(runId);return {target,summary:this.summary(runId),ids:r?JSON.parse(r.ids):[]};
  }
  async explain(c,runId){
    const {target,summary,ids}=this.receipt(c,runId),records=[];
    const details=this.store.db.prepare('SELECT data FROM run_memory_details WHERE run_id=?').get(runId),versions=details?JSON.parse(details.data).versions||{}:{};
    // No saved body is returned after an ACL change. Expansion is user-driven,
    // outside the fast inference path, with bounded concurrency and fresh reads.
    for(let at=0;at<ids.length;at+=4){records.push(...await Promise.all(ids.slice(at,at+4).map(async id=>{
      try{const n=await this.node(target,id);return {...this.view(n,target),changed:versions[id]?versions[id]!==hash(n.content):null};}
      catch{return {id,unavailable:true};}
    })));}
    return {runId,summary,records,notice:'这里列出本轮读取并准备提供的记忆；提供不代表模型实际采用。正文按当前权限重新读取，修改后可能与当时不同。'};
  }
  propose(scope,runId,text){
    const body=suggestedMemory(text);if(!body)return;
    this.store.db.prepare("INSERT OR IGNORE INTO memory_suggestions VALUES(?,?,?,?,?,'pending',NULL,?)").run('M'+randomUUID().replaceAll('-','').slice(0,16),scope,runId,body,hash(body),Date.now());
  }
  suggestions(c,roleId){const {scope}=this.target(c,roleId);return this.store.db.prepare("SELECT id,run_id,content,created FROM memory_suggestions WHERE scope=? AND status='pending' ORDER BY created DESC LIMIT 30").all(scope);}
  async review(c,input){
    const target=this.target(c,input.roleId),row=this.store.db.prepare('SELECT * FROM memory_suggestions WHERE scope=? AND id=?').get(target.scope,input.id);
    if(!row)throw Error('没有找到当前助手的记忆建议');
    if(input.action==='dismiss'){if(this.writes.has(target.scope))throw Error('记忆正在保存，请完成后再处理建议');if(row.status==='saved')throw Error('此建议已经保存，需在记忆列表中管理');if(row.status==='pending')this.store.db.prepare("UPDATE memory_suggestions SET status='dismissed' WHERE id=?").run(row.id);return {dismissed:true};}
    if(input.action!=='accept')throw Error('无效建议操作');
    if(row.status==='saved')return {saved:true,id:row.saved_id};if(row.status!=='pending')throw Error('此建议已忽略');
    const result=await this.change(c,{roleId:input.roleId,action:'save',content:row.content,inputId:'suggestion:'+row.id});
    this.store.db.prepare("UPDATE memory_suggestions SET status='saved',saved_id=? WHERE id=?").run(result.id,row.id);return result;
  }
}
