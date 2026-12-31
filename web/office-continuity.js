/* Human management of role working state; never uses role MCP credentials. */
(() => {
  'use strict';
  const {node} = window.MindPondUI;
  const statuses={todo:'待办',doing:'进行中',blocked:'遇到阻塞',waiting:'等待中',done:'已完成',cancelled:'已取消'};
  const summaryFields={goal:'当前目标',progress:'已做到哪里',nextSteps:'接下来做什么',blockers:'阻塞与等待',constraints:'必须遵守的约束'};
  const stamp=value=>new Date(value).toLocaleString();
  function mount({container,role,offices,api,current,notice,confirmAction}){
    const section=node('section');section.className='office-continuity';
    section.append(node('h3','接续工作'),node('p','跟随角色保存，切换聊天后继续使用。任务状态是工作记录，不代表外部验收；历史不会全部加载到新聊天。'));
    const controls=node('div');controls.className='office-continuity-controls';
    const select=node('select');select.setAttribute('aria-label','查看接续工作');
    for(const [value,label] of [['resume','当前工作'],['completed','已完成'],['archived','已封存'],['history','阶段历史']])select.append(new Option(label,value));
    const results=node('div'),feedback=node('p');feedback.setAttribute('role','status');feedback.setAttribute('aria-live','polite');
    let generation=0,next=null,editor=null;
    const officeName=id=>id?'办公室 · '+(offices.find(o=>o.id===id)?.title||id):'角色自己的工作';
    const request=(path,args={})=>api('role/continuity'+path,{roleId:role.id,contextBudgetBytes:32768,...args});
    const act=(label,fn)=>{const b=node('button',label);b.type='button';b.onclick=async()=>{b.disabled=true;try{await fn();}catch(error){if(current())feedback.textContent=error.message;}finally{b.disabled=false;}};return b;};
    const md=value=>window.MindPondUI.markdown(value);
    function sources(items,card){if(!items?.length)return;const d=node('details');d.append(node('summary','来源与版本'));for(const ref of items)d.append(node('p',(ref.kind==='external'?ref.uri:ref.kind+' · '+ref.id)+(ref.revision!==undefined?' · '+ref.revision:'')));card.append(d);}
    function body(record,history=false){
      const box=node('article');box.className='office-continuity-card';
      box.append(node('h4',record.kind==='checkpoint'?officeName(record.officeId):(record.title||'任务')),
        node('p',(record.kind==='task'?(statuses[record.status]||record.status)+' · '+officeName(record.officeId)+' · ':'')+'版本 '+record.revision+' · '+stamp(record.updatedAt)));
      if(record.kind==='task'&&record.status==='done'){
        const count=record.sources?.length??0;
        const verdict=window.MindPondTaskReview?.labels[record.submission?.verification]||'未独立验收';
        const note=node('small','完成记录 · '+verdict+' · '+(count?'附 '+count+' 项来源，请核对版本和适用范围。':'未附来源，请核对实际结果。'));
        note.className='task-submission-note';box.append(note);
      }
      if(record.intake){
        const {origin,goal,claimedAt}=record.intake;
        const state=claimedAt?'领取于 '+stamp(claimedAt):'尚无领取回执';
        box.append(node('p',(origin==='manager'?'用户交办':'角色登记')+' · '+state));
        if(goal){const detail=node('details');detail.append(node('summary','原始目标'),node('p',goal));box.append(detail);}
      }
      if(record.kind==='checkpoint'){
        for(const [key,label] of Object.entries(summaryFields)){const value=record[key];if(!value?.length)continue;box.append(node('strong',label));if(Array.isArray(value)){const list=node('ul');for(const line of value){const item=node('li');item.append(md(line));list.append(item);}box.append(list);}else box.append(md(value));}
        if(record.changesSinceRecordedAt)box.append(node('p','记录后有 '+record.changesSinceRecordedAt.messages+' 条消息变化、'+record.changesSinceRecordedAt.officeRecords+' 条办公室记录。继续前请核对通信与材料。'));
      }else{
        if(!record.intake||!['待领取','已领取'].includes(record.progress))box.append(md(record.progress));
        for(const [key,label] of [['nextSteps','下一步'],['blockers','阻塞与等待']])if(record[key]?.length){box.append(node('strong',label));const list=node('ul');for(const line of record[key]){const item=node('li');item.append(md(line));list.append(item);}box.append(list);}}
      sources(record.sources,box);
      if(!history){const actions=node('div');actions.className='office-continuity-controls';actions.append(act('编辑',()=>edit(record.kind==='checkpoint'?'checkpoint':'task',record)));
        if(record.kind==='task'){
          const info=node('div');
          if(window.MindPondTaskInsights)actions.append(act('任务详情',()=>window.MindPondTaskInsights.open(api,
            {kind:'role',roleId:role.id,taskId:record.id,officeId:record.officeId,expectedUid:record.uid})));
          actions.append(act('分类与验收',()=>window.MindPondTaskDefinition.open(api,
            {kind:'role',roleId:role.id,taskId:record.id,officeId:record.officeId},record.revision,confirmAction)));
          if(record.status==='done')actions.append(act('验收记录',()=>window.MindPondTaskReview.open(api,
            {kind:'role',roleId:role.id,taskId:record.id,officeId:record.officeId},record.revision,
            async state=>{if(current()){if(state.status==='todo')select.value='resume';await load();}},confirmAction)));
          actions.append(act('效能记录',async()=>{
            const ticket=generation;
            const page=(before,entry,recordingRevision)=>api('task-recording/role',{roleId:role.id,taskId:record.id,officeId:record.officeId,before,entry,recordingRevision});
            const data=await page();
            if(!current()||ticket!==generation)return;
            info.replaceChildren();
            window.MindPondTaskRecording.show(info,data,page);
          }));
          box.append(info);
        }
        if(record.kind==='task'&&['done','cancelled'].includes(record.status)&&!record.archivedAt)actions.append(act('封存',async()=>{
          if(!await confirmAction('封存此已结束任务？正文与历史保留，可在“已封存”中恢复。'))return;
          await api('role/continuity/archive',{roleId:role.id,tasks:[{id:record.id,expectedRevision:record.revision}],key:crypto.randomUUID(),reason:'人类在角色接续工作页封存已结束任务'});await load();
        }));
        if(record.archivedAt)actions.append(act('恢复到已完成',async()=>{const previousView=select.value;const {id,title,status,priority,progress,nextSteps,blockers,sources}=record;await api('role/continuity/task',{roleId:role.id,...(record.officeId?{officeId:record.officeId}:{}),task:{id,title,status,priority,progress,nextSteps,blockers,sources,expectedRevision:record.revision},reason:'人类恢复已封存记录',key:crypto.randomUUID()});if(!current())return;if(select.value===previousView)select.value='completed';await load();}));
        box.append(actions);
      }return box;
    }
    function compactCard(info){
      const status={pending:'正在等待压缩完成',expired:'等待已超时',cancelled:'压缩已取消',saved:'已保存',
        explicit:'已有正式交接，优先使用正式交接',unavailable:'本次没有可读摘要',filtered:'疑似包含凭据，已跳过',
        changed:'任务或身份已变化，已跳过',ambiguous:'有多个任务，未自动选择',paused:'有运行控制，已跳过',
        disabled:'任务记录已关闭',restricted:'当前工作范围不可用'};
      const host=source=>source==='opencode'?'OpenCode':'Codex';
      const card=node('article');card.className='office-continuity-card office-compact-card';
      card.append(node('h4','自动接续 · '+(status[info.status]||'未更新')),
        node('p',host(info.lastSource)+' · '+stamp(info.lastEvent)));
      if(info.text){
        const detail=node('details');
        detail.append(node('summary','查看最近可用的摘要'+(info.excerpt?'（节选）':'')+' · '+host(info.source)+' · '+stamp(info.recordedAt)),
          node('p','由客户端压缩生成，未经核实。仅在工作范围仍匹配、没有正式交接时供角色参考。'),
          node('pre',info.text));
        card.append(detail);
      }
      card.append(act('清除自动接续',async()=>{
        if(!await confirmAction('清除这个角色的自动摘要和待接收记录？正式交接和任务将保留。之后的压缩仍会自动记录。'))return;
        if(!current()||select.value!=='resume')return;
        await api('role/continuity/compact-clear',{roleId:role.id,version:info.version});
        if(!current())return;
        notice('已清除自动接续记录');
        if(select.value==='resume')await load();
      }));
      return card;
    }
    async function load(more=false){
      const version=++generation,view=select.value;feedback.textContent='正在读取…';moreButton.hidden=true;if(!more){results.replaceChildren();next=null;}
      let result;try{result=await request(view==='resume'?'':view==='history'?'/history':'/tasks',view==='resume'?{cursor:more?next:undefined}:view==='history'?{beforeSeq:more?next:undefined}:{state:view,cursor:more?next:undefined});}catch(error){if(version===generation&&current()){moreButton.hidden=!next;throw error;}return;}
      if(version!==generation||!current())return;
      feedback.textContent='';next=view==='history'?result.nextBeforeSeq:result.nextCursor;
      const records=view==='resume'?[...result.checkpoints,...result.tasks]:result.records;
      if(view==='resume'&&!more){feedback.textContent='已记录 '+result.recordedCheckpoints+' 份摘要 · '+result.activeTasks+' 个未完成任务 · 待处理消息 '+result.attention.pendingMessages+' · 处理中 '+result.attention.processingMessages;
        if(result.attention.controlRequests.length)feedback.textContent+=' · 有用户运行控制请求，请先核对';}
      if(view==='resume'&&!more){
        let info=result.hostSummary;
        if(info?.more||(!info&&next)){
          // A full page of tasks can leave too little budget for the summary.
          try{info=(await api('role/continuity/compact',{roleId:role.id})).hostSummary;}
          catch{if(version===generation&&current())feedback.textContent+=' · 自动接续读取失败';}
          if(version!==generation||!current())return;
        }
        if(info)results.append(compactCard(info));
      }
      if(!more&&!records.length&&!result.hostSummary)results.append(node('p',view==='resume'?'尚无接续记录。可以先记录目标和下一步；缺失的历史进度需要核对消息与材料。':'此范围暂无记录。'));
      for(const record of records){if(view==='history'){const card=node('details');card.append(node('summary',stamp(record.recordedAt)+' · '+record.reason),body(record.payload,true));results.append(card);}else results.append(body(record));}
      moreButton.hidden=!next;
    }
    function assign(){
      if(editor?.open){editor.focus();return;}
      const d=node('dialog'),form=node('form'),input=node('textarea');
      editor=d;d.className='office-role-dialog task-assignment';
      d.setAttribute('aria-label','交办任务');
      const label=node('label','任务目标'),hint=node('small','仅此角色和管理用户可见。角色下次同步工作时可领取，不会自动启动聊天。办公室协作请使用办公室派单。');
      input.required=true;input.maxLength=2000;input.placeholder='例如：核对本次迁移前后的任务数量，列出差异和验证依据。';
      label.append(input);
      const actions=node('div'),error=node('p'),submit=node('button','确认交办');
      error.setAttribute('role','alert');actions.className='office-continuity-controls';
      submit.className='office-primary';submit.type='submit';
      let saving=false,attempted='';
      const key=crypto.randomUUID();
      const close=async()=>{
        if(!saving&&(!input.value.trim()||await confirmAction('放弃本次交办草稿？')))d.close();
      };
      d.oncancel=e=>{e.preventDefault();void close();};
      d.onclose=()=>{d.remove();if(editor===d)editor=null;};
      actions.append(submit,act('取消',close));
      form.append(label,hint,actions,error);
      form.onsubmit=async event=>{
        event.preventDefault();
        if(saving)return;
        if(!current()){error.textContent='角色详情已关闭，请重新打开。';return;}
        const goal=input.value.trim();
        if(!goal){error.textContent='请填写任务目标。';return;}
        if(attempted&&attempted!==goal){error.textContent='上次提交结果未知。请按原目标重试，或刷新核对后再创建。';return;}
        saving=true;input.disabled=submit.disabled=true;attempted=goal;
        try{
          const result=await api('role/continuity/assign',{roleId:role.id,key,goal});
          d.close();if(!current())return;
          notice('已登记 · '+(statuses[result.status]||result.status)+' · '+result.uid);
          select.value='resume';
          await load().catch(e=>{if(current())feedback.textContent='已交办，刷新失败。'+e.message;});
        }catch(e){
          if(e.status===400)attempted='';
          error.textContent=e.message;
        }finally{saving=false;input.disabled=submit.disabled=false;}
      };
      d.append(node('h2','交办给 '+role.name),form);document.body.append(d);d.showModal();input.focus();
    }
    async function edit(kind,record={}){
      if(editor?.open){editor.focus();return;}
      const d=node('dialog');editor=d;d.className='office-role-dialog';d.append(node('h2',kind==='checkpoint'?'编辑接续摘要':'编辑任务'));
      const form=node('form'),error=node('p');error.setAttribute('role','alert');d.append(form,error);let dirty=false,saving=false;
      const fields={};const field=(key,label,value='',multiline=false)=>{const wrap=node('label',label),input=node(multiline?'textarea':'input');input.value=value;input.name=key;fields[key]=input;wrap.append(input);form.append(wrap);return input;};
      const owner=node('select');owner.append(new Option('角色自己的工作',''),...offices.map(o=>new Option('办公室 · '+o.title,o.id)));if(record.officeId&&!offices.some(o=>o.id===record.officeId))owner.append(new Option('已删除办公室 · '+record.officeId,record.officeId));owner.value=record.officeId||'';owner.disabled=!!record.revision;
      const ownLabel=node('label','工作范围');ownLabel.append(owner);form.append(ownLabel);
      if(kind==='checkpoint')for(const [key,label] of Object.entries(summaryFields))field(key,label+(Array.isArray(record[key])||['nextSteps','blockers','constraints'].includes(key)?'（每行一项）':''),Array.isArray(record[key])?record[key].join('\n'):record[key]||'',true);
      else{
        field('title','任务名称',record.title||'').required=true;
        const status=node('select');for(const [v,label] of Object.entries(statuses))status.append(new Option(label,v));status.value=record.status||'todo';fields.status=status;const statusLabel=node('label','状态');statusLabel.append(status);form.append(statusLabel);
        const priority=field('priority','优先级（0 最低，3 最高）',record.priority??1);priority.type='number';priority.min='0';priority.max='3';priority.required=true;
        field('progress','实际进度与已验证结果',record.progress||'',true).required=true;field('nextSteps','下一步（每行一项）',(record.nextSteps||[]).join('\n'),true);field('blockers','阻塞与等待（每行一项）',(record.blockers||[]).join('\n'),true);
      }
      const evidence=node('details');evidence.append(node('summary','来源引用（可选）'));const source=node('textarea');source.setAttribute('aria-label','来源引用 JSON');source.value=JSON.stringify(record.sources||[],null,2);evidence.append(node('p','填写实际查看过的来源。例：[{"kind":"external","uri":"repo:src/parser.ts","revision":"实际提交 SHA"}]；也支持 memory、message、material 的实际 id。'),source);form.append(evidence);
      field('reason','本次记录或修改的依据','',true).required=true;
      const submit=node('button','保存');submit.type='submit';submit.className='office-primary';const actions=node('div');actions.className='office-continuity-controls';actions.append(submit,act('取消',()=>close()));form.append(actions);
      let key=crypto.randomUUID(),priorPayload='';const taskId=record.id||crypto.randomUUID();
      async function close(){if(saving)return;if(dirty&&!await confirmAction('放弃尚未保存的接续记录修改？'))return;d.close();}
      form.addEventListener('input',()=>dirty=true);form.addEventListener('change',()=>dirty=true);d.addEventListener('cancel',e=>{e.preventDefault();void close();});d.addEventListener('close',()=>{d.remove();if(editor===d)editor=null;});
      form.onsubmit=async event=>{
        event.preventDefault();if(saving||!form.reportValidity())return;if(!current()){error.textContent='角色详情已关闭，请重新打开后再保存。';return;}
        const multiline=key=>fields[key].value.split('\n').map(v=>v.trim()).filter(Boolean),value=key=>fields[key].value.trim();
        let payload,locked=[];try{
          const sources=JSON.parse(source.value||'[]');
          payload=kind==='checkpoint'?{summary:{goal:value('goal'),progress:value('progress'),nextSteps:multiline('nextSteps'),blockers:multiline('blockers'),constraints:multiline('constraints'),sources},expectedRevision:record.revision??0}:{task:{id:taskId,expectedRevision:record.revision??0,title:value('title'),status:fields.status.value,priority:Number(fields.priority.value),progress:value('progress'),nextSteps:multiline('nextSteps'),blockers:multiline('blockers'),sources}};
          payload={roleId:role.id,...(owner.value?{officeId:owner.value}:{}),...payload,reason:value('reason')};
          const fingerprint=JSON.stringify(payload);if(priorPayload&&priorPayload!==fingerprint){error.textContent='上次提交结果不明确。请先刷新核对实际版本，再重新编辑，避免重复提交。';return;}priorPayload=fingerprint;
          saving=true;locked=[...form.querySelectorAll('input,textarea,select,button')].map(control=>[control,control.disabled]);for(const [control] of locked)control.disabled=true;
          await api('role/continuity/'+kind,{...payload,key});dirty=false;d.close();if(current()){notice('接续记录已保存');await load().catch(failure=>{if(current())feedback.textContent='记录已保存，但列表刷新失败：'+failure.message;});}
        }catch(failure){if(failure.status>=400&&failure.status<500){priorPayload='';key=crypto.randomUUID();}error.textContent=failure.message;}finally{saving=false;for(const [control,disabled] of locked)control.disabled=disabled;}
      };
      document.body.append(d);d.showModal();(fields.goal||fields.title).focus();
    }
    const moreButton=act('继续读取',()=>load(true));moreButton.hidden=true;
    const give=act('交办任务',assign);give.className='office-primary';
    if(window.MindPondTaskInsights)controls.append(act('全部任务',()=>window.MindPondTaskInsights.open(api,{roleId:role.id})));
    controls.append(select,act('刷新',()=>load()),give,act('新增摘要',()=>edit('checkpoint')),act('补录任务',()=>edit('task')));
    select.onchange=()=>{void load().catch(error=>{if(current())feedback.textContent=error.message;});};
    section.append(controls,feedback,results,moreButton);container.append(section);
    void load().catch(error=>{if(current())feedback.textContent=error.message;});
  }
  window.MindPondRoleContinuity={mount};
})();

