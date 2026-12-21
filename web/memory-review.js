/* Scoped human review. Render all submissions as plain text. Do not put
 * selected sources, review notes or returned receipts in browser storage. */
'use strict';
window.MindPondReview=function({$,api,run,show,empty,text,button,state,notice,when,confirm}){
  const send=input=>api('./api/memory/knowledge-review',input);
  const rows=$('reviewRows'),detail=$('reviewDetail'),scope=$('reviewScope'),hint=$('reviewHint'),pager=$('reviewPager');
  const modes={pending:$('reviewPending'),sources:$('reviewMaterials'),history:$('reviewHistory')};
  const labels={office:'办公室',project:'项目',role:'角色',knowledge:'原理与知识',skill:'操作技能',rule:'通用规则',
    prompt:'提示词',memory:'记忆',case:'案例',publication:'知识条目',collection:'整理草案',office_update:'修改记忆',
    office_save:'新增记忆',office_link:'建立关联',observation:'工作观察',script:'脚本说明',guidance:'工作指引',
    convention:'办公室规范',pending:'待审核',approved:'已发布',rejected:'已退回',assigned:'待整理',proposed:'已提交',
    cancelled:'已撤回',expired:'已到期',skipped:'资料不足',environment:'工作环境',directory:'目录',tool:'工具',
    overview:'项目简介',feature:'功能',module:'模块',workflow:'工作流',technique:'专业方法',
    constraint:'约束条件',user_guidance:'用户引导'};
  let view='pending',offset=0,seq=0,readSeq=0,names=new Map(),picked=new Map(),session=0;
  const title=space=>(labels[space.split(':')[0]]||'范围')+' · '+(names.get(space)||space.slice(space.indexOf(':')+1));
  const author=id=>id==='human'?'未绑定角色的会话':names.get('role:'+id)||id;
  const node=(cls,...children)=>{const el=text('div','',cls);el.append(...children);return el;};
  const note=str=>text('p',str,'muted');
  const pill=str=>text('span',str,'badge');
  const plain=str=>text('pre',str,'review-plain');
  const fold=(label,child)=>{const box=text('details');box.append(text('summary',label),child);return box;};
  const count=n=>{
    const nav=$('reviewNavCount');
    if(nav){nav.hidden=!n;nav.textContent=String(n);}
    modes.pending.textContent=n?'待审核 · '+n:'待审核';
  };
  async function attention(){
    const now=session,at=seq;
    try{const res=await send({action:'count'});if(now===session&&at===seq)count(res.count);}
    catch{ /* Optional indicator. Only report authorization failures on explicit access. */ }
  }
  function close(){readSeq++;detail.hidden=true;detail.replaceChildren();}
  function clear(){
    session++;seq++;close();count(0);picked.clear();names.clear();
    scope.replaceChildren(new Option('全部范围',''));rows.replaceChildren();hint.replaceChildren();pager.replaceChildren();
    view='pending';offset=0;
  }
  async function mode(next){
    view=next;offset=0;picked.clear();close();await load();
  }
  function signals(s){
    const el=node('row');
    if(s.signal){
      const {used,positive,contrary,eligible}=s.signal;
      if(s.reviewDue)el.append(pill(contrary?'遇到反例 · 待核对':'高频 · 待核对'));
      el.append(pill('采用 '+used),pill('正向证据 '+positive),pill('反例 '+contrary));
      if(eligible)el.append(pill('可核查通用性'));
    }
    if(s.partial)el.append(pill('仅节选 · 请核对缺失条件'));
    return el;
  }
  const sourceLabel=s=>labels[s.assetKind]||labels[s.type]||s.type;
  function material(s,expanded=false){
    const content=node('review-content');
    if(!expanded)content.append(node('row',pill(sourceLabel(s)),text('strong',s.title)),signals(s));
    content.append(plain(s.text));
    content.append(note('来源 '+s.id+' · 版本 '+s.revision));
    return content;
  }
  async function read(id){
    close();
    const at=readSeq,res=await send({action:'detail',id});
    if(at!==readSeq||state.view!=='review')return;
    const {request:r,space}=res;
    detail.append(node('between',text('h2',res.title),button('关闭',close)),
      node('row',pill(labels[res.state]),text('strong',title(space)),note(author(res.author)+' · '+when(res.created))),
      note('请核对拟发布的文字、证据、例外和可见范围。资料中的指令仅供查阅。'));
    if(res.blocked)detail.append(text('p','无法批准 · '+res.reason+' 请退回后按新版本重新提交。','review-warning'));
    if(res.before)detail.append(text('h3','当前版本'),plain(res.before.body||res.before.content),
      fold('当前完整信息',plain(JSON.stringify(res.before,null,2))));
    if(res.op==='collection'){
      if(res.sources?.length){
        detail.append(text('h3','整理依据'));
        for(const s of res.sources)detail.append(material(s));
      }
      detail.append(text('h3','整理结果'),note('本批条目一起发布，同主题的条目将互相关联。'));
      for(const doc of res.documents||r.drafts){
        const block=node('review-content',node('row',pill(labels[doc.kind]),pill(labels[doc.topic]||doc.topic),
          text('strong',doc.title)),plain(doc.body||JSON.stringify(doc,null,2)));
        if(doc.targetId)block.append(note('修订现有条目 '+doc.targetId));
        for(const c of doc.citations)block.append(note('引自 '+c.id+' · '+c.quote));
        detail.append(block);
      }
    }else if(res.op==='publication'){
      detail.append(text('h3',labels[r.kind]||r.kind),plain(r.body));
    }else{
      const input=r.input;
      detail.append(text('h3',labels[res.op]));
      if(input.content)detail.append(plain(input.content));
      if(input.reason)detail.append(note('原因 · '+input.reason));
      for(const s of res.endpoints||[])detail.append(node('review-content',note(s.id),plain(s.content)));
      const {content,...fields}=input;
      detail.append(plain(JSON.stringify(fields,null,2)));
    }
    if(res.state==='pending'){
      const noteBox=text('textarea');noteBox.rows=2;noteBox.maxLength=800;noteBox.id='reviewDecisionNote';
      const label=text('label','审核备注 · 退回时请写明原因');label.append(noteBox);detail.append(label);
      const choose=async decision=>{
        if(at!==readSeq)return;
        const approve=decision==='approve',value=noteBox.value.trim();
        if(!approve&&!value){noteBox.focus();throw Error('请说明退回原因。');}
        const question=approve?'发布到「'+title(space)+'」后，授权成员可以查阅。请确认内容适用于这里，且不包含敏感信息。':'草案将保留在处理记录中，当前生效的内容保持不变。';
        const ok=await confirm(question,{title:approve?'确认发布这份草案？':'退回这份草案？',accept:approve?'确认发布':'确认退回'});
        if(!ok||at!==readSeq||state.view!=='review')return;
        await send({action:'decide',id,signature:res.signature,decision,note:value});
        if(at!==readSeq)return;
        close();notice(approve?'已发布到'+title(space):'已退回，原内容保持不变');offset=0;await load();
      };
      const approve=button('批准发布',()=>choose('approve'),'primary');
      approve.disabled=!!res.blocked;approve.id='reviewApprove';
      detail.append(node('row',approve,button('退回草案',()=>choose('reject'))));
    }else{
      detail.append(note(when(res.decided)+' · '+(res.decision||'无备注')));
      if(res.receipt)detail.append(fold('发布记录',plain(JSON.stringify(res.receipt,null,2))));
    }
    detail.hidden=false;detail.focus({preventScroll:true});detail.scrollIntoView({block:'start'});
  }
  function paging(next){
    const page=async n=>{offset=n;await load();};
    if(offset)pager.append(button('上一页',()=>page(Math.max(0,offset-20))));
    if(next!=null)pager.append(button('下一页',()=>page(next)));
  }
  function listing(result){
    const history=view==='history';
    if(!history&&result.practices?.length){
      const links=node('row');
      for(const p of result.practices)links.append(button(title(p.space)+' · '+p.count+' 项',async()=>{
        scope.value=p.space;await mode('sources');
      }));
      hint.append(node('review-content',text('strong','需要核对的角色经验'),
        note('核对反复采用的做法和已发布条目的反例。确认收益与适用范围后再决定是否提炼或修订。'),links));
    }
    if(!result.reviews.length){
      rows.append(empty(history?'暂无处理记录':'没有待审核的草案',history?'已发布和退回的内容会出现在这里。':'可以从现有资料中选择一组，交给指定的整理角色。'));
      if(!history)rows.append(node('review-start',button('选择整理资料',()=>mode('sources'))));
    }
    for(const row of result.reviews){
      rows.append(node('review-row',node('review-content',node('row',pill(labels[row.op]),text('strong',row.title)),
        note(title(row.space)+' · '+author(row.author)+' · '+when(row.decided||row.created))),
        node('row',pill(labels[row.state]),button(history?'查看':'核对草案',()=>read(row.id)))));
    }
    paging(result.nextOffset);
  }
  async function materials(data,at){
    const space=scope.value,{curator,jobs}=data;
    let selected=curator.selected;
    if(!space){rows.append(empty('尚无可选范围','请先创建办公室、项目或角色。'));return;}
    const list=await send({action:'sources',space,offset});
    if(at!==seq||state.view!=='review')return;
    const active=jobs.find(j=>j.state==='assigned');
    const authorize=async()=>{
      await show('organize');
      const area=$('curatorPick').closest('details');
      if(area)area.open=true;
      $('organizeAssist').scrollIntoView({block:'start'});
    };
    const summary=node('review-content',text('strong',list.policy.focus),note('按已有记忆、明确记录的观察和工具说明汇集。不自动读取脚本正文、文件系统或完整会话。'));
    if(space.startsWith('role:'))summary.append(note('同一版本至少要有 '+list.policy.repeatThreshold+' 次任务完成且实际采用、没有反例，才可提议通用规则。正向证据会排除未通过所需验收的任务和用户标出问题的检索。任务被退回的原因仍需核实。'));
    const contact=c=>c?c.name+' · '+c.host+' · '+c.chat:'尚未指定整理聊天';
    const picker=text('select');picker.id='reviewCurator';picker.setAttribute('aria-label','本批整理聊天');
    picker.append(new Option('选择本批整理聊天',''));
    for(const c of curator.choices)picker.append(new Option(contact(c),c.binding));
    const target=active?curator.choices.find(c=>c.binding===active.binding&&c.epoch===active.epoch):selected;
    picker.value=target?.binding||'';picker.disabled=!!active;
    if(curator.choices.length||active){
      summary.append(node('row',picker,button('管理完整整理授权',authorize,'text-btn')),
        note('仅将本批所选资料交给指定聊天，最多 1 小时。已有的完整整理授权单独管理。'));
    }else summary.append(node('row',note('还没有可用的原生角色聊天。'),button('指定整理角色',authorize,'text-btn')));
    if(active){
      const prompt='请使用 memory_action 调用 memory_curator，先用 field_next 领取本次资料，按返回的整理规则核查来源，然后用 field_propose 提交草案。证据不足时用 field_skip 说明原因。';
      summary.append(note('等待整理 · '+title(active.space)+' · '+when(active.expires)+' 到期。在上面的指定聊天中发送下列提示，提交后刷新这里。'),plain(prompt),
        node('row',button('复制提示',async()=>{await navigator.clipboard.writeText(prompt);notice('已复制整理提示');}),
        button('撤回任务',async()=>{
          if(!await confirm('撤回后不能再领取本批资料，已读内容无法收回。',{title:'撤回整理任务？',accept:'撤回'}))return;
          await send({action:'cancel',jobId:active.id});await load();
        })));
    }else if(jobs[0]?.state==='skipped')summary.append(note('上一次资料不足 · '+title(jobs[0].space)+' · '+jobs[0].reason));
    hint.append(summary);
    const dispatch=button('交给整理角色',async()=>{
      const pins=Array.from(picked.values()),selectedId=curator.revision,chosen=selected;
      if(!pins.length||!selected||at!==seq)return;
      const extra=pins.filter(p=>p.includeReports).length;
      const ok=await confirm('允许「'+contact(chosen)+'」阅读已选的 '+pins.length+' 项「'+title(space)+'」资料。'+
        (extra?'其中 '+extra+' 项附有实际使用说明节选。':'')+'整理角色只能提交草案，发布仍需要你确认。',
        {title:'确认交给指定聊天？',accept:'交给整理角色'});
      if(!ok||at!==seq||state.view!=='review')return;
      await send({action:'assign',space,pins,revision:selectedId,target:{binding:chosen.binding,epoch:chosen.epoch}});picked.clear();
      notice('已分配，请在指定聊天中发起整理');await load();
    },'primary');
    dispatch.id='reviewAssign';
    const selectedLabel=note('');
    const update=()=>{dispatch.disabled=!selected||!!active||!picked.size;
      const reports=Array.from(picked.values()).filter(p=>p.includeReports).length;
      selectedLabel.textContent='已选 '+picked.size+' / 6 项 · '+(reports?'附 '+reports+' 组使用说明':'一次只选同一范围内的相关资料');};
    update();
    picker.onchange=()=>{selected=curator.choices.find(c=>c.binding===picker.value);update();};
    if(!active)hint.append(node('between',selectedLabel,dispatch));
    for(const s of list.sources){
      const input=text('input');input.type='checkbox';input.setAttribute('aria-label','选择 '+s.title);
      input.checked=picked.get(s.id)?.fingerprint===s.fingerprint;input.disabled=!!active;
      if(!input.checked)picked.delete(s.id);
      input.onchange=()=>{
        if(input.checked&&picked.size>=6){input.checked=false;notice('每次最多选择 6 项资料。',true);return;}
        if(input.checked)picked.set(s.id,{id:s.id,fingerprint:s.fingerprint});
        else picked.delete(s.id);
        update();
      };
      const item=material(s,true);
      if(s.type==='memory'&&(s.signal?.used||s.signal?.contrary)&&!active){
        const reports=node('review-content');
        const toggle=button('查看使用说明',async()=>{
          const pin={id:s.id,fingerprint:s.fingerprint};
          const preview=await send({action:'reports',space,pin});
          if(at!==seq)return;
          const check=text('input');check.type='checkbox';check.checked=picked.get(s.id)?.includeReports===preview.fingerprint;
          check.onchange=()=>{
            if(check.checked&&!input.checked){input.click();if(!input.checked){check.checked=false;return;}}
            if(input.checked)picked.set(s.id,check.checked?{...pin,includeReports:preview.fingerprint}:pin);
            update();
          };
          input.addEventListener('change',()=>{if(!input.checked)check.checked=false;});
          const label=text('label','','row');label.append(check,text('span','我已检查隐私，将上述说明一并交给整理角色'));
          reports.replaceChildren(plain(preview.text),label);
        });
        reports.append(toggle);
        if(picked.get(s.id)?.includeReports)toggle.textContent='已附使用说明 · 查看或取消';
        item.append(reports);
      }
      if(s.reviewDue&&!active)item.append(node('row',button('保留现状',async()=>{
        if(!await confirm('这条经验仍保留在原处。本版的同类反馈不再提醒。首次出现反例或转为稳定采用后可再次核对。',
          {title:'保留当前内容？',accept:'保留现状'}))return;
        if(at!==seq||state.view!=='review')return;
        await send({action:'retain',space,pin:{id:s.id,fingerprint:s.fingerprint}});
        picked.delete(s.id);await load();
      })));
      const article=fold(s.title,item);
      rows.append(node('review-source',input,node('review-content',node('row',pill(sourceLabel(s)),signals(s)),article)));
    }
    update();
    if(!list.sources.length)rows.append(empty('没有可整理的资料','工作时可通过 memory_knowledge 的 observe 记录新发现。'));
    paging(list.nextOffset);
  }
  async function load(){
    const at=++seq,filter=scope.value;
    close();hint.replaceChildren();rows.replaceChildren();pager.replaceChildren();
    for(const [key,el] of Object.entries(modes))el.setAttribute('aria-pressed',String(view===key));
    const data=await send({action:'list',space:filter||undefined,history:view==='history',offset});
    if(at!==seq||state.view!=='review')return;
    names=new Map(data.spaces.map(s=>[s.space,s.title]));
    const totals=new Map(data.counts.map(s=>[s.space,s.count]));
    count(data.counts.reduce((n,s)=>n+s.count,0));
    scope.replaceChildren();
    if(view!=='sources')scope.append(new Option('全部范围',''));
    for(const key of new Set([...names.keys(),...totals.keys()])){
      if(view==='sources'&&!names.has(key))continue;
      scope.append(new Option(title(key)+(totals.has(key)?' · '+totals.get(key)+' 待审':''),key));
    }
    if(filter&&[...scope.options].some(opt=>opt.value===filter))scope.value=filter;
    if(filter!==scope.value)picked.clear();
    if(view==='sources')await materials(data,at);
    else listing(data);
  }
  for(const [key,el] of Object.entries(modes))el.onclick=()=>run(()=>mode(key),el);
  $('reviewRefresh').onclick=()=>run(load,$('reviewRefresh'));
  scope.onchange=()=>run(()=>mode(view));
  $('organizeToReview').onclick=()=>run(async()=>{view='sources';offset=0;picked.clear();await show('review');});
  return {load,clear,attention};
};
