'use strict';
/* Navigation, summaries and inspection. All reads and writes use app.js. */
window.MindPondMemoryWorkspace = function mountMemoryWorkspace({
  $, api, run, show, openMemory, empty, text, button, state, ownerLabel, dimensionLabel,
  dimensionDefinition, selectionChanged, connected, updateLibraryFilters, directorySummary
}) {
  const {symbol, routes} = window.MindPondWorkspace;
  const panel=$('memoryHome'), results=$('recallPanel'), dialog=$('memoryDialog');
  const query=$('query'), filters=$('searchFilters'), login=$('memoryConnectionSettings');
  const starter=$('memoryStart'), practice=$('memoryPractice');
  const shortDate=new Intl.DateTimeFormat('zh-CN',{month:'short',day:'numeric'});
  const shortTime=new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false});
  const number=new Intl.NumberFormat('zh-CN');
  const symbols={profile:'officeCharacters',commitment:'work',environment:'screen',work:'officeProjects',
    practice:'auto',fact:'record',decision:'dimensions',lesson:'library',skill:'link'};
  const dateLabel=ms=>{
    const d=new Date(ms),now=new Date();
    if(d.toDateString()===now.toDateString())return shortTime.format(d);
    return d.getFullYear()===now.getFullYear()?shortDate.format(d):d.toLocaleDateString('zh-CN');
  };
  let recentRequest=0, lastRead=null;
  function summary(row) {
    const source=(row.excerpt??row.content).slice(0,620).trim()
      .replace(/(^|\n)\s*(?:#{1,6}\s+|>\s+|[-*]\s+|\x60{3}[^\n]*\n)/g,'$1')
      .replace(/\[([^\]]+)\]\([^)]+\)/g,'$1').replace(/[*\x60]+/g,'');
    const [first,...lines]=source.split(/\n+/);
    const title=first.slice(0,72);
    return [title || '查看记忆', (first.slice(72)+' '+lines.join(' ')).trim()];
  }
  function badgeIcon(row) {
    const id=row.dimensions?.[0]||row.dimension;
    const wrap=text('span','','knowledge-icon');
    wrap.style.setProperty('--color',dimensionDefinition(id)?.color||'#178776');
    wrap.append(symbol(symbols[id]||'record'));
    return wrap;
  }
  function recentEntry(row,compact=false){
    const node=button('',()=>openMemory(row.id),'recent-entry');
    const [title,description]=summary(row);
    const body=text('span','','recent-text');
    const owner=ownerLabel(row.owner);
    const caption=description||row.tags?.join(' · ')||(compact?'':dimensionLabel(row.dimension));
    body.append(text('strong',title));
    if(caption)body.append(text('span',caption));
    const meta=text('span','','recent-meta'),time=text('time',dateLabel(row.createdAt));
    time.dateTime=new Date(row.createdAt).toISOString();
    time.title=new Date(row.createdAt).toLocaleString('zh-CN');
    const source=text('small','');
    const separator=owner.indexOf(' · ');
    if(separator>0)source.append(text('span',owner.slice(0,separator+3),'owner-prefix'),owner.slice(separator+3));
    else source.textContent=owner;
    source.title=owner;
    meta.append(time,source);
    node.append(badgeIcon(row),body,meta);
    return node;
  }
  function compactEntry(row){
    const main=recentEntry(row,true);
    main.className='recent-entry library-entry';
    const labels=text('span','','entry-dimensions');
    for(const id of row.dimensions?.length?row.dimensions:[row.dimension]){
      const tag=text('span',dimensionLabel(id),'badge dimension-badge');
      tag.dataset.dimensionId=id;
      tag.style.setProperty('--dimension-color',dimensionDefinition(id)?.color||'#8a9a8e');
      labels.append(tag);
    }
    if(row.officePolicy?.locked)labels.append(text('span','角色只读','badge'));
    main.lastChild.before(labels);
    return main;
  }
  function goLibrary({dimension,includeHistory=false}={}){
    if($('searchOwner').selectedOptions[0]?.disabled)throw Error('请重新选择记忆归属。');
    const form=$('view-library');
    for(const select of form.querySelectorAll('select'))select.selectedIndex=0;
    $('libraryDimension').value=dimension||$('searchDimension').value;
    $('libraryOwner').value=$('searchOwner').value;
    if(includeHistory)$('libraryState').value='false';
    updateLibraryFilters();
    state.page=0;state.selected.clear();selectionChanged();
    return show('library');
  }
  function selectOwner(params, owner){
    if(owner.startsWith('office:'))params.set('ownerOfficeId',owner.slice(7));
    else if(owner)params.set('ownerRoleId',owner);
    return params;
  }
  // Scope changes must invalidate the chart independently of the latest six entries.
  // Changing a dimension should not rescan the database for the same distribution.
  let overview, statsRevision=0;
  function setOverview(stats){
    ++statsRevision;
    overview={owner:'',stats,at:Date.now()};
  }
  async function refreshStats(owner){
    const revision=++statsRevision;
    const list=$('dimensionList');
    const scope=$('knowledgeScope');
    scope.toggleAttribute('data-filtered',!!owner);
    scope.textContent=owner?$('searchOwner').selectedOptions[0].textContent:directorySummary();
    scope.title=scope.textContent;
    if(!overview || overview.owner!==owner || Date.now()-overview.at>30000){
      $('stats').textContent='统计中…';
      list.replaceChildren(text('p','正在统计记忆维度…','muted loading-line'));
      try{
        const q=selectOwner(new URLSearchParams({activeOnly:'true'}),owner);
        const {stats}=await api('./api/memory/stats?'+q);
        if(revision!==statsRevision || !connected())return;
        overview={owner,stats,at:Date.now()};
      }catch(error){
        if(revision!==statsRevision || !connected())return;
        $('stats').textContent='统计暂不可用';
        const issue=empty('维度统计暂不可用',error.message);
        issue.append(button('重新加载',recent));
        list.replaceChildren(issue);
        return;
      }
    }
    renderStats(overview.stats);
  }
  function renderStats(stats){
    $('stats').textContent='共 '+number.format(stats.total)+' 条记忆';
    const list=$('dimensionList');
    const dimensions=Object.entries(stats.byDimension).sort((a,b)=>b[1]-a[1]);
    list.replaceChildren();
    if(!dimensions.length){
      list.append(empty('还没有维度统计','写入记忆后，可以按维度浏览。'));
      return;
    }
    for(const [id,total] of dimensions){
      const row=button('',()=>goLibrary({dimension:id}),'dimension-row');
      const def=dimensionDefinition(id);
      row.style.setProperty('--color',def?.color||'#5a9990');
      row.title=(def?.description||id)+' · '+number.format(total)+' 条';
      const label=text('span',dimensionLabel(id),'dimension-name');
      const bar=text('span','','dimension-bar');
      bar.style.setProperty('--rate',(total/Math.max(stats.total,1)*100)+'%');
      row.append(label,bar,text('b',number.format(total)));
      list.append(row);
    }
  }
  function startPanel(on){
    starter.hidden=!on;
    panel.querySelector('.recent').hidden=on;
    panel.querySelector('.distribution').hidden=on;
  }
  async function recent(){
    const current=++recentRequest,target=$('recentMemories');
    if(!connected()||state.view!=='search'||panel.hidden)return;
    startPanel(false);
    const q=new URLSearchParams({scope:'operator',activeOnly:'true',limit:'6',projection:'preview'});
    if($('searchOwner').selectedOptions[0]?.disabled){
      ++statsRevision;
      $('stats').textContent='归属不可用';
      $('knowledgeScope').textContent=$('knowledgeScope').title='';
      $('dimensionList').replaceChildren();
      target.removeAttribute('aria-busy');
      target.replaceChildren(empty('所选归属已不可用','请重新选择角色、办公室或全部记忆。'));
      return;
    }
    const owner=$('searchOwner').value;
    void refreshStats(owner);
    selectOwner(q,owner);
    if($('searchDimension').value)q.set('dimension',$('searchDimension').value);
    target.setAttribute('aria-busy','true');
    target.replaceChildren(text('p','正在读取最近写入的记忆…','muted loading-line'));
    try{
      const data=await api('./api/memory/list?'+q);
      if(current!==recentRequest||!connected())return;
      target.replaceChildren(...data.nodes.map(row=>recentEntry(row)));
      if(!data.nodes.length&&!owner&&!q.has('dimension')&&data.total===0){
        startPanel(true);
      }else if(!data.nodes.length){
        const filtered=q.has('dimension');
        const none=empty('这个范围内没有当前记忆',filtered
          ?'可以换个维度，或清除维度筛选。记忆归属会保留。'
          :'可以切换记忆归属，或在记忆库中查看已整合的来源。');
        if(filtered)none.append(button('清除维度筛选',clearDimension));
        else none.append(button('查看已整合的来源',()=>goLibrary({includeHistory:true})));
        target.append(none);
      }
    }catch(e){
      if(current!==recentRequest)return;
      const issue=empty('最近写入暂时无法读取',e.message);
      issue.append(button('重新加载',recent));
      target.replaceChildren(issue);
    }finally{
      if(current===recentRequest)target.removeAttribute('aria-busy');
    }
  }
  function setSearching(on) {
    panel.hidden=on;results.hidden=!on;
    $('view-search').classList.toggle('has-results',on);
    $('onlyReview').checked=false;$('noReview').hidden=true;
    $('recallActions').hidden=true;
    if(on){
      ++recentRequest;setOptions(false);startPanel(false);
      if(saved?.found)endPractice();
      else practice.hidden=true;
    }else endPractice();
  }
  function focusQuery(){
    query.focus();
    query.select();
    query.scrollIntoView({block:'center'});
  }
  function clearDimension(){
    $('searchDimension').value='';
    $('searchDimension').onchange();
    focusQuery();
  }
  function searchMiss(){
    const none=empty('没有匹配的记忆','试试当时用过的词，比如项目名、工具名或报错片段。');
    const row=text('div','','row');
    row.append(button('换个说法',focusQuery,'primary'));
    if($('searchDimension').value)row.append(button('清除维度筛选',clearDimension));
    if(filterCount())row.append(button('检查高级筛选',()=>{
      setOptions(true);
      $('searchOptions').focus();
      filters.scrollIntoView({block:'nearest'});
    }));
    none.append(row);
    return none;
  }
  // This short-lived guide follows one acknowledged save, never a text match.
  // Only the public example may become a suggested query.
  let saved=null;
  function endPractice(){
    saved=null;
    practice.hidden=true;
    $('practiceActions').replaceChildren();
    $('practiceTitle').textContent=$('practiceHint').textContent='';
  }
  function practiceStep(hits){
    if(!saved)return;
    const {id,owner,example}=saved;
    const found=hits?.some(hit=>hit.id===id);
    saved.found=found;
    $('practiceTitle').textContent=found?'找回了刚保存的记忆':'已保存到'+ownerLabel(owner);
    $('practiceHint').textContent=found?'核对原文和适用条件。用过后，可以在结果下方评价这次检索。':
      hits?'当前结果里还没有这条。可以查看原文，换个关键词再试。':
      example?'试试用问题找回刚才的例子。':'在上方搜一个以后还会想到的词，看看能不能找回来。';
    const actions=$('practiceActions');
    actions.replaceChildren();
    saved.offerExample=!hits&&example&&!query.value;
    if(saved.offerExample){
      actions.append(button('试搜示例问题',()=>{
        if(!query.value){
          query.value=$('exampleQuery').textContent;
          $('searchForm').requestSubmit($('searchSubmit'));
        }else focusQuery();
      }));
    }else if(!hits)actions.append(button('输入搜索词',focusQuery));
    actions.append(button('查看原文',()=>openMemory(id),found?'smallbtn':'text-btn'));
    practice.hidden=false;
  }
  function savedFirst(id,owner,example){
    if(!id||!connected()||state.view!=='search'||panel.hidden||$('searchOwner').value||$('searchDimension').value)return;
    saved={id,owner,example};
    startPanel(false);
    practiceStep();
    practice.scrollIntoView({block:'nearest'});
    return true;
  }
  $('endPractice').onclick=()=>{endPractice();query.focus();};
  query.addEventListener('input',()=>{
    const blank=query.value.length===0;
    if(saved?.example&&results.hidden&&!practice.hidden&&saved.offerExample!==blank)practiceStep();
  });
  $('startWriting').onclick=e=>run(()=>openMemory(),e.currentTarget);
  $('startExample').onclick=e=>run(()=>openMemory(undefined,{example:true}),e.currentTarget);
  $('helpSearch').onclick=()=>{$('recallHelp').close();focusQuery();};
  $('helpWrite').onclick=e=>{$('recallHelp').close();run(()=>openMemory(),e.currentTarget);};
  function setOptions(value){
    $('searchOptions').setAttribute('aria-expanded',String(value));
    filters.hidden=!value;
  }
  function filterCount(){
    return [...filters.querySelectorAll('input,select')].filter(n=>n.tagName==='SELECT'?n.selectedIndex!==(n.id==='searchDepth'?2:0):n.type==='checkbox'?n.checked:n.value!==n.defaultValue).length;
  }
  function markFilters(){
    const count=filterCount();
    $('searchOptions').lastChild.textContent='高级筛选'+(count?' ('+count+')':'');
  }
  $('searchOptions').onclick=()=>setOptions(filters.hidden);
  filters.addEventListener('change',markFilters);
  filters.addEventListener('invalid',()=>setOptions(true),true);
  $('resetOptions').onclick=()=>{
    for(const n of filters.querySelectorAll('input,select')){
      if(n.tagName==='SELECT')n.selectedIndex=n.id==='searchDepth'?2:0;
      else if(n.type==='checkbox')n.checked=n.defaultChecked;
      else n.value=n.defaultValue;
    }
    markFilters();
  };
  $('browseAll').onclick=()=>run(()=>goLibrary());
  $('openRetrieval').onclick=()=>$('retrievalDialog').showModal();
  $('openRecallHelp').onclick=()=>$('recallHelp').showModal();
  $('resetSearch').onclick=()=>{
    query.value='';$('searchOwner').onchange();query.focus();
  };
  query.addEventListener('input',()=>{if(!query.value&&!results.hidden)$('searchOwner').onchange();});
  $('searchDimension').onchange=()=>$('searchOwner').onchange();
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&login.open)login.open=false;
    if(e.key!=='/'||e.target.closest('input,select,textarea,[contenteditable]')||e.ctrlKey||e.metaKey||e.altKey||document.querySelector('dialog[open]'))return;
    e.preventDefault();
    if(!connected()){$('apiKey').focus();return;}
    if(state.view!=='search')void run(()=>show('search'));
    query.focus();
  });
  document.addEventListener('click',e=>{if(!login.contains(e.target))login.open=false;});
  $('memorySignIn').addEventListener('keydown',e=>{if(e.key==='Enter'&&e.target.matches('input')){e.preventDefault();$('connect').click();}});
  function path(){
    const params=new URLSearchParams(location.search);
    if(!location.hash&&(params.get('office')||params.get('owner')))return 'library';
    const id=location.hash.slice(1);
    return routes.get(id)?.surface==='memory'?id:'search';
  }
  window.addEventListener('mindpond:navigate',e=>{if(e.detail!==state.view)void run(()=>show(e.detail));});
  window.addEventListener('hashchange',()=>{if(path()!==state.view)void run(()=>show(path(),false));});
  function confirm(message,{title='确认操作',accept='确认',cancel='取消',danger=false}={}){
    const prompt=$('memoryConfirm');
    if(prompt.open)return Promise.resolve(false);
    $('memoryConfirmTitle').textContent=title;
    $('memoryConfirmText').textContent=message;
    const ok=prompt.querySelector('[value=confirm]'),back=prompt.querySelector('[value=cancel]');
    ok.textContent=accept;
    ok.className=danger?'danger':'primary';
    back.textContent=cancel;
    prompt.returnValue='';
    return new Promise(resolve=>{
      prompt.addEventListener('close',()=>resolve(prompt.returnValue==='confirm'),{once:true});
      prompt.showModal();
      back.focus();
    });
  }
  // Compare only the user's editable fields. Passive metadata refreshes and
  // expanding a help panel must not dirty the document. Drafts stay in memory.
  let initialFields=[];
  const fieldValue=field=>field.type==='checkbox'?field.checked:field.value;
  const edited=()=>dialog.open&&initialFields.some(([field,value])=>fieldValue(field)!==value);
  function beforeLeave(event){
    if(edited()||dialog.dataset.saving==='true'){
      event.preventDefault();
      event.returnValue=true;
    }
  }
  function changed(){
    const dirty=edited();
    dialog.toggleAttribute('data-dirty',dirty);
    const tab=dialog.querySelector('[data-editor-tab=edit]');
    tab.setAttribute('aria-label',dirty?'编辑，尚未保存':'编辑');
  }
  dialog.addEventListener('input',changed);
  dialog.addEventListener('change',changed);
  async function allowClose(){
    if(dialog.dataset.saving==='true')return false;
    if(!edited())return true;
    return confirm('编辑中的内容还没有保存。放弃后将无法恢复这次修改。',{
      title:'放弃未保存的记忆修改？',accept:'放弃修改',cancel:'继续编辑',danger:true
    });
  }
  async function closeEditor(){
    if(await allowClose())dialog.close();
  }
  dialog.addEventListener('cancel',event=>{
    event.preventDefault();
    void closeEditor();
  });
  function tab(name) {
    const buttons=dialog.querySelectorAll('[data-editor-tab]');
    for(const b of buttons)b.setAttribute('aria-pressed',String(b.dataset.editorTab===name));
    for(const section of dialog.querySelectorAll('[data-editor-panel]'))section.hidden=section.dataset.editorPanel!==name;
    dialog.querySelector('.modalbody').scrollTop=0;
    dialog.dataset.tab=name;
  }
  $('memoryTabs').onclick=e=>{
    const button=e.target.closest('[data-editor-tab]');
    if(button)tab(button.dataset.editorTab);
  };
  function ownerHint(){
    const value=$('memoryNewOwner').value;
    $('memoryOwnerHint').textContent=value==='user'?'保存在人类记忆中。如需分享，可稍后添加独立副本给角色。':
      value.startsWith('office:')?'办公室成员可以检索这条记忆。保存前请确认内容适合共享。':
      '保存在所选角色的私有记忆中，其他角色不会自动获得副本。';
  }
  $('memoryNewOwner').addEventListener('change',ownerHint);
  function inspect(data,{example=false,showRelations=false}={}){
    initialFields=[...dialog.querySelectorAll('#memoryNewOwner,#memoryForm :is(input,textarea,select)[id]')].map(field=>[field,fieldValue(field)]);
    changed();
    window.addEventListener('beforeunload',beforeLeave);
    for(const details of dialog.querySelectorAll('details'))details.open=false;
    $('memoryOptions').open=!!data;
    $('memoryScope').hidden=!data;
    $('exampleDraft').hidden=!example;
    if(!data)ownerHint();
    if(example){
      $('memoryContent').value=$('exampleNote').textContent;
      changed();
    }
    const reading=$('readingPane');
    reading.replaceChildren();
    $('memoryTabs').hidden=!data;
    if(data){
      const body=window.MindPondUI.markdown(data.node.content);
      body.classList.add('memory-markdown');
      const meta=text('div','','reading-meta');
      for(const x of data.node.dimensions||[])meta.append(text('span',dimensionLabel(x),'badge'));
      meta.append(text('small','更新于 '+new Date(data.node.updatedAt).toLocaleString('zh-CN')));
      reading.append(meta,body);
      if(data.node.tags?.length)reading.append(text('p',data.node.tags.map(t=>'#'+t).join('  '),'reading-tags'));
      $('memoryTabs').querySelector('[data-editor-tab=relations]').textContent='关联 '+data.associations.length;
    }
    const current=dialog.open&&lastRead===data?.node.id?dialog.dataset.tab:'read';
    tab(!data?'edit':showRelations?'relations':current);
    lastRead=data?.node.id;
  }
  dialog.addEventListener('close',()=>{
    if(dialog.open)return;
    lastRead=null;
    initialFields=[];
    $('memoryTeamAuthorization').value='';
    window.removeEventListener('beforeunload',beforeLeave);
  });
  function disconnect(){
    ++recentRequest;++statsRevision;overview=null;
    startPanel(false);endPractice();
    $('knowledgeScope').textContent=$('knowledgeScope').title='';$('dimensionList').replaceChildren();
    $('recentMemories').replaceChildren(empty('需要连接记忆管理','请在右上角填写管理凭据。'));
  }
  return {setOverview, compactEntry, recent, setSearching, searchMiss, savedFirst, practiceStep, endPractice,
    inspect, disconnect, path, confirm, allowClose, closeEditor};
};