// Shared management-only editor. No per-card fetches or model context overhead.
window.MindPondTaskDefinition=(()=>{
  const {node: make, button} = window.MindPondUI;
  const fields={specialty:'专业',workType:'任务类型',difficulty:'难度',risk:'风险',workload:'工作量',verifiability:'可验证性'};
  const modes={'':'暂不指定',self:'自主',human:'用户',supervisor:'主管',automatic:'自动',independent:'独立',combined:'组合'};
  async function open(api,source,revision,confirmAction){
    const dialog=make('dialog'),heading=make('h2','分类与验收'),status=make('p','加载任务…');
    dialog.className='office-role-dialog task-definition';
    dialog.setAttribute('aria-label','分类与验收');
    let dirty=false,busy=false,searchId=0;
    async function close(){
      if(!busy&&(!dirty||await confirmAction('放弃尚未保存的任务分类和验收设置？')))dialog.close();
    }
    const header=make('header');header.append(heading,button('关闭',close));
    status.setAttribute('role','status');
    dialog.append(header,status);
    dialog.oncancel=e=>{e.preventDefault();void close();};
    dialog.onclose=()=>dialog.remove();
    document.body.append(dialog);dialog.showModal();
    try{
      const data=await api('task-registry/get',{source});
      if(!dialog.open)return;
      const {uid,current,definition}=data;
      if(current.sourceRevision!==revision)throw Error('任务进度已变化，请刷新任务后再编辑。');
      const form=make('form'),grid=make('div'),labels={};
      grid.className='definition-grid';
      const field=(box,title,value='',input=make('input'))=>{
        const label=make('label',title);
        input.setAttribute('aria-label',title);
        if(input.tagName==='INPUT'&&input.type!=='search')input.maxLength=80;
        input.value=value;label.append(input);box.append(label);return input;
      };
      for(const [key,title] of Object.entries(fields)){
        labels[key]=field(grid,title,definition.classification[key]||'');
        labels[key].placeholder='未知可留空';
      }
      const parent=make('select'),search=make('input'),help=make('small');
      search.type='search';search.placeholder='按标题或统一编号搜索';search.maxLength=160;
      const grouping=make('div');grouping.className='definition-grid';
      field(grouping,'查找父任务','',search);field(grouping,'父任务','',parent);
      let selected=definition.parentUid||'',timer;
      parent.onchange=()=>{selected=parent.value;dirty=true;};
      async function choices(id){
        try{
          const page=await api('task-registry/parents',{source,query:search.value});
          if(!dialog.open||id!==searchId)return;
          if(page.uid!==uid||page.revision!==definition.revision)throw Error('任务已变化，请重新打开。');
          const previous=parent.selectedOptions[0]?.textContent;
          parent.replaceChildren(new Option('无父任务',''));
          for(const item of page.options)parent.append(new Option(item.title+' · '+item.uid.slice(-8),item.uid));
          if(selected&&!page.options.some(o=>o.uid===selected))parent.append(new Option(previous||selected,selected));
          parent.value=selected;
          help.textContent=page.hasMore?'显示前 30 项，请细化搜索。':source.kind==='role'?'仅限同一角色、同一工作范围。':'仅限本办公室派单。';
          parent.disabled=false;
        }catch(error){if(id===searchId){help.textContent=error.message;parent.disabled=true;}}
      }
      parent.disabled=true;
      search.oninput=()=>{clearTimeout(timer);const id=++searchId;timer=setTimeout(()=>choices(id),250);};
      dialog.addEventListener('close',()=>clearTimeout(timer));
      const rules=make('div');rules.className='definition-grid';
      const mode=make('select');
      for(const [key,title] of Object.entries(modes))mode.append(new Option(title,key));
      field(rules,'验收方式',definition.acceptance?.mode||'',mode);
      const template=field(rules,'模板名称',definition.acceptance?.template||'');
      const version=field(rules,'模板版本',definition.acceptance?.version||'');
      const spec=make('section');spec.className='task-review-spec';
      const gates=field(spec,'必过项 · 每行一项，最多 8 项',(definition.acceptance?.gates||[]).join('\n'),make('textarea'));
      gates.rows=2;gates.placeholder='例如：并发重试只创建一条记录';
      const dims=make('div');dims.className='review-dimensions';dims.append(make('span','可选评分'));
      const inputs=Object.entries(window.MindPondTaskReview.rubrics).map(([key,[title]])=>{
        const label=make('label'),box=make('input');box.type='checkbox';box.value=key;
        box.checked=definition.acceptance?.dimensions?.includes(key)??false;
        label.append(box,make('span',title));dims.append(label);return box;
      });
      const hint=make('small');spec.append(dims,hint);
      const toggle=()=>{spec.hidden=!mode.value;
        hint.textContent=window.MindPondTaskReview.help[mode.value]||'';
        for(const input of [template,version]){
        input.disabled=!mode.value;input.required=!!mode.value;
      }};
      mode.onchange=toggle;toggle();
      const save=make('button','保存设置');save.type='submit';save.className='office-primary';
      const feedback=make('span');feedback.setAttribute('role','status');
      const actions=make('div');actions.className='office-dialog-actions';actions.append(save,feedback);
      form.append(grid,grouping,help,rules,spec,make('small','保存后从下一次交付生效。修改设置不会改变已交付版本的验收要求。'),actions);
      form.oninput=e=>{if(e.target!==search){dirty=true;feedback.textContent='有未保存的修改';}};
      form.onkeydown=e=>{if(e.target===search&&e.key==='Enter')e.preventDefault();};
      form.onsubmit=async e=>{
        e.preventDefault();if(busy)return;
        const classification={};
        for(const [key,input] of Object.entries(labels))if(input.value.trim())classification[key]=input.value.trim();
        const acceptance=mode.value?{mode:mode.value,template:template.value.trim(),version:version.value.trim()}:null;
        if(acceptance&&(!acceptance.template||!acceptance.version)){feedback.textContent='请填写模板名称和版本。';return;}
        if(acceptance){
          const names=gates.value.split('\n').map(v=>v.trim()).filter(Boolean),dimensions=inputs.filter(i=>i.checked).map(i=>i.value);
          if(names.length>8||new Set(names).size!==names.length||names.some(n=>n.length>80)){
            feedback.textContent='必过项不可重复，每项最多 80 字，限 8 项。';return;
          }
          if(names.length)acceptance.gates=names;
          if(dimensions.length)acceptance.dimensions=dimensions;
        }
        if(parent.disabled){feedback.textContent='请先加载父任务选项。';return;}
        busy=true;form.inert=true;feedback.textContent='保存中…';
        try{
          const result=await api('task-registry/configure',{source,uid,expectedRevision:definition.revision,
            expectedSourceRevision:revision,classification,acceptance,parentUid:selected||null});
          dirty=false;definition.revision=result.definition.revision;clearTimeout(timer);++searchId;
          feedback.textContent='已保存 · 设置版本 '+definition.revision;
        }catch(error){feedback.textContent=error.message;}
        finally{form.inert=false;busy=false;}
      };
      status.textContent=current.title;
      const key=make('code',uid);key.title='统一任务编号';
      dialog.append(key,form);await choices(++searchId);
    }catch(error){status.textContent=error.message;}
  }
  return {open};
})();

