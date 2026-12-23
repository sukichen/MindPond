/* Human management only. Keep notes and individual receipts out of downloads,
 * navigation URLs, console output and browser storage. */
'use strict';
window.MindPondFeedback = function ({$,api,run,show,openMemory,empty,text,button,state,notice,when,confirm}) {
  const send = input => api('./api/memory/usage',input);
  const dialog=$('usageDialog'),body=$('usageDetail'),filters=$('usageFilter'),build=$('usageBuild');
  const labels={
    not_recalled:'应该查却没有查',not_saved:'应该保存却未保存',not_linked:'应该关联却未关联',
    helpful:'有帮助',neutral:'无需这条记忆',missed:'该找到却没找到',irrelevant:'结果不相关',incorrect:'内容有误',
    outdated:'内容过期',incomplete:'信息不全',bad_link:'关联不当',misapplied:'材料够用但用错了',
    memory:'修正或补充记忆',association:'调整关联',curation:'调整整理方式',retrieval:'调整检索',
    guidance:'调整 Agent 指引',upgrade:'升级服务版本',helped:'复验有帮助',recurred:'问题复发',
    brief:'任务简报',search:'记忆搜索',workbench:'工作台搜索',conversation:'对话回忆',api:'其他接口',legacy:'版本未知',
    used:'采用',rejected:'不适用',unassessed:'未判断',completed:'完成',partial:'部分完成',failed:'失败',
    unknown:'未知',mixed:'报告不一致',pending:'待复核',reviewed:'已复核',deferred:'推迟',dismissed:'已搁置',
    missing_anchor:'缺少入口',open:'待处理',waiting:'待复验',verified:'复验有帮助',rated:'已评价',
    ready:'有新检索可核对',suggested:'Agent 提醒',new:'待评价',uncertain:'证据不足',stale:'需要重新预览'
  };
  const actions={gap:'手动报遗漏',rate:'用户评价',change:'登记改动',dismiss:'搁置',verify:'后续使用'};
  const assessments=['helpful','missed','outdated','incorrect','incomplete','irrelevant','bad_link','misapplied','neutral'];
  const interventions=['memory','association','curation','retrieval','guidance','upgrade'];
  const phrase=(k)=>labels[k]||k;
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
  const sourceLabel=s=>({codex:'Codex 线程',opencode:'OpenCode 会话',session:'MindPond 会话'})[s]||'会话';
  const prompt=r=>r.prompt||r.taskTitle||r.reportedTask;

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
  function search(pages){
    const version=++searchVersion;
    const box=$('searchFeedback');
    box.replaceChildren();box.hidden=!pages.length;
    if(!pages.length)return;
    const picker=document.createElement('select');
    picker.setAttribute('aria-label','要反馈的检索页');
    pages.forEach((page,i)=>picker.append(new Option('第 '+(i+1)+' 页 · '+page.results.length+' 条',page.recallId)));
    picker.value=pages.at(-1).recallId;
    box.append(text('span',pages.at(-1).results.length?'这次回忆帮上忙了吗？':'原本应该找到记忆吗？'));
    if(pages.length>1)box.append(picker);
    box.append(button('评价这次检索',()=>inspect(picker.value)),button('跟进与复验',()=>show('usage'),'text-btn'));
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
      (c.recalls&&!total(c.ratings)?'可在下方选择一次检索，留下首条评价。':''));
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
    $('usageQueue').replaceChildren(...['suggested','open','waiting','ready','verified'].map(key=>{
      const b=button(phrase(key)+' '+data.queue[key],async()=>{filters.value=key;await list();});
      b.dataset.filter=key;b.setAttribute('aria-pressed',String(key===filters.value));return b;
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
  async function list(more=false){
    const version=++listRequest,filter=filters.value,container=$('usageRows');
    $('usageMore').hidden=true;
    if(!more){before=undefined;container.replaceChildren();}
    for(const b of $('usageQueue').children)b.setAttribute('aria-pressed',String(b.dataset.filter===filter));
    $('usageInboxHint').textContent=({
      suggested:'这些检索有 Agent 提出的待核线索。请先核实来源和实际影响，再单独处理每条线索。',
      curator:'这里列出已交给整理角色的回执。整理建议与用户评价分别保存。',
      waiting:'用同一读取范围完成一次新的相似任务，然后在原问题中选择这次检索。请留出新检索给复验，勿重复评价。',
      open:'先核对当时交付的材料。修正记忆或调整软件后，再在这里登记改动。',
      ready:'同一读取范围里有新的检索首页。请确认任务确实可比，再记录复验。',
      verified:'遇到相似任务时，选择新的检索记录，核对改动是否持续有效或发生复发。',
      empty:'没有返回结果本身不代表漏召回。只有实际缺失时才标记问题。'
    })[filter]||'选择一条记录核对详情。这里展示升级后的检索和手动报告的遗漏。';
    $('usageClear').hidden=!searchTerm;
    const data=await send({action:'list',filter,before,search:searchTerm||undefined});
    if(version!==listRequest)return;
    if(!data.rows.length&&!more&&searchTerm){
      container.append(empty('没有找到匹配的记录','可调整筛选或缩短关键词。旧回执可能没有保存搜索词。'));return;
    }
    if(!data.rows.length&&!more)container.append(empty(filter==='recent'?'还没有可评价的检索':'当前没有此类记录',
      filter==='recent'?'完成一次搜索或任务简报后，在这里查看。':'可切换筛选条件查看其他记录。'));
    for(const r of data.rows){
      const item=text('article','','usage-record'),left=text('div'),badges=text('div','','row');
      left.append(text('strong',prompt(r)||describe(r),'usage-prompt'));
      if(prompt(r))left.append(hint(describe(r)));
      const task=r.taskTitle||r.reportedTask;
      if(task&&task!==prompt(r))left.append(text('p','任务 · '+task,'muted usage-prompt'));
      if(r.sessionId)left.append(text('p',sourceLabel(r.sessionSource)+' · '+r.sessionId,'muted usage-session-id'));
      else if(!prompt(r))left.append(hint(r.recallId?'原始检索词未留存 · 回执 '+short(r.recallId):'无检索回执'));
      if(r.curator)badges.append(text('span','整理角色 · '+phrase(r.curator),'usage-tag'));
      if(r.used||r.rejected||r.unassessed)badges.append(text('span',summary({used:r.used,rejected:r.rejected,unassessed:r.unassessed}),'muted'));
      if(r.suggestions)badges.append(text('span',r.suggestions+' 条线索','badge'));
      badges.append(text('span',r.verdict?phrase(r.verdict):'待评价',r.verdict?'usage-tag':'muted'));
      const action=button(r.rootId?'跟进记录':'查看并评价',()=>inspect(r.recallId||r.rootId));
      item.append(left,badges,action);container.append(item);
    }
    before=data.before;$('usageMore').hidden=!before;
  }
  async function load(){await Promise.all([metrics(),list()]);}

  function callContext(data){
    const {receipt:r,context:c}=data,box=text('section','','usage-context');
    if(!c)return box;
    const input=c.input||{},f=c.focus;
    const task=input.task||(r.channel==='brief'&&!f?.id?input.query:undefined);
    box.append(text('span',task===input.query&&task?'任务简报':'检索内容','muted'));
    if(input.query)box.append(text('p',input.query,'usage-query'));
    else if(input.nodeId)box.append(heading('起点记忆',input.nodeId));
    else box.append(hint('该回执没有留存原始检索词。'));
    if(task&&task!==input.query)box.append(heading('发起任务',task));
    if(input.queries?.length)box.append(heading('补充搜索',input.queries.join(' · ')));
    const conditions=Object.entries({spaceId:'范围',memoryType:'类型',tags:'标签',dimension:'维度',layer:'层级',asOf:'截至'})
      .flatMap(([k,label])=>input[k]?[label+' '+[input[k]].flat().join('、')]:[]);
    if(input.events)conditions.push('原始事件');
    if(conditions.length)box.append(heading('筛选条件',conditions.join(' · ')));
    if(f?.ambiguous)box.append(hint('当时有多个任务并行，无法确认这次检索归属哪个任务。'));
    if(f?.id){
      box.append(heading(f.source==='guided'?'关联任务':'当时执行中',f.title||f.id));
      box.append(heading('任务 ID',f.id));
      if(f.runId)box.append(heading('执行 ID',f.runId));
    }
    for(const t of c.tasks)box.append(heading('任务 · '+phrase(t.outcome),t.task||'未记录说明'));
    if(c.moreTasks)box.append(hint('只展示最近 8 份任务报告。'));
    if(c.hostId)box.append(heading('调用方',c.hostId));
    if(c.runId)box.append(heading('运行 ID',c.runId));
    if(c.sessionId){
      box.append(heading(sourceLabel(c.sessionSource),c.sessionId));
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
          part.append(hint(when(t.createdAt)+' · '+phrase(t.channel)),text('p',t.query||t.task||'未留存检索词'));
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
      row.append(reveal);
      box.append(row,panel);
    }else box.append(hint('未记录会话 ID，无法定位到具体对话。'));
    return box;
  }

  function curatorPanel(data){
    const {receipt:{recallId},review}=data;
    if(review?.status==='suggested'){
      const message=text('section','','usage-reply');
      message.append(text('strong','整理角色建议 · '+phrase(review.verdict)),text('p',review.reason,'usage-record-text'),
        hint(when(review.at)+' · 仅供核对，不计入用户评价。'));
      return message;
    }
    const d=document.createElement('details'),panel=text('div','','usage-assignment');
    d.append(text('summary',review?'整理角色复核 · '+(review.status==='pending'?'已授权':'需要重新预览'):'请整理角色协助复核'),panel);
    if(review){
      panel.append(hint(review.status==='pending'?review.curator+'（'+review.host+' · '+review.chat+'）可以在 '+when(review.expires)+' 前查阅已确认的材料。':
        '授权已过期或材料已变化。请撤回后重新预览。'),
        button('撤回复核',async()=>{
          await send({action:'withdrawReview',recallId,reviewId:review.reviewId});
          if(d.isConnected){await inspect(recallId);if(state.view==='usage')await list();}
        }));
      return d;
    }
    panel.append(hint('先在「整理记忆」授权专属整理角色。确认后，指定角色可读取这次预览的内容，给出建议。'));
    const preview=text('div','','usage-assignment');
    let attempt=0;
    const loadPreview=async(includeScenes=false)=>{
      const ticket=++attempt;
      preview.replaceChildren();
      const result=await send({action:'reviewPreview',recallId,includeScenes});
      if(ticket!==attempt||!d.isConnected)return;
      const {packet,curator,host,chat,expires,fingerprint,canIncludeScenes}=result;
      preview.append(text('strong','发给 '+curator+' 的全部材料'),heading('接收会话',host+' · '+chat),
        hint('授权至 '+when(expires)+'。请核对检索词、任务、会话标识和记忆片段，确保适合分享。'));
      if(canIncludeScenes){
        const choice=document.createElement('input');choice.type='checkbox';choice.checked=includeScenes;
        const holder=text('label','','check');
        holder.append(choice,text('span','同时分享检索前的本机会话片段和本次返回的原始事件片段'));
        choice.onchange=()=>run(()=>loadPreview(choice.checked));
        preview.append(holder);
      }
      const approve=button('确认分享本次材料',async()=>{
        if(ticket!==attempt||!d.isConnected)return;
        await send({action:'shareReview',recallId,includeScenes,fingerprint,confirmed:true});
        if(d.isConnected){await inspect(recallId);if(state.view==='usage')await list();}
      });
      preview.append(text('pre',JSON.stringify(packet,null,2),'usage-packet'),approve);
    };
    panel.append(button('预览复核材料',()=>loadPreview()),preview);
    return d;
  }

  function evidence(data){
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
      if(n.preview)sample.append(text('p',n.preview,'usage-record-text'));
      else if(n.id)sample.append(hint(n.changed?'版本已变化，无法还原当时交付的内容。':'未保留可验证的片段。'));
      if(n.reason)sample.append(hint('判断依据 · '+n.reason));
      if(n.context)sample.append(heading('使用情境',n.context));
      d.append(sample);
    }
    for(const p of data.reports)d.append(hint('Agent 报告 · '+phrase(p.outcome)+' × '+p.n));
    if(data.signals.length)d.append(text('strong','Agent 建议 · 需核实，最多显示 50 条'));
    for(const s of data.signals){
      const mark=hint(phrase(s.status)+' · '+s.reason);d.append(mark);
      if(s.context&&!data.entries.some(n=>n.context===s.context))d.append(heading('适用情境',s.context));
      if(s.status!=='pending')continue;
      const controls=document.createElement('details');
      const status=fixed(['reviewed','deferred','dismissed']),reason=document.createElement('input');reason.maxLength=240;
      controls.append(text('summary','处理这条建议'),field('已核实的处理结果',status),field('简述依据',reason),
        hint('处理后不能改回待复核。此操作不修改记忆，也不代替使用复验。'),
        button('确认处理建议',async()=>{
          if(!status.value||!reason.value.trim())throw Error('请填写处理结果和依据。');
          const result=await send({action:'resolve',recallId:r.recallId,signalId:s.id,status:status.value,reason:reason.value});
          mark.textContent=phrase(result.status)+' · '+s.reason;controls.remove();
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
        dialog.dataset.saving='true';
        try{
          await send({action:'gap',value:issue.value,rootId,owner:scope,note:input.value});
          if(connection===session){await inspect(rootId);await load();}
        }finally{dialog.dataset.saving='false';}
      },'primary'));
    dialog.showModal();
  }

  async function inspect(recallId,preferred){
    const v=++detailRequest;
    const data=await send({action:'detail',itemId:recallId});
    if(v!==detailRequest)return;
    const {receipt:r,events,state:phase}=data;
    const rootId=r.rootId||recallId,last=events.at(-1),expected=last?.id;
    $('usageTitle').textContent='使用反馈 · '+phrase(phase);
    body.replaceChildren(text('strong',describe(r)),hint('构建 '+short(r.buildId)+' · 反馈仅保存在这台服务上。'));
    if(r.rootId&&r.rootId!==r.recallId&&r.recallId)body.append(button('查看最初报告的问题',()=>inspect(r.rootId),'text-btn'));
    if(r.recallId){
      const records=evidence(data);
      records.open=!!data.signals.length||r.returned<=4;
      body.append(callContext(data),records,curatorPanel(data));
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
            if(v===detailRequest)panel.replaceChildren(hint(describe(follow.receipt)+' · '+short(follow.receipt.buildId)),callContext(follow),evidence(follow));
          },'text-btn'),panel);
        }
        history.append(line);
      }
      body.append(history);
    }
    const input=document.createElement('textarea');
    input.maxLength=240;input.rows=2;input.placeholder='选填。简述任务、影响或改动，不要填写密钥或对话原文。';
    const save=async(action,values={})=>{
      if(v!==detailRequest||dialog.dataset.saving==='true')return;
      const session=connection;
      dialog.dataset.saving='true';
      try{
        await send({action,rootId,...(action==='rate'?{}:{expected}),...(action==='forget'?{}:{note:input.value}),...values});
        if(session!==connection)return;
        if(action==='forget')dialog.close();
        else await inspect(rootId);
        notice(({rate:'已记录本次评价',change:'已登记，等待下一次真实使用',verify:'已记录复验结果',dismiss:'已搁置',forget:'已清除此问题的人工反馈'})[action]);
        if(state.view==='usage')await load();
        else {
          if(state.search)search([state.search.response,...(state.search.continuations||[])]);
          void attention();
        }
      }finally{dialog.dataset.saving='false';}
    };
    if(phase==='new'){
      const verdict=fixed(r.returned?assessments:['missed','neutral']);verdict.id='usageVerdict';
      body.append(field('对实际工作的影响',verdict),field('本地备注',input),
        hint('如果这是为旧问题做的复验，请从「待复验」中选择这次检索，保留这条回执。'),
        button('记录评价',()=>{
          if(!verdict.value)throw Error('请先选择对任务的影响。');
          return save('rate',{value:verdict.value});
        },'primary'));
    }else if(phase==='waiting'||phase==='verified'){
      const prompt=phase==='waiting'?'选择改动后的相似任务':'再次核对是否持续有效';
      const chooser=text('div','','usage-chooser');
      body.append(text('h3',prompt),hint('需要同一读取范围、尚未评价的新检索首页。相似性和实际帮助由你核实。'),chooser);
      await followups(chooser,rootId,expected,phase,save,input,()=>v===detailRequest,preferred);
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
      body.append(block,button('暂时搁置',()=>save('dismiss'),'text-btn'));
    }
    if(last)body.append(button('清除本问题的人工反馈',async()=>{
      if(await confirm('删除本问题的评价、备注、改动和复验历史。原检索、Agent 报告和记忆内容会保留。',{title:'清除这组反馈？',accept:'确认清除',danger:true}))
        await save('forget',{confirmed:true});
    },'text-btn'));
    if(!dialog.open)dialog.showModal();
    body.scrollTop=0;
  }
  async function followups(box,rootId,expected,phase,save,input,current,preferred){
    const picker=fixed([]),items=new Map(),details=text('div');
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
    let before;
    const more=button('更早的可用检索',()=>page());
    async function page(){
      const res=await send({action:'candidates',rootId,expected,before});
      if(!current())return;
      for(const row of res.rows){
        items.set(row.recallId,row);
        picker.append(new Option((prompt(row)?prompt(row).slice(0,60)+' · ':'')+describe(row)+' · '+short(row.recallId),row.recallId));
      }
      before=res.before;more.hidden=!before;
    }
    picker.onchange=()=>run(async()=>{
      const recallId=picker.value;same.checked=false;same.disabled=true;
      details.replaceChildren();pass.disabled=fail.disabled=true;
      if(!recallId)return;
      const result=await send({action:'detail',itemId:recallId});
      if(!current()||picker.value!==recallId)return;
      const records=evidence(result);records.open=true;
      details.replaceChildren(hint('检索构建 '+short(result.receipt.buildId)),callContext(result),records);
      pass.disabled=!result.receipt.returned;fail.disabled=false;same.disabled=false;
    });
    await page();
    if(!current())return;
    if(!items.size)box.append(hint('还没有符合条件的新检索。下次任务完成后再打开本问题。'));
    else box.append(field('新检索',picker),more,details,label);
    if(phase==='waiting'||items.size)box.append(field('本地备注',input));
    if(items.size){same.disabled=pass.disabled=fail.disabled=true;box.append(actions);}
    if(preferred&&items.has(preferred)){picker.value=preferred;await picker.onchange();}
  }
  function clear(){
    ++connection;++detailRequest;++summaryRequest;++listRequest;++attentionVersion;attentionCount(0);
    report=null;before=undefined;$('usageId').value='';searchTerm='';$('usageSearch').value='';$('usageClear').hidden=true;
    for(const node of [dialog,$('usagePreview')])if(node.open)node.close();
    for(const id of ['usageMetrics','usageRows','usageBreakdown','usageQueue','usageJson','usageDetail','usageFollowups'])$(id).replaceChildren();
    build.replaceChildren(new Option('全部版本','all'));
    $('usageExport').disabled=true;$('usageMore').hidden=true;search([]);
  }
  dialog.addEventListener('cancel',e=>{if(dialog.dataset.saving==='true')e.preventDefault();});
  dialog.addEventListener('close',()=>{if(!dialog.open){++detailRequest;body.replaceChildren();}});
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
  filters.onchange=()=>run(()=>list());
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
  return {load,search,clear,attention};
};
