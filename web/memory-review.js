/* Scoped human review. Render all submissions as plain text. Do not put
 * selected sources, review notes or returned receipts in browser storage. */
'use strict';
window.MindPondReview=function({$,api,run,show,empty,text,button,state,notice,when,confirm,inspect,relationLabel,sourceLabel:sourceRef}){
  const send=input=>api('./api/memory/knowledge-review',input);
  const rows=$('reviewRows'),detail=$('reviewDetail'),scope=$('reviewScope'),hint=$('reviewHint'),pager=$('reviewPager');
  const modes={pending:$('reviewPending'),sources:$('reviewMaterials'),history:$('reviewHistory')};
  const labels={office:'办公室',project:'项目',role:'角色',shared:'共享空间',profile:'身份与职责',
    replaced:'已被新稿替代',withdrawn:'角色已撤回',knowledge:'知识与背景',skill:'操作技能',rule:'通用规则',
    prompt:'提示词',memory:'记忆',case:'案例',publication:'知识条目',collection:'整理草案',office_update:'修改记忆',
    office_save:'新增记忆',office_link:'建立关联',observation:'工作观察',script:'脚本说明',guidance:'工作指引',
    convention:'办公室规范',pending:'待审核',approved:'已发布',rejected:'已退回',assigned:'待整理',proposed:'已提交',
    cancelled:'已撤回',expired:'已到期',skipped:'资料不足',environment:'工作环境',directory:'目录',tool:'工具',
    overview:'项目简介',feature:'功能',module:'模块',workflow:'工作流',technique:'专业方法',
    constraint:'约束条件',user_guidance:'用户引导'};
  const withContext=new Set();
  // The recipient belongs to the whole packet, including pages no longer
  // on screen. Only a fresh packet may inherit the library's default.
  const pickedTitles=new Map();
  let recipient,packetRevision=0,activeSpace='';
  // Local to this connection. Only restore after a fresh detail read has
  // authorized the exact pending request. Never put a draft in storage.
  const notes=new Map(),noteHints=new Map();
  function resetPacket(){
    picked.clear();pickedTitles.clear();withContext.clear();recipient=undefined;packetRevision++;
  }
  function clearExcerpts(){
    let removed=false;
    for(const [id,p] of picked)if(p.includeReports){
      picked.set(id,{id,fingerprint:p.fingerprint});removed=true;
    }
    withContext.clear();
    return removed;
  }
  let targetSource=null,priorityOnly=false;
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
    session++;seq++;targetSource=null;priorityOnly=false;close();count(0);resetPacket();names.clear();notes.clear();noteHints.clear();activeSpace='';
    scope.replaceChildren(new Option('全部范围',''));rows.replaceChildren();hint.replaceChildren();pager.replaceChildren();
    view='pending';offset=0;
  }
  async function switchSpace(space){
    if(space===activeSpace)return true;
    const at=seq,rev=packetRevision;
    if(picked.size&&(!await confirm('切换记忆归属会清除当前选中的 '+picked.size+' 项整理资料和附带说明。',
      {title:'切换记忆归属？',accept:'切换'})||at!==seq||rev!==packetRevision))return false;
    resetPacket();
    return true;
  }
  async function mode(next,space=scope.value){
    if(!await switchSpace(space))return;
    if(next!==view||space!==activeSpace)priorityOnly=false;
    scope.value=space;targetSource=null;view=next;offset=0;await load();
  }
  function addReason(field,message){
    if(!field.value.includes(message)){
      const proposed=[field.value,message].filter(Boolean).join('\n');
      if(proposed.length>field.maxLength){notice('备注空间不足，已保留原意见。请精简后再试。',true);return;}
      field.value=proposed;
      field.dispatchEvent(new Event('input'));
    }
    field.focus();
  }
  function signals(s,basis){
    const el=node('row');
    if(s.signal){
      const {used,positive,contrary,eligible}=s.signal;
      if(s.reviewDue)el.append(pill(contrary?'需核对原因':'高频 · 待核对'));
      el.append(pill('采用 '+used),pill('通过初筛 '+positive),pill('未采用或有问题 '+contrary));
      if(eligible)el.append(pill('可核查通用性'));
      if(basis){
        const {delivered,reported,labels}=basis;
        const lines=[];
        if(delivered)lines.push(delivered+' 个任务有对应交付');
        if(reported)lines.push(reported+' 个已登记任务仅有自报');
        if(labels)lines.push(labels+' 个自报标题，任务数未核实');
        if(lines.length)el.append(note('初筛通过的记录中，'+lines.join('，')+'。'));
      }
    }
    if(s.partial)el.append(pill('仅节选 · 请核对缺失条件'));
    return el;
  }
  function deliveryLabel(d){
    if(!d)return '未能关联';
    const state={accept:'通过',revise:'要求返工',reject:'未通过',unknown:'未验证'}[d.verdict]||'暂无验收结论';
    return 'v'+d.version+' · '+state+(d.latestVersion>d.version?'（后有 v'+d.latestVersion+'）':'');
  }
  function comparison(pair,deliveries){
    const box=node('review-content review-compare');
    const question='同一条记忆，为什么两次选择不同？';
    const grid=node('review-choices');
    grid.setAttribute('role','table');grid.setAttribute('aria-label',question);
    box.append(text('strong',question),note(pair.relation+' · 条件差异仅供核对。验收只反映交付结果。'),grid);
    const status={different:'不同',same:'相同',missing:'只记录了一侧'};
    const title={purpose:'目标',environment:'环境',constraint:'约束',problem:'问题'};
    const result={completed:'完成',partial:'部分完成',failed:'失败',unknown:'结果未知'};
    const row=(label,left,right,style='')=>{
      const tr=node('review-pair '+style,text('span',label),text('div',left||'未记录'),text('div',right||'未记录'));
      tr.setAttribute('role','row');
      for(const [i,cell] of Array.from(tr.children).entries())
        cell.setAttribute('role',style==='head'?'columnheader':i?'cell':'rowheader');
      return tr;
    };
    const choice=(key,label)=>key===pair.focus?label+' · 你打开的检索':label;
    grid.append(row('本次使用',choice('used','采用'),choice('rejected','未采用'),'head'));
    if(pair.titles.used||pair.titles.rejected)grid.append(row('登记任务',pair.titles.used,pair.titles.rejected));
    const applicability={applies:'适用',excluded:'条件不符',unknown:'条件未明'};
    if(pair.used.checkedAction||pair.rejected.checkedAction)grid.append(row('核对操作',pair.used.checkedAction,pair.rejected.checkedAction));
    if(pair.used.fit||pair.rejected.fit)grid.append(row('自报适用性',applicability[pair.used.fit],applicability[pair.rejected.fit]));
    grid.append(row('报告理由',pair.used.reason,pair.rejected.reason));
    if(pair.used.context||pair.rejected.context)grid.append(row('报告情境',pair.used.context,pair.rejected.context));
    grid.append(row('自报结果',result[pair.used.outcome],result[pair.rejected.outcome]));
    if(deliveries?.used||deliveries?.rejected){
      const returned=[deliveries.used,deliveries.rejected].some(d=>['revise','reject'].includes(d?.verdict));
      grid.append(row('当次验收 · 仅本机',deliveryLabel(deliveries.used),deliveryLabel(deliveries.rejected),returned?'returned':'outcomes'));
      if(returned)box.append(note('先核对未通过的原因，再判断记忆是否有问题。'));
    }else box.append(note('未关联到当次验收，不能据自报结果确认任务通过。'));
    for(const r of pair.rows)grid.append(row((Object.hasOwn(title,r.key)?title[r.key]:r.key)+' · '+status[r.status],r.used,r.rejected,r.status));
    if(!pair.rows.some(r=>r.status==='different'))box.append(note('检索条件没有可直接对比的差异。请查原始任务和未记录的约束。'));
    box.append(node('row',button('核对采用时的检索',()=>inspect(pair.receipts.used),'text-btn'),
      button('核对拒用时的检索',()=>inspect(pair.receipts.rejected),'text-btn')));
    return box;
  }
  const sourceLabel=s=>labels[s.assetKind]||labels[s.type]||s.type;
  const reference=s=>note('来源 '+s.id+' · 版本 '+s.revision);
  function material(s,expanded=false){
    const content=node('review-content');
    if(!expanded)content.append(node('row',pill(sourceLabel(s)),text('strong',s.title)),signals(s));
    content.append(plain(s.text));
    content.append(fold('来源标识与版本',reference(s)));
    return content;
  }
  const fact=(key,value,kind='')=>node('review-fact '+kind,text('span',key),text('div',value));
  const scopeNotes={
    office:'请核对本办公室的环境和工作规范。',project:'请核对所属工程和适用版本。',
    shared:'请核对授权读者范围，去掉私人信息。',role:'请确认可跨任务复用，去掉特定项目和个人信息。'
  };
  const supportLabels={condition:'适用条件',content:'正文',limits:'限制与例外',check:'验证方法',benefit:'预期收益'};
  function unchecked(doc){
    return ['condition','content','limits','check','benefit'].filter(k=>doc[k]&&!doc.citations.some(c=>c.supports===k))
      .map(k=>supportLabels[k]);
  }
  function toBlock(el){
    el.tabIndex=-1;el.focus({preventScroll:true});el.scrollIntoView({block:'start'});
  }
  const checkFor={
    skill:'核对前提、操作和验证方法，留意省略必要检查的捷径。',
    knowledge:'核对结论的来源、版本和边界，确认能据此省去哪一步重复调查。',
    rule:'核对授权、适用对象和例外，别把一次有效的做法当成通用要求。'
  };
  function draft(doc,sources,index,pending){
    const block=node('review-content review-draft',node('row',pill(labels[doc.kind]),pill(labels[doc.topic]||doc.topic),
      text('strong','第 '+(index+1)+' 篇 · '+doc.title)));
    block.append(note(checkFor[doc.kind]));
    if(doc.targetId){
      const prior=sources.find(s=>s.id==='asset:'+doc.targetId);
      block.append(prior?fold('展开修订前的内容 · '+prior.title,material(prior)):note('修订现有条目 '+doc.targetId+' · 当前未附修订前原文'));
    }
    const quotes=[],reported=[],groups=new Map();
    const fields={condition:'什么时候用',content:({skill:'怎样做',rule:'提醒内容',knowledge:'原理与组成'})[doc.kind],
      limits:'何时不能用',check:'如何验证',benefit:'角色所述收益'};
    for(const [key,label] of Object.entries(fields)){
      if(!doc[key])continue;
      const row=fact(label,doc[key],key==='limits'?'limit':key==='content'?'main':'');
      const refs=doc.citations.flatMap((c,i)=>c.supports===key?[i]:[]);
      const status=!refs.length?'未标依据':!doc.citationOrigins?'来源待核':
        refs.every(i=>doc.citationOrigins[i]==='report')?'仅有自报':'';
      if(status==='仅有自报')reported.push(supportLabels[key]);
      if(status)row.firstChild.append(text('b',status,'review-flag'));
      for(const i of refs){
        const jump=button('引文 '+(i+1),()=>{
          quotes[i].closest('details').open=true;toBlock(quotes[i]);
        },'text-btn');
        jump.setAttribute('aria-label',label+'的引文 '+(i+1));
        row.lastChild.append(jump);
      }
      block.append(row);
    }
    const gaps=unchecked(doc);
    if(gaps.length||reported.length){
      const flags=[gaps.length?'未标依据 · '+gaps.join('、'):'',reported.length?'仅有自报 · '+reported.join('、'):''].filter(Boolean).join('。');
      const warning=node('between review-warning',text('span',flags));
      if(pending)warning.append(button('写入退回意见',()=>{
        const field=$('reviewDecisionNote');
        const message='第 '+(index+1)+' 篇「'+doc.title+'」'+flags+'。请补充可核验的来源，或缩小适用范围。';
        addReason(field,message);
      }));
      block.append(warning);
    }
    else if(doc.citationOrigins)block.append(note('引文可定位。请核对是否支持草案，使用说明只代表报告人的判断。'));
    for(const [index,c] of doc.citations.entries()){
      const source=sources.find(s=>s.id===c.id);
      const channel={original:'资料原文',report:'使用说明 · 自报',both:'原文及说明均有此句'}[doc.citationOrigins?.[index]];
      const tag=[channel,c.supports?'角色引用来说明'+supportLabels[c.supports]:'未指定对应字段'].filter(Boolean).join(' · ');
      const quote=node('review-quote',text('b','引文 '+(index+1)+' · '+tag),text('blockquote',c.quote));
      if(!groups.has(c.id))groups.set(c.id,{source,lines:[]});
      groups.get(c.id).lines.push(quote);quotes.push(quote);
    }
    for(const [id,{source,lines}] of groups){
      const content=node('review-content',...lines);
      if(source){
        content.append(signals(source),fold(source.partial?'查看来源节选':'查看来源全文',material(source,true)));
      }else content.append(note('所引资料 · '+id));
      block.append(fold(lines.length+' 处引文 · '+(source?.title||'当前未附来源原文'),content));
    }
    if(doc.body)block.append(fold('核对将发布的完整正文',plain(doc.body)));
    return block;
  }
  function renderValue(key,x){
    if(!Array.isArray(x))return String(x);
    if(!x.length)return '清空';
    if(key==='sourceRefs')return x.map(r=>[sourceRef(r),r.uri,r.locator,r.fingerprint].filter(Boolean).join(' · ')).join('\n');
    if(key==='anchors')return x.map(a=>[a.text,a.basis&&'依据「'+a.basis+'」',a.hint,a.summary,a.memoryType,a.spaceId,
      ...((a.details||[]).map(d=>d.topic+' · '+d.basis))].filter(Boolean).join(' · ')).join('\n');
    return x.join('、');
  }
  function direction(relation,a,b){
    if(!relation)return '互相关联，未注明方向';
    return relationLabel({relation,direction:'outgoing'}).replace('本条',a).replace('对方',b).replace('两条记忆',a+' 与 '+b);
  }
  function officeChange(res){
    const v=res.request.input,box=node('review-content');
    if(v.reason)box.append(fact('为什么改动',v.reason));
    if(res.before&&v.content!==undefined&&res.before.content!==v.content)box.append(fact('当前内容',res.before.content));
    if(v.content&&v.content!==res.before?.content)box.append(fact(res.op==='office_update'?'拟改为':'新增内容',v.content,'main'));
    if(res.before&&(!v.content||v.content===res.before.content))box.append(fold('正文未改动 · 查看当前内容',plain(res.before.content)));
    if(res.op==='office_link')box.append(fact('关联含义',direction(v.relation,'记忆 1','记忆 2'),'main'));
    for(const [key,label] of Object.entries({dimensions:'分类',tags:'标签',importance:'重要性',sourceRefs:'引用来源',
      context:'触发情境',weight:'关联权重',anchors:'搜索入口'})){
      if(v[key]===undefined)continue;
      const prev=res.before?.[key];
      if(prev!=null&&JSON.stringify(prev)===JSON.stringify(v[key]))continue;
      if(prev!=null)box.append(fact('原'+label,Array.isArray(prev)&&!prev.length?'无':renderValue(key,prev)));
      const removing=res.before&&Array.isArray(v[key])&&!v[key].length;
      box.append(fact((res.before?'新':'')+label,renderValue(key,v[key]),removing?'limit':res.before?'main':''));
    }
    if(v.dimensions&&res.before)box.append(note('分类变化可能影响已有的关联，请核对新分类是否适用。'));
    for(const [i,ep] of (res.endpoints||[]).entries()){
      box.append(fact((res.op==='office_link'?'记忆 ':'原件 ')+(i+1),ep.content));
      const link=v.related?.[i];
      if(link)box.append(fact('为什么关联',link.reason),fact('触发情境',link.context),
        fact('关系与权重',[direction(link.relation,'新记忆','原件 '+(i+1)),link.score].filter(x=>x!=null).join(' · ')));
    }
    if(!v.context&&!v.related?.length&&!v.sourceRefs?.length)
      box.append(note('这份提交没有独立的使用证据。请核对适用条件和依据，必要时退回补充。'));
    return box;
  }
  const profileFields={identity:'身份',duties:'职责与产出',boundary:'职责边界',basis:'依据'};
  const changedProfileFields=res=>Object.keys(profileFields).filter(k=>res.priorReturn.profile[k]!==res.request.profile[k]);
  function profileChange(res){
    const {before,profile,introduction}=res.request;
    const compare=node('review-profile');
    compare.append(node('review-version',text('h3','原简介 · v'+before.revision),text('p',before.introduction)),
      node('review-version proposed',text('h3',res.state==='approved'?'获准的简介':'提议的简介'),text('p',introduction)));
    const previous=res.priorReturn;
    const history=[];
    if(previous){
      const changed=changedProfileFields(res);
      const summary=!changed.length?'原样重提 · 简介和依据都没有改动':
        changed.length===1&&changed[0]==='basis'?'只更新了依据 · 对外简介没有改动':
        '与上次退回稿相比，文字变动在'+changed.map(k=>profileFields[k]).join('、');
      const box=node('review-content',text('strong',summary),note('上次退回 · '+when(previous.at)));
      if(!changed.length)box.classList.add('review-warning');
      if(previous.reply)box.append(fact('上次给角色的回复',previous.reply));
      if(previous.note&&previous.note!==previous.reply)box.append(fact('上次内部备注',previous.note));
      if(changed.length)box.append(fold('对照上次退回的字段',node('review-content',
        ...changed.map(k=>fact('原'+profileFields[k],previous.profile[k])))));
      history.push(box);
    }
    return node('review-content',compare,...history,fact('身份',profile.identity),fact('职责与产出',profile.duties),
      fact('职责边界',profile.boundary,'limit'),fact('角色提供的依据',profile.basis,'main'),
      note('请对照长期分工核实依据，留意遗漏、临时任务和越权表述。联系人只能看到简介，看不到提议依据与回复。'));
  }
  async function read(id,start){
    close();
    const at=readSeq,res=await send({action:'detail',id});
    if(at!==readSeq||state.view!=='review')return;
    const {request:r,space}=res,isProfile=res.op==='profile';
    const resume=document.activeElement;
    detail.append(node('between',text('h2',res.title),button('关闭',()=>{close();resume?.focus();})),
      node('row',pill(labels[res.state]),text('strong',isProfile?'角色本人提议':title(space)),note((isProfile?'':author(res.author)+' · ')+when(res.created))));
    if(res.blocked)detail.append(text('p','无法批准 · '+res.reason+' 请退回后按新版本重新提交。','review-warning'));
    if(res.state==='pending'){
      const linked=r.drafts&&new Set(r.drafts.map(d=>d.topic)).size<r.drafts.length;
      const effect={collection:(r.drafts?.length===1?(r.drafts[0].targetId?'修订当前条目。':'新增一篇'+labels[r.drafts[0].kind]+'。'):'本批 '+r.drafts?.length+' 项一起发布。')+(linked?'同主题条目将互相关联。':''),publication:r.id?'替换当前知识版本。':'新增一条知识。',
        office_save:'新增办公室记忆。',office_update:'修改现有记忆。',office_link:'两条记忆今后可互相触发。'};
      detail.append(node('review-consequence',text('b','批准后'),text('span',isProfile?
        '替换联系人可见的角色简介。名字、常用提示、工位和权限都保持原样。':effect[res.op]+scopeNotes[space.split(':')[0]])));
    }
    let focus=detail;
    if(isProfile)detail.append(profileChange(res));
    else if(res.op==='collection'){
      const sources=res.sources||[];
      const docs=res.documents||r.drafts,blocks=docs.map((doc,i)=>draft(doc,sources,i,res.state==='pending'));
      if(docs.length>1){
        const nav=node('row',text('strong','逐篇核对'));
        docs.forEach((doc,i)=>nav.append(button((i+1)+' · '+labels[doc.kind]+(unchecked(doc).length?' · 缺依据':''),
          ()=>toBlock(blocks[i]))));
        detail.append(nav);
        if(!res.blocked&&blocks[start])focus=blocks[start];
      }
      detail.append(...blocks);
      const cited=new Set(r.drafts.flatMap(d=>d.citations.map(c=>c.id)));
      const other=sources.filter(s=>!cited.has(s.id));
      if(other.length)detail.append(fold('本批另有 '+other.length+' 项未引用资料',node('review-content',...other.map(s=>material(s)))));
    }else if(res.op==='publication'){
      const box=node('review-content',text('h3',labels[r.kind]||r.kind));
      if(res.before){
        box.append(fact('当前标题',res.before.title),fact('当前正文',res.before.body));
        if(res.before.reviewedAt)box.append(note('v'+res.before.revision+' · 上次确认 '+when(res.before.reviewedAt)));
      }
      box.append(fact(res.before?'拟改为':'发布正文',r.body,'main'),note('这是直接提交的知识。请从正文核对适用条件和依据，缺失时可退回补充。'));
      detail.append(box);
    }else detail.append(officeChange(res));
    if(res.before)detail.append(fold('当前完整信息',plain(JSON.stringify(res.before,null,2))));
    detail.append(fold('查看全部提交字段与版本',plain(JSON.stringify(r,null,2))));
    if(res.state==='pending'){
      const noteBox=text('textarea');noteBox.rows=2;noteBox.maxLength=800;noteBox.id='reviewDecisionNote';
      const saved=notes.get(id);
      if(saved&&saved.signature===res.signature&&saved.space===space)noteBox.value=saved.value;
      else notes.delete(id);
      const label=text('label',isProfile?'给角色的回复 · 退回时请写明待修正之处，勿填写隐私':'审核备注 · 退回时请写明原因');label.append(noteBox);
      const retained=note('尚未提交 · 仅在当前页面连接期间保留，重载页面或断开连接将清除。');
      retained.hidden=!noteBox.value;
      noteBox.oninput=()=>{
        if(at!==readSeq)return;
        if(noteBox.value)notes.set(id,{signature:res.signature,space,value:noteBox.value});
        else notes.delete(id);
        retained.hidden=!noteBox.value;
        const flag=noteHints.get(id);
        if(flag)flag.hidden=retained.hidden;
      };
      const reasons=node('row',note('快速填写'));
      if(isProfile&&res.priorReturn?.reply)reasons.append(button('沿用上次回复',()=>addReason(noteBox,res.priorReturn.reply)));
      const missing=[...new Set((r.drafts||[]).flatMap(unchecked))];
      if(missing.length)reasons.append(button('请补齐未标明的依据',()=>{
        const ask='请分别标明'+missing.join('、')+'的来源。若没有依据，请缩小适用范围或删去相应推断。';
        addReason(noteBox,ask);
      }));
      for(const reason of isProfile?['现行职责准确，维持原样，无需重提','请写清稳定职责与交付物','请区分临时任务与长期分工','请补充可核对的依据']:['请补充适用条件','请说明例外和风险','请补充可验证的来源']){
        reasons.append(button(reason,()=>addReason(noteBox,reason+'。')));
      }
      detail.append(reasons,label,retained);
      const choose=async decision=>{
        if(at!==readSeq)return;
        const approve=decision==='approve',value=noteBox.value.trim();
        if(!approve&&!value){noteBox.focus();throw Error('请说明退回原因。');}
        const batch=r.drafts?.length>1?'本次将一起'+(approve?'发布':'退回')+'全部 '+r.drafts.length+' 篇草案。':'';
        const question=approve&&isProfile?'将更新「'+r.before.name+'」的公开简介。请确认内容准确、完整，适合联系人阅读。':
          batch+(approve?'发布到「'+title(space)+'」后，授权成员可以查阅。请确认内容适用于这里，且不包含敏感信息。':'草案将保留在处理记录中，当前生效的内容保持不变。');
        const repeat=approve&&isProfile&&res.priorReturn&&!changedProfileFields(res).length;
        const warning=repeat?'这份稿件与上次退回稿完全相同，请先确认退回原因已解决。':'';
        const ok=await confirm(warning+question+(isProfile&&value?' 角色可读取你的回复。':''),{
          title:approve?(isProfile?'确认更新身份与职责？':'确认发布这份草案？'):'退回这份草案？',
          accept:approve?(isProfile?'确认更新':'确认发布'):'确认退回'});
        if(!ok||at!==readSeq||state.view!=='review'||value!==noteBox.value.trim())return;
        await send({action:'decide',id,signature:res.signature,decision,...(isProfile?{reply:value||undefined}:{note:value})});
        notes.delete(id);
        if(at!==readSeq)return;
        close();notice(approve?(isProfile?'已更新角色简介':'已发布到'+title(space)):'已退回，原内容保持不变');offset=0;await load();
      };
      const approve=button(isProfile?'批准更新简介':'批准发布',()=>choose('approve'),'primary');
      approve.disabled=!!res.blocked;approve.id='reviewApprove';
      detail.append(node('row',approve,button('退回草案',()=>choose('reject'))));
    }else{
      detail.append(note(when(res.decided)+' · '+(res.decision||labels[res.state])));
      if(isProfile&&res.receipt?.reply)detail.append(fact('给角色的回复',res.receipt.reply));
      if(isProfile&&res.state==='expired')detail.append(note('角色资料或连接发生变化。原稿已失效，未更改简介。'));
      if(res.receipt&&res.state==='approved')detail.append(fold('发布记录',plain(JSON.stringify(res.receipt,null,2))));
    }
    detail.hidden=false;toBlock(focus);
  }
  function paging(next){
    const page=async n=>{offset=n;await load();};
    if(offset)pager.append(button('上一页',()=>page(Math.max(0,offset-20))));
    if(next!=null)pager.append(button('下一页',()=>page(next)));
  }
  function noReviewSpaces(){
    const start=empty('还没有可提交审核的范围','要发布协作知识，先创建办公室或接入角色。准备好资料后，回来点「刷新」。');
    const office=text('a','打开办公室','text-btn');
    office.href='./collaboration#officeRooms';office.target='_blank';office.rel='noopener';
    start.append(node('row',office,button('整理已有记忆',()=>show('organize'))));
    return start;
  }
  function listing(result){
    const history=view==='history';
    if(!history){
      const counts=result.counts.filter(c=>!scope.value||scope.value===c.space);
      const total=counts.reduce((n,c)=>n+c.count,0),important=counts.reduce((n,c)=>n+c.priority,0);
      if(total||priorityOnly){
        const filter=button(priorityOnly?'查看全部待审 · '+total:'只看重点 · '+important,()=>{
          priorityOnly=!priorityOnly;offset=0;return load();
        });
        filter.id='reviewPriority';filter.setAttribute('aria-pressed',String(priorityOnly));
        filter.disabled=!priorityOnly&&(!important||important===total);
        const summary=node('review-content',text('strong',important+' 项重点'+(total>important?'，另有 '+(total-important)+' 项待审核':'')),
          note('其他共享变更也需人工确认。搁置期间保持原样。'));
        const area=node('between review-priority',summary);
        if(!filter.disabled)area.append(filter);
        hint.append(area);
      }
    }
    if(!history&&!priorityOnly&&result.practices?.length){
      const links=node('row');
      for(const p of result.practices)links.append(button(title(p.space)+' · '+p.count+' 项',()=>mode('sources',p.space)));
      hint.append(fold('可选 · 查看高频经验和不同条件下的选择',node('review-content',
        note('核对采用、未采用或返工的原因。确认收益与适用范围后再决定是否提炼或修订。'),links)));
    }
    if(!result.reviews.length){
      if(priorityOnly&&!history)rows.append(empty('当前范围没有重点待审项','可切回全部待审查看其他变更。'));
      else if(history)rows.append(empty('暂无处理记录','已发布、退回和失效的内容会出现在这里。'));
      else if(!names.size)rows.append(noReviewSpaces());
      else{
        const waiting=result.jobs.some(job=>job.state==='assigned'&&(!scope.value||job.space===scope.value));
        const start=empty(waiting?'正在等待整理角色提交草案':'没有待审核的草案',
          waiting?'可在「整理资料」中查看任务和接收方。角色提交后，回到这里核对。':
            '想发布协作知识，可以选择资料交给整理角色。想关联、去重或清理分类，请去「整理记忆」。');
        start.append(node('row',button(waiting?'查看整理任务':'选择整理资料',()=>mode('sources',scope.value),'primary'),
          button('整理已有记忆',()=>show('organize'),'text-btn')));
        rows.append(start);
      }
    }
    for(const row of result.reviews){
      const label=row.kind?labels[row.kind]||row.kind:labels[row.op];
      const info=node('review-content');
      if(!history){
        const flag=pill('备注未提交');
        flag.hidden=!notes.has(row.id);info.append(flag);noteHints.set(row.id,flag);
      }
      if(row.outline?.length){
        const revisions=row.outline.filter(d=>d.revision).length;
        info.append(node('row',pill(label),text('strong','新增 '+(row.drafts-revisions)+' 篇 · 修订 '+revisions+' 篇'+
          (row.drafts>1?' · 整批处理':''))));
        row.outline.forEach((doc,i)=>{
          const open=button((i+1)+' · '+(doc.revision?'修订':'新增')+labels[doc.kind]+' · '+doc.title,()=>read(row.id,i),'text-btn');
          const line=node('row',open);
          if(doc.missing)line.append(text('span',doc.missing+' 处未标依据','review-flag'));
          info.append(node('review-outline',line,text('p','适用 · '+doc.condition),text('p','例外 · '+doc.limits,'review-limit')));
        });
      }else{
        info.append(node('row',pill(label),text('strong',row.title)));
        if(row.summary&&row.summary!==row.title)info.append(text('p',(row.drafts?'第 1 篇适用 · ':'')+row.summary));
        if(row.limits)info.append(text('p','第 1 篇例外 · '+row.limits,'review-limit'));
      }
      if(history&&row.decision)info.append(note('审核备注 · '+row.decision));
      const stats=row.op==='profile'?'仅更新公开简介':row.drafts?row.drafts+' 项草案，'+row.sources+' 份依据':labels[row.op];
      info.append(note([...(row.op==='profile'?[stats]:[title(row.space),stats,author(row.author)]),when(row.decided||row.created)].join(' · ')));
      const badge=!history&&row.priority?text('span','重点','review-key'):pill(labels[row.state]);
      rows.append(node('review-row',info,node('row',badge,button(history?'查看':row.op==='profile'?'核对职责':'核对草案',()=>read(row.id)))));
    }
    paging(result.nextOffset);
  }
  async function materials(data,at){
    const space=scope.value,{curator,jobs}=data;
    if(!space){rows.append(noReviewSpaces());return;}
    const list=await send({action:'sources',space,offset,first:targetSource?.id});
    if(at!==seq||state.view!=='review')return;
    const active=jobs.find(j=>j.state==='assigned');
    const previous=recipient===undefined?curator.selected:recipient;
    let selected=previous&&curator.choices.find(c=>c.binding===previous.binding&&c.epoch===previous.epoch
      &&c.chat===previous.chat&&c.host===previous.host&&c.roleId===previous.roleId);
    if(previous&&!selected){
      clearExcerpts();
      hint.append(text('p','原整理聊天已失效或发生变化。已取消附带的使用说明和情境，请重新选择聊天并核对资料。','review-warning'));
    }
    recipient=selected||null;
    const exact=targetSource&&!offset&&list.sources[0]?.id===targetSource.id&&list.sources[0].revision===targetSource.revision;
    if(targetSource&&!offset)hint.append(node('between',text('strong',exact?
      '已定位这次检索的原件 · 请核对后再勾选':'找不到这次检索的同版原件，以下仅列当前资料。',exact?'':'review-warning'),
      button('恢复默认排序',()=>mode('sources'),'text-btn')));
    const authorize=async()=>{
      await show('organize');
      const area=$('curatorPick').closest('details');
      if(area)area.open=true;
      $('organizeAssist').scrollIntoView({block:'start'});
    };
    const summary=node('review-content',text('strong','选择相关资料 → 核对分享内容 → 指定聊天提交草案'),
      note(list.policy.focus),note('整理角色能看到所选资料的内容和使用次数。使用说明与情境需另外勾选，会话记录、任务编号和你的评价不随本批发送。'));
    if(space.startsWith('role:'))summary.append(fold('什么经验可以提炼成规则？',note('同一版本至少有 '+list.policy.repeatThreshold+' 条采用记录通过初筛，且没有拒用或问题记录，才可提议通用规则。已登记的按任务编号去重，要求验收时须对应版本通过。仅按标题去重的自报可能重复或合并任务。核对不同任务中哪些条件带来了收益。交付成功不证明记忆有用，合理拒用也不代表记忆有误。')));
    const contact=c=>c?c.name+' · '+c.host+' · '+c.chat:'尚未指定整理聊天';
    const recipientNote=note('');recipientNote.hidden=true;
    const picker=text('select');picker.id='reviewCurator';picker.setAttribute('aria-label','本批整理聊天');
    picker.append(new Option('选择本批整理聊天',''));
    for(const c of curator.choices)picker.append(new Option(contact(c),c.binding));
    const target=active?curator.choices.find(c=>c.binding===active.binding&&c.epoch===active.epoch):selected;
    picker.value=target?.binding||'';picker.disabled=!!active;
    const recipientLine=note('');
    const showRecipient=c=>{
      recipientLine.hidden=!c;
      recipientLine.textContent=c?'本批接收方 · '+contact(c):'';
    };
    showRecipient(target);
    if(curator.choices.length||active){
      summary.append(node('row',picker,button('管理完整整理授权',authorize,'text-btn')),recipientLine,recipientNote,
        note('指定聊天最多可读本批资料 1 小时。无需开启完整整理授权。'));
    }else{
      const roles=text('a','打开角色与申请');roles.href='./collaboration#officeCharacters';
      roles.target='_blank';roles.rel='noopener';
      summary.append(note('请先在自己的 Codex 或 OpenCode 聊天连接角色，批准申请后回到这里刷新。本批分享无需开启完整整理授权。'),
        node('row',roles,button('管理完整整理授权',authorize,'text-btn')));
    }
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
      const pins=Array.from(picked.values()),selectedId=curator.revision,chosen=selected,revision=packetRevision;
      if(!pins.length||!selected||active||at!==seq||state.view!=='review')return;
      const extra=pins.filter(p=>p.includeReports).length;
      const context=pins.filter(p=>p.includeReports&&withContext.has(p.id)).length;
      const ok=await confirm('允许「'+contact(chosen)+'」阅读已选的 '+pins.length+' 项「'+title(space)+'」资料。'+
        (extra?'其中 '+extra+' 项附有实际使用说明节选。':'')+(context?'另含 '+context+' 项使用情境。':'')+'整理角色只能提交草案，发布仍需要你确认。',
        {title:'确认交给指定聊天？',accept:'交给整理角色'});
      if(!ok||at!==seq||state.view!=='review'||revision!==packetRevision)return;
      await send({action:'assign',space,pins,revision:selectedId,target:{binding:chosen.binding,epoch:chosen.epoch}});
      if(at!==seq||state.view!=='review'||revision!==packetRevision)return;
      resetPacket();
      notice('已分配，请在指定聊天中发起整理');await load();
    },'primary');
    dispatch.id='reviewAssign';
    const selectedLabel=note(''),due=[],excerpts=[],packet=node('review-content');
    const inspectPacket=fold('核对已选资料',packet);
    const suggest=button('勾选本页待核经验',()=>{
      for(const input of due){if(picked.size>=6)break;if(!input.checked)input.click();}
      notice('只勾选资料。请核对是否属于同一问题，另行选择要分享的使用说明。');
    });
    suggest.hidden=true;
    const update=()=>{packetRevision++;dispatch.disabled=!selected||!!active||!picked.size;
      const reports=Array.from(picked.values()).filter(p=>p.includeReports).length;
      suggest.disabled=picked.size>=6||due.every(i=>i.checked);
      selectedLabel.textContent='已选 '+picked.size+' / 6 项 · '+(reports?'附 '+reports+' 组使用说明':'未附使用说明')+
        (withContext.size?' · 含 '+withContext.size+' 组情境':'')+(!selected?' · 还需选择整理聊天':'');
      inspectPacket.hidden=!picked.size;
      packet.replaceChildren();
      for(const p of picked.values()){
        const extra=withContext.has(p.id)?' · 附使用说明和情境':p.includeReports?' · 附使用说明':'';
        packet.append(node('between',text('span',pickedTitles.get(p.id)+extra),button('移除',async()=>{
          if(at!==seq)return;
          picked.delete(p.id);pickedTitles.delete(p.id);withContext.delete(p.id);await load();
        },'text-btn')));
      }
    };
    update();
    picker.onchange=()=>{
      const next=curator.choices.find(c=>c.binding===picker.value);
      showRecipient(next);recipientNote.hidden=true;
      if(selected!==next&&clearExcerpts()){
        for(const cancel of excerpts)cancel();
        recipientNote.hidden=false;
        recipientNote.textContent='聊天已更换，附带的使用说明和情境已移除。如需分享，请重新勾选。';
      }
      selected=next;recipient=next||null;update();
    };
    if(!active)hint.append(node('between',node('row',selectedLabel,suggest),dispatch),inspectPacket);
    let openCurrent;
    for(const s of list.sources){
      const input=text('input');input.type='checkbox';input.setAttribute('aria-label','选择 '+s.title);
      input.checked=picked.get(s.id)?.fingerprint===s.fingerprint;input.disabled=!!active;
      if(s.reviewDue&&!active){due.push(input);suggest.hidden=false;}
      if(!input.checked&&picked.delete(s.id)){
        pickedTitles.delete(s.id);withContext.delete(s.id);
        notice('所选资料已变化，已移除。请重新核对后再勾选。',true);
      }
      input.onchange=()=>{
        if(input.checked&&picked.size>=6){input.checked=false;notice('每次最多选择 6 项资料。',true);return;}
        if(input.checked){picked.set(s.id,{id:s.id,fingerprint:s.fingerprint});pickedTitles.set(s.id,s.title);}
        else {picked.delete(s.id);pickedTitles.delete(s.id);withContext.delete(s.id);}
        update();
      };
      // A short memory is often its own title. It is already visible in
      // the summary, so only show provenance when the user expands it.
      const exactText=s.title===s.text&&!s.partial;
      const article=fold(s.title,exactText?reference(s):material(s,true));
      if(exactText)article.className='review-complete';
      const extra=node('review-content');
      if(!exactText&&exact&&s.id===targetSource.id)article.open=true;
      if(!s.text.startsWith(s.title)||s.text.length>s.title.length){
        const sample=s.text.startsWith(s.title)?s.text.slice(s.title.length).trim():s.text;
        const excerpt=text('p',sample,'review-excerpt');
        const sync=()=>{excerpt.hidden=article.open;};
        article.addEventListener('toggle',sync);sync();extra.append(excerpt);
      }
      if(s.type==='memory'&&(s.signal?.used||s.signal?.contrary)&&!active){
        const reports=node('review-content');
        const fromRecall=exact&&s.id===targetSource.id?targetSource.recallId:undefined;
        const toggle=button('查看使用说明',async()=>{
          const pin={id:s.id,fingerprint:s.fingerprint};
          const preview=await send({action:'reports',space,pin,fromRecall});
          if(at!==seq)return;
          const check=text('input'),context=text('input'),contrast=text('input');
          excerpts.push(()=>{check.checked=false;});
          check.type=context.type=contrast.type='checkbox';
          const existing=picked.get(s.id)?.includeReports;
          context.checked=!!existing&&existing===preview.withSituation?.fingerprint;
          contrast.checked=!!existing&&existing===preview.comparison?.fingerprint;
          check.checked=!!existing&&(context.checked||contrast.checked||existing===preview.fingerprint);
          if(existing&&!check.checked){
            picked.set(s.id,pin);withContext.delete(s.id);update();
            notice('说明已变化。请核对本次预览并重新勾选。',true);
          }
          const links=node('review-examples');
          for(const sample of preview.examples){
            links.append(button('核对第 '+sample.position+' 次检索 · '+(sample.taskTitle||'查看使用反馈')+
              (sample.delivery?' · '+deliveryLabel(sample.delivery):''),()=>inspect(sample.recallId),'text-btn'));
          }
          const label=text('label','','row'),more=text('label','','row'),compare=text('label','','row');
          compare.append(contrast,text('span','改为只附同版对照，包含双方的使用情境'));
          const previewGrant=()=>contrast.checked?preview.comparison:context.checked?preview.withSituation:preview;
          label.append(check,text('span','我已检查隐私，同意分享上面的说明'));
          more.append(context,text('span','在预览中加入当时的使用情境'));
          const show=()=>{
            const grant=previewGrant();
            reports.replaceChildren();
            if(preview.comparison)reports.append(comparison(preview.comparison,preview.deliveries),compare);
            else if(fromRecall)reports.append(note('没有找到可与本次检索对照的同版记录。以下节选可能来自其他检索。'),
              button('回看本次检索',()=>inspect(fromRecall),'text-btn'));
            if(!contrast.checked&&links.childElementCount)reports.append(note('以下链接仅供你核对，不随资料分享。'),links);
            if(!contrast.checked&&preview.withSituation)reports.append(more);
            reports.append(text('b','可选的分享内容'),plain(grant.text),label);
            if(!contrast.checked&&links.childElementCount)
              reports.append(note('每个任务选一份说明，优先保留反例。整理角色只能引用上面预览中的说明。'));
          };
          contrast.onchange=context.onchange=()=>{
            if(contrast.checked)context.checked=false;
            check.checked=false;withContext.delete(s.id);
            if(input.checked)picked.set(s.id,pin);
            show();update();
          };
          check.onchange=()=>{
            if(check.checked&&!selected){
              check.checked=false;picker.focus();
              recipientNote.hidden=false;
              recipientNote.textContent=curator.choices.length?'请先指定本批整理聊天，再确认分享。':'连接整理角色并刷新后，才能确认分享。';
              return;
            }
            if(check.checked)recipientNote.hidden=true;
            if(check.checked&&!input.checked){input.click();if(!input.checked){check.checked=false;return;}}
            const grant=previewGrant();
            const selectedPair=contrast.checked&&grant.compareFrom?{compareFrom:grant.compareFrom}:{};
            if(input.checked)picked.set(s.id,check.checked?{...pin,includeReports:grant.fingerprint,...selectedPair}:pin);
            if((context.checked||contrast.checked)&&check.checked)withContext.add(s.id);else withContext.delete(s.id);
            update();
          };
          input.addEventListener('change',()=>{if(!input.checked)check.checked=false;});
          show();
        });
        if(fromRecall&&!picked.get(s.id)?.includeReports)openCurrent=()=>toggle.onclick();
        reports.append(toggle);
        excerpts.push(()=>{toggle.textContent='查看使用说明';});
        if(picked.get(s.id)?.includeReports)toggle.textContent='已附使用说明 · 查看或取消';
        extra.append(reports);
      }
      if(s.reviewDue&&!active)extra.append(node('row',button('保留现状',async()=>{
        if(!await confirm('这条经验仍保留在原处。本版的同类反馈不再提醒。首次出现未采用、问题反馈或转为稳定采用后可再次核对。',
          {title:'保留当前内容？',accept:'保留现状'}))return;
        if(at!==seq||state.view!=='review')return;
        await send({action:'retain',space,pin:{id:s.id,fingerprint:s.fingerprint}});
        picked.delete(s.id);pickedTitles.delete(s.id);withContext.delete(s.id);await load();
      })));
      rows.append(node('review-source',input,node('review-content',node('row',pill(sourceLabel(s)),signals(s,list.positiveBasis?.[s.id])),article,extra)));
    }
    update();
    if(!list.sources.length){
      const none=empty('这个范围还没有可整理的资料','请角色在工作时记录一条有依据的发现，再回到这里刷新。也可以换一个归属。');
      const guide=text('a','查看如何积累和发布资料','text-btn');
      guide.href='./collaboration/guide#feedback';guide.target='_blank';guide.rel='noopener noreferrer';
      none.append(guide);
      rows.append(none);
    }
    paging(list.nextOffset);
    if(openCurrent)await openCurrent();
  }
  async function load(){
    const at=++seq,filter=targetSource?.space||scope.value;
    if(view!=='pending')priorityOnly=false;
    close();noteHints.clear();hint.replaceChildren();rows.replaceChildren();pager.replaceChildren();
    for(const [key,el] of Object.entries(modes))el.setAttribute('aria-pressed',String(view===key));
    const failed=error=>{
      if(at!==seq||state.view!=='review')return;
      const issue=empty('审核资料暂时无法读取',error.message);
      issue.append(button('重新读取',load));
      rows.replaceChildren(issue);
    };
    let data;
    try{data=await send({action:'list',space:filter||undefined,history:view==='history',priority:priorityOnly||undefined,offset});}
    catch(error){failed(error);return;}
    if(at!==seq||state.view!=='review')return;
    names=new Map(data.spaces.filter(s=>view!=='sources'||!s.space.startsWith('shared:')).map(s=>[s.space,s.title]));
    const totals=new Map(data.counts.map(s=>[s.space,s.count]));
    count(data.counts.reduce((n,s)=>n+s.count,0));
    scope.replaceChildren();
    if(view!=='sources')scope.append(new Option('全部范围',''));
    for(const key of new Set([...names.keys(),...totals.keys()])){
      if(view==='sources'&&!names.has(key))continue;
      scope.append(new Option(title(key)+(totals.has(key)?' · '+totals.get(key)+' 待审':''),key));
    }
    scope.hidden=!names.size&&!totals.size;
    const recommended=data.jobs.find(j=>j.state==='assigned')?.space||data.practices?.[0]?.space;
    if(view==='sources'&&!filter&&recommended&&names.has(recommended))scope.value=recommended;
    if(filter&&[...scope.options].some(opt=>opt.value===filter))scope.value=filter;
    for(const [id,saved] of notes)if(!names.has(saved.space))notes.delete(id);
    for(const row of data.reviews)if(row.state!=='pending')notes.delete(row.id);
    if(filter!==scope.value||activeSpace!==scope.value)resetPacket();
    activeSpace=scope.value;
    if(targetSource&&filter!==scope.value){
      rows.append(empty('原资料的归属已不可用','请刷新或切换到其他归属。'));targetSource=null;return;
    }
    if(view==='sources')await materials(data,at).catch(failed);
    else listing(data);
  }
  for(const [key,el] of Object.entries(modes))el.onclick=()=>run(()=>key===view?load():mode(key),el);
  $('reviewRefresh').onclick=()=>run(load,$('reviewRefresh'));
  scope.onchange=()=>{
    const next=scope.value;
    scope.value=activeSpace;
    run(()=>mode(view,next));
  };
  $('organizeToReview').onclick=()=>run(async()=>{targetSource=null;view='sources';offset=0;await show('review');});
  async function locate(entry){
    if(!await switchSpace(entry.reviewSpace))return;
    targetSource={id:'memory:'+entry.id,revision:String(entry.version),space:entry.reviewSpace,recallId:entry.recallId};
    view='sources';offset=0;
    await show('review');
    if(state.view==='review'&&targetSource)rows.querySelector('details[open]')?.scrollIntoView({block:'center'});
  }
  return {load,clear,attention,locate};
};