window.MindPondTaskReview=(()=>{
  const {node} = window.MindPondUI;
  const labels={accept:'通过',revise:'要求返工',reject:'拒绝',unknown:'未验证'};
  const help={self:'自主交付只记录完成。需要时可另行验收。',human:'由管理用户确认。',supervisor:'由主管或管理用户确认。',
    automatic:'录入自动测试报告和通过数，由用户确认。不会执行脚本。',
    independent:'需要独立核验清单，或由用户注明外部复核记录。',
    combined:'需要用户确认，并附独立核验清单或外部复核记录。'};
  const rubrics={
    quality:['质量','基本不可用','存在明显缺陷','满足需求','边界清晰、易维护','可复用且有回归保护'],
    robustness:['鲁棒性','丢失或重复','异常后残留','约定测试通过','通过超时和故障测试','崩溃恢复后完整性可复核'],
    efficiency:['效率','不能完成','超出预算','满足预算','有实测节省','持续负载下仍有显著节省'],
    documentation:['文档','缺关键说明','步骤有缺漏','可按步骤复现','含排错和边界','第三方已独立复现']
  };
  function fields(plan){
    const box=node('section');box.className='task-review-spec';
    function input(title,tag='input',options=[]){
      const label=node('label',title),field=node(tag);
      for(const [value,text] of options)field.append(new Option(text,value));
      label.append(field);box.append(label);return field;
    }
    if(plan)box.append(node('strong',plan.template+' · v'+plan.version),node('small',help[plan.mode]));
    const gates=(plan?.gates||[]).map(name=>[name,input('必过 · '+name,'select',[['unknown','未验证'],['pass','通过'],['fail','未通过']])]);
    const scores=(plan?.dimensions||[]).map(name=>{
      const [title,...levels]=rubrics[name];
      return [name,input(title,'select',[['','未知 · 不计分'],...levels.map((text,i)=>[i+1,(i+1)+' · '+text])])];
    });
    const evidence=input('证据来源或外部报告版本');evidence.maxLength=600;
    evidence.placeholder='可选 · 外部引用由评价人核对';
    let passed,total;
    if(plan?.mode==='automatic'){
      passed=input('自动测试通过数');total=input('自动测试总数');
      passed.type=total.type='number';passed.min=0;total.min=1;
    }
    function read(verdict){
      const details={};
      if(gates.length)details.gates=gates.map(([name,field])=>({name,result:field.value}));
      if(scores.length)details.ratings=scores.map(([name,field])=>({name,score:field.value?Number(field.value):null}));
      if(evidence.value.trim())details.evidence=evidence.value.trim();
      if(passed&&(passed.value||total.value)){
        if(!passed.value||!total.value||+passed.value>+total.value||!details.evidence)throw Error('请核对测试数量并填写报告来源。');
        details.checks={passed:+passed.value,total:+total.value};
      }
      if(verdict==='accept'){
        if(gates.some(([,field])=>field.value!=='pass'))throw Error('全部必过项验证通过后才能通过验收。');
        if(passed&&(!details.checks||+passed.value!==+total.value))throw Error('请先确认全部自动测试通过。');
      }
      return details;
    }
    return {box,read};
  }
  async function open(api,source,revision,refresh,confirmAction){
    const dialog=node('dialog'),header=node('header'),close=node('button','关闭'),message=node('p','正在读取…');
    dialog.className='office-role-dialog task-definition task-review';dialog.setAttribute('aria-label','验收记录');
    message.setAttribute('role','status');header.append(node('h2','验收记录'),close);
    let busy=false,dirty=false;
    close.onclick=async()=>{if(!busy&&(!dirty||await confirmAction('放弃本次评价？')))dialog.close();};
    dialog.oncancel=e=>{e.preventDefault();close.click();};dialog.onclose=()=>dialog.remove();
    dialog.append(header,message);document.body.append(dialog);dialog.showModal();
    try{
      const data=await api('task-registry/assessment',{source});
      if(!dialog.open)return;
      if(data.sourceRevision!==revision)throw Error('任务已变化，请刷新后再验收。');
      const {current,history,uid}=data;
      if(!current){message.textContent='这条完成记录没有交付快照，无法追溯验收。';return;}
      const result=value=>value==null?'未知':value?'通过':'未通过';
      message.textContent='交付 v'+current.version+' · 首次 '+result(data.firstPassed)+' · 最终 '+result(data.finalPassed);
      const log=node('details');log.append(node('summary','最近的评价 · '+history.length));
      for(const item of history){
        const {details:d}=item;
        const line=node('article');
        line.append(node('strong','交付 v'+item.version+' / 评价 '+item.revision+' · '+labels[item.verdict]),
          node('small',(d.source==='manager'?'用户':'主管')+' · '+new Date(item.at).toLocaleString()));
        for(const text of [d.note,d.evidence&&'外部引用 · '+d.evidence,d.packetId&&'核验清单 · '+d.packetId,
          d.auditOverride&&'用户明确跳过核验',d.checks&&'测试通过 '+d.checks.passed+'/'+d.checks.total,
          ...(d.gates||[]).map(g=>g.name+' · '+({pass:'通过',fail:'未通过',unknown:'未验证'})[g.result]),
          ...(d.ratings||[]).map(r=>rubrics[r.name][0]+' · '+(r.score??'未知'))])if(text)line.append(node('div',text));
        log.append(line);
      }
      if(history.length){log.open=true;dialog.append(log);}
      if(data.archived||data.status!=='done')return;
      const form=node('form'),components=fields(current.plan),note=node('textarea'),feedback=node('span'),actions=node('div');
      const title=current.reviewRevision?'纠正评价 · 保留原记录':'评价本次交付';
      const caption=node('label',current.reviewRevision?'纠正原因':'说明 · 返工时将发给执行角色');
      note.rows=2;note.maxLength=900;caption.append(note);feedback.setAttribute('role','status');
      actions.className='office-dialog-actions';form.append(node('strong',title),components.box,caption,feedback,actions);
      for(const [value,text] of Object.entries(labels)){
        if(value==='revise'&&source.kind==='guided')continue;
        const b=node('button',value==='accept'?'满意 · 通过':text);b.value=value;b.type='submit';
        if(value==='accept')b.className='office-primary';actions.append(b);
      }
      let key,prior;
      form.oninput=()=>{dirty=true;feedback.textContent='';};
      form.onsubmit=async e=>{
        e.preventDefault();if(busy||!e.submitter)return;
        const verdict=e.submitter.value;
        if((current.reviewRevision||verdict!=='accept')&&!note.value.trim()){feedback.textContent='请说明原因。';note.focus();return;}
        busy=true;form.inert=true;
        try{
          const payload={uid,version:current.version,expectedSourceRevision:revision,expectedReviewRevision:current.reviewRevision,
            verdict,note:note.value.trim(),details:components.read(verdict)};
          const signature=JSON.stringify(payload);if(signature!==prior){prior=signature;key=crypto.randomUUID();}
          const state=await api('task-registry/assessment',{source,decision:{...payload,key}});
          dirty=false;dialog.close();await refresh(state);
        }catch(error){feedback.textContent=error.message;}
        finally{busy=false;form.inert=false;}
      };
      dialog.append(form);
    }catch(error){message.textContent=error.message;}
  }
  return {fields,open,labels,help,rubrics};
})();
