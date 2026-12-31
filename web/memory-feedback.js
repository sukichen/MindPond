/* Human management only. Keep notes and individual receipts out of downloads,
 * navigation URLs, console output and browser storage. */
'use strict';
window.MindPondFeedback = function ({$,api,run,show,episodeUI,openMemory,locate,empty,text,button,state,notice,when,confirm}) {
  const send = input => api('./api/memory/usage',input);
  const dialog=$('usageDialog'),body=$('usageDetail'),filters=$('usageFilter'),build=$('usageBuild');
  // The shared close handler ignores clicks during a write. Reflect that
  // in the actual button, including on touch screens and for keyboard users.
  function saving(value){
    dialog.dataset.saving=String(value);
    const close=dialog.querySelector('[data-close="usageDialog"]');
    close.disabled=value;
    close.textContent=value?'保存中…':'关闭';
    for(const b of body.querySelectorAll('.usage-observation button'))b.disabled=value;
  }
  const labels={
    not_recalled:'应该查却没有查',not_saved:'应该保存却未保存',not_linked:'应该关联却未关联',
    helpful:'有帮助',neutral:'无需这条记忆',missed:'该找到却没找到',irrelevant:'结果不相关',incorrect:'内容有误',
    outdated:'内容过期',incomplete:'信息不全',bad_link:'关联不当',misapplied:'材料够用但用错了',
    memory:'修正或补充记忆',association:'调整关联',curation:'调整整理方式',retrieval:'调整检索',
    guidance:'调整 Agent 指引',upgrade:'升级服务版本',helped:'复验有帮助',recurred:'问题复发',
    brief:'任务简报',search:'记忆搜索',workbench:'工作台搜索',conversation:'对话回忆',api:'其他接口',legacy:'版本未知',
    used:'采用',rejected:'未采用',unassessed:'未判断',completed:'完成',partial:'部分完成',failed:'失败',
    unknown:'未知',mixed:'报告不一致',pending:'待复核',reviewed:'已复核',deferred:'推迟',dismissed:'已搁置',
    missing_anchor:'缺少入口',open:'待处理',waiting:'待复验',verified:'复验有帮助',rated:'已评价',
    ready:'有新检索可核对',suggested:'Agent 提醒',new:'待评价',uncertain:'证据不足',stale:'需要重新预览'
  };
  const actions={gap:'手动报遗漏',rate:'用户评价',change:'登记改动',dismiss:'搁置',verify:'后续使用'};
  const assessments=['helpful','missed','outdated','incorrect','incomplete','irrelevant','bad_link','misapplied','neutral'];
  const interventions=['memory','association','curation','retrieval','guidance','upgrade'];
  const phrase=(k)=>labels[k]||k;
  const fitName=key=>({applies:'适用',excluded:'条件不符',unknown:'条件未明'})[key];
  const hint=msg=>text('p',msg,'muted');
  const short=v=>v.slice(0,8);
  const total=obj=>Object.values(obj).reduce((a,b)=>a+b,0);
  const amount=(n,d)=>d?n+' / '+d:'暂无样本';
  const ratio=(n,d)=>d?Math.round(n/d*1000)/10+'%':'—';
  const describe=r=>r.channel==='manual'?when(r.createdAt)+' · 手动报遗漏':when(r.createdAt)+' · '+phrase(r.channel)+(r.continuation?' · 翻页':'')+' · 返回 '+r.returned+' 条';
  const summary=(obj,override={})=>Object.entries(obj).filter(([,n])=>n).map(([k,n])=>(override[k]||phrase(k))+' '+n).join('　')||'暂无记录';
  const fixed=keys=>{const s=document.createElement('select');s.append(new Option('请选择',''),...keys.map(key=>new Option(phrase(key),key)));return s;};
  const field=(title,control)=>{const l=text('label',title);l.append(control);return l;};
  const heading=(title,value)=>{const row=text('div','','usage-line');row.append(text('span',title),text('span',value));return row;};
  let summaryRequest=0,listRequest=0,detailRequest=0,before,report=null,connection=0,searchTerm='';
  const impactRows=new Map();
  const purpose=$('usagePurpose');
  let changedImpacts=false;
  const impactWords={helped:'有帮助',problem:'有偏差'};
  function impactBadges(el,groups){
    el.replaceChildren();
    for(const [value,label] of Object.entries(impactWords))if(groups?.[value]?.length)
      el.append(text('span',label+' · '+groups[value].join('、'),value==='problem'?'usage-flag':'usage-tag'));
    el.hidden=!el.childElementCount;
  }
  const relation=t=>({same_task:'同一任务',same_run:'同一次执行',other_run:'同一任务的另一次执行',other_task:'其他任务',unknown:'任务归属不明'})[t.relation];
  const sourceLabel=s=>({codex:'Codex 线程',opencode:'OpenCode 会话',session:'MindPond 会话'})[s]||'会话';
  const prompt=r=>r.prompt||r.taskTitle||r.reportedTask;

  $('usageJump').onclick=()=>$('usageSummary').scrollIntoView({block:'start'});
  $('usageChanges').onclick=()=>{
    const learning=$('usageLearning');
    learning.open=true;
    learning.querySelector('summary').focus();
    learning.scrollIntoView({block:'start'});
  };
  $('usageFirstSearch').onclick=()=>run(async()=>{
    await show('search');
    if(state.view==='search'){
      $('query').focus();
      $('query').scrollIntoView({block:'center'});
    }
  });
  $('usageBack').onclick=()=>$('usageInbox').scrollIntoView({block:'start'});

  function scene(facts,limit=12){
    const box=text('div','','usage-facts');
    const names=new Map([['environment','环境'],['constraint','约束'],['purpose','目标'],['problem','问题']]);
    for(const {key,value} of facts.slice(0,limit)){
      const chip=text('span');
      chip.append(text('small',names.get(key)||key),document.createTextNode(value));
      box.append(chip);
    }
    if(facts.length>limit)box.append(text('small','另有 '+(facts.length-limit)+' 项'));
    return box;
  }

  let attentionVersion=0,searchVersion=0;
  function attentionCount(n){
    $('usageAttention').hidden=n===0;
    $('usageAttention').textContent=n+' 个问题有新检索可复验';
  }
  async function attention(){
    const version=++attentionVersion;
    try{
      const data=await send({action:'attention'});
      if(version===attentionVersion)attentionCount(data.ready);
    }catch{if(version===attentionVersion)attentionCount(0);}
  }
  async function readyCases(){filters.value='ready';await show('usage');}
  $('jumpToFeedback').onclick=()=>{
    const feedback=$('searchFeedback');
    feedback.querySelector('select,button')?.focus({preventScroll:true});
    feedback.scrollIntoView({block:'center'});
  };
  function search(pages){
    episodeUI.search(pages);
    const version=++searchVersion;
    const box=$('searchFeedback');
    box.replaceChildren();box.hidden=!pages.length;
    $('jumpToFeedback').hidden=pages.length<2&&(pages[0]?.results.length??0)<4;
    if(!pages.length)return;
    const picker=document.createElement('select');
    picker.setAttribute('aria-label','要反馈的检索页');
    pages.forEach((page,i)=>picker.append(new Option('第 '+(i+1)+' 页 · '+page.results.length+' 条',page.recallId)));
    picker.selectedIndex=pages.length-1;
    const question=text('span','');
    picker.onchange=()=>{
      question.textContent=pages[picker.selectedIndex].results.length?'这次回忆帮上忙了吗？':'原本应该找到记忆吗？';
    };
    picker.onchange();box.append(question);
    if(pages.length>1)box.append(picker);
    box.append(button('评价这次检索',()=>inspect(picker.value)),button('跟进与复验',()=>show('usage'),'text-btn'));
    // Rechecks are for the search as a whole. Continuations can be rated
    // individually above but the server only accepts an initial receipt here.
    const recallId=pages[0].recallId;
    if(!recallId)return;
    // Hints must never delay, invalidate or replace a delivered search page.
    void send({action:'attention',recallId}).then(data=>{
      if(version!==searchVersion||!data.ready)return;
      const prompt=button('同一范围有 '+data.ready+' 个问题待复验',data.rootId?()=>inspect(data.rootId,recallId):readyCases);
      prompt.dataset.recheck='true';box.append(prompt);
    }).catch(()=>{});
  }

  function metric(title,value,caption,prior){
    const el=text('div','','usage-metric');
    el.append(text('span',title),text('strong',value),text('small',caption),text('small','上期 '+prior));
    return el;
  }
  function renderOverview(data){
    const {current:c,previous:p,days}=data.report;
    const count=total(c.ratings)-c.ratings.neutral,previous=total(p.ratings)-p.ratings.neutral;
    const caption=(n,d,label)=>d?amount(n,d)+label:'暂无样本';
    const all=$('usageMetrics'),cards=text('div','','usage-cards');
    const title='本期与此前 '+days+' 天比较';
    cards.append(
      metric('检索回执',String(c.recalls),'其中 '+c.empty+' 次没有结果',p.recalls+' 次 · 空结果 '+p.empty),
      metric('Agent 明确判断',ratio(c.host.assessed,c.host.nonempty),caption(c.host.assessed,c.host.nonempty,' 次宿主非空检索'),amount(p.host.assessed,p.host.nonempty)),
      metric('至少采用一条',ratio(c.host.withUse,c.host.assessed),caption(c.host.withUse,c.host.assessed,' 次已判断的检索'),amount(p.host.withUse,p.host.assessed)),
      metric('用户认为有帮助',ratio(c.ratings.helpful,count),caption(c.ratings.helpful,count,' 次有需求的评价'),amount(p.ratings.helpful,previous)));
    const foot=hint(title+'。未反馈的结果保留为未知。'+
      (c.builds>1||c.channels.legacy?'本期包含多个构建或旧记录，请核对版本。':'')+
      (c.recalls&&!total(c.ratings)?'可在上方选择一次检索，留下首条评价。':''));
    all.replaceChildren(cards,foot);
    $('usageBreakdown').replaceChildren(
      heading('检索入口',summary(c.channels)+' · 翻页 '+c.continuations),
      heading('返回的记忆',c.returned+' 条 · '+summary(c.decisions)+' · 未反馈 '+(c.returned-total(c.decisions))),
      heading('关联带出的记忆',c.withLinks+' 次检索含关联结果 · '+c.linkedAssessed+' 次明确判断 · '+c.withLinkedUse+' 次采用'),
      heading('Agent 报告的任务结果',summary(c.outcomes)),
      heading('Agent 提出的线索',summary(c.signals,{association:'共同使用'})),
      heading('线索处理',summary(c.review)),heading('用户首次评价',summary(c.ratings)),
      heading('手动报遗漏 · 不计入检索',summary(c.gaps)),
      heading('登记改动',summary(c.changes)),heading('实际复验',summary(c.checks)+' · 上期 '+summary(p.checks)));
    const view=$('usageFollowups');view.replaceChildren();
    for(const f of c.followups){
      const row=text('div','','usage-line');
      const info=text('div');
      info.append(text('strong',f.cases+' 个问题 · 有帮助 '+f.helped+' 次 · 问题再现 '+f.recurred+' 次'),
        hint('通过后再次有效 '+f.sustained+' 次 · 通过后复发 '+f.relapsed+' 次'),
        hint(f.weekHelped+f.weekRecurred?'改动至少 7 天后 · 有帮助 '+f.weekHelped+' 次 · 问题再现 '+f.weekRecurred+' 次':'尚无改动满 7 天后的复验'));
      row.append(text('span',phrase(f.problem)+' → '+phrase(f.change)),info);view.append(row);
    }
    if(!c.followups.length)view.append(hint('本期还没有实际复验。登记改动后，在后续相似任务中核对结果。'));
    if(total(c.gaps))view.append(hint('另有手动报告的遗漏，未计入检索。'+summary(c.gaps)));
    const choices=[new Option('全部版本','all')];
    const versions=new Set([data.runningBuild,...data.builds.map(x=>x.buildId)]);
    if(data.report.build!=='all'&&data.report.build!=='legacy')versions.add(data.report.build);
    for(const hash of versions)choices.push(new Option((hash===data.runningBuild?'当前 · ':'构建 · ')+short(hash),hash));
    choices.push(new Option('升级前 · 版本未知','legacy'));
    build.replaceChildren(...choices);build.value=data.report.build;
    ++attentionVersion;attentionCount(data.queue.ready);
    const focus=button('优先回看',async()=>{filters.value='focus';await list();});
    focus.setAttribute('aria-pressed',String(filters.value==='focus'));
    focus.dataset.filter='focus';
    $('usageQueue').replaceChildren(focus,...['suggested','open','waiting','ready','verified'].map(key=>{
      const b=button(phrase(key)+' '+data.queue[key],async()=>{filters.value=key;await list();});
      b.dataset.filter=key;b.dataset.count=String(data.queue[key]);b.setAttribute('aria-pressed',String(key===filters.value));return b;
    }));
    report=data.report;
    $('usageExport').disabled=false;
  }
  async function metrics(){
    const version=++summaryRequest;
    report=null;$('usageExport').disabled=true;
    $('usageMetrics').replaceChildren(hint('正在读取本机统计…'));
    $('usageBreakdown').replaceChildren();$('usageFollowups').replaceChildren();$('usageQueue').replaceChildren();
    const data=await send({action:'overview',days:Number($('usageDays').value),build:build.value});
    if(version===summaryRequest)renderOverview(data);
  }
  let learningVersion=0;
  function renderLearning({periods,inventorySince,impacts=[]}){
    const view=$('learningView'),latest=periods.at(-1),prior=periods.at(-2);
    const date=ms=>new Date(ms).toISOString().slice(0,10);
    const delta=prior.stock&&latest.stock?latest.stock.bodies-prior.stock.bodies:null;
    const change=delta===null?'长期记忆从 '+date(inventorySince)+' 起计数':
      delta===0?'长期记忆数量与上期持平':'长期记忆比上期'+(delta>0?'多':'少')+Math.abs(delta)+' 条';
    const facts=[change,latest.assessedReads?'本期 '+latest.assessedReads+' 次检索有明确判断，采用了 '+latest.adopted+' 条不同记忆':'本期尚无 Agent 明确判断',
      latest.checked?'本期复验 '+latest.checked+' 个问题，'+(latest.recurred?'仍有 '+latest.recurred+' 个待改进':'最近一次都有效'):'本期尚无复验'];
    const table=text('table','','learning-table');
    const head=table.createTHead().insertRow();
    const top=text('th','每期截至');top.scope='col';head.append(top);
    for(const p of periods){
      const cell=text('th'),end=date(p.until-1);
      cell.scope='col';cell.title=date(p.from)+' 至 '+end;
      cell.append(text('small',end.slice(0,4)),text('span',end.slice(5).replace('-','/')));head.append(cell);
    }
    const rows=table.createTBody();
    const line=(label,value,scale,style='')=>{
      const tr=rows.insertRow(),key=text('th',label);key.scope='row';tr.append(key);
      if(style)tr.className=style;
      const max=scale?Math.max(1,...periods.map(p=>scale(p)??0)):1;
      for(const p of periods){
        const cell=tr.insertCell(),v=value(p);
        cell.append(text('span',String(v??'—')));
        if(scale&&v!=null){
          const bar=document.createElement('meter');
          bar.max=max;bar.value=scale(p);bar.setAttribute('aria-hidden','true');cell.append(bar);
        }
      }
    };
    line('长期记忆',p=>p.stock?.bodies,p=>p.stock?.bodies,'learning-main');
    if(periods.some(p=>p.stock?.assets))line('在用知识条目',p=>p.stock?.assets);
    line('完成整理批次',p=>p.batches);
    if(periods.some(p=>p.feedbackBatches))line('其中复查反馈',p=>p.feedbackBatches);
    line('采用不同记忆',p=>p.assessedReads?p.adopted:null,p=>p.adopted,'learning-main');
    line('其中上期也用过',p=>p.assessedReads?p.alsoPrevious:null);
    if(periods.some(p=>p.onlyLater))line('仅补读后采用',p=>p.assessedReads?p.onlyLater:null);
    line('有判断的检索',p=>p.assessedReads);
    const share=(n,d)=>d?n+' / '+d:null;
    line('用户有帮助',p=>share(p.helpful,p.rated),p=>p.rated?p.helpful/p.rated:0,'learning-main');
    line('复验有帮助',p=>share(p.helped,p.checked),p=>p.checked?p.helped/p.checked:0,'learning-main');
    line('改善后又复发',p=>p.checked?p.relapsed:null);
    line('复发后又改善',p=>p.checked?p.recovered:null);
    view.replaceChildren(text('p',facts.join('。')+'。','learning-note'),table,
      hint('“—” 表示缺少记录。末两项按问题分别计数。条形只在同一行比较，反馈和复验显示有帮助的数量与总数。'));
    if(impacts.length){
      const history=text('table','','learning-table usage-impact-history');
      history.append(table.tHead.cloneNode(true));
      const body=history.createTBody();
      for(const {label,purpose,counts} of impacts){
        const row=body.insertRow(),name=text('th');name.scope='row';
        const inspect=button(label,async()=>{
          searchTerm='';$('usageSearch').value='';filters.value='annotated';
          await list(false,purpose);$('usageInbox').scrollIntoView({block:'start'});
        },'text-btn');
        inspect.setAttribute('aria-label','查看全部'+label+'标记');name.append(inspect);row.append(name);
        for(const c of counts){
          const cell=row.insertCell();
          cell.textContent=c?c.helped+' / '+c.problem:'—';
          if(c)cell.setAttribute('aria-label','有帮助 '+c.helped+' 条，有偏差 '+c.problem+' 条');
        }
      }
      const block=text('section','','usage-impact-periods');
      block.append(text('h3','实际作用 · 有帮助 / 有偏差'),
        hint('按检索日期归期，统计人工标记且同版可查的不同原件。两种判断可同时存在。点作用名称，查看全部时期的标记。'),history);
      view.append(block);
    }
  }
  async function learning(){
    const version=++learningVersion;
    const panel=$('usageLearning'),view=$('learningView');
    if(!panel.open)return;
    view.replaceChildren(hint('正在读取本机历史…'));
    try{
      const data=await send({action:'learning',days:Number($('learningDays').value)});
      if(panel.open&&version===learningVersion)renderLearning(data);
    }catch{
      if(panel.open&&version===learningVersion)view.replaceChildren(hint('暂时无法读取本机历史。'),button('重新读取',learning));
    }
  }
  $('usageLearning').ontoggle=()=>void learning();
  $('learningDays').onchange=()=>void learning();
  for(const b of $('usageLearning').querySelectorAll('[data-learning-filter]')){
    b.onclick=()=>run(async()=>{
      searchTerm='';$('usageSearch').value='';filters.value=b.dataset.learningFilter;
      await list();$('usageInbox').scrollIntoView({block:'start'});
    },b);
  }

  async function list(more=false,requestedPurpose=purpose.value){
    const version=++listRequest,filter=filters.value,container=$('usageRows');
    const annotated=filter==='annotated';
    $('usagePurposeRow').hidden=!annotated;
    if(!annotated)purpose.value='';
    $('usageMore').hidden=true;
    if(!more){
      before=undefined;
      $('usageStart').hidden=true;
      container.replaceChildren(hint('正在读取检索记录…'));
      impactRows.clear();
    }
    for(const b of $('usageQueue').children)b.setAttribute('aria-pressed',String(b.dataset.filter===filter));
    $('usageInboxHint').textContent=({
      recent:'评价可选。优先回看会合并同版疑点。查看所有提醒时请选「Agent 提醒」。',
      focus:'同一版本的同类疑点只列最近一次。另列执行与复核对适用条件判断相反、尚未评价的记录。原报告均保留。',
      declined:'记忆可能准确，但不适合当时的环境。未采用本身无需处理。',
      annotated:'按检索查看你标记的作用。同一条记忆可以有多种作用，未标记的情况留作未知。',
      suggested:'这里保留 Agent 的全部待核线索。可以只看重要的几条，核对来源和实际影响。',
      curator:'这里列出已交给整理角色的回执。整理建议与用户评价分别保存。',
      experiences:'这些检索留下了待核实的经历。打开后在「回忆依据与补读」中复核，确认线索、原件和使用条件再启用。',
      connections:'这些原件通过有向连接找到，Agent 已说明是否采用。打开后查看「回忆依据与补读」，核实连接有无帮助。未采用不必扣分。',
      waiting:'用同一读取范围完成一次新的相似任务，然后在原问题中选择这次检索。请留出新检索给复验，勿重复评价。',
      open:'先核对当时交付的材料。修正记忆或调整软件后，再在这里登记改动。',
      ready:'同一读取范围里有新的检索首页。请确认任务确实可比，再记录复验。',
      recurred:'最近一次复验仍有问题。对照当时的任务和原文，实施改动后再登记，保留之前的复验结果。',
      verified:'遇到相似任务时，选择新的检索记录，核对改动是否持续有效或发生复发。',
      empty:'没有返回结果本身不代表漏召回。只有实际缺失时才标记问题。'
    })[filter]||'开发反馈不含检索词和会话 ID。';
    if($('usageCompareReads').checked)$('usageInboxHint').textContent+=' 只标出能核实的补读，重读可能有必要。';
    $('usageClear').hidden=!searchTerm;
    let data;
    try{
      data=await send({action:'list',filter,before,search:searchTerm||undefined,
        ...($('usageCompareReads').checked?{compareReads:true}:{}),
        ...(annotated&&requestedPurpose?{purpose:requestedPurpose}:{})});
    }catch(error){
      if(version!==listRequest)return;
      if(more)$('usageMore').hidden=false;
      else{
        const issue=empty('检索记录暂时无法读取',error.message);
        issue.append(button('重新读取',()=>list(false,requestedPurpose)));
        container.replaceChildren(issue);
      }
      throw error;
    }
    if(version!==listRequest)return;
    if(!more)container.replaceChildren();
    if(annotated&&!more){
      purpose.replaceChildren(new Option('全部作用',''),...Object.entries(data.impactOptions).map(([key,opt])=>new Option(opt.label,key)));
      purpose.value=requestedPurpose;
    }
    if(!data.rows.length&&!more&&searchTerm){
      const none=empty('没有找到匹配的记录','可调整筛选或缩短关键词。旧回执可能没有保存搜索词。');
      none.append(button('修改关键词',()=>{$('usageSearch').focus();$('usageSearch').select();}));
      container.append(none);
      return;
    }
    if(!data.rows.length&&!more&&annotated){
      container.append(empty(requestedPurpose?'没有这个作用的标记':'还没有作用标记',
        '打开一次检索，在对应的记忆下展开「记录这条记忆的作用」。只标记你能确认的部分。'),
        button('查看最近检索',()=>{filters.value='recent';return list();}));
      return;
    }
    if(!data.rows.length&&!more){
      if(filter==='recent')$('usageStart').hidden=false;
      else{
        const none=empty('当前没有此类记录','可以查看其他检索，或等下次有新记录时再来。');
        none.append(button('查看全部记录',()=>{filters.value='recent';return list();}));
        container.append(none);
      }
      return;
    }
    for(const r of data.rows){
      const item=text('article','','usage-record'),left=text('div'),impact=text('div','','usage-impact');
      const task=r.taskTitle||r.reportedTask,manual=r.channel==='manual';
      const lead=task||r.prompt||(manual?phrase(r.verdict):'检索内容未留存');
      left.append(text('strong',lead,task?'usage-task':'usage-prompt'));
      if(r.prompt&&r.prompt!==task&&task){
        const line=text('div','','usage-question');
        line.append(text('span','搜过'),text('span',r.prompt,'usage-prompt'));left.append(line);
      }
      if(r.situation?.length)left.append(scene(r.situation,3));
      const meta=hint(describe(r));
      if(r.sessionId){
        meta.classList.add('usage-session-id');
        meta.append(document.createTextNode(' · '+sourceLabel(r.sessionSource)+' '+r.sessionId));
      }
      left.append(meta);
      if(r.reread){
        const {basis,count,forms,withAdded}=r.reread;
        const changes=describeForms(forms);
        if(withAdded)changes.push(withAdded+' 条补充了信息');
        const line=text('div',changes.join(' · '),'usage-read-fields');
        line.append(hint(comparisonScope(basis)+' · 对照此前 '+count+' 次回执'));
        left.append(line);
      }
      const badges=text('div','','row');
      for(const item of r.focusReasons||[]){
        const why={incorrect:'疑似有误',outdated:'可能过期',disagreement:'适用条件判断相反'}[item.issue];
        const count=item.receipts>1?' · 同版 '+item.receipts+' 次检索':'';
        badges.append(text('span','第 '+item.position+' 条 · '+why+count,'usage-flag'));
      }
      if(r.suggestions&&!r.focusReasons)badges.append(text('span',r.suggestions+' 条建议','usage-flag'));
      if(r.curator)badges.append(text('span','整理角色 · '+phrase(r.curator),'usage-tag'));
      if(!manual&&r.verdict)badges.append(text('span',phrase(r.verdict),'usage-tag'));
      if(badges.childElementCount)impact.append(badges);
      if(r.recallId){
        const observed=text('div','','row');
        impactBadges(observed,r.impact);impact.append(observed);impactRows.set(r.recallId,observed);
      }
      // An arbitrary example can point at a different memory from the flagged one.
      if(r.example?.reason&&(!r.focusReasons||r.returned===1)){
        const line=text('p','','usage-reason');
        line.append(text('b',r.example.disposition==='rejected'?'未采用 · ':'已采用 · '),document.createTextNode(r.example.reason));
        impact.append(line);
      }
      if(r.used||r.rejected||r.unassessed)impact.append(hint(summary({used:r.used,rejected:r.rejected,unassessed:r.unassessed})));
      else if(!r.verdict)impact.append(hint(r.returned?'尚无逐条反馈，请对照实际任务。':'没有返回记忆，请核实是否有遗漏。'));
      const pinpoint=r.focusReasons?{position:r.focusReasons[0].position}:undefined;
      const action=button(r.rootId?'跟进记录':pinpoint?'查看疑点':'查看并评价',
        ()=>inspect(r.recallId||r.rootId,undefined,pinpoint),r.suggestions||pinpoint?'primary':'');
      item.append(left,impact,action);container.append(item);
    }
    before=data.before;$('usageMore').hidden=!before;
  }
  // No evidence or login credentials pass to the opener. Accept one
  // transient selector after the destination has authenticated independently.
  let requested=false;
  function receive(e){
    if(!window.opener||e.source!==window.opener||e.origin!==location.origin||!requested||
        e.data?.type!=='mindpond:open-receipt'||typeof e.data.id!=='string'||e.data.id.length!==36)return;
    window.removeEventListener('message',receive);
    if(state.view==='usage'&&body.isConnected&&!dialog.open)run(()=>inspect(e.data.id,undefined,e.data.focus));
  }
  async function load(){
    const epoch=connection;
    await Promise.all([metrics(),list(),learning()]);
    if(epoch===connection&&state.view==='usage'&&window.opener&&!requested){
      requested=true;
      window.addEventListener('message',receive);
      window.opener.postMessage({type:'mindpond:usage-ready'},location.origin);
      setTimeout(()=>window.removeEventListener('message',receive),10000);
    }
  }

  function deliverySummary(d){
    const box=text('div','','usage-delivery');
    const status={accept:'通过',revise:'要求返工',reject:'未通过',unknown:'未验证'}[d.verdict]||'暂无验收结论';
    const source={manager:'人工',supervisor:'主管'}[d.source]||'';
    const review=d.revision?' · '+source+'复核第 '+d.revision+' 次':'';
    box.append(text('strong','本次交付 v'+d.version+' · '+status+review));
    if(d.gates?.length){
      const result={pass:'通过',fail:'未通过',unknown:'未确认'};
      box.append(text('p','验收项 · '+d.gates.map(g=>g.name+'（'+result[g.result]+'）').join('、')));
    }
    box.append(hint((d.latestVersion>d.version?'任务后来提交了 v'+d.latestVersion+'，这里仍按当次版本核对。':'')+
      '验收只针对这次交付，哪条记忆有帮助仍需另行核对。'));
    return box;
  }

  const readLabels={first:'此前回执中未出现',version:'版本变化',toFull:'首次补全正文',
    sameFull:'同版全文再次返回',afterFull:'曾返回全文，本次仅部分',partial:'仅返回部分内容'};
  const fieldLabels={sourceRefs:'来源信息',dates:'有效期',sourceWindows:'指定日期与有效期的对照',profiles:'适用条件',
    unknowns:'待核实事项',freshness:'时效提醒',episodeUse:'经历用途',check:'关联条件',lead:'关联线索'};
  const comparisonScope=basis=>basis==='run'?'同一次执行':basis==='task'?'同一任务':'同一会话，任务未确认';
  const describeForms=forms=>Object.entries(readLabels).flatMap(([key,label])=>forms[key]?[label+' '+forms[key]+' 条']:[]);
  function readComparison(progress,records){
    const {count,basis,items}=progress;
    const box=text('section','','usage-read-comparison usage-delivery');
    const row=text('div','','between');
    row.append(text('strong','这次检索有什么变化'));
    if(records)row.append(button('逐条核对',()=>{
      records.open=true;
      records.querySelector('summary').focus({preventScroll:true});
      records.scrollIntoView({block:'start'});
    },'text-btn'));
    const scope=comparisonScope(basis),forms={};
    for(const item of items)forms[item.text]=(forms[item.text]||0)+1;
    const changes=describeForms(forms);
    const fields=new Set(items.flatMap(o=>o.added||[]).map(k=>fieldLabels[k]));
    box.append(row,hint(scope+' · 对照相同范围内此前 '+count+' 次回执'),text('p',changes.join(' · ')));
    if(fields.size)box.append(text('p','同版记忆这次补充了'+[...fields].join('、')+'。','usage-read-fields'));
    box.append(hint('只比较可核实的返回内容。回执顺序不代表 Agent 阅读顺序，重读也可能是在核实。'));
    return box;
  }

  function callContext(data,records){
    const {receipt:r,context:c}=data,box=text('section','','usage-context');
    if(!c){
      box.append(hint('这次检索没有留存任务或会话信息。可以暂不评价。'));
      return box;
    }
    const input=c.input||{},f=c.focus;
    const task=input.task||(r.channel==='brief'&&!f?.id?input.query:undefined);
    const title=f?.title||task||c.tasks.find(t=>t.task)?.task;
    if(title&&title!==input.query)box.append(text('strong',title,'usage-task'));
    if(task&&title!==task&&task!==input.query)box.append(heading('发起任务',task));
    if(f?.ambiguous)box.append(hint('当时有多个任务并行，无法确认这次检索归属哪个任务。'));
    if(input.query){
      const q=heading(task===input.query?'任务简报':'检索内容',input.query);
      q.lastChild.classList.add('usage-query');box.append(q);
    }else if(input.nodeId)box.append(heading('起点记忆',input.nodeId));
    else box.append(hint('该回执没有留存原始检索词。'));
    if(input.situation?.length)box.append(scene(input.situation));
    const assumptions=text('div','','usage-assumptions');
    assumptions.hidden=true;
    box.append(assumptions);
    if(data.progress)box.append(readComparison(data.progress,records));
    if(!title&&!input.situation?.length)box.append(hint('缺少明确的任务或现场条件。若无法从会话判断，可以暂不评价。'));
    for(const t of c.tasks)box.append(heading('Agent 报告',phrase(t.outcome)+(t.task&&t.task!==title?' · '+t.task:'')));
    if(c.moreTasks)box.append(hint('只展示最近 8 份任务报告。'));
    if(data.delivery)box.append(deliverySummary(data.delivery));
    else if(c.tasks.length)box.append(hint('没有可直接对应的交付验收记录。以上工作结果由 Agent 自报。'));
    const detail=document.createElement('details');
    detail.append(text('summary','查询条件、会话与任务编号'));
    if(input.queries?.length)detail.append(heading('补充搜索',input.queries.join(' · ')));
    const conditions=Object.entries({spaceId:'范围',memoryType:'类型',tags:'标签',dimension:'维度',layer:'层级',asOf:'截至'})
      .flatMap(([k,label])=>input[k]?[label+' '+[input[k]].flat().join('、')]:[]);
    if(input.events)conditions.push('原始事件');
    if(conditions.length)detail.append(heading('筛选条件',conditions.join(' · ')));
    if(input.situation?.length)detail.append(heading('情境原始字段',input.situation.map(c=>c.key+'='+c.value).join(' · ')));
    if(f?.id){
      detail.append(heading(f.source==='guided'?'关联任务':'当时执行中',f.title||f.id),heading('任务 ID',f.id));
      if(f.uid)detail.append(heading('任务 UID',f.uid));
      if(f.runId)detail.append(heading('执行 ID',f.runId));
    }
    if(c.hostId)detail.append(heading('调用方',c.hostId));
    if(c.runId)detail.append(heading('运行 ID',c.runId));
    if(c.sessionId){
      detail.append(heading(sourceLabel(c.sessionSource),c.sessionId));
      const row=text('div','','row'),panel=text('div','','usage-trace');
      panel.hidden=true;
      const reveal=button('查看会话上下文',async()=>{
        if(!panel.hidden){panel.hidden=true;panel.replaceChildren();reveal.textContent='查看会话上下文';return;}
        const {timeline,scenes}=await send({action:'session',recallId:r.recallId});
        if(!box.isConnected)return;
        panel.replaceChildren();
        if(scenes.length){
          panel.append(text('strong','检索前已保存在本机的会话片段'));
          for(const s of scenes)panel.append(hint(when(s.createdAt)),text('p',s.text));
        }else panel.append(hint('本机没有可读取的对话片段。以下仅展示这个会话里的记忆调用。'));
        const item=t=>{
          const part=text('div');
          part.append(hint([when(t.createdAt),phrase(t.channel),relation(t)].filter(Boolean).join(' · ')),text('p',t.query||t.task||'未留存检索词'));
          if(t.query&&t.task&&t.task!==t.query)part.append(hint(t.task));
          part.append(button('查看这次检索',()=>inspect(t.recallId),'text-btn'));
          panel.append(part);
        };
        timeline.filter(t=>t.before).forEach(item);
        panel.append(text('div',when(r.createdAt)+' · 当前检索','current'));
        timeline.filter(t=>!t.before).forEach(item);
        if(!timeline.length)panel.append(hint('同一会话没有其他可查阅的检索。'));
        else panel.append(hint('最多显示前后各 4 次检索。同一会话可能涉及多个任务。'));
        panel.hidden=false;reveal.textContent='收起会话上下文';
      });
      row.append(reveal,text('span',sourceLabel(c.sessionSource)+' · '+c.sessionId,'muted usage-session-id'));
      box.append(row,panel);
    }else box.append(hint('未记录会话 ID，无法定位到具体对话。'));
    if(detail.childElementCount>1)box.append(detail);
    return box;
  }

  function reviewPreview(p){
    const block=text('div','','usage-assignment usage-manifest');
    if(p.sessionId)block.append(heading(sourceLabel(p.sessionSource),p.sessionId));
    if(p.focus?.title)block.append(heading('当时任务',p.focus.title));
    if(p.focus?.ambiguous)block.append(hint('多项任务并行，归属未确认。'));
    if(p.input?.task)block.append(heading('发起任务',p.input.task));
    if(p.input?.query)block.append(heading('检索内容',p.input.query));
    if(p.input?.queries?.length)block.append(heading('补充检索',p.input.queries.join(' · ')));
    if(p.input?.situation?.length)block.append(scene(p.input.situation));
    if(p.conditionsOnly)block.append(hint('只核对适用条件。已隐藏采用标签、任务结果和验收。'));
    for(const t of p.reports)block.append(heading(p.conditionsOnly?'报告中的任务':'任务报告 · '+phrase(t.outcome),t.task||'没有说明'));
    if(p.delivery)block.append(deliverySummary(p.delivery));
    for(const t of p.earlier||[])block.append(heading('此前检索',[relation(t),t.query,t.task].filter(Boolean).join(' · ')||'无文字'));
    for(const t of p.scenes||[])block.append(heading('会话片段',t.text));
    for(const e of p.entries){
      const parts=e.withheld?['未共享原始事件片段']:[
        e.preview?(e.representation==='summary'?'摘要 · ':'原文 · ')+e.preview:'无可核实片段',
        e.checkedAction&&'核对操作 · '+e.checkedAction,e.context&&'报告情境 · '+e.context,e.reason&&'报告理由 · '+e.reason];
      block.append(heading('第 '+e.position+' 条 · '+(p.conditionsOnly?'待核对条件':e.disposition?phrase(e.disposition):'无反馈'),parts.filter(Boolean).join('\n')));
    }
    if(p.returned>p.entries.length)block.append(hint('共有 '+p.returned+' 条，仅分享列出的 '+p.entries.length+' 条。优先保留有明确判断的记忆。'));
    const all=document.createElement('details');
    all.append(text('summary','完整字段、标识和时间'),text('pre',JSON.stringify(p,null,2),'usage-packet'));
    block.append(all);return block;
  }

  function checkedAdvice(check){
    const box=text('article','','usage-check'),choice=phrase(check.disposition);
    box.dataset.alignment=check.alignment;
    const fit={applies:'适用',excluded:'不适用',unknown:'证据不足'}[check.fit];
    box.append(text('strong','第 '+check.position+' 条 · '+choice+' · 角色判断'+fit));
    if(check.checkedAction)box.append(hint('核对操作 · '+check.checkedAction));
    if(check.reportedFit)box.append(hint('执行角色自报 · '+fitName(check.reportedFit)+'　整理角色复核 · '+fitName(check.fit)));
    if(check.reportedFit&&check.reportedFit!=='unknown'&&check.fit!=='unknown'&&check.reportedFit!==check.fit)
      box.append(hint('两者判断相反。请核对各自依据的条件与例外，保留有用的反例。'));
    if(check.fit==='unknown'){
      const step={version:'原件已变化或不可读，请核对当时版本。',
        withheld:'这次没有分享原始片段，可先在本机核对。',
        original:'请核对当时的原件，摘要本身无法还原适用条件。',
        observation:'缺少现场依据。可查看同次执行的任务记录。',
        excerpt:'材料包含节选或已隐藏的内容，请查看本机原文与现场依据。',
        interpretation:'请核对实际情境是否满足原文条件，尤其要看例外。'};
      box.append(hint((step[check.gap]||'无法核对适用条件。')+'可以暂不评价。'));
      return box;
    }
    const source={context:'Agent 报告的情境',reason:'Agent 报告的理由',situation:'检索条件 · '+check.key}[check.via];
    box.append(heading(check.whole?'记忆原文':'原文摘引',check.condition),heading(source,check.fact));
    if(check.alignment==='conflict')box.append(hint('条件可能不满足。这条记忆也可能帮助避开了不适用的做法，请对照实际操作。'));
    if(check.alignment==='ask')box.append(hint('条件可能满足。请查看是否因别的约束未采用。'));
    return box;
  }

  function curatorPanel(recallId,review,refresh){
    if(review?.status==='suggested'){
      const message=text('section','','usage-reply');
      if(review.checks){
        const uncertain=review.checks.filter(c=>c.fit==='unknown').length;
        message.append(text('strong','整理角色逐条复核 · '+review.checks.length+' 条'+(uncertain?'，其中 '+uncertain+' 条证据不足':'')),
          hint('系统核实了引文出处。适用性由整理角色判断，工作结果要另查验收记录。'));
        for(const c of review.checks)message.append(checkedAdvice(c));
      }else if(review.checksUnavailable){
        message.append(text('strong','此次复核的依据已变化或不可读'),hint('已隐藏原判断。请结合当前版本和新的使用记录再复核。'));
      }else{
        message.append(text('strong','整理角色建议 · '+phrase(review.verdict)),text('p',review.reason,'usage-record-text'),
          hint('这是角色的整体意见，系统未逐条核对引文。'));
      }
      message.append(hint(when(review.at)+' · 仅供核对，不计入用户评价。'));
      return message;
    }
    const d=document.createElement('details'),panel=text('div','','usage-assignment');
    d.append(text('summary',review?'整理角色复核 · '+(review.status==='pending'?'已授权':'需要重新预览'):'请整理角色协助复核'),panel);
    if(review){
      if(review.status==='pending'){
        const prompt='请通过 memory_action 调用 memory_curator 的 feedback，reviewId 为 '+review.reviewId+
          '。按 next 提示用 feedback_review 提交。要求 checks 时，逐条比较适用条件，用 via 指向现场依据。缺证据时只填位置和 unknown。若要求整体意见，证据不足填 uncertain。不要抄写原文。不能仅凭 Agent 报告确认任务结果。';
        const copy=button('复制本次复核提示',async()=>{
          try{await navigator.clipboard.writeText(prompt);notice('已复制提示，请粘贴到指定聊天。');}
          catch{
            const fallback=text('textarea');fallback.value=prompt;fallback.readOnly=true;
            fallback.setAttribute('aria-label','本次复核提示');copy.replaceWith(fallback);fallback.select();
            notice('已选中提示文字，请手动复制。');
          }
        });
        panel.append(hint((review.limited?'只授权本次材料。':'')+'在指定聊天请角色领取复核。工作台不会自动发送消息或启动模型。'),copy);
      }
      panel.append(hint(review.status==='pending'?review.curator+'（'+review.host+' · '+review.chat+'）可以在 '+when(review.expires)+' 前查阅已确认的材料。':
        '授权已过期或材料已变化。请撤回后重新预览。'),
        button('查看复核进度',()=>refresh('check')),
        button('撤回复核',async()=>{
          await send({action:'withdrawReview',recallId,reviewId:review.reviewId});
          if(d.isConnected)await refresh('withdraw');
        }));
      return d;
    }
    panel.append(hint('选一个角色聊天，预览后再确认。只授权本次复核，最长 1 小时。已有整库权限单独管理。'));
    const preview=text('div','','usage-assignment'),picker=text('select'),help=hint('');
    picker.setAttribute('aria-label','本次复核聊天');
    const propose=button('预览复核材料',()=>loadPreview());
    propose.disabled=picker.disabled=true;
    const bar=text('div','','row usage-recipient');
    bar.append(picker,propose);
    let attempt=0,targets,loading=false;
    function resetPreview(){
      attempt++;preview.replaceChildren();propose.disabled=!picker.value;
      help.textContent=picker.value&&picker.value===targets?.selected?'此聊天已有整库整理权限。本次只分享下面确认的材料。':
        '角色不能凭会话 ID 翻阅整段对话。若无法判断，可请角色注明证据不足。';
    }
    picker.onchange=resetPreview;
    d.ontoggle=()=>{if(d.open&&!targets&&!loading)void run(async()=>{
      loading=true;help.textContent='正在核对可用聊天…';
      try{
        const data=await send({action:'reviewTargets'});
        if(!d.isConnected)return;
        targets=data;
        picker.replaceChildren(new Option(data.choices.length?'选择本次复核聊天':'尚无可选聊天',''),
          ...data.choices.map(c=>new Option(c.name+' · '+c.host+' · '+c.chat,c.binding)));
        picker.value=data.selected||'';picker.disabled=!data.choices.length;
        resetPreview();
        if(!data.choices.length)help.textContent='请先连接 Codex 或 OpenCode，绑定并批准可用角色。无需打开整库整理授权。';
      }catch(e){help.textContent='请重新展开本栏以重试。';throw e;}
      finally{loading=false;}
    });};

    const loadPreview=async(includeScenes=false,earlier,focusId,includeDelivery=false,conditionsOnly=false)=>{
      const chosen=targets?.choices.find(c=>c.binding===picker.value);
      if(!chosen)return;
      const target={binding:chosen.binding,epoch:chosen.epoch,earlier};
      const ticket=++attempt;
      preview.replaceChildren();
      const result=await send({action:'reviewPreview',recallId,includeScenes,includeDelivery,conditionsOnly,target});
      if(ticket!==attempt||!d.isConnected)return;
      const {packet,curator,host,chat,expires,fingerprint,canIncludeScenes,canIncludeDelivery,canCheckConditions,priorOptions=[]}=result;
      const chosenIds=priorOptions.filter(t=>t.chosen).map(t=>t.recallId);
      const controls=[];
      let returnFocus;
      if(canCheckConditions){
        const choice=document.createElement('input');choice.type='checkbox';choice.checked=conditionsOnly;
        const holder=text('label','','check');
        holder.append(choice,text('span','先只核对适用条件，提交后再对照实际选择'));
        choice.onchange=()=>run(()=>loadPreview(includeScenes,chosenIds,'conditions',false,choice.checked));
        preview.append(holder,hint('仅发有明确选择的条目，隐藏采用标签、任务结果与验收。理由或会话文字仍可能透露当时的选择。'));
        controls.push(choice);
        if(focusId==='conditions')returnFocus=choice;
      }
      if(priorOptions.length){
        const options=document.createElement('details');options.className='usage-previous';
        options.open=!!focusId&&priorOptions.some(t=>t.recallId===focusId);
        options.append(text('summary','选择此前检索 · 已选 '+chosenIds.length+' / '+priorOptions.length),
          hint('默认只选同一次工作的检索。其他任务、其他执行和归属不明的记录需另行勾选。未勾选的内容只有你能看到。'));
        for(const t of priorOptions){
          const choice=document.createElement('input');choice.type='checkbox';choice.checked=t.chosen;
          const label=text('label','','check');
          label.append(choice,text('span',[relation(t),t.query,t.task].filter(Boolean).join(' · ')));
          choice.onchange=()=>run(()=>loadPreview(includeScenes,
            choice.checked?[...chosenIds,t.recallId]:chosenIds.filter(id=>id!==t.recallId),t.recallId,includeDelivery,conditionsOnly));
          options.append(label);controls.push(choice);
          if(focusId===t.recallId)returnFocus=choice;
        }
        preview.append(options);
      }
      if(canIncludeDelivery&&!conditionsOnly){
        const choice=document.createElement('input');choice.type='checkbox';choice.checked=includeDelivery;
        const holder=text('label','','check');
        holder.append(choice,text('span','同时分享本次交付版本、验收项与结论，不附评语及凭证路径'));
        choice.onchange=()=>run(()=>loadPreview(includeScenes,chosenIds,'delivery',choice.checked));
        preview.append(holder);controls.push(choice);
        if(focusId==='delivery')returnFocus=choice;
      }
      if(canIncludeScenes){
        const choice=document.createElement('input');choice.type='checkbox';choice.checked=includeScenes;
        const holder=text('label','','check');
        holder.append(choice,text('span','同时分享检索前的本机会话片段和本次返回的原始事件片段'));
        choice.onchange=()=>run(()=>loadPreview(choice.checked,chosenIds,'scene',includeDelivery,conditionsOnly));
        preview.append(holder);controls.push(choice);
        if(focusId==='scene')returnFocus=choice;
      }
      preview.append(text('strong','发给 '+curator+' 的全部材料'),heading('接收会话',host+' · '+chat),
        hint('授权至 '+when(expires)+'。请核对检索词、任务、会话标识和记忆片段，确保适合分享。'));
      const approve=button('确认分享本次材料',async()=>{
        if(ticket!==attempt||!d.isConnected)return;
        picker.disabled=propose.disabled=approve.disabled=true;
        for(const input of controls)input.disabled=true;
        try{
          await send({action:'shareReview',recallId,includeScenes,includeDelivery,conditionsOnly,fingerprint,confirmed:true,target:{...target,earlier:chosenIds,expires}});
          if(d.isConnected)await refresh('share');
        }finally{
          picker.disabled=propose.disabled=approve.disabled=false;
          for(const input of controls)input.disabled=false;
        }
      });
      preview.append(hint('将分享 '+packet.entries.length+' 条返回记录、'+(packet.earlier?.length||0)+' 次此前检索和 '+(packet.scenes?.length||0)+' 段历史对话。下方列出完整内容。'),
        hint('分享材料还包含回执编号、时间和已记录的任务标识。展开「完整字段」可逐项核对。'),reviewPreview(packet),approve);
      returnFocus?.focus({preventScroll:true});
    };
    panel.append(bar,help,preview);
    return d;
  }
  // Keep unsent human choices and notes local to the current dialog. On
  // return to this tab, refresh only an outstanding review, never the form.
  let pendingReview;
  window.addEventListener('focus',()=>{
    if(document.visibilityState==='visible'&&dialog.open&&pendingReview)
      void pendingReview('return').catch(()=>{ /* manual check remains available */ });
  });
  function mountCurator(recallId,initial,open,version){
    let current,review=initial,ticket=0;
    const live=()=>version===detailRequest&&dialog.open&&current.isConnected;
    const refresh=async reason=>{
      if(!live()||reason==='return'&&(review?.status!=='pending'||dialog.dataset.saving==='true'))return;
      const pass=++ticket;
      const result=await send({action:'reviewStatus',recallId});
      if(!live()||pass!==ticket)return;
      if(review?.reviewId===result.review?.reviewId&&review?.status===result.review?.status){
        if(reason==='check')notice(review?.status==='pending'?'还在等待整理角色提交建议。':'授权已失效，请重新预览。');
        return;
      }
      const previous=current;
      const focused=previous.contains(document.activeElement);
      review=result.review;
      previous.replaceWith(render());
      if(reason==='share'||reason==='check')jumpToCurator();
      else if(focused)current.focus({preventScroll:true});
      if(reason==='return')notice(review?.status==='suggested'?'整理角色已提交建议，点「查看建议」核对。':'复核授权已变化，请核对。');
      if(state.view==='usage')await list();
    };
    function render(){
      current=curatorPanel(recallId,review,refresh);
      current.classList.add('usage-curator');current.tabIndex=-1;
      open.textContent=!review?'请角色复核':review.status==='suggested'?'查看建议':'查看授权';
      pendingReview=review?.status==='pending'?refresh:undefined;
      return current;
    }
    return render();
  }
  function jumpToCurator(){
    const section=body.querySelector('.usage-curator');
    if(!section)return;
    if(section.tagName==='DETAILS')section.open=true;
    const target=section.querySelector('summary')||section;
    target.focus({preventScroll:true});target.scrollIntoView({block:'start'});
  }

  // Only build the six choices on demand. The highlighted example and
  // full list share one state. Never re-render an unsaved rating or note.
  function impactEditor(data,version){
    const {impactOptions:options,impacts=[],receipt:{recallId}}=data;
    const byId=new Map(impacts.map(item=>[item.id,item])),views=new Map();
    function refresh(item){
      changedImpacts=true;
      for(const update of views.get(item.id))update();
      const badges=impactRows.get(recallId);
      if(badges){
        const group=value=>Object.keys(options).filter(k=>impacts.some(i=>i.marks[k]===value)).map(k=>options[k].label);
        impactBadges(badges,{helped:group('helped'),problem:group('problem')});
      }
    }
    return function attach(box,n){
      const item=byId.get(n.id);
      if(!item||item.version!==n.version)return;
      const panel=text('details','','usage-observation'),summary=text('summary');
      const buttons=[],status=hint('');
      const live=()=>version===detailRequest&&dialog.open&&panel.isConnected;
      const update=()=>{
        const marks=Object.entries(item.marks).map(([k,v])=>options[k].label+' · '+impactWords[v]);
        summary.textContent=marks.length?marks.join('，'):item.withdrawOnly?'标记已撤销':'记录这条记忆的作用';
        for(const {el,key,value} of buttons){
          const on=item.marks[key]===value;
          el.setAttribute('aria-pressed',String(on));
          el.hidden=!!item.withdrawOnly&&!on;
          el.parentElement.hidden=!!item.withdrawOnly&&!item.marks[key];
        }
      };
      if(!views.has(n.id))views.set(n.id,[]);
      views.get(n.id).push(update);
      const save=async(key,value)=>{
        if(!live()||dialog.dataset.saving==='true')return;
        const next=item.marks[key]===value?'clear':value;
        saving(true);status.textContent='正在保存…';
        try{
          const changed=await send({action:'impact',recallId,memoryId:n.id,version:item.version,expected:item.revision,
            purpose:key,value:next});
          if(!live())return;
          Object.assign(item,changed);refresh(item);
          status.textContent=(next==='clear'?'已撤销 · ':'已保存 · ')+options[key].label+(next==='clear'?'':' · '+impactWords[value]);
        }catch(err){
          if(!live())return;
          status.replaceChildren(text('span',err.message||'暂未确认保存结果。'),button('重新核对',async()=>{
            if(!live()||dialog.dataset.saving==='true')return;
            saving(true);
            try{
              const fresh=await send({action:'detail',itemId:recallId});
              if(!live())return;
              const row=fresh.impacts?.find(i=>i.id===n.id&&i.version===item.version);
              if(!row||!!row.withdrawOnly!==!!item.withdrawOnly){status.textContent='原件或权限已变化，请重新打开检索。';return;}
              Object.assign(item,row);refresh(item);status.textContent='已读取当前标记，请核对。';
            }finally{if(version===detailRequest)saving(false);}
          },'text-btn'));
        }finally{if(version===detailRequest)saving(false);}
      };
      panel.append(summary);update();
      panel.addEventListener('toggle',()=>{
        if(!panel.open||buttons.length)return;
        panel.append(hint(item.withdrawOnly?'无法再核对当时的片段。点已选项可撤销原标记，不能新增。':
          '选填，可标多项。点一下保存，再点撤销。只保存在本机，不改变检索权重或整次评价。'));
        const list=text('div','','usage-purpose-list');
        for(const [key,{label,check}] of Object.entries(options)){
          const row=text('div','','usage-purpose'),tip=text('div');
          tip.append(text('strong',label),text('span',check));row.append(tip);
          for(const [value,word] of Object.entries(impactWords)){
            const el=button(word,()=>save(key,value));
            el.disabled=dialog.dataset.saving==='true';
            el.dataset.value=value;el.setAttribute('aria-label',label+' · '+word);
            buttons.push({el,key,value});row.append(el);
          }
          list.append(row);
        }
        status.setAttribute('role','status');panel.append(list,status);update();
      });
      box.append(panel);
    };
  }

  // Show both sides even when the marked result is buried deep in the list.
  // A task outcome alone cannot establish the usefulness of any memory.
  function decisions(data,attach,focus){
    const panel=text('section','','usage-decisions');
    const marked=data.entries.filter(n=>n.id&&(n.disposition==='used'||n.disposition==='rejected'));
    // Positions belong to this immutable receipt. Other views use exact
    // memory/version pairs when linking in from a different receipt.
    const pinpoint=focus?.position!=null&&focus.id==null;
    const target=focus&&data.entries.find(n=>n.id&&n.version!=null&&
      (pinpoint?n.position===focus.position:n.id===focus.id&&n.version===focus.version));
    const term=state.view==='usage'&&searchTerm.toLowerCase();
    const matched=term&&marked.find(n=>n.reason?.toLowerCase().includes(term));
    const active=new Map((data.impacts||[]).filter(i=>Object.keys(i.marks).length).map(i=>[i.id,i]));
    const match=filters.value==='annotated'?purpose.value:'';
    const selected=data.entries.filter(n=>{
      const item=active.get(n.id);
      return item&&item.version===n.version&&(!match||item.marks[match]);
    });
    if(focus&&!target)panel.append(hint('原件已变化或不可用。以下是本次检索仍可核对的内容。'));
    if(!marked.length&&!target&&!selected.length){
      panel.append(hint(data.receipt.returned?'尚无逐条采用说明。请对照返回内容和实际工作，单凭检索命中无法判断帮助。':'这次没有返回记忆。确认存在该找的材料时，再标记漏查。'));
      return panel;
    }
    panel.append(text('h3',target?(pinpoint?'本次优先核对的记忆':'从复盘定位的记忆'):'哪些记忆影响了这次工作？'));
    const examples=['rejected','used'].map(k=>marked.find(n=>n.disposition===k));
    const picks=[...new Set([target,selected[0],matched,...examples].filter(Boolean))];
    for(const n of picks){
      const box=text('div','','usage-decision');
      box.dataset.choice=n.disposition||'unassessed';
      const row=text('div','','row');
      const choice=n.disposition==='used'?'Agent 已采用':n.disposition==='rejected'?'Agent 未采用':'Agent 未说明选择';
      row.append(text('b',choice),text('span',(n===target?(pinpoint?'优先核对 · ':'复盘所选 · '):'')+'第 '+n.position+' 条','muted'));
      if(n.fit)row.append(text('span','本次'+fitName(n.fit),'usage-tag'));
      box.append(row);
      if(n.checkedAction)box.append(hint('核对操作 · '+n.checkedAction));
      if(n.fit==='excluded'&&n.disposition==='used')box.append(hint('可能采纳了提醒，从而避开不适用的操作。'));
      if(n.reason)box.append(text('p',n.reason,'usage-record-text'));
      if(n.context)box.append(hint('报告中的情境 · '+n.context));
      if(n.preview)box.append(text('p',(n.representation==='summary'?'记忆摘要 · ':n.representation==='excerpts'?'原文片段 · ':'记忆原文 · ')+n.preview,'usage-quote'));
      else box.append(hint(n.changed?'记忆已修改，当时的原文无法核实。':'没有可核实的原文片段。'));
      const actions=text('div','','row');
      actions.append(button(n.changed?'查看现有版本':'打开记忆',()=>openMemory(n.id),'text-btn'));
      if(n.reviewSpace&&state.view!=='review')actions.append(button('在整理资料中核对',async()=>{
        if(!dialog.open||!panel.isConnected||dialog.dataset.saving==='true')return;
        if(body.querySelector('textarea')?.value||$('usageVerdict')?.value||$('usageChange')?.value){
          if(!await confirm('前往整理资料会清除尚未保存的输入。',{title:'离开这次评价？',accept:'继续'}))return;
        }
        if(dialog.open&&panel.isConnected){dialog.close();await locate({...n,recallId:data.receipt.recallId});}
      },'text-btn'));
      box.append(actions);attach(box,n);panel.append(box);
    }
    const rest=[...new Set([...marked,...selected])].filter(n=>!picks.includes(n));
    if(rest.length)panel.append(hint('还有 '+rest.length+' 条判断或标记可在全部记忆中查看。'));
    return panel;
  }

  function evidence(data,attach){
    const d=document.createElement('details'),r=data.receipt;
    d.append(text('summary','查看这次交付的 '+r.returned+' 条记忆和 Agent 反馈'));
    d.append(hint('回执 '+r.recallId+' · 只打开当前版本。版本变化或记忆已移除时，无法据此还原当时的原文。'));
    if(!data.entries.length)d.append(hint('当时没有返回记忆。'));
    for(const [i,n] of data.entries.entries()){
      const row=text('div','','between'),sample=text('div','','usage-sample');
      const form=({summary:'摘要',excerpts:'片段',full:'原文'})[n.representation]||'交付形式未记录';
      const path=n.depth==null?'路径未记录':n.depth>0?'关联':'直接';
      row.append(text('span',(i+1)+' · '+path+' · '+form+' · '+(n.disposition?phrase(n.disposition):'未反馈')));
      if(n.id)row.append(button('查看 '+short(n.id)+(n.changed?' · 已变化':''),()=>openMemory(n.id)));
      else row.append(hint('已移除或不可读'));
      sample.append(row);
      const change=data.progress?.items.find(item=>item.position===i+1);
      if(change){
        const fields=change.added?.map(k=>fieldLabels[k]);
        sample.append(text('p',readLabels[change.text]+(fields?.length?' · 补充了'+fields.join('、'):''),'usage-read-fields'));
      }
      if(n.preview)sample.append(text('p',n.preview,'usage-record-text'));
      else if(n.id)sample.append(hint(n.changed?'版本已变化，无法还原当时交付的内容。':'未保留可验证的片段。'));
      if(n.checkedAction)sample.append(hint('核对操作 · '+n.checkedAction));
      if(n.fit)sample.append(hint('当时的适用性 · '+fitName(n.fit)));
      if(n.reason)sample.append(hint('判断依据 · '+n.reason));
      if(n.context)sample.append(heading('使用情境',n.context));
      attach?.(sample,n);
      d.append(sample);
    }
    for(const p of data.reports)d.append(hint('Agent 报告 · '+phrase(p.outcome)+' × '+p.n));
    return d;
  }

  function signals(data){
    const d=text('section','','usage-suggestions'),r=data.receipt;
    d.append(text('h3','Agent 建议你核对的地方'));
    for(const s of data.signals){
      const issue=['missing_anchor','outdated','incorrect','incomplete','bad_link'].find(k=>s.reason?.startsWith(k+': '));
      const description=issue?phrase(issue)+' · '+s.reason.slice(issue.length+2):s.reason;
      const mark=hint(phrase(s.status)+' · '+description);d.append(mark);
      if(s.context&&!data.entries.some(n=>n.context===s.context))d.append(heading('适用情境',s.context));
      if(s.status!=='pending')continue;
      if(s.checkedAt!=null)d.append(hint('增量整理已于 '+when(s.checkedAt)+' 核对过原文。是否解决仍需按实际使用判断。'));
      else if(s.retryAt!=null)d.append(hint('增量整理已推迟，'+when(s.retryAt)+' 后可再次复查。'));
      const controls=document.createElement('details');
      const status=fixed(['reviewed','deferred','dismissed']),reason=document.createElement('input');reason.maxLength=240;
      controls.append(text('summary','处理这条建议'),field('已核实的处理结果',status),field('简述依据',reason),
        hint('处理后不能改回待复核。此操作不修改记忆，也不代替使用复验。'),
        button('确认处理建议',async()=>{
          if(!status.value||!reason.value.trim())throw Error('请填写处理结果和依据。');
          const result=await send({action:'resolve',recallId:r.recallId,signalId:s.id,status:status.value,reason:reason.value});
          mark.textContent=phrase(result.status)+' · '+description;controls.remove();
          if(state.view==='usage')await load();
        }));
      d.append(controls);
    }
    return d;
  }

  function reportGap(){
    const v=++detailRequest,session=connection;
    const owner=document.createElement('select');
    for(const option of $('searchOwner').options)if(!option.disabled)owner.append(new Option(option.label,option.value));
    const issue=fixed(['not_recalled','not_saved','not_linked']);issue.id='usageOmission';
    const input=document.createElement('textarea');input.maxLength=240;input.rows=2;
    input.placeholder='选填。简要记录当时缺的内容和后果，不填密钥或原始对话。';
    const rootId='gap-'+Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
    $('usageTitle').textContent='报告遗漏';
    body.replaceChildren(hint('适用于没有对应检索回执的经历。若已经检索但没找到，请直接评价那次检索。'),
      field('漏了哪一步',issue),field('以后用哪个记忆范围复验',owner),field('本地备注',input),
      hint('复验时请用相同的归属范围重新检索。这里只记录人工观察，不会增加检索次数。'),
      button('记录遗漏',async()=>{
        if(!issue.value)throw Error('请先选择遗漏的环节。');
        if(v!==detailRequest||dialog.dataset.saving==='true')return;
        const key=owner.value;
        const scope=!key?'all':key.startsWith('office:')?{kind:'office',id:key.slice(7)}:{kind:'agent',id:key};
        saving(true);
        try{
          await send({action:'gap',value:issue.value,rootId,owner:scope,note:input.value});
          if(connection===session)await inspect(rootId);
        }finally{saving(false);}
        if(connection===session)await load();
      },'primary'));
    dialog.showModal();
  }

  async function inspect(recallId,preferred,focus){
    const v=++detailRequest;
    pendingReview=undefined;
    const data=await send({action:'detail',itemId:recallId});
    if(v!==detailRequest)return;
    const {receipt:r,events,state:phase}=data;
    const rootId=r.rootId||recallId,last=events.at(-1),expected=last?.id;
    $('usageTitle').textContent='使用反馈 · '+(phase==='new'?'待评价（可选）':phrase(phase));
    const head=text('div','','between');
    head.append(hint(describe(r)));
    const actionsBar=text('div','','row');
    const openReview=button('请角色复核',jumpToCurator,'text-btn');
    if(r.recallId)actionsBar.append(openReview);
    if(phase==='new')actionsBar.append(button('前往评价',()=>{
      $('usageVerdict')?.focus({preventScroll:true});
      $('usageRateHeading')?.scrollIntoView({block:'start'});
    },'text-btn'));
    if(actionsBar.childElementCount)head.append(actionsBar);
    body.replaceChildren(head);
    if(r.rootId&&r.rootId!==r.recallId&&r.recallId)body.append(button('查看最初报告的问题',()=>inspect(r.rootId),'text-btn'));
    const review=r.recallId?text('div','','usage-work'):body;
    if(r.recallId){
      const pair=text('div','','usage-pair');
      const attach=impactEditor(data,v),records=evidence(data,attach);
      const context=callContext(data,records);
      context.setAttribute('aria-label','检索时的任务与条件');
      pair.append(context,review);
      body.append(pair);
      records.open=r.returned>0&&r.returned<=4&&!r.used&&!r.rejected&&!focus&&!data.impacts?.some(i=>Object.keys(i.marks).length);
      review.append(decisions(data,attach,focus));
      if(data.impacts?.length)actionsBar.append(button('查看逐条作用',()=>{
        records.open=true;
        const entry=records.querySelector('.usage-observation summary');
        if(entry){entry.focus({preventScroll:true});entry.scrollIntoView({block:'center'});}
      },'text-btn'));
      if(data.signals.length)review.append(signals(data));
      if(r.returned)review.append(records);
      review.append(episodeUI.receipt(r.recallId,data.context?.input?.situation,scene,data.entries,context.querySelector('.usage-assumptions')),
        mountCurator(r.recallId,data.review,openReview,v));
    }
    if(events.length){
      const history=text('ol','','usage-history');
      for(const [index,e] of events.entries()){
        const line=text('li');
        const prev=events[index-1];
        line.append(text('strong',actions[e.action]+' · '+(e.value==='recurred'&&prev?.action==='change'?'问题仍在':phrase(e.value))),hint(when(e.createdAt)+' · 操作构建 '+short(e.buildId)));
        if(e.note)line.append(text('p',e.note));
        if(e.action==='verify'){
          const panel=text('div');
          line.append(button('核对此次复验',async()=>{
            const follow=await send({action:'detail',itemId:e.receiptId});
            if(v===detailRequest)panel.replaceChildren(compareUse(data,follow),hint(describe(follow.receipt)+' · '+short(follow.receipt.buildId)),callContext(follow),evidence(follow));
          },'text-btn'),panel);
        }
        history.append(line);
      }
      review.append(history);
    }
    const input=document.createElement('textarea');
    input.maxLength=240;input.rows=2;input.placeholder='选填。简述任务、影响或改动，不要填写密钥或对话原文。';
    const save=async(action,values={})=>{
      if(v!==detailRequest||dialog.dataset.saving==='true')return;
      const session=connection;
      saving(true);
      try{
        await send({action,rootId,...(action==='rate'?{}:{expected}),...(action==='forget'?{}:{note:input.value}),...values});
        if(session!==connection)return;
        if(action==='forget')dialog.close();
        else await inspect(rootId);
        notice(({rate:'已记录本次评价',change:'已登记，等待下一次真实使用',verify:'已记录复验结果',dismiss:'已搁置',forget:'已清除此问题的人工反馈'})[action]);
      }finally{saving(false);}
      if(session!==connection)return;
      if(state.view==='usage')await load();
      else {
        if(state.search)search([state.search.response,...(state.search.continuations||[])]);
        void attention();
      }
    };
    if(phase==='new'){
      const verdict=fixed(r.returned?assessments:['missed','neutral']);verdict.id='usageVerdict';
      const heading=text('h3','你会怎样评价这次检索？');heading.id='usageRateHeading';
      review.append(heading,field('对实际工作的影响',verdict),field('本地备注',input),
        hint('如果这是为旧问题做的复验，请从「待复验」中选择这次检索，保留这条回执。'),
        button('记录评价',()=>{
          if(!verdict.value)throw Error('请先选择对任务的影响。');
          return save('rate',{value:verdict.value});
        },'primary'));
    }else if(phase==='waiting'||phase==='verified'){
      const prompt=phase==='waiting'?'选择改动后的相似任务':'再次核对是否持续有效';
      const chooser=text('div','','usage-chooser');
      review.append(text('h3',prompt),hint('需要同一读取范围、尚未评价的新检索首页。相似性和实际帮助由你核实。'),chooser);
      await followups(chooser,rootId,expected,phase,save,input,()=>v===detailRequest,preferred,data);
      if(v!==detailRequest)return;
    }
    if(phase==='open'||phase==='waiting'){
      const block=document.createElement('details');block.open=phase==='open';
      block.append(text('summary',phase==='open'?'登记已实施的改动':'重新登记改动 · 仅核对之后的使用'));
      const change=fixed(interventions);change.id='usageChange';
      block.append(field('已完成的改动',change),hint('这里记录已经做过的工作，不会自动编辑记忆、关联或程序。'));
      if(phase==='open')block.append(field('本地备注',input));
      block.append(button('改动已完成，等待复验',()=>{
        if(!change.value)throw Error('请选择已经完成的改动。');
        return save('change',{applied:true,value:change.value});
      },'primary'));
      review.append(block,button('暂时搁置',()=>save('dismiss'),'text-btn'));
    }
    if(last)review.append(button('清除本问题的人工反馈',async()=>{
      if(await confirm('删除本问题及复验检索的作用标记、评价、备注、改动和复验历史。原检索、Agent 报告和记忆内容会保留。',{title:'清除这组反馈？',accept:'确认清除',danger:true}))
        await save('forget',{confirmed:true});
    },'text-btn'));
    review.append(hint('构建 '+short(r.buildId)+' · 反馈仅保存在这台服务上。'));
    if(!dialog.open)dialog.showModal();
    body.scrollTop=0;
  }
  // A matching read scope only qualifies a candidate for review. Show the
  // literal task, filters and differences without inferring a match or cause.
  function compareUse(original,later,reminder){
    const changes=[],gaps=[];
    const box=text('section','','usage-compare');
    const table=text('table'),head=table.createTHead().insertRow(),body=table.createTBody();
    for(const label of ['核对项','原问题','新检索']){
      const th=text('th',label);th.scope='col';head.append(th);
    }
    const line=(key,a,b,status)=>{
      const tr=body.insertRow(),title=text('th',key);
      title.scope='row';
      if(status){
        title.append(text('small',status));tr.className='usage-difference';
        (status==='只记录一侧'?gaps:changes).push(key);
      }
      tr.append(title);
      for(const value of [a,b]){
        const td=tr.insertCell(),shown=value||'未记录';
        if(shown.length>96){
          const full=text('details');
          full.append(text('summary',Array.from(shown).slice(0,60).join('')+'…'),text('span',shown));td.append(full);
        }else td.textContent=shown;
      }
    };
    const a=original.context?.input||{},b=later.context?.input||{};
    const title=d=>d.context?.focus?.title||d.context?.input?.task;
    const comparable=v=>v&&!v.includes('〔已隐藏')&&!v.endsWith('…〔节选〕');
    const same=comparable(a.query)&&a.query===b.query;
    if(original.receipt.channel==='manual')box.append(hint('原问题由人工报告，没有当时的检索记录。'));
    if(title(original)||title(later))line('任务',title(original),title(later));
    line('检索词',a.query,b.query);
    line('返回',original.receipt.channel==='manual'?'无检索':original.receipt.returned+' 条',later.receipt.returned+' 条');
    const names=new Map([['environment','环境'],['constraint','约束'],['purpose','目标'],['problem','问题']]);
    const facts=v=>new Map((v.situation||[]).map(c=>[c.key,c.value]));
    const left=facts(a),right=facts(b),keys=new Set([...left.keys(),...right.keys()]);
    for(const key of keys){
      const x=left.get(key),y=right.get(key);
      line(names.get(key)||key,x,y,!x||!y?'只记录一侧':x!==y?'文字不同':null);
    }
    for(const [key,label] of Object.entries({queries:'补充检索',tags:'标签',layer:'层级',asOf:'截至',dimension:'维度',events:'仅事件'})){
      if(JSON.stringify(a[key])===JSON.stringify(b[key]))continue;
      const show=v=>v===true?'是':v?[v].flat().join('、'):null;
      line(label,show(a[key]),show(b[key]),a[key]&&b[key]?'筛选不同':'只记录一侧');
    }
    box.prepend(text('strong','这两次工作可以比较吗？'));
    if(reminder){
      reminder.textContent=[changes.length?'有变化 · '+changes.join('、'):'',gaps.length?'仅一侧有记录 · '+gaps.join('、'):'']
        .filter(Boolean).join('。');
      reminder.hidden=!reminder.textContent;
    }
    box.append(table,hint((same?'检索文字相同，仍请核对场景。':'')+'只记录一侧的条件不能视为相反。请根据实际工作判断帮助，返回数量仅供参考。'));
    return box;
  }
  async function followups(box,rootId,expected,phase,save,input,current,preferred,original){
    const picker=fixed([]),items=new Map(),details=text('div');
    const reminder=text('p','','usage-reminder');reminder.hidden=true;
    picker.id='usageCandidate';
    const same=document.createElement('input');same.type='checkbox';
    const label=text('label','','check');label.append(same,text('span','已核对这是相似任务，问题和实际效果可以比较'));
    const pass=button(phase==='waiting'?'确实有帮助':'仍然有帮助',()=>verify('helped'),'primary');
    const fail=button(phase==='waiting'?'问题仍在':'问题复发',()=>verify('recurred'));
    const actions=text('div','','row');actions.append(pass,fail);
    function verify(value){
      if(!picker.value||!same.checked)throw Error('请先选择新检索，核对实际效果并确认任务可比。');
      return save('verify',{value,recallId:picker.value,sameTask:true});
    }
    let before,reading=0,canHelp=false,filter='';
    const content=text('div','','usage-choices');
    const more=button('更早的可用检索',()=>page(false));
    const refresh=button('刷新可复验的检索',()=>page(true),'text-btn');
    const form=text('form','','usage-candidate-filter'),term=document.createElement('input');
    term.type='search';term.maxLength=256;term.autocomplete='off';term.placeholder='检索词、任务、情境或会话编号';
    term.setAttribute('aria-label','筛选可复验的检索');
    const apply=text('button','筛选','smallbtn');apply.type='submit';
    const clear=button('全部候选',()=>page(true,''),'text-btn');
    const applied=text('small');applied.setAttribute('role','status');
    form.hidden=true;form.append(term,apply);
    const query=original.context?.input?.query;
    if(query&&query.length<=term.maxLength&&!query.includes('〔已隐藏')&&!query.endsWith('…〔节选〕'))
      form.append(button('用原检索词筛选',()=>page(true,query)));
    form.append(clear,applied);
    form.onsubmit=event=>{event.preventDefault();void run(()=>page(true,term.value.trim()),apply);};
    function enable(){
      fail.disabled=same.disabled||!same.checked;
      pass.disabled=fail.disabled||!canHelp;
    }
    function reset(){
      reading++;canHelp=false;same.checked=false;same.disabled=true;enable();details.replaceChildren();reminder.hidden=true;
    }
    same.onchange=enable;
    async function page(first,next=filter){
      if(refresh.disabled)return;
      refresh.disabled=more.disabled=term.disabled=true;
      for(const b of form.querySelectorAll('button'))b.disabled=true;
      if(first){reset();picker.disabled=true;picker.selectedIndex=0;}
      try{
        const res=await send({action:'candidates',rootId,expected,before:first?undefined:before,search:next||undefined});
        if(!current())return;
        if(first){
          filter=next;term.value=filter;
          items.clear();picker.options.length=1;
          form.hidden=!filter&&res.rows.length<2;
          clear.hidden=!filter;applied.hidden=!filter;applied.textContent=filter?'正在筛选「'+filter+'」':'';
        }
        for(const row of res.rows){
          items.set(row.recallId,row);
          picker.append(new Option((prompt(row)?prompt(row).slice(0,60)+' · ':'')+describe(row)+' · '+short(row.recallId),row.recallId));
        }
        before=res.before;more.hidden=!before;
        if(first){
          content.replaceChildren();
          if(!items.size)content.append(hint(filter?'没有匹配的检索。可以改换关键词或查看全部候选。':'还没有符合条件的新检索。下次使用后点刷新。'));
          else content.append(field('新检索',picker),more,details,reminder,label);
          if(phase==='waiting'||items.size)content.append(field('本地备注',input));
          if(items.size)content.append(actions);
        }
      }finally{
        refresh.disabled=more.disabled=picker.disabled=term.disabled=false;
        for(const b of form.querySelectorAll('button'))b.disabled=false;
      }
    }
    picker.onchange=()=>run(async()=>{
      reset();
      const recallId=picker.value,n=reading;
      if(!recallId)return;
      const result=await send({action:'detail',itemId:recallId});
      if(!current()||picker.value!==recallId||n!==reading)return;
      const records=evidence(result);records.open=true;
      details.replaceChildren(compareUse(original,result,reminder),hint('检索构建 '+short(result.receipt.buildId)),callContext(result,records),records);
      canHelp=!!result.receipt.returned;same.disabled=false;enable();
    });
    box.append(refresh,form,content);
    await page(true);
    if(current()&&preferred&&items.has(preferred)){picker.value=preferred;await picker.onchange();}
  }
  function clear(){
    saving(false);
    $('usageCompareReads').checked=false;
    changedImpacts=false;impactRows.clear();purpose.value='';$('usagePurposeRow').hidden=true;
    window.removeEventListener('message',receive);
    pendingReview=undefined;episodeUI.clear();
    ++learningVersion;$('usageLearning').open=false;$('learningView').replaceChildren();
    ++connection;++detailRequest;++summaryRequest;++listRequest;++attentionVersion;attentionCount(0);
    report=null;before=undefined;$('usageId').value='';searchTerm='';$('usageSearch').value='';$('usageClear').hidden=true;
    for(const node of [dialog,$('usagePreview')])if(node.open)node.close();
    for(const id of ['usageMetrics','usageRows','usageBreakdown','usageQueue','usageJson','usageDetail','usageFollowups'])$(id).replaceChildren();
    build.replaceChildren(new Option('全部版本','all'));
    $('usageExport').disabled=true;$('usageMore').hidden=true;$('usageStart').hidden=true;search([]);
  }
  dialog.addEventListener('cancel',e=>{if(dialog.dataset.saving==='true')e.preventDefault();});
  dialog.addEventListener('close',()=>{
    if(dialog.open)return;
    pendingReview=undefined;++detailRequest;body.replaceChildren();
    if(changedImpacts&&state.view==='usage'){
      if(filters.value==='annotated')void run(()=>list());
      void learning();
    }
    changedImpacts=false;
  });
  $('usageFind').onsubmit=event=>{
    event.preventDefault();searchTerm=$('usageSearch').value.trim();void run(()=>list(),event.submitter);
  };
  $('usageClear').onclick=()=>{searchTerm='';$('usageSearch').value='';void run(()=>list());};
  $('usageSearch').onsearch=()=>{if(searchTerm&&!$('usageSearch').value){searchTerm='';void run(()=>list());}};
  $('usageLookup').onsubmit=event=>{
    event.preventDefault();
    const id=$('usageId').value.trim();
    void run(async()=>{await inspect(id);$('usageId').value='';},event.submitter);
  };
  $('usageAttention').onclick=()=>run(readyCases);
  $('usageGap').onclick=reportGap;
  $('usageRefresh').onclick=()=>run(load,$('usageRefresh'));
  $('usageMore').onclick=()=>run(()=>list(true),$('usageMore'));
  filters.onchange=purpose.onchange=$('usageCompareReads').onchange=()=>run(()=>list());
  $('usageDays').onchange=build.onchange=()=>run(metrics);
  $('usageExport').onclick=()=>{
    if(!report)return;
    $('usageJson').textContent=JSON.stringify(report,null,2);
    $('usagePreview').showModal();
  };
  $('usageDownload').onclick=()=>{
    const data=$('usageJson').textContent;
    if(!data||!$('usagePreview').open)return;
    const link=document.createElement('a'),url=URL.createObjectURL(new Blob([data],{type:'application/json'}));
    link.href=url;link.download='mindpond-usage-'+JSON.parse(data).utcDate+'.json';
    link.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
  };
  $('usagePreview').addEventListener('close',()=>{$('usageJson').textContent='';});
  return {load,search,clear,attention,inspect,reportGap};
};
