'use strict';

// Navigation only. The editor and the server still own the plan and the lease.
window.MindPondOrganization = ({$, state, text, button, chosen, when, placementLabel, show, inspectOrganizationRequest, openMemory, dimensionLabel, invalidatePreview}) => {
  const methods = {
    keep: ['内容仍适用时，保留正文并标记已复查。', '这次核对了什么？', '例如，核对了当前版本，离线打包步骤仍适用。'],
    defer: ['证据不足时，可以保留原文，等条件明确后再处理。', '还缺少什么依据？', '例如，等新版部署清单发布后再核对。'],
    associate: ['让两条记忆互相带出，保留各自正文。可以跨分类、跨类型。', '为什么需要一起回忆？', '例如，一条是配置步骤，另一条说明它在哪些机器上会失败。'],
    reclassify: ['只勾选需要移动的入口。选一个新范围、新类型，或同时选择两项。', '为什么要迁移或归并？', '例如，旧目录与当前项目指向同一套构建工具。'],
    consolidate: ['把同范围、同类型的多条记忆整合到一篇。核对来源，保留差异、版本和例外。', '保留了哪些信息？', '逐一说明原文的关键信息如何体现在新正文中。'],
    synthesize: ['从至少两条同类来源中提炼认识。保留原件，为每条来源注明依据。', '画像依据', '说明不同来源如何支撑结论，哪里仍有分歧。'],
    add_dimensions: ['选择一条记忆和要增加的维度。原文和已有维度保留。', '为什么需要新维度？', '例如，除了项目背景，这条还说明工具运行的环境限制。'],
    discard: ['先确认没有可复用的信息。只清理分类时请选择迁移。', '为什么可以永久删除？', '说明已核实的内容和可以删除的依据。'],
    suggest_episode: ['选取一件事的原件，标注每份原件的作用和引文。经历提议还需单独审核。']
  };
  const steps = [...$('orgSteps').children];
  const manualHelp = $('orgAssistHint').textContent;
  let drafting = false;
  let assistant = null;
  let destination = '';
  let origin = '';
  let leaseTimer;
  let selectedOwner = '';
  // Pin only a column that fits. Expanded sources and long forms must remain
  // fully reachable with the workspace scrollbar.
  let measureLayout;
  if(typeof ResizeObserver==='function'){
    const viewport=$('memoryWorkspace');
    const columns=[...$('orgEditor').querySelectorAll(':scope > .split > div')];
    measureLayout=()=>{
      const available=viewport.clientHeight-32;
      const fits=columns.map(column=>column.offsetHeight>0&&column.offsetHeight<=available);
      const bodies=[...$('orgSources').querySelectorAll('.source')];
      const clipped=bodies.map(n=>n.clientHeight>0&&n.scrollHeight>n.clientHeight);
      columns.forEach((column,i)=>column.classList.toggle('org-fits',fits[i]));
      // Only overflowing originals need a tab stop for keyboard scrolling.
      bodies.forEach((node,i)=>{
        if(clipped[i]){
          node.tabIndex=0;
          node.setAttribute('role','group');
          node.setAttribute('aria-label','来源 '+(i+1)+' 原文');
        }else{
          for(const key of ['tabindex','role','aria-label'])node.removeAttribute(key);
        }
      });
    };
    const measure=new ResizeObserver(measureLayout);
    for(const node of [viewport,...columns])measure.observe(node);
  }
  function visit(id) {
    if (state.view !== 'organize') return;
    if (id === 'orgFlow') {
      // Keep the page title and batch controls together, even after a long scroll.
      $('orgFlow').focus({preventScroll:true});
      $('orgFlow').closest('main').scrollTop=0;
      return;
    }
    const node = $(id);
    node.focus({preventScroll:true});
    node.scrollIntoView({block:'start'});
  }
  function progress(step) {
    for (const [i,node] of steps.entries()) {
      if (i+1 === step) node.setAttribute('aria-current','step');
      else node.removeAttribute('aria-current');
      node.classList.toggle('org-done',i+1 < step);
      node.firstElementChild.textContent = i+1 < step ? '✓' : String(i+1);
    }
    $('orgChoose').hidden = !!state.task;
    $('orgBatchBar').hidden = !state.task;
    $('orgApproval').hidden = !state.plan;
  }
  function selectionIssue(kind, ids) {
    const target = kind === 'synthesize' ? $('profileTarget').value : '';
    const n = ids.filter(id=>id!==target).length;
    if (!n) return kind === 'reclassify' ? '请先勾选要迁移的来源。' : '请先勾选要处理的来源。';
    if (kind === 'associate' && n!==2) return '建立关联需要恰好两条来源。';
    if (kind === 'add_dimensions' && n!==1) return '补充维度时，请只勾选一条来源。';
    if (kind === 'consolidate' || kind === 'synthesize') {
      if (n < 2) return '请至少勾选两条来源。'+(target ? '目标画像不计入来源。' : '');
      const placements = new Set(state.task.job.members.map(m=>m.membership)
        .filter(m=>m.id===target || ids.includes(m.id)).map(m=>JSON.stringify([m.spaceId,m.memoryType])));
      if (placements.size>1) return '来源的范围或类型不同。可以直接建立关联，或先迁移到同一分类。';
    }
    if (kind === 'suggest_episode' && n>12) return '一次经历最多勾选 12 份来源。';
    return '';
  }
  function missing(kind) {
    const blank = id=>!$(id).value.trim();
    if (kind === 'reclassify' && blank('targetSpace') && blank('targetType')) return '选择要迁入的范围或归并到的类型。';
    if (kind === 'add_dimensions' && !$('extraDimensions').querySelector('input:checked')) return '勾选要增加的维度。';
    if (kind === 'associate' && blank('orgContext')) return '写明适用场景、限制和例外。';
    if (kind === 'associate' && (blank('orgWeight') || +$('orgWeight').value<0 || +$('orgWeight').value>1)) return '请填写 0 到 1 之间的关联权重。';
    if (['consolidate','synthesize'].includes(kind) && blank('orgContent')) return '填入整理后的完整正文。';
    if (kind === 'synthesize') {
      if (blank('profileTitle') || blank('profileCoverage')) return '填写标题和实际覆盖范围。';
      if ([...$('profileSupports').querySelectorAll('textarea')].some(t=>!t.value.trim())) return '为每条来源填写认识和成立条件。';
    }
    if (kind === 'suggest_episode') return '';
    return blank('orgReason') ? '填写整理说明后即可预览。' : '';
  }
  function route(label, id, help) {
    destination = id;
    $('orgJump').textContent = label;
    $('orgNext').textContent = help;
  }
  function update() {
    if (!state.task) return;
    const {job} = state.task;
    const kind = $('opKind').value, ids = chosen();
    const assigned = assistant?.jobId === job.id;
    const paged = !!job.pageSizeChars;
    const reading = paged && !$('readOrgPage').disabled && !assigned;
    const delegated = paged && assigned && !assistant.hasPlan;
    const issue = selectionIssue(kind, ids);
    progress(state.plan ? 4 : reading || !drafting && !assigned ? 2 : 3);
    $('orgCount').textContent = '已选 '+ids.length+' / '+job.members.length;
    const [method, title, example] = methods[kind];
    $('orgMethod').textContent = method;
    $('orgReasonLabel').textContent = title || '整理说明';
    $('orgReason').placeholder = example || '';
    $('orgReadHint').textContent = job.classificationReview
      ? '逐条核对当前分类，只勾选要移动或清理的入口。'
      : '核对原文、适用条件和例外。手动整理只处理勾选项，辅助整理使用整批材料。';
    const note = reading ? '先逐页阅读并确认最后一页。' :
      delegated ? '等待整理角色交稿，刷新状态后取回方案。' :
      issue || missing(kind);
    const hint=note || '预览只检查方案，不会写入记忆。';
    if ($('orgNeeds').textContent!==hint) $('orgNeeds').textContent=hint;
    $('previewPlan').disabled = !!note;
    $('orgToPlan').disabled = !!(reading || delegated);
    if (state.plan) route('查看预览','orgApprovalTitle','请核对将要应用的方案。改动后需要重新预览。');
    else if (assigned) {
      if (assistant.sourceRequest) route('核对申请','orgRole','整理角色申请了补充材料。请核实用途和范围。');
      else if (assistant.hasPlan) route('去取回方案','orgRole','整理角色已交稿，请取回并核对变更。');
      else route('查看进度','orgRole','已派给整理角色。请在指定聊天中处理，再刷新状态。');
    } else if (reading) route('去阅读材料','orgReading','先逐页核对完整材料，读完后确认最后一页。');
    else if (drafting) route('继续拟定','orgEditHeading','根据已选来源填写方案，先预览，再决定是否应用。');
    else route('去拟定方案','orgEditHeading','核对下方原文，勾选要处理的来源。可手动拟定，也可以请助手拟稿。');
  }
  function lease() {
    clearTimeout(leaseTimer);
    if (!state.task) return;
    const job = state.task.job, until = job.leaseExpiresAt;
    const left = until - Date.now();
    $('jobSummary').textContent = placementLabel(job)+' · '+(left>0 ? '本批有效至 '+when(until) : '本批可能已到期，请先续期核实。若续期失败，请保留草稿并重新领取。');
    $('jobSummary').classList.toggle('org-expiring',left<60000);
    if (left>0) leaseTimer=setTimeout(lease,left>60000 ? left-59999 : left+1);
  }
  function start() {
    origin = '';
    drafting = false;
    selectedOwner = $('orgOwner').selectedOptions[0]?.textContent || '';
    $('orgBatchTitle').textContent = selectedOwner+' · '+state.task.job.members.length+' 条来源';
    $('seeAssist').textContent = '辅助整理 · 整批 '+state.task.job.members.length+' 条';
    $('orgResult').hidden = $('orgEmpty').hidden = true;
    $('orgResult').replaceChildren();
    $('orgImport').open = false;
    examples(false);
    lease();
    update();
    visit('orgFlow');
    measureLayout?.();
  }
  function prepare() {
    if (!state.task) return;
    drafting = true;
    update();
    visit('orgEditHeading');
  }
  function assist() {
    if (destination === 'orgRole') $('orgRole').open = true;
    visit('organizeAssist');
  }
  function examples(open) {
    $('orgShowExamples').setAttribute('aria-expanded',String(open));
    $('orgExamples').hidden=!open;
  }
  $('orgShowExamples').onclick=()=>examples($('orgExamples').hidden);
  $('orgChoose').addEventListener('change',()=>{if(!state.task)reset();});
  $('orgJump').onclick = ()=> {
    if (destination === 'orgEditHeading') prepare();
    else if (destination === 'orgRole') assist();
    else visit(destination);
  };
  $('orgBackToSources').onclick = ()=>{ drafting=false; update(); visit('orgReadHeading'); };
  $('orgToPlan').onclick = prepare;
  $('orgPlanFields').addEventListener('focusin',()=>{
    if (!drafting && state.task) {drafting=true;update();}
  });
  $('orgEditAgain').onclick = ()=>{
    // Keep the draft, but leave confirmation as soon as editing resumes.
    if(!state.plan||$('commitPlan').hasAttribute('aria-busy'))return;
    drafting=true;
    invalidatePreview();
    if (origin === 'import') { $('orgImport').open=true; visit('agentPlan'); }
    else visit('orgEditHeading');
  };
  function preview(source) {
    origin=source;
    $('orgApprovalHint').textContent=(origin==='import' ? '整批方案可能包含手动未勾选的来源。' : '')+
      '请核对每条来源、变更和例外。点击下方应用按钮后才会写入。';
    update();
    visit('orgApprovalTitle');
  }
  // Show the sources that the server validated, including imported operations.
  // The form's current checkboxes can describe a different selection.
  function sources(box,job,outcomes) {
    const labels={reviewed:'拟处理',no_change:'保留原样',deferred:'暂缓',uncovered:'本次不处理'};
    const decisions=new Map(outcomes.map(o=>[o.membershipId,o.status]));
    const skipped=text('details','','org-skipped');
    let count=0;
    for(const [index,{membership,memory}] of job.members.entries()){
      const status=decisions.get(membership.id);
      const row=text('div','','org-source-check');
      const excerpt=memory.content?.trim();
      row.append(text('strong','来源 '+(index+1)+' · '+(labels[status]||'请核对')),
        text('span',placementLabel(membership),'muted'),
        button('查看原记忆',()=>openMemory(memory.id),'text-btn'));
      row.append(text('p',excerpt ? excerpt.slice(0,140)+(excerpt.length>140?'…':'') : '请对照已阅读的分页材料。'));
      if(status==='uncovered'){skipped.append(row);count++;}
      else box.append(row);
    }
    if(count){
      skipped.prepend(text('summary','另有 '+count+' 条来源本次不处理'));
      box.append(skipped);
    }
  }
  function details(box,meta,members,ids) {
    const number=id=>1+members.findIndex(m=>m.membership.id===id);
    const line=(key,value)=>box.append(text('p',key+' · '+value,'org-impact'));
    if(meta.profile){
      line(meta.targetMembershipId?'修订来源 '+number(meta.targetMembershipId):'新建画像',meta.profile.title);
      line('覆盖范围',meta.profile.coverage.join('、'));
      if(meta.profile.unknowns?.length)line('仍需核实',meta.profile.unknowns.join('、'));
      for(const s of meta.supports)line('来源 '+number(s.membershipId),s.claim+' · '+s.context);
    }
    if(meta.cues){
      const labels={experience:'经历',skill:'技能',rule:'规则',exception:'例外',trigger:'触发点',condition:'条件',material:'材料',counterexample:'反例'};
      line(labels[meta.use]+'的触发线索',meta.cues.join('、'));
      if(meta.conditions?.length)line('适用条件',meta.conditions.map(c=>c.key+'='+c.value).join('、'));
      meta.evidence.forEach((e,i)=>line('来源 '+number(ids[i])+' · '+labels[e.role],e.quote));
    }
    if(meta.dimensions)line('维度',meta.dimensions.map(dimensionLabel).join(' / '));
    if(meta.tags)line('标签',meta.tags.join('、')||'无');
    if(meta.importance!=null)line('重要程度',meta.importance);
    if(meta.anchors){
      if(!meta.anchors.length)line('检索入口','无');
      for(const a of meta.anchors){
        line('入口',a.text+' · '+a.basis);
        if(a.summary)line('摘要',a.summary);
        if(a.hint)line('提醒',a.hint);
        for(const d of a.details||[])line(d.topic,d.basis);
      }
    }
    const raw=text('details','','org-fields');
    raw.append(text('summary','查看方案字段'),text('pre',JSON.stringify(meta,null,2),'source'));
    box.append(raw);
  }
  function reset() {
    clearTimeout(leaseTimer);
    $('orgEmpty').hidden = true;
    $('orgResult').replaceChildren();
    $('orgResult').hidden = true;
    progress(1);
  }
  function finish(message,success=false) {
    reset();
    if (success) progress(5);
    const area=$('orgResult');
    area.hidden=false;
    area.append(text('strong',message));
    visit('orgFlow');
    return area;
  }
  function completed(task,plan,impact,result,outcomes=[]) {
    const counts = {};
    const add = (label,n=1)=>{ if(n) counts[label]=(counts[label]||0)+n; };
    for (const op of plan.operations) {
      const n=op.membershipIds.length;
      if (op.kind==='keep') add('已复查并保留',n);
      if (op.kind==='defer') add('暂缓',n);
      if (op.kind==='associate') add('已应用关联方案');
      if (op.kind==='reanchor') add('更新检索入口',n);
      if (op.kind==='add_dimensions') add('补充维度',n);
      if (op.kind==='consolidate') add('整合来源',n);
      if (op.kind==='synthesize') add('整理画像');
    }
    if (!plan.operations.length) add('已复查并保留',task.job.members.length);
    add('迁移或归并分类入口',impact?.changes.filter(c=>c.kind==='reclassify').length||0);
    add('提交经历提议',result.suggestedEpisodeIds?.length||0);
    add('新建记忆',result.createdMemoryIds.length);
    add('修订记忆',result.updatedMemoryIds?.length||0);
    add('永久删除记忆',result.deletedMemoryIds?.length||0);
    const area=finish('本批整理已完成 · '+selectedOwner,true);
    area.append(text('p',Object.entries(counts).map(([k,n])=>k+' '+n+' 项').join('，')));
    const applied={reviewed:'已处理',no_change:'已保留',deferred:'已暂缓',uncovered:'未处理'};
    const deleted=new Set(result.deletedMemoryIds);
    const rows=text('details','','org-receipt');
    if(outcomes.length>3)rows.append(text('summary','核对 '+outcomes.length+' 条来源的处理结果'));
    for(const {membershipId,status} of outcomes) {
      const index=task.job.members.findIndex(m=>m.membership.id===membershipId);
      const item=task.job.members[index];
      if(!item)continue;
      const removed=deleted.has(item.memory.id);
      const excerpt=removed?'':item.memory.content?.trim();
      const line=text('p','来源 '+(index+1)+' · '+(removed?'已删除':applied[status])+' · '+
        placementLabel(item.membership)+(excerpt?' · '+excerpt.slice(0,52)+(excerpt.length>52?'…':''):''));
      (outcomes.length>3 ? rows : area).append(line);
    }
    if(outcomes.length>3)area.append(rows);
    if(plan.operations.length===1&&plan.operations[0].kind==='associate'){
      const pair=plan.operations[0].membershipIds;
      const source=task.job.members.find(m=>m.membership.id===pair[0]);
      if(source&&pair.length===2&&!deleted.has(source.memory.id))
        area.append(button('查看本次关联',()=>openMemory(source.memory.id,{association:pair})));
    }
    if (result.suggestedEpisodeIds?.length) area.append(text('p','请到「使用反馈 → 经历与联想」核对提议状态。'));
    if (task.requestId) area.append(button('查看分批进度',async()=>{
      await inspectOrganizationRequest(task.requestId);
      if (state.request?.requestId!==task.requestId || area.hidden || state.view!=='organize') return;
      const batch=$('requestDetail').closest('details');
      batch.open=true;
      visit('requestDetail');
    }));
    area.append(button('查看操作日志',()=>show('log'),'text-btn'));
    return area;
  }
  function empty() {
    reset();
    $('orgEmpty').hidden = false;
    const filtered = $('orgSpace').value || $('orgType').value;
    const area=$('orgEmpty');
    area.textContent=filtered?'这些分类里暂时没有可领取的记忆。可以清除筛选，保留当前归属后再试。':
      '这次没有领到记忆。可能已复查过，或已被其他任务领取。可换选取方式，或到记忆库挑选。';
    if(filtered){
      $('orgFilters').open=true;
      area.append(button('清除筛选',()=>{
        $('clearOrgFilters').click();
        $('claim').focus();
      },'text-btn'));
    }
    area.scrollIntoView({block:'nearest'});
  }
  function status(info,changedChat) {
    assistant = info;
    const assigned = !!state.task && info?.jobId===state.task.job.id;
    $('curatorCopy').hidden = changedChat || !assigned || !!info?.sourceRequest || !!info?.hasPlan;
    const hint = !info ? '正在读取整理角色状态…'
      : changedChat ? '选择的聊天与当前授权不同。点「刷新状态」恢复已授权的聊天，或先核对范围再重新授权。更换授权会清除待取回的方案。'
      : info.jobId && !assigned ? '当前授权另有派发中的批次。请先在原批次核对进度。'
      : info.sourceRequest ? '请核对下方申请。批准前，整理角色只能在原范围内拟定方案。'
      : info.hasPlan ? '整理角色已交稿，点「取回并预览方案」核对每条变更。'
      : assigned ? '复制指令并发给已授权的聊天。角色交稿后，点「刷新状态」，再取回方案。'
      : info.selected ? (state.task ? '已授权。确认本批材料后点「交给整理角色」。' : '已授权。领取一批后再点「交给整理角色」。')
      : info.choices?.length ? '选择要负责本批的聊天，核对授权范围后点「授权 1 小时」。'
      : '请先在办公室把角色绑定到原生聊天，再回来刷新状态。也可以直接手动整理。';
    if ($('curatorHint').textContent!==hint) $('curatorHint').textContent=hint;
    $('orgAssistHint').textContent = state.task
      ? '委派或生成会使用本批全部材料。请先核对授权和发送范围。收到方案后，仍须由你预览并应用。'
      : manualHelp;
    update();
  }
  return {start, update, reset, finish, completed, empty, preview, sources, details, lease, assist, status};
};
