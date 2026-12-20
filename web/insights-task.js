/** Read-only manager projection, shared by the role directory and office. */
window.MindPondTaskInsights=(()=>{
  const el=(tag,text,cls)=>{
    const node=document.createElement(tag);
    if(text!=null)node.textContent=text;
    if(cls)node.className=cls;
    return node;
  };
  const states={queued:'待领取',todo:'待办',working:'进行中',doing:'进行中',blocked:'阻塞',waiting:'等待',
    review:'待验收',done:'已完成',cancelled:'已取消'};
  const missing={disabled:'效能记录已关闭',no_observations:'当前记录档位下暂无进度变化',no_timeline:'当前档位下没有执行轨迹',
    no_receipts:'尚未收到用量回执',missing_price:'部分按量回执缺少费用',missing_tokens:'部分回执缺少 Token 数',
    other_meter:'本地、套餐或未知计费未折算为美元',group_limit:'仅显示前 200 个用量分组',
    over_budget:'回执超过汇总上限，请分任务核对',source_overlap:'多来源可能重叠，已择一',
    source_conflict:'同一调用数据冲突，已排除冲突项',unassigned:'切换期间的用量未归属',
    counter_gap:'缺少起点或跨任务',counter_reset:'累计读数下降'};
  const eventNames={claim:'领取',pause:'暂停',resume:'恢复',disconnect:'断开',switch:'切换任务',retry:'重试',
    unbind:'解除绑定',control:'收到控制请求',submit:'交付',done:'完成',cancelled:'取消',stopped:'停止',blocked:'阻塞',
    waiting:'等待',failed:'失败',office_pause:'办公室暂停',leave:'移出办公室',reassign:'转交',
    model_change:'切换模型',model_start:'模型接手',model_unknown_end:'未确认模型阶段结束',model_identified:'确认模型版本'};
  const phases={assignment:'派单',work:'执行',review:'验收',memory:'记忆整理'};
  const meters={local:'本地',billable:'按量',subscription:'套餐',unknown:'计费未知'};
  const verdicts={accept:'通过',revise:'退回返工',reject:'拒绝',unknown:'未验证'};
  const known=v=>v==null?'未知':v?'通过':'未通过';
  const money=v=>v==null?'未知':'US$ '+(v/1e6).toFixed(6);
  const time=at=>new Date(at).toLocaleString('zh-CN',{hour12:false});
  const tokens=t=>t.known?t.knownTokens.toLocaleString('zh-CN'):'未知';
  const origin=item=>item.source.kind==='guided'?'办公室派单':item.office?'办公室范围任务':'角色任务';
  function button(title,handler){
    const b=el('button',title);b.type='button';b.onclick=handler;return b;
  }
  function details(title,key){
    const box=el('details');box.dataset.section=key;box.append(el('summary',title));return box;
  }
  function card(parent,name,value,detail){
    const box=el('div');box.append(el('small',name),el('strong',value));if(detail)box.append(el('small',detail));parent.append(box);
  }
  async function open(api,request){
    const dialog=el('dialog',null,'mp-task-view'),header=el('header'),feedback=el('p'),body=el('section');
    const title=el('h2','任务详情'),close=button('关闭',()=>dialog.close());
    const call=value=>api('insights/task',value);
    const listMode=!request.kind;
    const search=el('input');search.type='search';search.placeholder='在已加载任务中查找名称、办公室或编号';
    search.setAttribute('aria-label','筛选已加载任务');
    let generation=0,focus=request,rows=[],next=null,scroll=0;
    const refresh=button('刷新',()=>load(focus));
    const back=button('返回清单',()=>load(request));
    header.append(title,back,refresh,close);
    feedback.setAttribute('role','status');back.hidden=true;
    dialog.setAttribute('aria-label',listMode?'角色任务清单':'统一任务详情');
    dialog.append(header,feedback,body);
    dialog.onclose=()=>{generation++;dialog.remove();};
    document.body.append(dialog);dialog.showModal();
    function renderList(data,more){
      title.textContent='角色任务清单';
      if(!more)rows=[];
      for(const item of data.items)if(!rows.some(r=>r.uid===item.uid))rows.push(item);
      next=data.next;
      const results=el('div',null,'mp-task-results');
      const draw=()=>{
        const q=search.value.trim().toLowerCase();
        results.replaceChildren();
        for(const item of rows){
          if(q&&![item.title,item.office,item.uid,item.source.taskId].some(v=>v?.toLowerCase().includes(q)))continue;
          const b=button('',()=>{scroll=body.scrollTop;void load(item.source);});
          b.append(el('strong',item.title),el('span',item.archived?'已封存':states[item.status]||item.status),
            el('small',[origin(item),item.office,time(item.at)].filter(Boolean).join(' · ')));
          results.append(b);
        }
        if(!results.childElementCount)results.append(el('p',q?'已加载任务中没有匹配项。':'暂无任务。'));
      };
      search.oninput=draw;draw();body.append(el('h3',data.role),search,results);
      if(next)body.append(button('加载更多任务',()=>load({...request,after:next},true)));
      if(more)results.querySelector('button:nth-last-child('+Math.max(1,data.items.length)+')')?.focus();
    }
    function renderDetail(data,version){
      title.textContent='任务详情';
      const id=el('code',data.uid);id.tabIndex=0;
      const copy=button('复制 ID',async()=>{
        try{await navigator.clipboard.writeText(data.uid);feedback.textContent='已复制统一任务编号。';}
        catch{
          const range=document.createRange();range.selectNodeContents(id);
          const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);
          feedback.textContent='编号已选中，请按 Ctrl / ⌘ + C 复制。';
        }
      });
      const heading=el('div',null,'mp-task-heading');
      heading.append(id,copy);
      body.append(el('h3',data.title),heading,el('small',[origin(data),data.office,
        ({human:'用户创建',role:'角色创建',unknown:'创建者未知'})[data.creator],'来源编号 '+data.source.taskId].filter(Boolean).join(' · ')));
      const grid=el('div',null,'mp-task-cards'),r=data.acceptance;
      card(grid,'当前负责人',data.role,'进度 v'+data.revision);
      card(grid,'任务状态',states[data.status]||data.status,data.archived?'已封存':null);
      const reviewed=r.version?('交付 v'+r.version+' · '+(verdicts[r.verdict]||'尚未验收')):'没有可追溯的交付版本';
      card(grid,'最终验收',known(r.finalPassed),reviewed);
      card(grid,'首次验收',known(r.firstPassed),r.template&&r.template+' · '+r.templateVersion);
      body.append(grid);
      if(data.parentUid)body.append(el('small','父任务 '+data.parentUid));
      const labels=Object.values(data.classification);if(labels.length)body.append(el('p',labels.join(' · ')));
      const measure=el('section');measure.dataset.recordingWindow=String(data.policy.revision);
      body.append(measure);
      if(data.usage){
        const {direct,inclusive,groups,groupCount}=data.usage;
        const costs=el('div',null,'mp-task-cards');
        card(costs,'本任务已知 Token',tokens(direct),'有读数 '+direct.known+' / '+direct.records+' 条');
        if(inclusive.records!==direct.records)card(costs,'含子任务已知 Token',tokens(inclusive));
        card(costs,'已报告费用',money(inclusive.reportedMicrousd),'含子任务');
        card(costs,'另计估算',money(inclusive.estimatedMicrousd),'与已报告费用分列');
        measure.append(el('h4','各记录档位已收回执'),costs);
        if(groups.length){
          const metersBox=details('按模型与执行阶段核对 · '+groups.length+' / '+groupCount,'meters');
          for(const g of groups)metersBox.append(el('p',[g.child?'子任务':null,g.model,phases[g.phase],meters[g.meter],
            tokens(g)+' Token',g.reportedMicrousd!=null?money(g.reportedMicrousd):null,
            g.estimatedMicrousd!=null?'估算 '+money(g.estimatedMicrousd):null].filter(Boolean).join(' · ')));
          measure.append(metersBox);
        }
      }
      if(data.reasons.length)measure.append(el('p',data.reasons.map(r=>missing[r]||r).join('。')+'。','mp-task-gaps'));
      if(!data.timeline?.events.length)return;
      const trail=details('执行轨迹 · 当前记录档位，最新在前','timeline');trail.open=true;
      const steps=el('ol');trail.append(steps);measure.append(trail);
      let attempt=null;
      const append=page=>{
        for(const event of page.events){
          if(attempt!==event.attempt){
            attempt=event.attempt;
            const env=page.environments[attempt];
            steps.append(el('li',['尝试 '+attempt,env?.roleName,env?.host,env?.model?.id||'模型未知',env?.model?.version].filter(Boolean).join(' · '),'mp-task-attempt'));
          }
          const line=el('li');line.append(el('span',(eventNames[event.event]||event.event)+' · 片段 '+event.segment),el('time',time(event.at)));
          steps.append(line);
        }
        if(!page.nextBefore)return;
        const more=button('查看更早记录',async()=>{
          more.disabled=true;
          try{
            const earlier=await call({...focus,before:page.nextBefore});
            if(version!==generation||!more.isConnected)return;
            if(earlier.policy.revision!==data.policy.revision||earlier.revision!==data.revision){
              measure.replaceChildren(el('p','任务或档位已变化，请刷新查看。'));return;
            }
            more.remove();append(earlier.timeline);
          }catch(e){if(version===generation)feedback.textContent=e.message;}
          finally{more.disabled=false;}
        });
        trail.append(more);
      };
      append(data.timeline);
    }
    async function load(input,more=false){
      const version=++generation;
      const same=focus.kind===input.kind&&focus.taskId===input.taskId;
      const expanded=new Map(Array.from(body.querySelectorAll('details'),d=>[d.dataset.section,d.open]));
      const saved=same?body.scrollTop:!input.kind?scroll:0;
      feedback.textContent='读取中…';refresh.disabled=true;
      try{
        const data=await call(input);
        if(!dialog.open||!dialog.isConnected||version!==generation)return;
        focus=input.kind?{...input,expectedUid:data.uid}:request;
        back.hidden=!listMode||!input.kind;
        feedback.textContent='';body.replaceChildren();
        if(input.kind)renderDetail(data,version);else renderList(data,more);
        if(same)for(const box of body.querySelectorAll('details'))if(expanded.has(box.dataset.section))box.open=expanded.get(box.dataset.section);
        if(!more)body.scrollTop=saved;
      }catch(e){
        if(version===generation){
          feedback.textContent=e.message;
          body.replaceChildren();rows=[];
        }
      }finally{if(version===generation)refresh.disabled=false;}
    }
    await load(request);
  }
  function reset(){
    for(const dialog of document.querySelectorAll('dialog.mp-task-view')){
      dialog.close();dialog.remove();
    }
  }
  return {open,reset};
})();
