/* Shared application navigation. Links stay relative so installations under /mindpond/ work too. */
(() => {
  'use strict';
  const root = document.body, page = root.dataset.surface;
  const base = page === 'guide' ? '../' : './';
  const mark = '<svg viewBox="0 0 40 40" aria-hidden="true" class="mp-mark"><path fill="currentColor" d="M20 3C12 3 3 10 3 20a17 17 0 1 0 34 0c0-8-5-14-12-16 3 3 3 8 0 11-4 4-9 2-11 7-2 4 2 8 7 7-5 3-13 0-13-8C8 11 18 12 20 3Z"/><circle cx="22" cy="10" r="3.6" fill="#eba054"/><path d="M17 24c1-4 8-2 12-7 2 8-5 11-8 9 3 0 5-2 5-4-2 2-6 0-9 2" fill="#fff"/></svg>';
  // Original line icons on a single 24 pt grid.
  const strokes = {
    search: '<circle cx="10.4" cy="10.4" r="7.2"/><path d="m16 16 5 5"/>',
    library: '<path d="M4 4v16M8 4v16M12 6v14M15.5 4l4.8 15.5M4 8h4m-4 9h4"/>',
    graph: '<circle cx="12" cy="5" r="2.8"/><circle cx="5" cy="17.5" r="2.8"/><circle cx="19" cy="17.5" r="2.8"/><path d="m6 15 5-7m2 0 5 7M8 18h8"/>',
    auto: '<path d="m10 4 1.8 5.8L18 12l-6.2 2.2L10 20l-2.1-5.8L2 12l5.9-2.2ZM19 2v5m-2.5-2.5h5M19 17v4m-2-2h4"/>',
    organize: '<path d="m7 10 8 8m-4-6 7-9a2 2 0 0 1 3 3l-9 7M7 10c-1 4-2 6-5 7 4 4 11 5 13 1M5 19l3-3"/>',
    dimensions: '<path d="m12 3 10 5-10 5L2 8ZM2 12l10 5 10-5M2 16l10 5 10-5"/>',
    officeRooms: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 7h2m4 0h2m-8 4h2m4 0h2m-6 10v-6h4v6"/>',
    officeCharacters: '<circle cx="9" cy="8" r="3.5"/><path d="M2 20v-1a6 5 0 0 1 6-5h2a6 5 0 0 1 6 5v1m0-15a3.2 3.2 0 0 1 0 6.2M18 14a5 5 0 0 1 4 5v1"/>',
    officeProjects: '<path d="M3 18V6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Zm0-8h18"/>',
    work: '<rect x="4" y="5" width="16" height="16" rx="2"/><path d="M9 3h6v4H9zm-1 11 3 3 5-6"/>',
    officeInsights: '<path d="M3 3v18h18M8 16v-4m5 4V5m5 11V9"/>',
    officeAgents: '<path d="M8 4v5m8-5v5M5 9h14v2a7 7 0 0 1-14 0Zm7 9v4"/>',
    officeSetup: '<path d="M3 6h4m6 0h8M3 12h10m6 0h2M3 18h4m6 0h8"/><circle cx="10" cy="6" r="2.4"/><circle cx="16" cy="12" r="2.4"/><circle cx="10" cy="18" r="2.4"/>',
    officeOperations: '<path d="M2 12h5l3-9 4 18 3-9h5"/>',
    review: '<path d="M9 4H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-3"/><rect x="9" y="2" width="6" height="4" rx="1"/><path d="m8 14 3 3 5-6"/>',
    usage: '<path d="M8 19H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3h-5l-5 3ZM8 11l3 3 5-6"/>',
    log: '<path d="M3.5 10A9 9 0 1 1 5 17M3 4v6h6m3-3v6l3 2"/>',
    guide: '<circle cx="12" cy="12" r="9"/><path d="M9 9a3 3 0 1 1 4 3c-1 .4-1 1-1 2m0 3h.02"/>',
    menu: '<path d="M3 6h18M3 12h18M3 18h18"/>',
    collapse: '<rect x="2.5" y="4" width="19" height="16" rx="2"/><path d="M9 4v16m7-5-3-3 3-3"/>',
    plus: '<path d="M12 4v16M4 12h16"/>',
    close: '<path d="m6 6 12 12M6 18 18 6"/>',
    next: '<path d="m9 5 7 7-7 7"/>',
    arrow: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
    date: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4m-14 3h18"/>',
    record: '<path d="M6 3h8l5 5v13H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Zm7 0v6h6M9 13h6m-6 4h4"/>',
    copy:'<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 5V4a1 1 0 0 0-1-1H5a2 2 0 0 0-2 2v9a1 1 0 0 0 1 1h1"/>',
    refresh:'<path d="M21 5v6h-6M3 19v-6h6M4 9a8.5 8.5 0 0 1 15-3l2 4M3 14l2 4a8.5 8.5 0 0 0 15-3"/>',
    more: '<path d="M5 12h.1m6.9 0h.1m6.9 0h.1" stroke-width="4"/>',
    screen: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M12 17v4m-5 0h10"/>',
    link:'<path d="m10 14 4-4m-4-2 3-3a4.5 4.5 0 0 1 6 6l-3 3m-2 2-3 3a4.5 4.5 0 0 1-6-6l3-3"/>',
    mailbox:'<rect x="2" y="5" width="20" height="14" rx="2"/><path d="m3 6 9 7 9-7"/>',
    fit:'<path d="M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5"/>'
  };
  const icon = key => '<svg class="mp-icon" viewBox="0 0 24 24" aria-hidden="true">' + (strokes[key] || strokes.record) + '</svg>';
  function symbol(key) {
    const template=document.createElement('template');
    template.innerHTML=icon(key);
    return template.content.firstChild;
  }
  // Keep feedback inside the top-most dialog so it is visible above the backdrop.
  function announce(box, message, error=false) {
    const modal = document.activeElement?.closest('dialog[open]') ||
      [...document.querySelectorAll('dialog[open]')].at(-1);
    const parent = modal || root;
    if (box.parentElement !== parent) parent.append(box);
    clearTimeout(box.timer);
    const label = document.createElement('span');
    label.textContent = message;
    const close = document.createElement('button');
    close.type = 'button';
    close.setAttribute('aria-label','关闭提示');
    close.append(symbol('close'));
    close.onclick=()=>{box.hidden=true;};
    box.replaceChildren(label, close);
    box.classList.toggle('error',error);
    box.hidden=false;
    if (!error) box.timer=setTimeout(()=>{box.hidden=true;},4500);
  }
  // A closed dialog may be reused for a different record.
  document.addEventListener('close', event=>{
    if(!event.target.matches?.('dialog:not([open])'))return;
    for(const box of event.target.querySelectorAll('#notice,#officeNotice')){
      clearTimeout(box.timer);
      box.hidden=true;
      root.append(box);
    }
  },true);
  const groups = [
    ['记忆空间', [['search','搜索记忆'],['library','记忆库'],['graph','记忆图谱'],['organize','整理记忆'],['review','记忆审核'],['auto','自动记忆'],['usage','使用反馈'],['dimensions','维度与提示词']]],
    ['协作空间', [['officeRooms','办公室'],['officeCharacters','角色与申请'],['officeProjects','协作项目'],['officeInsights','效能中心'],['work','协作上下文']]],
    ['管理', [['officeAgents','宿主连接'],['officeSetup','连接设置'],['officeOperations','运行状态'],['log','操作日志']]],
    ['帮助', [['guide','使用说明']]]
  ];
  // Search what a page lets people do, even if they do not know its name.
  // Help URLs use only these fixed chapters, never workspace or account data.
  const purposes={
    search:['knowledge','写入经验，用自己的话找回记忆'],
    library:['scopes','查看原文、编辑、勾选和分配记忆'],
    graph:['knowledge','查看关联路径与经历'],
    organize:['curate','跨类型关联、整合去重、迁移分类'],
    review:['feedback','选择资料、审核草案和发布知识'],
    auto:['curate','设置聊天提醒和自动检索'],
    usage:['feedback','按会话查找检索、评价和报告遗漏'],
    dimensions:['curate','管理知识维度与整理提示词'],
    officeRooms:['rooms','邀请角色、派发任务和查看消息'],
    officeCharacters:['roles','批准申请、激活聊天和管理分身'],
    officeProjects:['rooms','安排多个办公室的共享成员'],
    officeInsights:['insights','核对交付、记忆复盘和消耗'],
    work:['curate','按个人、会话或团队记录目标与待办'],
    officeAgents:['start','接入 Codex、OpenCode 等聊天工具'],
    officeSetup:['start','设置服务地址、效能记录和连接诊断'],
    officeOperations:['manage','检查服务、存储和备份'],
    log:['questions','查询记忆变更记录'],
    guide:['start','查看当前页面的图解指南']
  };
  const routes = new Map();
  for (const [section,entries] of groups) for (const [id,title] of entries) {
    const surface = id.startsWith('office')?'office':['graph','guide'].includes(id)?id:'memory';
    const dest = {office:'collaboration#'+id, memory:'#'+id, graph:'graph', guide:'collaboration/guide'}[surface];
    const href = page===surface && ['office','memory'].includes(page) ? '#'+id : base+dest;
    routes.set(id,{section,title,surface,href});
  }
  const nav=document.querySelector('[data-navigation]'), toggle=document.getElementById('navToggle');
  const mobile=matchMedia('(max-width: 760px)');
  const drawer=document.createElement('dialog');
  drawer.className='mp-drawer';
  drawer.setAttribute('aria-label','工作区导航');
  const home=base;
  function link(id, text, rail=false) {
    const {title,href,surface}=routes.get(id);
    const attr=id==='guide'&&page!=='guide'?' target="_blank" rel="noopener noreferrer"':
      surface===page && page==='office'?' data-app-route="'+id+'"':surface===page && page==='memory'?' data-view="'+id+'"':'';
    const badge=page==='memory'&&rail&&id==='review'?'<span class="mp-count" id="reviewNavCount" hidden>0</span>':
      page==='office' && rail && ['officeRooms','officeCharacters'].includes(id)
      ? '<span class="mp-count" id="'+(id==='officeRooms'?'officeNavRoomCount':'officeNavPending')+'"'+(id==='officeRooms'?'':' hidden')+'>0</span>':'';
    return '<a href="'+href+'" data-page-id="'+id+'" title="'+title+'" aria-label="'+title+'"'+attr+'>'+icon(id)+'<span>'+(text||title)+'</span>'+badge+'</a>';
  }
  nav.innerHTML='<div class="mp-rail-top"><a href="'+home+'" class="mp-brand" aria-label="MindPond 首页">'+mark+'<span>MindPond</span></a><button type="button" class="mp-icon-btn mp-mobile" aria-label="关闭导航">'+icon('close')+'</button></div>'+
    '<nav aria-label="工作区">'+groups.slice(0,3).map(([heading,items])=>'<section><h2>'+heading+'</h2>'+items.map(([id])=>link(id,null,true)).join('')+'</section>').join('')+'</nav>'+
    '<footer>'+link('guide')+'<button class="mp-quick" type="button" title="快速跳转 (Ctrl / ⌘ K)" aria-label="快速跳转">'+icon('search')+'<span>快速跳转</span><kbd>⌘ K</kbd></button></footer>';
  const dock=document.createElement('nav');
  dock.className='mp-dock mp-mobile';
  dock.setAttribute('aria-label','常用页面');
  dock.innerHTML=link('search','搜索')+link('library','记忆库')+link('officeRooms')+link('officeCharacters','角色')+'<button type="button" aria-haspopup="dialog" aria-label="更多页面">'+icon('menu')+'更多</button>';
  root.append(drawer,dock);
  const palette=document.createElement('dialog');
  palette.className='mp-palette';
  palette.setAttribute('aria-label','快速跳转');
  palette.innerHTML='<div>'+icon('search')+'<input type="search" placeholder="想做什么？如去重" aria-label="按页面或用途查找" autocomplete="off" autofocus><button type="button" aria-label="关闭跳转">Esc</button></div><nav aria-label="跳转结果"></nav>';
  root.append(palette);
  const field=palette.querySelector('input'),matches=palette.querySelector('nav');
  let pageId,highlight=0;
  function syncHelp(){
    if(page==='guide')return;
    let chapter=purposes[pageId]?.[0]||'start';
    if(page==='memory'&&document.querySelector('#memoryAccess:not([hidden])'))chapter='start';
    if(pageId==='officeRooms'&&document.querySelector('#officeView:not([hidden])')){
      const tab=document.querySelector('[data-room-tab][aria-selected=true]')?.dataset.roomTab;
      chapter=({officeMessagePanel:'messages',officeMaterialPanel:'materials',officeTaskPanel:'tasks',
        officeGuidedTasks:'tasks',officeTaskDashboard:'tasks',officeTimelinePanel:'replay',officeEvidencePanel:'evidence',
        'officeResource-discussions':'meetings','officeResource-scripts':'materials'})[tab]||chapter;
    }
    for(const a of document.querySelectorAll('a[data-page-id=guide]')){
      a.href=routes.get('guide').href+'#'+chapter;
      a.title='查看图解指南（在新标签页打开）';
      a.setAttribute('aria-label','使用说明，在新标签页打开');
    }
  }
  function activate(id) {
    const route=routes.get(id);
    if (!route || route.surface!==page) return;
    let changed=id!==pageId;
    pageId=id;
    syncHelp();
    root.dataset.page=id;
    document.title='MindPond · '+route.title;
    document.getElementById('navGroup').textContent=route.section;
    document.getElementById('navTitle').textContent=route.title;
    for (const a of document.querySelectorAll('[data-page-id]')) {
      if(a.dataset.pageId===id)a.setAttribute('aria-current','page');
      else a.removeAttribute('aria-current');
    }
    dock.querySelector('button').classList.toggle('is-current',!dock.querySelector('[aria-current]'));
    if (changed) {
      for(const box of document.querySelectorAll('#notice,#officeNotice'))box.hidden=true;
      document.querySelector('.mp-main').scrollTop=0;
      nav.querySelector('[aria-current]')?.scrollIntoView({block:'nearest'});
    }
  }
  const navKey='mindpond:compact-menu';
  let compact=false;
  try {compact=localStorage.getItem(navKey)==='1';} catch {}
  function layout() {
    if (mobile.matches) {
      if (!drawer.contains(nav)) drawer.append(nav);
    } else {
      drawer.close();
      if (nav.parentElement!==root) root.prepend(nav);
    }
    root.classList.toggle('mp-compact',compact&&!mobile.matches);
    toggle.title=mobile.matches?'打开导航':compact?'展开侧栏':'收起侧栏';
    toggle.setAttribute('aria-label',toggle.title);
    toggle.setAttribute('aria-expanded',String(mobile.matches?drawer.open:!compact));
    toggle.replaceChildren(symbol(mobile.matches?'menu':'collapse'));
    window.dispatchEvent(new Event('mindpond:resize'));
  }
  function openDrawer() {
    drawer.showModal();
    toggle.setAttribute('aria-expanded','true');
    nav.querySelector('[aria-current]')?.scrollIntoView({block:'nearest'});
  }
  toggle.onclick=()=>{
    if(mobile.matches)return openDrawer();
    compact=!compact;
    try{localStorage.setItem(navKey,compact?'1':'0');}catch{}
    layout();
  };
  dock.querySelector('button').onclick=openDrawer;
  nav.querySelector('.mp-rail-top button').onclick=()=>drawer.close();
  drawer.onclose=()=>toggle.setAttribute('aria-expanded',String(!mobile.matches&&!compact));
  mobile.addEventListener('change',layout);
  for (const modal of [palette,drawer]) modal.addEventListener('click',e=>{
    if(e.target===modal){
      const r=modal.getBoundingClientRect();
      if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)modal.close();
    }
  });
  function highlightLink(index){
    const links=matches.querySelectorAll('a');
    if(!links.length)return;
    highlight=(index+links.length)%links.length;
    links.forEach((a,i)=>a.classList.toggle('is-selected',highlight===i));
    links[highlight].scrollIntoView({block:'nearest'});
  }
  field.oninput=()=>{
    const terms=field.value.toLowerCase().trim().split(/\s+/);
    matches.innerHTML=[...routes].filter(([id,r])=>{
      const content=(r.section+r.title+id+purposes[id][1]).toLowerCase();
      return terms.every(term=>content.includes(term));
    }).map(([id,r])=>link(id,r.title+'<small>'+purposes[id][1]+'</small>')).join('')||
      '<p role="status">没有匹配的页面。可以试试「去重」「评价」或「任务」。</p>';
    syncHelp();
    for(const a of matches.querySelectorAll('a:not([target])'))a.removeAttribute('aria-label');
    highlightLink(0);
  };
  field.onkeydown=e=>{
    if(e.isComposing)return;
    if(e.key==='Escape'){e.preventDefault();palette.close();return;}
    if(e.key==='Enter'){e.preventDefault();matches.querySelector('.is-selected')?.click();}
    if(['ArrowUp','ArrowDown'].includes(e.key)){e.preventDefault();highlightLink(highlight+(e.key==='ArrowUp'?-1:1));}
  };
  palette.querySelector('button').onclick=()=>palette.close();
  function openPalette(){
    drawer.close();
    field.value='';palette.showModal();field.oninput();field.focus();
  }
  nav.querySelector('.mp-quick').onclick=openPalette;
  if (!navigator.platform?.includes('Mac')) nav.querySelector('kbd').textContent='Ctrl K';
  document.addEventListener('keydown',e=>{
    if(!e.isComposing&&(e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'&&!e.altKey&&!e.shiftKey){
      if(document.querySelector('dialog[open]')&&!drawer.open&&!palette.open)return;
      e.preventDefault();
      if(palette.open)palette.close();else openPalette();
    }
  });
  // Keep the original links as the authority for route changes, including modified clicks.
  document.addEventListener('click',e=>{
    const a=e.target.closest('[data-page-id]');
    if(!a||e.button!==0||e.ctrlKey||e.metaKey||e.altKey||e.shiftKey)return;
    drawer.close();palette.close();
    const id=a.dataset.pageId;
    if(routes.get(id)?.surface===page && ['office','memory'].includes(page)){
      e.preventDefault();
      window.dispatchEvent(new CustomEvent('mindpond:navigate',{detail:id}));
    }else if(page==='memory' && id==='graph'){
      e.preventDefault();
      window.dispatchEvent(new Event('mindpond:graph'));
    }else if(page==='graph' && routes.get(id)?.surface==='memory'){
      e.preventDefault();
      window.dispatchEvent(new CustomEvent('mindpond:memory',{detail:id}));
    }
  });
  for(const n of document.querySelectorAll('[data-icon]'))n.prepend(symbol(n.dataset.icon));
  for(const n of document.querySelectorAll('[data-mark]'))n.innerHTML=mark;
  const start=location.hash.slice(1);
  layout();
  activate(routes.get(start)?.surface===page ? start : ({office:'officeRooms',memory:'search'}[page]||page));
  function authMessage(status,reason=''){
    if(status===401)return '请填写有效的服务密钥。';
    if(status===403&&/管理密钥|trusted context token/i.test(reason))return '请填写有效的管理密钥。';
    return '';
  }
  // One hop on explicit, same-tab navigation between the two memory views.
  // No credential is part of a URL, a link, or a persistent preference.
  const handoff='mindpond:memory-login:'+new URL(base,location.href).pathname;
  function memoryTarget(input,to){
    const id=v=>typeof v==='string'&&v.length>0&&v.length<=160;
    if(!input)return;
    const {kind,recallId,nodeId}=input;
    if(to==='graph'){
      if(kind==='point'&&id(input.id))return {kind,id:input.id};
      if(kind==='trace'&&id(recallId)&&id(nodeId))return {kind,recallId,nodeId};
    }else{
      if(kind==='episode'&&id(input.id))return {kind,id:input.id};
      if(kind==='feedback'&&id(recallId))return {kind,recallId};
      if(kind==='gap'||kind==='settings')return {kind};
    }
  }
  function passMemoryLogin({apiKey,operatorKey},selection){
    const to=page==='memory'?'graph':'memory';
    selection=memoryTarget(selection,to);
    try{
      sessionStorage.removeItem(handoff);
      if(!apiKey&&!operatorKey&&!selection)return;
      // Transfer only opaque record IDs. No task text, condition or query
      // is carried over. The destination must reauthorize every lookup.
      const value=JSON.stringify({apiKey,operatorKey,selection,to,expires:Date.now()+30000});
      sessionStorage.setItem(handoff,value);
      // If navigation is cancelled, expire the unused handoff in this document.
      setTimeout(()=>{
        try{if(sessionStorage.getItem(handoff)===value)sessionStorage.removeItem(handoff);}catch{}
      },30000);
    }catch{} // Storage may be unavailable. The destination can ask for login itself.
  }
  function takeMemoryLogin(){
    try{
      const value=sessionStorage.getItem(handoff);
      sessionStorage.removeItem(handoff);
      if(value){
        const login=JSON.parse(value);
        if(login?.to===page && login.expires>Date.now())return {...login,selection:memoryTarget(login.selection,page)};
      }
    }catch{}
    return {};
  }
  window.MindPondWorkspace={activate,syncHelp,symbol,routes,announce,authMessage,passMemoryLogin,takeMemoryLogin};
})();
