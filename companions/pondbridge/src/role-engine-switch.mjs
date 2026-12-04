const usable=['opencode','codex'];
const matches=(profile,r)=>profile.connection?.connectorId==='pondbridge-'+r.engine&&profile.connection?.chat?.id===r.session;
export class RoleEngineSwitch{
  constructor(roles){this.roles=roles;this.store=roles.store;this.office=roles.office;this.bridge=roles.bridge;}
  async profile(r){
    const state=await this.office.admin('/api/office-admin/role/state');
    const profile=state.roles?.find(p=>p.id===r.mindpondId);
    if(!profile)throw Error('MindPond 找不到这个角色');return profile;
  }
  async verify(r){
    const badge=await this.office.call(r,'role_sync');
    if(badge.identity?.roleId!==r.mindpondId||badge.identity?.chat?.id!==r.session)throw Error('MindPond 角色与新会话身份未核对成功');
    const memory=await this.office.call(r,'memory_identity',{},'memory');
    if(memory.owner?.kind!=='agent'||memory.owner.id!==r.mindpondId)throw Error('MindPond 记忆归属未核对成功');
  }
  guard(r){const roles=this.roles;
    if(r.desktop)throw Error('此角色接续现有 Codex 桌面会话，不支持更换引擎');
    if(this.bridge.collaboration?.busy(r.id)||roles.locks.has(r.id)||roles.provisioning.has(r.id)||this.bridge.active.has('role:'+r.id)||[...(this.bridge.attachments?.pending?.values()||[])].some(p=>p.scope==='role:'+r.id))throw Error('角色有任务或附件正在处理，请等待完成后再切换');
  }
  save(r,target){
    const {engineSwitch,...clean}=r;
    const next={...clean,...(target?{...target,modelRevision:(r.modelRevision||0)+1,modelUpdated:Date.now()}:{}),status:'active',error:''};
    this.store.db.exec('BEGIN IMMEDIATE');try{this.roles.save(next);this.roles.bind(next);this.store.db.exec('COMMIT');}catch(e){this.store.db.exec('ROLLBACK');throw e;}
    return this.roles.public(next);
  }
  async switch(c,id,engine,model,revision){
    this.roles.require(c);const r=this.roles.resolve(id);this.guard(r);
    if(r.engineSwitch)throw Error('上次切换尚未核对，请先检查切换状态');
    if(!usable.includes(engine)||!this.bridge.engines[engine])throw Error('请选择 OpenCode 或 Codex');
    if(r.status!=='active'||!r.session||!r.mindpondId)throw Error('请先恢复角色，再更换引擎');
    if(!Number.isInteger(revision)||revision!==(r.modelRevision||0))throw Error('引擎或模型已更新，请刷新后重试');
    if(model!==undefined&&(typeof model!=='string'||model.length>200))throw Error('请选择有效模型');
    if(engine===r.engine)return {role:model===undefined||model===r.model?this.roles.public(r):await this.roles.configureModel(c,r.id,model,revision),changed:false};
    this.roles.locks.add(r.id);
    try{
      const before=await this.profile(r);
      if(!matches(before,r)||!before.connection.chatRef)throw Error('原会话绑定未确认，请先检查角色连接');
      if(before.hasMemoryCredential)throw Error('角色另有独立 MindPond 记忆凭据，切换会撤销该凭据；请先在 MindPond 处理该连接');
      const prev=this.store.binding('role:'+r.id,engine),adapter=this.roles.adapter({...r,engine}),models=await this.roles.models(engine,r.id);
      const choice=model===undefined?(models.includes(prev?.model)?prev.model:adapter.model||''):(model||adapter.model||'');
      if(choice&&!models.includes(choice))throw Error('模型不在目标引擎目录中，请刷新列表');
      const tools=engine==='codex'?this.bridge.roleTools?.capabilities(r):undefined;
      const session=await adapter.prepareRoleSwitch({session:prev?.session,model:choice,tools});
      const target={engine,model:choice,session};
      const sync=await this.office.call({...r,...target},'role_sync');
      const request=sync.activation;
      if(sync.identity?.roleId||request?.state!=='pending'||request.chat?.id!==session||!request.id)throw Error('目标会话未取得可用的角色接续请求');
      const pending={...r,status:'switching',engineSwitch:{target,oldRuntime:before.connection.chatRef},error:''};
      this.roles.save(pending); // Durable fence before the remote mutation.
      try{
        const ack=await this.office.admin('/api/office-admin/role/activate',{requestId:request.id,roleId:r.mindpondId,expectedRevision:before.revision});
        if(ack.roleId!==r.mindpondId||ack.activated!==true)throw Error('MindPond 未确认切换');
        await this.verify({...r,...target});
        return {role:this.save(pending,target),changed:true,reused:Boolean(prev?.session)};
      }catch(e){
        // A lost response may still have applied. Reconcile before unlocking.
        try{const result=await this.reconcile(pending,{rollback:true});if(result.changed)return result;}
        catch{throw Error('切换结果尚未确认，角色已暂缓接单。请点“检查切换状态”或用 /role recover '+r.name);}
        throw Error('切换未完成，已保留原引擎。'+e.message);
      }
    }finally{this.roles.locks.delete(r.id);}
  }
  async reconcile(r,{rollback=false}={}){
    const target=r.engineSwitch.target,profile=await this.profile(r);
    if(matches(profile,r))return {role:this.save(r),changed:false};
    if(!matches(profile,target))throw Error('MindPond 绑定与两边的会话都不一致，请检查角色连接');
    try{await this.verify({...r,...target});const reused=this.store.binding('role:'+r.id,target.engine)?.session===target.session;return {role:this.save(r,target),changed:true,reused};}
    catch(e){
      if(!rollback)throw e;
      await this.office.admin('/api/office-admin/role/connect',{roleId:r.mindpondId,expectedRevision:profile.revision,targetRuntimeId:r.engineSwitch.oldRuntime});
      if(!matches(await this.profile(r),r))throw Error('原引擎绑定恢复未确认');
      await this.verify(r);return {role:this.save(r),changed:false};
    }
  }
  async recover(r){
    this.guard(r);if(!r.engineSwitch)return {role:this.roles.public(r),changed:false};
    this.roles.locks.add(r.id);try{return await this.reconcile(r,{rollback:true});}
    catch{throw Error('切换尚未核对成功，角色暂缓接单；待 MindPond 可用后再检查');}
    finally{this.roles.locks.delete(r.id);}
  }
  async recoverPending(){for(const r of this.roles.all().filter(r=>r.engineSwitch))try{await this.recover(r);}catch{console.error('角色引擎切换待核对；可在管理页检查。');}}
}
