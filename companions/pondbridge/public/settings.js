export function bindSettings({document:doc,fetcher=fetch,getState,openRole,closeConsole=()=>{},refresh=async()=>{},wait=ms=>new Promise(r=>setTimeout(r,ms))}){
  const $=id=>doc.querySelector('#'+id);let current=null,saving=false,butlerCurrent=null,collaborationCurrent=null,runnerCurrent=null;
  async function loadCollaboration(){
    if(!$('collaboration-enabled'))return;
    collaborationCurrent=null;$('collaboration-save').disabled=true;
    try{
      const r=await fetcher('./api/settings/collaboration'),data=await r.json();if(!r.ok)throw Error(data.error||'读取协作设置失败');collaborationCurrent=data;
      const select=$('collaboration-supervisor');select.replaceChildren();
      for(const role of [{id:'',name:'请选择主管'},{id:'butler',name:'管家'},...(getState()?.roles||[]).filter(r=>!r.desktop&&r.status==='active')]){const option=doc.createElement('option');option.value=role.id;option.textContent=role.name;select.append(option);}
      select.value=data.supervisorRoleId||'';$('collaboration-enabled').checked=data.enabled===true;$('collaboration-timeout').value=String(data.timeoutSeconds||120);
      $('collaboration-status').textContent='';$('collaboration-jobs').textContent=(data.jobs||[]).slice(0,6).map(j=>`${j.jobId} · ${j.status}\n${j.task}\n${j.worktree||j.error||'正在准备'}`).join('\n\n')||'暂无派工记录。';
      $('collaboration-save').disabled=false;
    }catch(error){$('collaboration-status').textContent=error.message;}
  }
  async function runnerRequest(body){
    const response=await fetcher('./api/settings/office-runner',body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
    const data=await response.json();
    if(!response.ok)throw Error(data.error||'读取审查接单失败');
    return data;
  }
  function addRunnerRoute(route={}){
    const row=doc.createElement('div'),office=doc.createElement('input'),role=doc.createElement('select');
    office.value=route.officeId??'';office.maxLength=160;office.placeholder='办公室编号';office.setAttribute('aria-label','办公室编号');
    role.setAttribute('aria-label','PondBridge 负责人');
    const options=[{id:'',name:'选择负责人'},...runnerCurrent.roles];
    if(route.roleId&&!options.some(option=>option.id===route.roleId))options.push({id:route.roleId,name:'原角色已不可用'});
    for(const {id,name} of options){
      const option=doc.createElement('option');option.value=id;option.textContent=name;role.append(option);
    }
    role.value=route.roleId??'';
    const remove=doc.createElement('button');remove.type='button';remove.textContent='移除';
    remove.onclick=()=>row.remove();row.append(office,role,remove);$('office-runner-routes').append(row);
  }
  function renderRunnerJobs(data){
    const box=$('office-runner-jobs');box.replaceChildren();
    const display={claiming:'正在领取',preparing:'正在读取材料',running:'模型审查中',receipt_pending:'报告已保存在本机，待确认交付',
      submitted:'已交付',interrupted:'执行中断，待核对',stopped:'已停止',failed:'执行失败'};
    const reasons={engine_failed:'模型执行失败',writer_busy:'原会话已有写入者',scope_changed:'任务权限变化',source_unavailable:'冻结快照不可读或校验失败',interrupted:'执行中断',timed_out:'超过执行时限',stop_unconfirmed:'宿主未确认模型回合已停止'};
    for(const error of data.pollErrors){
      const note=doc.createElement('p'),role=data.roles.find(entry=>entry.id===error.roleId);
      note.textContent=(role?.name??error.roleId)+' · '+error.officeId+' · '+error.reason;box.append(note);
    }
    for(const job of data.jobs){
      const row=doc.createElement('div'),text=doc.createElement('p');
      text.textContent=[job.officeId,job.taskId,display[job.state],reasons[job.failure]].filter(Boolean).join(' · ');row.append(text);
      const operation=job.state==='receipt_pending'?'retry_receipt':['claiming','preparing','running'].includes(job.state)?'stop':null;
      if(operation){
        const action=doc.createElement('button');action.type='button';
        action.textContent=operation==='stop'?'停止审查':'重试交付';
        action.onclick=async()=>{
          action.disabled=true;
          try{
            await runnerRequest({action:operation,id:job.id});
            $('office-runner-status').textContent=operation==='stop'?'已请求停止。':'交付已确认。';
            renderRunnerJobs(await runnerRequest());
          }catch(error){$('office-runner-status').textContent=error.message;}
          finally{action.disabled=false;}
        };row.append(action);
      }
      box.append(row);
    }
    if(!data.jobs.length&&!data.pollErrors.length)box.textContent='暂无接单记录。';
  }
  async function loadRunner(){
    if(!$('office-runner-enabled'))return;
    runnerCurrent=null;$('office-runner-save').disabled=true;
    try{
      runnerCurrent=await runnerRequest();
      $('office-runner-enabled').checked=runnerCurrent.enabled;
      $('office-runner-timeout').value=runnerCurrent.timeoutSeconds;
      $('office-runner-concurrency').value=runnerCurrent.maxConcurrent;
      $('office-runner-routes').replaceChildren();
      for(const route of runnerCurrent.routes)addRunnerRoute(route);
      renderRunnerJobs(runnerCurrent);
      $('office-runner-status').textContent='';
      $('office-runner-save').disabled=false;
    }catch(error){$('office-runner-status').textContent=error.message;}
  }
  $('office-runner-add')?.addEventListener('click',()=>{
    if(runnerCurrent&&$('office-runner-routes').children.length<12)addRunnerRoute();
  });
  $('office-runner-refresh')?.addEventListener('click',async()=>{
    try{renderRunnerJobs(await runnerRequest());}catch(error){$('office-runner-status').textContent=error.message;}
  });
  $('office-runner-save')?.addEventListener('click',async()=>{
    if(!runnerCurrent)return;
    const button=$('office-runner-save');button.disabled=true;
    try{
      runnerCurrent=await runnerRequest({enabled:$('office-runner-enabled').checked,
        routes:[...$('office-runner-routes').children].map(({children:[office,role]})=>({officeId:office.value.trim(),roleId:role.value})),
        timeoutSeconds:Number($('office-runner-timeout').value),maxConcurrent:Number($('office-runner-concurrency').value),
        expectedRevision:runnerCurrent.revision});
      renderRunnerJobs(runnerCurrent);
      $('office-runner-status').textContent=runnerCurrent.enabled?'已保存接单范围。':'已关闭接单，已请求停止运行中的审查。';
    }catch(error){$('office-runner-status').textContent=error.message;}
    finally{button.disabled=false;}
  });
  async function officeRequest(body){
    const r=await fetcher('./api/settings/collaboration-connections',body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
    const data=await r.json();if(!r.ok)throw Error(data.error||'Office 连接操作失败');return data;
  }
  async function loadOffice(){
    const data=await officeRequest();
    for(const [id,items] of [['collaboration-office-role',(data.roles||[]).map(r=>({id:r.id,label:r.name+' · '+(r.host||'Office')}))],['collaboration-office-grant',(data.connections||[]).filter(g=>!g.revoked&&g.expires>Date.now()).map(g=>({id:g.id,label:g.name+' · '+g.id}))]]){
      const select=$(id);select.replaceChildren();const placeholder=doc.createElement('option');placeholder.value='';placeholder.textContent='请选择';select.append(placeholder);
      for(const item of items){const option=doc.createElement('option');option.value=item.id;option.textContent=item.label;select.append(option);}select.value='';
    }
    $('collaboration-office-issue').disabled=!(data.roles||[]).length;
    $('collaboration-office-revoke').disabled=!(data.connections||[]).some(g=>!g.revoked&&g.expires>Date.now());
  }
  $('collaboration-office-load')?.addEventListener('click',async()=>{
    $('collaboration-office-status').textContent='正在核对 Office 绑定…';
    try{await loadOffice();$('collaboration-office-status').textContent='已读取。连接只开放派工工具；工作员按主管的主机权限执行，不开放 MindPond 记忆接口。';}catch(e){$('collaboration-office-status').textContent=e.message;}
  });
  $('collaboration-office-issue')?.addEventListener('click',async()=>{
    const button=$('collaboration-office-issue');button.disabled=true;$('collaboration-office-config').value='';
    try{
      if(!collaborationCurrent)throw Error('请先读取并保存协作设置');
      const data=await officeRequest({action:'issue',officeRoleId:$('collaboration-office-role').value,expectedRevision:collaborationCurrent.revision});
      const url=new URL('./'+data.endpoint,doc.baseURI).href;
      $('collaboration-office-config').value=JSON.stringify({mcpServers:{pondbridge_work:{url,headers:{Authorization:'Bearer '+data.token}}}},null,2);
      $('collaboration-office-status').textContent='已生成，仅本次显示。请保存到所选角色的宿主配置；7天后过期。'+(collaborationCurrent.enabled?'':'全局协作当前关闭，开启后才能派工。');
      await loadOffice();
    }catch(e){$('collaboration-office-status').textContent=e.message;}finally{button.disabled=false;}
  });
  $('collaboration-office-revoke')?.addEventListener('click',async()=>{
    const button=$('collaboration-office-revoke');button.disabled=true;
    try{await officeRequest({action:'revoke',id:$('collaboration-office-grant').value});$('collaboration-office-config').value='';await loadOffice();$('collaboration-office-status').textContent='连接已撤销，已请求停止它的工作员。';}catch(e){$('collaboration-office-status').textContent=e.message;}finally{button.disabled=false;}
  });
  async function request(body){const response=await fetcher('./api/settings/default-provider',body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const data=await response.json();if(!response.ok)throw Error(data.error||`HTTP ${response.status}`);return data;}
  function render(data){current=data;$('default-provider-info').textContent=`${data.provider} · ${data.modelId}\n${data.baseURL}`;$('default-key').placeholder=data.keyConfigured?'已配置。输入新的 API Key 替换':'请输入 Ark Agent Plan API Key';$('default-key-save').disabled=saving||!data.available||data.restarting;$('default-key').disabled=saving||!data.available||data.restarting;if(data.error)$('default-key-status').textContent=data.error;else if(!data.available)$('default-key-status').textContent='当前启动方式暂不支持页面自动重连。';}
  function roles(){const list=(getState()?.roles||[]).filter(role=>role.engine==='opencode'),select=$('settings-role');select.replaceChildren();for(const role of list){const option=doc.createElement('option');option.value=role.id;option.textContent=role.name;select.append(option);}select.value=list.some(r=>r.id===getState()?.role?.id)?getState().role.id:list[0]?.id||'';$('settings-role-edit').disabled=!list.length;$('settings-role-note').textContent=list.length?'选择角色后，可单独修改它的 Provider、接口地址、模型和 API Key。':'先创建一个 OpenCode 角色，即可为它单独设置服务商和 Key。';}
  async function open(){
    closeConsole(false);$('settings-key-dialog').showModal();roles();if($('collaboration-office-config'))$('collaboration-office-config').value='';
    await Promise.all([loadCollaboration(),loadRunner()]);
    if($('butler-execution-mode')){try{const r=await fetcher('./api/settings/butler-execution');const data=await r.json();if(!r.ok)throw Error(data.error);butlerCurrent=data;$('butler-execution-mode').value=data.executionMode;$('butler-execution-status').textContent='';}catch(error){$('butler-execution-status').textContent=error.message;}}
    $('default-key').value='';$('default-key-status').textContent='正在读取默认服务设置…';$('default-key-save').disabled=true;
    try{const data=await request();render(data);if(!data.error&&data.available)$('default-key-status').textContent='Key 不回显。直接粘贴新 Key 后保存。';}
    catch(error){$('default-key-status').textContent=error.message;}
  }
  $('butler-execution-save')?.addEventListener('click',async()=>{
    if(!butlerCurrent)return;
    const button=$('butler-execution-save');button.disabled=true;
    try{const r=await fetcher('./api/settings/butler-execution',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({executionMode:$('butler-execution-mode').value,expectedRevision:butlerCurrent.revision})});const data=await r.json();if(!r.ok)throw Error(data.error);butlerCurrent=data;$('butler-execution-status').textContent='已保存，QQ 和网页下一条消息生效。';await refresh();}catch(error){$('butler-execution-status').textContent=error.message;}finally{button.disabled=false;}
  });
  $('collaboration-save')?.addEventListener('click',async()=>{
    if(!collaborationCurrent)return;const button=$('collaboration-save');button.disabled=true;
    try{
      const r=await fetcher('./api/settings/collaboration',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({enabled:$('collaboration-enabled').checked,supervisorRoleId:$('collaboration-supervisor').value,timeoutSeconds:Number($('collaboration-timeout').value),expectedRevision:collaborationCurrent.revision})});
      const data=await r.json();if(!r.ok)throw Error(data.error||'保存失败');collaborationCurrent=data;$('collaboration-status').textContent=data.enabled?'已开启。当前指定主管的下一条消息可使用独立工作员。':'已关闭，正在执行的工作员已请求停止；已有改动和记录保留。';await refresh();
    }catch(error){$('collaboration-status').textContent=error.message;}finally{button.disabled=false;}
  });
  $('settings-open').addEventListener('click',()=>void open());
  $('settings-close').addEventListener('click',()=>$('settings-key-dialog').close());
  $('settings-key-dialog').addEventListener('close',()=>{$('default-key').value='';if($('collaboration-office-config'))$('collaboration-office-config').value='';});
  $('settings-role-edit').addEventListener('click',()=>{const role=getState()?.roles?.find(role=>role.id===$('settings-role').value&&role.engine==='opencode');if(!role)return;$('settings-key-dialog').close();openRole(role);});
  $('default-key-save').addEventListener('click',async()=>{
    if(saving||!current)return;const key=$('default-key').value.trim();if(!key){$('default-key-status').textContent='请粘贴新的 API Key。已有 Key 不会显示在这里。';return;}
    saving=true;$('default-key-save').disabled=true;$('default-key').disabled=true;$('default-key-status').textContent='正在保存默认 Key…';
    try{
      const saved=await request({apiKey:key,expectedRevision:current.revision});$('default-key').value='';
      if(!saved.changed){render(saved);$('default-key-status').textContent='当前已经使用这把 Key，无需重复修改。';return;}
      $('default-key-status').textContent='Key 已保存，服务正在重新连接…';
      let connected=false;
      for(let attempt=0;attempt<30;attempt++){
        await wait(1000);try{const data=await request();if(data.error)throw Error(data.error);if(data.revision>=saved.revision&&!data.restarting){render(data);connected=true;break;}}catch{}
      }
      if(connected){$('default-key-status').textContent='默认 API Key 已更新，服务已重新连接。下一条 QQ 或网页消息即可使用。';await refresh();}
      else $('default-key-status').textContent='Key 已保存，尚未确认重新连接。稍后重新打开设置查看状态，请勿重复提交。';
    }catch(error){$('default-key-status').textContent=error.message;}
    finally{saving=false;$('default-key-save').disabled=!current?.available||Boolean(current?.restarting);$('default-key').disabled=$('default-key-save').disabled;}
  });
  return {open};
}
