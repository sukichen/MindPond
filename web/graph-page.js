'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const state = { selectionVersion:0, renderer:null,nodes:[],edges:[],nodeById:new Map(),cursor:0,unmatched:[],stream:null,stopped:false,pollTimer:0,reloadTimer:0,seen:new Set(),bubbleTimers:new Map(),generation:0,graphRevision:0,ownerLabels:new Map() };
  let errorTimer;
  function error(message){ $('error').textContent=message; $('error').hidden=false;clearTimeout(errorTimer);errorTimer=setTimeout(()=>$('error').hidden=true,7000); }
  let loginHeaders={},verifiedHeaders=null;
  function headers(){return loginHeaders;}
  async function api(path,body){
    const response=await fetch(path,{method:body===undefined?'GET':'POST',headers:{...headers(),...(body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)});
    const data=await response.json().catch(()=>({}));
    if(!response.ok||data.ok===false){
      const message=window.MindPondWorkspace.authMessage(response.status,data.error);
      if(message)verifiedHeaders=null;
      throw Object.assign(Error(message||data.error||'HTTP '+response.status),{auth:!!message});
    }
    return data;
  }
  function setStatus(label,live){$('streamStatus').textContent=label;$('signal').classList.toggle('live',!!live);}
  const clock=ts=>new Date(ts||Date.now()).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
  const {node: text} = window.MindPondUI;
  function safeReason(reason){if(!reason)return '';try{const o=JSON.parse(reason);if(o.recallId)return `召回 ${String(o.recallId).slice(0,8)} · ${o.resultCount??''} 条`;if(o.jobId)return `任务 ${String(o.jobId).slice(0,8)}`;if(o.spaceId)return `${o.spaceId} / ${o.memoryType||''}`;return '';}catch{return reason.length>70?reason.slice(0,70)+'…':reason;}}
  const actionName=window.memoryActionName;
  function actionTone(name){if(name==='memory_read')return 'read';if(/delete|retire|failed/.test(name))return 'danger';if(/association|edge_|reference/.test(name))return 'link';if(/organization|profile_|host_work/.test(name))return 'organize';if(/save|created|updated|membership/.test(name))return 'write';return 'neutral';}

  function announce(message){$('activityToast').lastElementChild.textContent=message;}
  function feed(action,content){
    let trace;
    if(['memory_read','memory_preview'].includes(action.action)&&action.nodeId){
      try{
        const meta=JSON.parse(action.reason);
        if(Array.isArray(meta.path)&&meta.path.at(-1)===action.nodeId){
          trace={...meta,ts:action.ts};
          const traces=state.traces??=new Map();
          if((traces.get(action.nodeId)?.ts??0)<=action.ts)traces.set(action.nodeId,trace);
          if(traces.size>500)traces.delete(traces.keys().next().value);
        }
      }catch{}
    }
    const feed=$('activityFeed');feed.querySelector('.feed-empty')?.remove();const row=document.createElement('article');row.className='feed-item '+actionTone(action.action);row.append(text('time',clock(action.ts)),text('strong',actionName(action.action)));const detail=content?.replace(/^#{1,6}\s+/, '')||safeReason(action.reason);if(detail)row.append(text('div',detail.length>180?detail.slice(0,180)+'…':detail,'detail'));if(action.nodeId||action.fromId){
      if(trace?.routes?.includes('episode'))row.querySelector('strong').textContent+=' · 经历召回';
      row.dataset.node='true';
      row.tabIndex=0;
      row.setAttribute('role','button');
      row.onkeydown=e=>{
        if(e.key==='Enter'||e.key===' '){e.preventDefault();row.click();}
      };
    }
    row.onclick=()=>{if(action.nodeId)showNode(action.nodeId,trace).catch(e=>error(e.message));else if(action.fromId)showNode(action.fromId).catch(e=>error(e.message));};
    row.dataset.eventId=String(action.id);
    const next=Array.from(feed.children).find(n=>Number(n.dataset.eventId)<action.id);
    feed.insertBefore(row,next||null);
    while(feed.children.length>80)feed.lastElementChild.remove();
  }
  function dimensionLabel(id){return state.dimensionDefinitions?.find(d=>d.id===id)?.label||id;}
  function ownerKey(owner){return owner?.kind==='user'?'user':owner?.kind+':'+owner?.id;}
  function ownerQuery(){
    const value=$('owner').value,q=new URLSearchParams();
    if(value==='user')q.set('ownerUser','true');
    else if(value.startsWith('agent:'))q.set('ownerRoleId',value.slice(6));
    else if(value.startsWith('office:'))q.set('ownerOfficeId',value.slice(7));
    return q;
  }
  function filtered(){return Boolean(state.keyword||$('owner').value||$('space').value||$('type').value);}
  async function loadOwners(generation){
    const {roles,offices}=await api('./api/memory/owners');
    if(generation!==state.generation)return;
    const labels=new Map([['','全部记忆（人类管理）'],['user','人类记忆']]);
    const uniqueRoles=[...new Map(roles.map(role=>[role.id,role])).values()];
    for(const role of uniqueRoles){
      const duplicate=uniqueRoles.some(r=>r.id!==role.id&&r.name===role.name);
      labels.set('agent:'+role.id,'角色 · '+role.name+(duplicate?' · '+role.id:'')+(role.state==='active'?'':'（已停用）'));
    }
    for(const office of offices)labels.set('office:'+office.id,'办公室 · '+office.title+(office.state==='deleted'?'（已删除）':''));
    const current=new URLSearchParams(location.search).get('owner')??'';
    state.ownerLabels=labels;
    $('owner').replaceChildren(...[...labels].map(([key,label])=>new Option(key ? label : '全部记忆',key)));
    if(current&&!labels.has(current)) {
      $('owner').add(new Option('所选归属已不可用',current));
      $('owner').value=current;
      $('owner').title='所选归属已不可用';
      throw new Error('所选记忆归属已不可用，请选择其他归属。');
    }
    $('owner').value=current;
    $('owner').title=labels.get(current);
  }
  function nodeLabel(node){return node?.content?.trim().split('\n',1)[0].replace(/^#{1,6}\s+/, '').slice(0,52)||node?.id?.slice(0,12)||'记忆';}
  const dimensions=n=>n.dimensions?.length?n.dimensions:[n.dimension];
  const color=n=>window.MindPondGraphRenderer.dimensionColor(n.dimension);
  function resultRow(node,score){
    const row=text('button','','result');
    const label=nodeLabel(node);
    row.append(text('i'),text('span',label));
    row.style.setProperty('--color',color(node));
    if(score!==undefined)row.append(text('small',Number(score).toFixed(2)));
    row.title=label;
    row.onclick=()=>showNode(node.id).catch(e=>error(e.message));
    return row;
  }
  function resetInspector(){
    ++state.selectionVersion;
    state.viewTrace=null;
    if(state.renderer)state.renderer.guide=null;
    $('inspector').hidden=true;
    $('inspector').replaceChildren();
    $('overview').hidden=false;
    $('results').hidden=!state.keyword;
  }
  function dismiss(){
    state.renderer.selected=null;
    $('graphInfo').scrollTop=0;
    state.renderer.focus=null;
    state.renderer.requestDraw();
    resetInspector();
  }
  function inspect(node,meta={}){
    const box=$('inspector'),head=text('div','','heading'),close=text('button','返回图谱');
    if(!meta.refresh){openPanel();state.renderer.reveal(node.id);}
    close.onclick=dismiss;
    head.append(text('h2','记忆详情'),close);
    const info=[state.ownerLabels.get(ownerKey(node.owner))||'记忆',node.layer,dimensions(node).map(dimensionLabel).join(' / ')];
    if(meta.depth!==undefined)info.push('召回 '+meta.depth+' 跳');
    if(meta.score!==undefined)info.push('得分 '+Number(meta.score).toFixed(2));
    const body=window.MindPondUI.markdown(node.content||'记忆正文不可用');
    if(node.updatedAt)info.push(new Date(node.updatedAt).toLocaleDateString('zh-CN'));
    box.replaceChildren(head,text('div',info.filter(Boolean).join(' · '),'minor'),body);
    if(node.tags?.length)box.append(text('div',node.tags.map(tag=>'#'+tag).join('  '),'minor'));
    const neighbors=state.renderer.adjacency.get(node.id)||[];
    box.append(text('h3','图内直接关联 · '+neighbors.length));
    for(const [id,edge] of [...neighbors].sort((a,b)=>b[1].weight-a[1].weight)){
      box.append(resultRow(state.nodeById.get(id),edge.weight));
    }
    const similar=state.similar?.get(node.id)||[];
    showRelations(box,node,similar,meta);

    $('overview').hidden=true;$('results').hidden=true;box.hidden=false;
    box.parentElement.scrollTop=0;
  }
  function showRelations(box,node,similar,meta){
    const current=meta.refresh&&state.viewTrace?.id===node.id?state.viewTrace:null;
    const trace=meta.trace||current?.trace||state.traces?.get(node.id);
    const nearby=state.nodes.filter(n=>n.id!==node.id&&n.owner&&node.owner&&ownerKey(n.owner)===ownerKey(node.owner)
      &&n.createdAt&&node.createdAt&&Math.abs(n.createdAt-node.createdAt)<=86400000)
      .sort((a,b)=>Math.abs(a.createdAt-node.createdAt)-Math.abs(b.createdAt-node.createdAt)).slice(0,4);
    const group=text('div','','relation-panel'),tabs=text('div','','relation-tabs'),detail=text('div','','relation-details');
    const experiences=text('button','查看相关经历','episode-entry');
    experiences.type='button';
    experiences.onclick=()=>state.episodeMap.open({kind:'browse',nodeId:node.id});
    const views=[
      ['关联','links',true],['相似','similar',similar.length],['时间','time',nearby.length],['召回','trace',trace]
    ];
    function draw(mode){
      state.viewTrace={id:node.id,mode,trace};
      for(const b of tabs.children)b.setAttribute('aria-pressed',String(b.dataset.mode===mode));
      detail.replaceChildren();
      const pairs=[];
      const focus=state.renderer.focus;
      let note=focus?.maxDepth?'关联探索 · 最远 '+focus.maxDepth+' 跳，共 '+focus.nodes.length+' 条记忆。':'选中记忆在此范围没有直接关联。';
      if(mode==='similar'||mode==='time'){
        note=mode==='time'?'同一归属下，24 小时内写入的邻近记忆。虚线不代表因果。':'虚线为语义相近，数值表示正文余弦相似度。';
        const items=mode==='time'?nearby.map(n=>[n.id,null]):similar;
        for(const [id,score] of items){
          pairs.push([node.id,id]);const n=state.nodeById.get(id);
          const row=resultRow(n,score??undefined);
          if(mode==='time')row.append(text('small',new Date(n.createdAt).toLocaleTimeString('zh-CN',{hour12:false})));
          detail.append(row);
        }
      }else if(mode==='trace'&&trace){
        const via=trace.routes?.includes('episode');
        note=new Date(trace.ts).toLocaleString('zh-CN')+' · '+(trace.previewOnly?'片段':'正文')+' · '+(via?'经历召回':trace.path.length===1?'直接命中':'实际召回路径');
        if(via&&trace.recallId){
          const jump=text('button','查看本次经历路径','episode-entry trace-entry');
          jump.type='button';
          jump.onclick=()=>state.episodeMap.open({kind:'trace',recallId:trace.recallId,nodeId:node.id});
          detail.append(jump);
        }
        trace.path.forEach((id,i)=>{
          const n=state.nodeById.get(id);
          if(i&&n&&state.nodeById.has(trace.path[i-1]))pairs.push([trace.path[i-1],id]);
          const row=n?resultRow(n):text('div',' · 节点不在当前图内','minor');
          row.prepend(text('small',String(i+1)));detail.append(row);
        });
      }
      detail.prepend(text('div',note,'minor'));
      state.renderer.guide=mode==='links'?null:{id:node.id,mode,pairs};
      state.renderer.requestDraw();
    }
    for(const [label,mode,enabled] of views){
      const b=text('button',label);b.dataset.mode=mode;b.disabled=!enabled;b.onclick=()=>draw(mode);tabs.append(b);
    }
    group.append(tabs,detail,experiences);
    box.querySelector('.office-markdown').before(group);
    const mode=meta.trace?'trace':current?.mode;
    draw(views.some(v=>v[1]===mode&&v[2])?mode:'links');
  }
  function hover(id){
    const tip=$('tooltip'),n=state.nodeById.get(id),p=state.renderer.point(id);
    if(!n||!p){tip.hidden=true;return;}
    tip.textContent=dimensions(n).map(dimensionLabel).join(' / ')+'  ·  '+(state.renderer.adjacency.get(id)?.length||0)+' 条关联\n'+nodeLabel(n);
    tip.style.setProperty('--color',color(n));tip.hidden=false;
    positionBubble(tip,id);
  }
  async function fetchNode(id){const cached=state.nodeById.get(id);if(cached?.content)return cached;const result=await api('./api/memory/node/'+encodeURIComponent(id)+'?scope=operator');return result.node;}
  function addTemporaryNode(node){if(state.nodeById.has(node.id))return;state.nodes.push(node);state.nodeById.set(node.id,node);state.renderer.setGraph(state.nodes,state.edges,true,state.similar);$('graphCount').textContent=`${state.nodes.length} 条记忆 · ${state.edges.length} 条关联`;updateLegend();}
  function positionBubble(el,id){const point=state.renderer?.point(id);if(!point)return;const stage=$('graphStage');let x=point.x+18,y=point.y+20;const w=el.offsetWidth||280,h=el.offsetHeight||130;x=Math.max(8,Math.min(stage.clientWidth-w-8,x));y=Math.max(8,Math.min(stage.clientHeight-h-8,y));el.style.left=x+'px';el.style.top=y+'px';}
  function bubble(node,meta){const layer=$('bubbles'),id=node.id;const previous=layer.querySelector(`[data-memory-id="${CSS.escape(id)}"]`);previous?.remove();const el=document.createElement('article');el.className='read-bubble';el.dataset.memoryId=id;el.style.setProperty('--memory-color',window.MindPondGraphRenderer.dimensionColor(node.dimension));const depth=meta.depth??0,score=Number(meta.score);el.append(text('span',`↳ AGENT READ · ${meta.mode==='expand'?'展开正文':depth===0?'直接命中':depth+' 跳带出'}`,'meta'),text('span',Number.isFinite(score)?score.toFixed(2):'','score'),text('p',node.content||'内容不可用'));const open=text('button','查看完整记忆 ↗');open.onclick=()=>{state.renderer.ripple(node.id);inspect(node,meta);el.remove();};el.append(open);layer.append(el);positionBubble(el,id);clearTimeout(state.bubbleTimers.get(id));state.bubbleTimers.set(id,setTimeout(()=>{el.remove();state.bubbleTimers.delete(id);},9000));while(layer.children.length>3){const oldest=layer.firstElementChild;clearTimeout(state.bubbleTimers.get(oldest.dataset.memoryId));state.bubbleTimers.delete(oldest.dataset.memoryId);oldest.remove();}}
  function acceptsLayer(node){
    return $('events').checked||(node.dimension!=='event'&&node.layer!=='L0');
  }
  async function showNode(id,trace){
    if(state.episodeMap?.active)state.episodeMap.close();
    const generation=state.generation;
    if(filtered()&&!state.nodeById.has(id))return;
    const ticket=++state.selectionVersion;
    if(state.renderer.selected!==id)state.renderer.ripple(id);
    const node=await fetchNode(id);
    if(ticket!==state.selectionVersion||generation!==state.generation)return;
    if(!acceptsLayer(node)){error('这是一条原始事件。可在「筛选」中开启原始事件记忆。');return;}
    addTemporaryNode(node);
    if(state.renderer.selected!==id)state.renderer.ripple(id);
    if(state.renderer.selected===id)inspect(node,{trace});
  }
  async function showRead(action){
    const generation=state.generation;
    let meta={};
    try{meta=JSON.parse(action.reason||'{}');}catch{}
    const {node}=await api('./api/memory/node/'+encodeURIComponent(action.nodeId)+'?scope=operator');
    if(generation!==state.generation||!acceptsLayer(node)||filtered()&&!state.nodeById.has(node.id))return;
    if(state.nodeById.has(node.id)){
      state.nodeById.set(node.id,node);
      state.nodes=state.nodes.map(n=>n.id===node.id?node:n);
    }else addTemporaryNode(node);
    feed(action,node.content);
    if(action.id<(state.lastAnnouncement||0))return;
    state.lastAnnouncement=action.id;
    if(!state.renderer.selected&&!state.keyword)state.renderer.reveal(node.id);
    if(Array.isArray(meta.path)&&meta.path.length)state.renderer.trace(meta.path);
    else state.renderer.flash(action);
    bubble(node,meta);
    announce('返回记忆正文「'+nodeLabel(node)+'」');
  }
  function actionTarget(action){if(action.nodeId||action.fromId||action.toId)return action;const edge=state.edges.find(e=>e.id===action.edgeId);return edge?{...action,fromId:edge.fromId,toId:edge.toId}:action;}
  function activityVisible(action){
    // Non-memory bookkeeping stays in the full action log, not the graph feed.
    if(!action.nodeId&&!action.edgeId&&!action.fromId&&!action.toId
      &&/^(collaboration_|work_|role_continuity_|host_tool_completed$)/.test(action.action))return false;
    return !filtered()||[action.nodeId,action.fromId,action.toId].some(id=>state.nodeById.has(id))||state.edgeIds?.has(action.edgeId);
  }
  function process(action){
    if(!action||!Number.isSafeInteger(action.id)||state.seen.has(action.id))return;
    state.seen.add(action.id);
    if(state.seen.size>500)state.seen.delete(state.seen.values().next().value);
    state.cursor=Math.max(state.cursor,action.id);
    if($('semantic').checked && /^embedding_profile_(build|activated)$/.test(action.action))scheduleReload();
    if(action.action==='dimension_configuration_updated')loadDimensionDefinitions().then(scheduleReload).catch(e=>error(e.message));
    const changesGraph=/^(node_|association_|membership_|organization_|profile_|edge_|role_reorganized)/.test(action.action);
    if(changesGraph)scheduleReload();
    if(activityVisible(action))showActivity(action);
    else if(changesGraph && (action.nodeId||action.edgeId||action.fromId||action.toId)){
      // A new item is not in the old snapshot. Only a scoped read can establish
      // whether its event belongs in this feed. Bound it to one feed of pending rows.
      state.unmatched.push(action);
      if(state.unmatched.length>80)state.unmatched.shift();
    }
  }
  function showActivity(action){
    if(action.action==='memory_preview'&&action.nodeId){
      feed(action,nodeLabel(state.nodeById.get(action.nodeId)));
      state.renderer.flash(action);announce('向 Agent 返回记忆片段');return;
    }
    if(action.action==='memory_read'&&action.nodeId){
      const generation=state.generation;
      showRead(action).catch(e=>{if(generation===state.generation)error(e.message);});
      return;
    }
    state.renderer?.flash(actionTarget(action));
    feed(action);
    if(action.id>=(state.lastAnnouncement||0)){
      state.lastAnnouncement=action.id;
      announce(actionName(action.action)+(action.nodeId?' · '+(nodeLabel(state.nodeById.get(action.nodeId)).slice(0,34)):''));
    }
  }
  function scheduleReload(){
    if(state.reloadTimer)return;
    state.reloadTimer=setTimeout(()=>{
      state.reloadTimer=0;
      if(!state.loadingScope)loadGraph(true).catch(e=>error(e.message));
    },1800);
  }
  function constructRenderer(mode){state.renderer?.destroy();try{state.renderer=new window.MindPondGraphRenderer($('graphStage'),mode);}catch(e){if(mode==='gpu'){error(e.message);$('mode').value='auto';state.renderer=new window.MindPondGraphRenderer($('graphStage'),'canvas');}else throw e;}state.renderer.on('view',()=>{$('tooltip').hidden=true;for(const el of $('bubbles').children)positionBubble(el,el.dataset.memoryId);});
    state.renderer.on('hover',({nodeId})=>hover(nodeId));
    for(const event of ['click','doubleClick'])state.renderer.on(event,({nodes})=>{
      $('tooltip').hidden=true;
      if(nodes[0])showNode(nodes[0]).catch(e=>error(e.message));else resetInspector();
    });
    state.renderer.on('contextlost',()=>{error('图形上下文已中断，已切换Canvas 2D');$('mode').value='canvas';constructRenderer('canvas');state.renderer.setGraph(state.nodes,state.edges,false,state.similar);resetInspector();highlight(state.filter||'');});$('backend').textContent=state.renderer.gl?'WebGL2 · '+state.renderer.renderer:state.renderer.backend;}
  async function loadScopes(generation){
    const response=await api('./api/memory/spaces?'+ownerQuery());
    if(generation!==state.generation)return;
    const active=response.spaces.filter(s=>s.active>0);
    const spaces=[...new Set(active.map(s=>s.spaceId))],select=$('space'),current=select.value;
    select.replaceChildren(new Option('全部空间',''),...spaces.map(v=>new Option(v,v)));
    select.value=spaces.includes(current)?current:'';
    updateTypes(active);
  }
  function updateTypes(spaces){state.spaces=spaces;const selected=$('space').value,types=[...new Set(spaces.filter(s=>!selected||s.spaceId===selected).map(s=>s.memoryType))],select=$('type'),current=select.value;select.replaceChildren(new Option('全部类型',''),...types.map(v=>new Option(v,v)));select.value=types.includes(current)?current:'';}
  function highlight(filter){
    state.filter=filter;
    const matches=n=>filter==='isolated'?!state.renderer.adjacency.has(n.id):filter==='linked'?state.renderer.adjacency.has(n.id):filter==='bridges'?dimensions(n).length>1:dimensions(n).includes(filter.slice(4));
    const ids=filter?new Set(state.nodes.filter(matches).map(n=>n.id)):state.matches;
    state.renderer.highlight(ids);
    for(const id of ['allNodes','linked','bridges','isolated'])$(id).setAttribute('aria-pressed',String(id===(filter||'allNodes')));
    for(const row of document.querySelectorAll('.legend button'))row.setAttribute('aria-pressed',String('dim:'+row.dataset.dimension===filter));
    $('graphCount').textContent=filter?'高亮 '+ids.size+' 条':state.matches?'命中 '+state.matches.size+' 条':'当前画布';
  }
  function updateLegend(){
    const counts=new Map(),legend=document.querySelector('.legend');
    let bridges=0,isolated=0;
    for(const n of state.nodes){
      const dims=new Set(dimensions(n));
      for(const dim of dims)counts.set(dim,(counts.get(dim)||0)+1);
      if(dims.size>1)bridges++;
      if(!state.renderer.adjacency.has(n.id))isolated++;
    }
    $('total').textContent=state.nodes.length.toLocaleString();
    $('edgeCount').textContent=state.edges.length.toLocaleString();
    $('bridgeCount').textContent=bridges;
    $('isolatedCount').textContent=isolated;
    $('empty').hidden=!!state.nodes.length;
    if(!state.nodes.length){
      const hint=state.keyword?'试试更短的关键词，或清空搜索。':filtered()?'可以切换记忆归属，或检查图谱筛选。':'新写入的记忆会在这里连成图谱。';
      $('empty').replaceChildren(window.MindPondWorkspace.symbol('graph'),
        text('strong',state.keyword?'未找到匹配记忆':'当前范围没有记忆'),text('span',hint));
    }
    const unused=text('details');
    unused.open=!!legend.querySelector('details[open]');
    const rows=[];
    const definitions=new Map((state.dimensionDefinitions||[]).map(d=>[d.id,d]));
    for(const d of definitions.values())if(d.enabled&&!counts.has(d.id))counts.set(d.id,0);
    for(const [dim,count] of [...counts].sort((a,b)=>b[1]-a[1])){
      const def=definitions.get(dim),row=text('button');
      row.title=(def?.description||dim)+' · 当前画布 '+count+' 条';
      row.dataset.dimension=dim;
      row.style.setProperty('--share',100*count/Math.max(1,state.nodes.length)+'%');
      row.style.setProperty('--color',window.MindPondGraphRenderer.dimensionColor(dim));
      row.append(text('i'),text('span',(def?.label||dim)+(def&&!def.enabled?' · 停用':'')),text('b'),text('em',count));
      row.disabled=!count;
      row.onclick=()=>highlight(state.filter==='dim:'+dim?'':'dim:'+dim);
      if(count)rows.push(row);else unused.append(row);
    }
    if(unused.children.length){
      unused.prepend(text('summary','空维度 · '+unused.children.length));
      rows.push(unused);
    }
    legend.replaceChildren(...rows);
    highlight(state.filter||'');
  }
  function renderResults(){
    const results=$('results');
    results.replaceChildren();results.hidden=!state.keyword;
    if(!state.keyword)return;
    results.scrollTop=0;
    const clear=text('button','清空搜索'),head=text('div','','heading');
    clear.onclick=()=>{$('keyword').value='';search();};
    head.append(text('h2','搜索结果 · '+state.matches.size),clear);
    results.append(head,text('p',state.matches.size>=Number($('limit').value)?'已达到显示上限，请缩小搜索范围。':'高亮为命中记忆，背景保留图内关联。','minor'));
    const ids=[...state.matches];
    let index=0;
    function page(){
      for(const id of ids.slice(index,index+30))results.append(resultRow(state.nodeById.get(id)));
      index+=30;
      if(index<ids.length){
        const more=text('button','查看更多');
        more.onclick=()=>{more.remove();page();};
        results.append(more);
      }
    }
    page();
  }
  function search(){
    if($('keyword').value.trim().split(/\s+/).length>12||$('keyword').value.trim().length>256){error('搜索最多支持 12 个关键词，共 256 个字符。');return;}
    state.keyword=$('keyword').value.trim();
    if(state.keyword)openPanel();
    state.filter='';
    $('settings').open=false;
    changeScope().catch(e=>error(e.message));
  }
  function applySimilarity(similarity){
    const map=state.similar=new Map();
    for(const [a,b,score] of similarity?.pairs||[]){
      const left=state.nodes[a],right=state.nodes[b];
      if(!left||!right||left===right||!Number.isFinite(score))continue;
      for(const [from,to] of [[left.id,right.id],[right.id,left.id]]){
        if(!map.has(from))map.set(from,[]);
        map.get(from).push([to,score]);
      }
    }
    for(const matches of map.values())matches.sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]));
    const enabled=$('semantic').checked;
    $('layoutStatus').textContent=!enabled?'仅按真实关联布局。':!similarity?.vectorCount?
      '当前没有可用的正文向量，已使用关联布局。':
      similarity.profile+' · '+similarity.vectorCount+' 条有向量，'+map.size+' 条参与语义聚拢。';
    $('layoutNote').hidden=!map.size;
    $('layoutNote').textContent=map.size?'相似记忆靠近显示。选中节点后可查看时间邻居和实际召回路径。':'';
  }
  async function loadGraph(preserve=true){
    const generation=state.generation,revision=++state.graphRevision,q=ownerQuery();
    if($('semantic').checked)q.set('layout','semantic');
    q.set('limit',$('limit').value);
    q.set('includeEvents',String($('events').checked));
    if($('space').value)q.set('spaceId',$('space').value);
    if($('type').value)q.set('memoryType',$('type').value);
    const snapshotCursor=state.cursor;
    const data=await api('./api/memory/graph?'+q,state.keyword?{keyword:state.keyword}:undefined);
    if(revision!==state.graphRevision||generation!==state.generation)return;
    state.matches=state.keyword?new Set(data.matchIds||[]):null;
    state.nodes=data.nodes||[];state.edges=data.edges||[];
    state.nodeById=new Map(state.nodes.map(n=>[n.id,n]));
    state.edgeIds=new Set(state.edges.map(e=>e.id));
    applySimilarity(data.similarity);
    state.renderer.setGraph(state.nodes,state.edges,preserve,state.similar);
    updateLegend();renderResults();
    state.unmatched=state.unmatched.filter(action=>{
      if(action.id>snapshotCursor)return true;
      if(activityVisible(action))showActivity(action);
      return false;
    });
    if(state.renderer.selected&&state.nodeById.has(state.renderer.selected)){
      const box=$('inspector'), scroll=box.parentElement.scrollTop;
      const previous=box.querySelector('.office-markdown')?.scrollTop||0;
      inspect(state.nodeById.get(state.renderer.selected),{refresh:true});
      box.querySelector('.office-markdown').scrollTop=previous;
      box.parentElement.scrollTop=scroll;
    }
    else if(!state.keyword&&state.nodes.length===1){
      const node=state.nodes[0];
      state.renderer.ripple(node.id);
      inspect(node);
    }else resetInspector();
    state.episodeMap?.snapshot();
  }
  function bootstrapLog(log){
    for(const action of [...log].reverse()){
      state.cursor=Math.max(state.cursor,action.id);
      if(state.seen.has(action.id))continue;
      state.seen.add(action.id);
      if(activityVisible(action))feed(action,action.action==='memory_read'?state.nodeById.get(action.nodeId)?.content:undefined);
    }
  }
  async function changeScope(reloadScopes=false,reconnect=false){
    const generation=++state.generation;
    state.episodeMap?.reset(reconnect);
    stopStream();state.cursor=0;state.unmatched=[];
    state.loadingScope=true;
    clearTimeout(state.reloadTimer);state.reloadTimer=0;
    state.nodes=[];state.edges=[];state.nodeById.clear();state.edgeIds?.clear();
    state.similar=new Map();
    $('layoutNote').hidden=true;
    $('layoutStatus').textContent='正在准备布局…';
    state.renderer.setGraph([],[],false);
    state.matches=null;state.filter='';
    $('results').replaceChildren();$('tooltip').hidden=true;
    $('overview').parentElement?.scrollTo(0,0);
    $('settings').classList?.toggle('active',!!($('space').value||$('type').value||$('events').checked));
    updateLegend();
    resetInspector();
    $('activityFeed').replaceChildren(text('div','等待当前图谱的记忆操作…','feed-empty'));
    state.seen.clear();state.traces?.clear();state.viewTrace=null;
    for(const timer of state.bubbleTimers.values())clearTimeout(timer);
    state.bubbleTimers.clear();$('bubbles').replaceChildren();
    state.lastAnnouncement=0;announce('等待记忆活动');
    $('graphCount').textContent='正在加载图谱';
    $('empty').textContent='正在加载图谱…';
    if(reloadScopes){
      for(const id of ['space','type','limit','events'])$(id).disabled=true;
    }
    try{
      if(reconnect){
        await Promise.all([loadDimensionDefinitions(),loadOwners(generation)]);
        if(generation!==state.generation)return;
      }
      if(reloadScopes)await loadScopes(generation);
      if(generation!==state.generation)return;
      // Take the action cursor before the graph read. The stream will replay
      // changes that commit between the snapshot and the live connection.
      const {log}=await api('./api/memory/actionlog?limit=100');
      if(generation!==state.generation)return;
      await loadGraph(false);
      if(generation!==state.generation)return;
      verifiedHeaders=loginHeaders;
      bootstrapLog(log??[]);
      void stream();
    }catch(e){
      if(generation!==state.generation)return;
      $('graphCount').textContent='图谱暂未载入';
      $('empty').textContent='无法加载图谱，请检查筛选中的连接设置。';
      setStatus('连接中断',false);
      throw e;
    }finally{
      if(generation===state.generation){
        state.loadingScope=false;
        for(const id of ['space','type','limit','events'])$(id).disabled=false;
      }
    }
  }
  function stopStream(){
    state.stream?.abort();
    state.stream=null;
    clearInterval(state.pollTimer);
    state.pollTimer=0;
  }
  async function pollFallback(controller){
    const timer=state.pollTimer;
    const current=()=>timer&&timer===state.pollTimer&&state.stream===controller&&!controller.signal.aborted&&!state.stopped;
    try{
      const {log}=await api('./api/memory/actionlog?limit=100');
      if(!current())return;
      for(const action of [...log].reverse())if(action.id>state.cursor)process(action);
      setStatus('实时轮询',true);
    }catch(e){
      if(!current())return;
      setStatus('连接中断',false);error(e.message);
    }
  }
  async function stream(controller){
    if(state.stopped)return;
    if(!controller){
      stopStream();
      controller=new AbortController();state.stream=controller;
    }
    const current=()=>state.stream===controller&&!controller.signal.aborted&&!state.stopped;
    const reconnect=delay=>setTimeout(()=>{if(current())void stream(controller);},delay);
    try{
      const response=await fetch('./api/memory/actionstream?after='+state.cursor,{headers:headers(),signal:controller.signal});
      if(!current())return;
      if(!response.ok||!response.body)throw new Error('动作流不可用（HTTP '+response.status+'）');
      clearInterval(state.pollTimer);state.pollTimer=0;
      setStatus('实时连接',true);
      const reader=response.body.getReader(),decoder=new TextDecoder();
      let buffer='';
      try{
        while(current()){
          const {value,done}=await reader.read();if(done||!current())break;
          buffer+=decoder.decode(value,{stream:true});
          let split;
          while((split=buffer.indexOf('\n\n'))>=0){
            const block=buffer.slice(0,split);buffer=buffer.slice(split+2);
            const event=block.match(/^event: (.+)$/m)?.[1],data=block.match(/^data: (.+)$/m)?.[1];
            if(event==='action'&&data){try{process(JSON.parse(data));}catch{}}
            else if(event==='stream_error')throw new Error('动作流读取失败');
          }
          if(buffer.length>100000)buffer='';
        }
      }finally{await reader.cancel().catch(()=>{});}
      if(current()){setStatus('正在重连',false);reconnect(1800);}
    }catch(e){
      if(!current())return;
      setStatus('定时更新',false);
      if(!state.pollTimer)state.pollTimer=setInterval(()=>void pollFallback(controller),1300);
      void pollFallback(controller);
      reconnect(6000);
    }
  }
  async function loadDimensionDefinitions(){
    const generation=state.generation;
    const {configuration}=await api('./api/memory/dimensions');
    if(generation!==state.generation)return;
    state.dimensionDefinitions=configuration.definitions;
    window.MindPondGraphRenderer.setDimensionDefinitions(configuration.definitions);updateLegend();
  }
  async function connect(initial=false){
    const issue=$('graphAuthIssue');
    loginHeaders={};
    verifiedHeaders=null;
    if($('apiKey').value)loginHeaders['x-api-key']=$('apiKey').value;
    if($('operatorKey').value)loginHeaders['x-operator-key']=$('operatorKey').value;
    issue.hidden=true;
    $('connect').disabled=true;
    try{
      const requestHeaders=loginHeaders;
      await changeScope(true,true);
      if(requestHeaders!==loginHeaders)return;
      $('credentials').open=false;
      $('settings').open=false;
      $('error').hidden=true;
    }catch(e){
      if(!e.auth)throw e;
      $('settings').open=true;
      $('credentials').open=true;
      issue.classList.toggle('prompt',initial);
      issue.textContent=e.message;
      issue.hidden=false;
      $('empty').textContent='登录后查看记忆图谱。';
      setStatus('等待登录',false);
    }finally{$('connect').disabled=false;}
  }
  function openPanel(open=true){
    const toggle=$('graphPanelToggle');
    $('graphPanel').hidden=!open;
    toggle.setAttribute('aria-expanded', String(open));
    toggle.lastChild.textContent=open?'收起面板':'显示面板';
  }
  function setupStudio(){
    const expand=$('panelSize');
    const toggle=$('graphPanelToggle');
    toggle.onclick=()=>openPanel($('graphPanel').hidden);
    expand.onclick=()=>{
      const wasOpen=expand.getAttribute('aria-expanded')==='true';
      expand.setAttribute('aria-expanded', String(!wasOpen));
      expand.setAttribute('aria-label',wasOpen?'展开信息':'收起信息');
    };
    $('activityToast').onclick=$('openActivity').onclick=()=>{
      state.episodeMap.close();
      openPanel();
      $('activity').scrollIntoView({block:'start'});
      $('graphTop').focus({preventScroll:true});
    };
    $('graphTop').onclick=()=>{$('graphInfo').scrollTop=0;};
    $('clearScope').onclick=()=>{
      $('type').value='';$('space').value='';$('events').checked=false;
      $('keyword').value='';state.keyword='';
      updateTypes(state.spaces||[]);
      changeScope().catch(e=>error(e.message));
    };
    $('graphStage').addEventListener('keydown',e=>{
      const view=state.renderer;
      if(e.ctrlKey||e.metaKey||e.altKey)return;
      const vector={ArrowLeft:[60,0],ArrowRight:[-60,0],ArrowUp:[0,60],ArrowDown:[0,-60]}[e.key];
      if(vector){
        view.panBy(...vector);
      }else if(e.key==='0')$('fit').click();
      else if(e.key==='+'||e.key==='=')$('zoomIn').click();
      else if(e.key==='-')$('zoomOut').click();
      else return;
      e.preventDefault();
    });
  }
  function navigate(id,selection){
    const workspace=window.MindPondWorkspace;
    const route=workspace.routes.get(id);
    if(route?.surface!=='memory')return;
    const url=new URL(route.href,location.href);
    if(id==='library'){
      const owner=$('owner').value;
      if(owner.startsWith('office:'))url.searchParams.set('office',owner.slice(7));
      else if(owner)url.searchParams.set('owner',owner);
    }
    if(verifiedHeaders)workspace.passMemoryLogin({
      apiKey:verifiedHeaders['x-api-key'],operatorKey:verifiedHeaders['x-operator-key']
    },selection);
    location.assign(url);
  }
  async function main(){
    setupStudio();
    state.episodeMap=window.MindPondEpisodeMap({$,state,api,text,nodeLabel,dimensionLabel,color,openPanel,navigate,filtered,fetchNode,
      refresh:()=>loadGraph(true),read:id=>showNode(id).catch(e=>error(e.message)),
    });
    window.addEventListener('mindpond:memory',({detail:id})=>navigate(id));
    const login=window.MindPondWorkspace.takeMemoryLogin();
    $('apiKey').value=login.apiKey||'';
    $('operatorKey').value=login.operatorKey||'';
    $('credentials').onkeydown=e=>{
      if(e.key==='Enter'&&e.target.matches('input')){e.preventDefault();$('connect').click();}
    };
    constructRenderer($('mode').value);
    $('fit').onclick=()=>{dismiss();state.renderer.fit();};
    $('allNodes').onclick=()=>highlight('');
    for(const id of ['bridges','linked','isolated'])$(id).onclick=()=>highlight(state.filter===id?'':id);
    $('searchForm').onsubmit=e=>{e.preventDefault();search();};
    $('keyword').oninput=()=>{if(!$('keyword').value&&state.keyword)search();};
    document.addEventListener('pointerdown',e=>{if(!$('settings').contains(e.target))$('settings').open=false;});
    document.addEventListener('keydown',e=>{
      if(e.isComposing||document.querySelector('dialog[open]'))return;
      if(e.key==='/'&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&!e.target.closest('input,select,textarea,[contenteditable]')){
        e.preventDefault();$('keyword').focus();return;
      }
      if(e.key==='Escape'){
        if(e.target===$('keyword')&&e.target.value)return;
        if($('settings').open)$('settings').open=false;
        else if(state.episodeMap.active)state.episodeMap.close();
        else if(state.renderer.selected)dismiss();
        else if(state.filter)highlight('');
      }
    });
    $('zoomIn').onclick=()=>state.renderer.zoomBy(1.35);
    $('zoomOut').onclick=()=>state.renderer.zoomBy(1/1.35);
    $('owner').onchange=()=>{
      const url=new URL(location.href),value=$('owner').value;
      $('owner').title=state.ownerLabels.get(value)||'记忆归属';
      if(value)url.searchParams.set('owner',value);else url.searchParams.delete('owner');
      history.replaceState(null,'',url);
      $('space').value='';$('type').value='';
      changeScope(true,!state.ownerLabels.size).catch(e=>error(e.message));
    };
    $('reload').onclick=()=>connect().catch(e=>error(e.message));
    $('space').onchange=()=>{updateTypes(state.spaces||[]);changeScope().catch(e=>error(e.message));};
    for(const id of ['type','limit','events'])$(id).onchange=()=>changeScope().catch(e=>error(e.message));
    try{$('semantic').checked=localStorage.getItem('mindpond:semantic-layout')!=='off';}catch{}
    $('semantic').onchange=()=>{
      try{localStorage.setItem('mindpond:semantic-layout',$('semantic').checked?'on':'off');}catch{}
      changeScope().catch(e=>error(e.message));
    };
    $('mode').onchange=()=>{constructRenderer($('mode').value);state.renderer.setGraph(state.nodes,state.edges,false,state.similar);resetInspector();highlight(state.filter||'');};
    $('connect').onclick=()=>connect().catch(e=>error(e.message));
    window.addEventListener('beforeunload',()=>{state.stopped=true;stopStream();});
    try{await connect(true);}catch(e){setStatus('图谱暂未载入',false);if(!state.ownerLabels.size){$('settings').open=true;$('credentials').open=true;}error(e.message);}
    if(verifiedHeaders&&['point','trace'].includes(login.selection?.kind))state.episodeMap.open(login.selection);
  }
  main();
})();
