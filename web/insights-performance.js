/* Optional management surface. A comparison never starts or dispatches work. */
window.MindPondPerformance=(()=>{
  'use strict';
  const {node: el, button} = window.MindPondUI;
  const card=(label,value,hint)=>{
    const box=el('div');box.append(el('small',label),el('strong',value),el('small',hint));return box;
  };
  const select=(name,values,current)=>{
    const input=el('select');input.setAttribute('aria-label',name);
    for(const [id,text] of Object.entries(values))input.append(new Option(text,id));
    if(current!=null)input.value=String(current);
    return input;
  };
  function field(parent,name,control){
    const label=el('label',name);label.append(control);parent.append(label);return control;
  }
  function table(headers,rows){
    const wrap=el('div',null,'mp-perf-table'),t=el('table'),head=t.createTHead().insertRow(),body=t.createTBody();
    wrap.tabIndex=0;
    for(const name of headers){const th=el('th',name);th.scope='col';head.append(th);}
    for(const cells of rows){
      const row=body.insertRow();
      for(const value of cells)row.insertCell().append(value??'未知');
    }
    wrap.setAttribute('aria-label','可横向滚动查看全部列');
    wrap.append(t);
    return wrap;
  }
  const percent=value=>value==null?'未知':(value*100).toFixed(1)+'%';
  const rate=s=>s.count?percent(s.rate)+' · '+s.passed+'/'+s.count:'未知';
  const money=n=>n==null?'未知':'$'+(n/1e6).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:6});
  const duration=n=>n==null?'未知':n<60000?(n/1000).toFixed(1)+' 秒':(n/60000).toFixed(1)+' 分钟';
  const date=n=>new Date(n).toLocaleString('zh-CN',{hour12:false});
  const status=x=>x==null?'未知':x?'通过':'未通过';
  const names={quality:'质量优先',autonomy:'自主优先',cost:'成本优先',balanced:'平衡',custom:'自定义'};
  const dimensions={quality:'质量',robustness:'鲁棒性',efficiency:'效率',documentation:'文档'};
  const kinds={error:'确认错误',corrected:'已修正',supervision:'主管纠偏',clarification:'澄清',authorization:'必要授权',dependency:'外部阻塞'};
  const facets={specialty:'专业',workType:'任务',difficulty:'难度',risk:'风险',workload:'工作量',verifiability:'可验证性'};
  const level=new Map([['low','低'],['medium','中'],['normal','常规'],['high','高']]);
  const scenario=labels=>Object.entries(facets).filter(([k])=>labels[k]).map(([k,title])=>
    title+' '+(['difficulty','risk','workload'].includes(k)?level.get(labels[k])||labels[k]:labels[k])).join(' · ')||'未分类';
  function renderGroups(container,groups,officeName){
    const search=el('input');search.type='search';search.placeholder='筛选专业、任务类型、角色或模型';
    search.setAttribute('aria-label','筛选可比组');
    const list=el('div'),more=button('再显示 20 组',()=>{limit+=20;draw();});
    let limit=20;
    function draw(){
      const query=search.value.trim().toLowerCase(),cohorts=new Map();
      for(const group of groups){
        if(!cohorts.has(group.scenario))cohorts.set(group.scenario,[]);
        cohorts.get(group.scenario).push(group);
      }
      list.replaceChildren();
      const matches=[...cohorts.values()].filter(items=>items.some(g=>[scenario(g.labels),g.name,g.model?.id,g.host,g.client?.name,g.template,g.officeId,officeName?.(g.officeId)]
        .some(text=>text?.toLowerCase().includes(query))));
      if(!matches.length)list.append(el('p','没有匹配的交付。'));
      for(const items of matches.slice(0,limit)){
        const sample=items[0],caption=el('div',null,'mp-perf-context');
        caption.append(el('strong',scenario(sample.labels)),el('small',[sample.officeId?'办公室 · '+(officeName?.(sample.officeId)??sample.officeId):'独立任务',
          sample.template?sample.template+' · '+sample.templateVersion:'无模板'].join(' / ')));
        const rows=items.map(g=>{
          const m=g.metrics,identity=el('div'),outcome=el('div'),score=el('div'),evidence=el('div');
          identity.append(el('strong',(g.name||g.roleId)+(g.roleRevision?' · v'+g.roleRevision:'')),
            el('small',[(g.client?.name||g.host||'宿主未知'),g.client?.version,g.model?.provider,g.model?.id||'模型未知',g.model?.version].filter(Boolean).join(' · ')));
          outcome.append(el('strong',rate(m.final)),el('small',m.final.interval?'95% 区间 '+m.final.interval.map(percent).join('–'):'暂无有效验收'));
          evidence.append(el('span','已评 '+m.final.count+'/'+m.eligible+' · '+percent(m.coverage)),
            el('small','用户 '+m.human+' · 核验清单 '+m.packet+' · 外部引用 '+m.reference));
          if(g.score!=null)score.append(el('strong',g.score+' 分','mp-perf-score'));
          else score.append(el('span','暂不比较'),el('small',g.reasons.join('、')));
          const ratings=m.ratings.map(r=>dimensions[r.name]+' '+r.mean.toFixed(1)+'（'+r.count+'）').join(' · ');
          return [identity,outcome,rate(m.first),evidence,m.reworked+' / '+m.lateReturns,
            rate(m.autonomous),money(m.fullCost),score,ratings||'未知'];
        });
        list.append(caption,table(['角色 · 宿主与模型','最终通过率','首次通过率','验收覆盖','返工 / 迟退','自主通过率','单均实报','比较依据','维度均分（样本）'],rows));
      }
      more.hidden=matches.length<=limit;
    }
    search.oninput=()=>{limit=20;draw();};container.append(search,list,more);draw();
  }
  function renderExpenses(box,data){
    const m=data.totals,phases={assignment:'派单',work:'执行',review:'复核',memory:'记忆'},
      meters={local:'本地',subscription:'套餐',billable:'按量',unknown:'未知'};
    const totals=el('div',null,'mp-perf-cards');
    totals.append(card('实报金额小计',money(m.reported),'单位 USD'),card('估算金额小计',money(m.estimated),'与实报分列'),
      card('已知 Token',m.withTokens?m.knownTokens.toLocaleString():'未知','有完整 Token 回执的任务 '+m.complete+'/'+m.tasks),
      card('活跃时长中位数',duration(m.activeMedianMs),'有闭合执行片段 '+m.activeSamples+'/'+m.tasks));
    box.append(totals,el('p','包含返工及关联子任务。套餐和本地负载单列，缺失的费用不会视为免费。'));
    if(data.meters.length)box.append(table(['模型','计费','阶段','来源','回执','已知 Token','实报 USD','缺账单'],
      data.meters.map(r=>[r.model,meters[r.meter],phases[r.phase],r.source,r.records,r.tokens?.toLocaleString(),money(r.reported),r.missing])));
    else box.append(el('p','当前交付尚无可归属的模型用量回执。'));
  }
  function renderProblems(box,data,submit,api,openActivity){
    box.append(el('p','相同角色、场景和问题标签下按任务计数。修正日期前后展示各自通过率，澄清、授权和外部阻塞单列。'));
    if(data.problems.length)box.append(table(['角色 / 场景','问题标签','出错任务','标注','最近修正','修正前','修正后'],
      data.problems.map(p=>[p.name+' · '+scenario(p.labels),p.category,p.occurrences,
        [...new Set(p.reasons)].map(v=>kinds[v]+' × '+p.reasons.filter(k=>k===v).length).join(' · '),
        p.fixedAt?date(p.fixedAt):'尚未修正',rate(p.before),rate(p.after)])));
    if(data.annotations?.length){
      const details=el('details');details.append(el('summary','标注依据 · '+data.annotations.length));
      details.ontoggle=()=>{
        if(!details.open||details.children.length>1)return;
        details.append(table(['任务','交付','标注时间','类型','标签','证据编号或版本'],data.annotations.slice().sort((a,b)=>b.at-a.at)
          .map(n=>[n.uid,'v'+n.version,date(n.at),kinds[n.kind],n.category,n.reference])));
      };
      box.append(details);
    }
    if(!data.tasks?.length)return;
    const form=el('form',null,'mp-perf-controls');
    const tasks=field(form,'交付记录',select('交付记录',Object.fromEntries(data.tasks.map(t=>[t.uid,
      date(t.at)+' · '+t.name+' · '+t.uid.slice(-8)+' · v'+t.version+' · '+status(t.final)]))));
    const kind=field(form,'原因',select('原因',kinds));
    const category=field(form,'问题标签',el('input'));category.maxLength=64;category.required=true;
    const reference=field(form,'证据编号或版本',el('input'));reference.maxLength=160;reference.required=true;
    const save=el('button','记录标注');save.type='submit';form.append(save);
    const focus=el('div',null,'mp-perf-controls'),selected=new Map();
    const update=()=>{
      const uid=tasks.value,task=selected.get(uid);
      focus.replaceChildren(el('strong',task?.title||'当前交付'),el('small','编号尾号 '+uid.slice(-8)));
      if(task)focus.append(button('查看任务详情',()=>window.MindPondTaskInsights.open(api,task.source)));
      if(openActivity)focus.append(button('复盘这个任务的记忆',()=>openActivity({uid,title:task?.title})));
      const more=el('details');more.append(el('summary','完整任务编号'),el('code',uid));focus.append(more);
    };
    update();tasks.onchange=update;
    // Names come from the current permitted task, never the stored report.
    api('insights/task',{kind:'titles',refs:data.tasks.map(({uid,sourceRevision})=>({uid,sourceRevision}))}).then(result=>{
      if(!box.isConnected)return;
      for(const item of result.items)selected.set(item.uid,item);
      for(const option of tasks.options){
        const task=selected.get(option.value);
        if(task?.title)option.textContent=task.title+' · '+option.textContent;
      }
      update();
    }).catch(()=>{if(box.isConnected)focus.append(el('small','未能核对任务名称，可刷新重试。'));});
    let key;
    form.oninput=()=>{key=null;};
    form.onsubmit=e=>{
      e.preventDefault();
      const t=data.tasks.find(row=>row.uid===tasks.value);
      submit(save,{action:'annotate',uid:t.uid,expectedRevision:t.sourceRevision,version:t.version,
        recordingRevision:data.recording.revision,key:key??=crypto.randomUUID(),category:category.value,
        kind:kind.value,reference:reference.value});
    };
    box.append(el('h3','按交付版本追加标注'),focus,form);
  }
  function renderPolicy(box,data,submit){
    const p=data.policy;
    const form=el('form',null,'mp-perf-controls');
    const strategy=field(form,'偏好',select('偏好',names,p.strategy));
    const number=(title,v,min=0,max=100)=>{
      const input=el('input');input.type='number';input.required=true;input.min=min;input.max=max;input.value=v;
      return field(form,title,input);
    };
    const minSamples=number('最少验收数',p.minSamples,2,500),minCoverage=number('最低验收覆盖 %',p.minCoverage),
      minPass=number('最低通过率 %',p.minPass);
    const weights=['质量权重','成本权重','自主权重'].map((n,i)=>number(n,p.weights[i]));
    const update=()=>{for(const control of weights)control.parentElement.hidden=strategy.value!=='custom';};
    strategy.onchange=update;update();
    const save=el('button','另存为新策略');save.type='submit';form.append(save);
    form.onsubmit=e=>{
      e.preventDefault();
      submit(save,{action:'configure',recordingRevision:data.recording.revision,expectedRevision:data.current,
        rules:{strategy:strategy.value,minSamples:+minSamples.value,minCoverage:+minCoverage.value,minPass:+minPass.value,weights:weights.map(w=>+w.value)}});
    };
    box.append(form,el('p','分数只在相同分类、归属和模板中比较。质量和自主性取通过率的 Wilson 95% 区间下限。成本按已报告单均账单相对同组最大值计算，缺账单时停用含成本比较。'),
      el('small','权重按质量 / 成本 / 自主排列。质量优先 1 / 0 / 0，成本优先 2 / 7 / 1，自主优先 3 / 0 / 7，平衡 5 / 3 / 2。策略调整不会启动任务。'));
  }
  async function mount(container,api,context={}){
    const root=el('section',null,'mp-perf'),content=el('div'),message=el('p');
    message.setAttribute('role','status');root.append(message,content);container.replaceChildren(root);
    const candidates=!!context.officeId;
    let days=30,policyRevision,tab='compare',serial=0;
    const endpoint=body=>api('insights/performance',body);
    const filter=()=>({days,policyRevision,...(candidates?{officeId:context.officeId,onlyMembers:true}:{})});
    async function submit(btn,body){
      btn.disabled=true;
      try{await endpoint(body);if(body.action==='configure')policyRevision=undefined;await load();}
      catch(e){message.textContent=e.message;btn.disabled=false;}
    }
    async function load(id){
      const ticket=++serial;
      content.replaceChildren();message.textContent='正在核对交付和用量…';
      try{
        const data=await endpoint(id?{action:'history',id}:{action:'summary',...filter()});
        if(ticket!==serial||root.parentNode!==container)return;
        message.textContent='';
        if(data.recording.mode==='off'){message.textContent='效能记录已关闭。可在连接设置中启用基础统计。';return;}
        const controls=el('div',null,'mp-perf-controls mp-perf-filter');
        if(id)controls.append(el('strong','留存报告 · '+date(data.at)+' · 策略 v'+data.revision),button('回到当前数据',()=>load()));
        else{
          const period=select('按最后交付时间',{7:'近 7 天',30:'近 30 天',90:'近 90 天',365:'近一年',0:'本档全部'},days);
          period.onchange=()=>{days=Number(period.value);load();};
          const version=select('策略版本',Object.fromEntries(data.versions.map(v=>[v,'策略 v'+v+(v===data.current?' · 当前':'')])),data.revision);
          version.onchange=()=>{policyRevision=Number(version.value);load();};
          controls.append(period,version,el('small',names[data.policy.strategy]),button('刷新',()=>load()));
          if(!candidates&&data.totals.tasks)controls.append(button('保留本次报告',e=>submit(e.currentTarget,{action:'pin',...filter(),policyRevision:data.revision,hash:data.hash})));
          if(!candidates&&data.history.length){
            const history=select('最近 12 份报告',{'':'留存报告',...Object.fromEntries(data.history.map(h=>[h.id,date(h.at)]))});
            history.onchange=()=>{if(history.value)load(history.value);};controls.append(history);
          }
        }
        const m=data.totals,overview=el('div',null,'mp-perf-cards');
        overview.append(card('有交付的主任务',m.tasks,'正式样本 '+m.eligible+' · 未评价 '+m.unreviewed),
          card('最终通过',rate(m.final),'验收覆盖 '+percent(m.coverage)),
          card('首次通过',rate(m.first),'返工 '+m.reworked+' · 延迟退回 '+m.lateReturns),
          card('已知 Token',m.withTokens?m.knownTokens.toLocaleString():'未知','实报金额小计 '+money(m.reported)));
        if(!candidates&&!id&&context.openActivity){
          const help=el('div',null,'mp-perf-start'),intro=el('div');
          intro.append(el('strong','从一次任务看记忆的作用'),el('p',data.recording.mode==='deep'?
            '下面统计交付与验收。要查 Agent 采用、放弃了哪条记忆，先打开记忆复盘。':
            '当前只记录基础统计。查看记忆复盘可以了解需要哪些记录。'));
          help.append(intro,button('查看记忆复盘',()=>context.openActivity()));content.append(help);
        }
        content.append(controls);
        if(m.tasks)content.append(overview);
        const omitted=data.tasks?.filter(t=>t.warnings.length).length;
        if(omitted)content.append(el('p',omitted+' 条任务有计数缺口、冲突或未归属用量。请在单项任务的用量记录中核对。'));
        if(data.limited)content.append(el('p','仅分析最近 500 条主任务交付。请缩小时间范围。'));
        const body=el('div'),nav=el('div',null,'mp-perf-controls');
        const tabs={compare:'角色、宿主与模型',cost:'消耗',problems:'问题复盘',...(!id?{settings:'比较策略'}:{})};
        function draw(){
          if(!tabs[tab])tab='compare';
          nav.replaceChildren();body.replaceChildren();
          if(!candidates)for(const [name,text] of Object.entries(tabs)){
            const b=button(text,()=>{tab=name;draw();});b.setAttribute('aria-pressed',String(tab===name));nav.append(b);
          }
          if(tab==='settings')return renderPolicy(body,data,submit);
          if(!m.tasks){
            const empty=el('section',null,'mp-perf-empty');
            const next=el('p');
            if(candidates)next.textContent='可以直接指定负责人，或调整时间范围后再查看。';
            else{
              const rooms=el('a','前往办公室');rooms.href='#officeRooms';
              next.append(rooms,'，在「任务」里点「新建任务」。角色提交后显示交付数据，验收后才计入通过率。');
            }
            empty.append(el('strong','当前范围内暂无交付'),next);
            return body.append(empty);
          }
          if(tab!=='settings')body.append(el('small','表格可横向滚动查看全部列。','mp-perf-scroll'));
          if(tab==='cost')renderExpenses(body,data);
          else if(tab==='problems')renderProblems(body,data,submit,api,context.openActivity);
          else renderGroups(body,data.groups,context.officeName);
        }
        content.append(nav,body,el('small','生产观察 · 自建任务不计正式通过率。自选评价和抽查均可能存在偏差，不能据此推断角色或记忆带来的增益。'));
        draw();
      }catch(e){if(ticket===serial){message.textContent=e.message;content.replaceChildren(button('重试',()=>load()));}}
    }
    await load();
  }
  return {mount};
})();
