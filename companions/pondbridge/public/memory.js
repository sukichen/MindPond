export function receiptText(memory){
  if(!memory)return '没有本轮记忆记录';
  const suffix=memory.provided===true?' · 已准备提供给模型':memory.provided===false?' · 未进入模型调用':' · 旧记录';
  return `${memory.label||memory.status} · ${memory.count} 条 · ${memory.ms}ms${suffix}`;
}
export function bindMemory({document,getState,refresh,closeConsole}){
  const $=id=>document.getElementById(id),dialog=$('memory-dialog');let generation=0,scope='',roleId,offset=0,next=null,pages=[],query='',selected=new Set(),editing=null,busy=false,inheritRequest=null,saveRequest=null;
  const fetchJSON=async(route,body)=>{const r=await fetch('./api/'+route,body===undefined?{signal:AbortSignal.timeout(20000)}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(90000)});const data=await r.json();if(!r.ok||data.error)throw Error(data.error||'记忆服务暂不可用');return data;};
  const params=extra=>new URLSearchParams({...extra,...(roleId?{roleId}:{})}).toString();
  const status=text=>{$('memory-manage-status').textContent=text;};
  let disabledState=new Map();
  function lock(value){if(value===busy)return;busy=value;
    if(value){disabledState=new Map([...dialog.querySelectorAll('button,input,select,textarea')].map(n=>[n,n.disabled]));for(const n of disabledState.keys())n.disabled=true;}
    else{for(const [n,disabled] of disabledState)n.disabled=disabled;disabledState.clear();$('memory-prev').disabled=!pages.length;$('memory-next').disabled=next===null;}
  }
  function node(tag,text,className){const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(className)n.className=className;return n;}
  function button(text,fn){const b=node('button',text);b.type='button';b.addEventListener('click',fn);return b;}
  function ownLabel(owner){return owner?.kind==='user'?'管家原有记忆':owner?.kind==='office'?'共享知识':'角色独立记忆';}
  function resetEditor(){editing=null;saveRequest=null;$('memory-editor').hidden=true;$('memory-content').value='';$('memory-delete-confirm').value='';$('memory-delete-area').hidden=true;}
  async function load(){
    const request=++generation,current=scope;status('正在读取记忆…');resetEditor();
    try{const data=await fetchJSON('memory/list?'+params({q:query,offset}));if(request!==generation||current!==scope)return;
      const box=$('memory-records');box.replaceChildren();for(const record of data.memories){const row=node('section',undefined,'memory-record'),text=node('p',record.preview||record.content||''),meta=node('p',`${ownLabel(record.owner)} · ${record.id}`,'note');row.append(text,meta,button('查看与编辑',()=>openRecord(record.id)));box.append(row);}
      if(!data.memories.length)box.textContent=query?'没有命中，可以换个关键词。':'当前还没有记忆。';
      next=data.nextOffset;$('memory-prev').disabled=!pages.length;$('memory-next').disabled=next===null;
      $('memory-page').textContent=data.search?`${data.memories.length} 条检索结果`:`${data.total??'—'} 条 · 从第 ${offset+1} 条开始`;
      status('');await loadSuggestions(current);
    }catch(e){if(request===generation)status('读取失败：'+e.message);}
  }
  async function openRecord(id){
    if(busy)return;const request=++generation,current=scope;status('正在读取完整正文与版本…');
    try{const r=await fetchJSON('memory/get?'+params({id}));if(request!==generation||current!==scope)return;
      editing=r;saveRequest=null;$('memory-editor').hidden=false;$('memory-edit-title').textContent=r.id;$('memory-content').value=r.content;$('memory-content').readOnly=!r.editable;
      $('memory-edit-note').textContent=(r.editable?'可以更正此助手自己的记忆。':'此记录属于其他角色或共享知识，请切换到所属角色或在 MindPond 管理。')+' 保存时检查版本，避免覆盖刚更新的内容。';
      $('memory-save').hidden=!r.editable;$('memory-delete-open').hidden=!r.editable;$('memory-delete-area').hidden=true;$('memory-delete-confirm').value='';
      $('memory-source-refs').textContent=(r.sourceRefs||[]).map(s=>`${s.uri||''}${s.revision?' · '+s.revision:''}${s.context?'\n'+s.context:''}`).join('\n\n')||'未记录来源。';
      status('');$('memory-editor').scrollIntoView({block:'nearest'});
    }catch(e){if(request===generation)status(e.message);}
  }
  async function loadSuggestions(current=scope){
    const data=await fetchJSON('memory/suggestions?'+params({}));if(current!==scope)return;
    const box=$('memory-suggestions');box.replaceChildren();for(const s of data.suggestions){const row=node('section',undefined,'memory-record');row.append(node('p',s.content),node('p',`来自 ${s.run_id} · 尚未写入长期记忆`,'note'),button('确认保存',()=>review(s.id,'accept')),button('忽略',()=>review(s.id,'dismiss')));box.append(row);}if(!data.suggestions.length)box.textContent='暂无待确认建议。';
  }
  async function review(id,action){
    if(busy)return;lock(true);status(action==='accept'?'正在保存到 MindPond…':'正在忽略…');
    try{const r=await fetchJSON('memory/review',{roleId,id,action});lock(false);await load();status(r.saved?`已保存到 MindPond：[${r.id}]`:'已忽略，未写入长期记忆。');await refresh();}catch(e){status(e.message);}finally{lock(false);}
  }
  function chooseTarget(){
    const value=$('memory-target').value;roleId=value||undefined;scope=roleId?'role:'+roleId:getState()?.id;generation++;offset=0;pages=[];query='';$('memory-query').value='';selected.clear();inheritRequest=null;resetEditor();
    $('memory-inherit').hidden=!roleId;$('memory-inherit-results').replaceChildren();$('memory-inherit-count').textContent='已选择 0 条';$('memory-inherit-query').value='';
    $('memory-target-note').textContent=roleId?'管理这个角色的独立记忆与获准的共享知识；可以给已有角色补充继承。':'管家沿用原有私人记忆。其他角色和共享知识也可能出现在目录中，编辑时检查所属身份。';void load();
  }
  function open(picked){
    if(busy)return;const s=getState(),select=$('memory-target');select.replaceChildren(new Option('管家 · 原有记忆',''));for(const r of s?.roles||[]){const option=new Option(r.name+(r.status==='active'?'':' · 请先恢复角色'),r.id);option.disabled=r.status!=='active';select.add(option);}
    select.value=picked===undefined?(s?.role?.id||''):(picked||'');closeConsole(false);dialog.showModal();chooseTarget();
  }
  $('memory-open').addEventListener('click',()=>open());$('memory-close').addEventListener('click',()=>{if(!busy)dialog.close();});dialog.addEventListener('cancel',e=>{if(busy)e.preventDefault();});
  dialog.addEventListener('close',()=>{generation++;resetEditor();selected.clear();scope='';});
  $('memory-target').addEventListener('change',chooseTarget);
  $('memory-refresh').addEventListener('click',()=>load());
  $('memory-search').addEventListener('click',()=>{query=$('memory-query').value.trim();offset=0;pages=[];void load();});
  $('memory-query').addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();$('memory-search').click();}});
  $('memory-prev').addEventListener('click',()=>{offset=pages.pop()||0;void load();});$('memory-next').addEventListener('click',()=>{if(next!==null){pages.push(offset);offset=next;void load();}});
  $('memory-new').addEventListener('click',()=>{generation++;resetEditor();editing={};$('memory-editor').hidden=false;$('memory-edit-title').textContent='新增记忆';$('memory-content').readOnly=false;$('memory-edit-note').textContent='保存后将成为当前所选助手的长期记忆。';$('memory-save').hidden=false;$('memory-delete-open').hidden=true;$('memory-source-refs').textContent='你在此页面明确输入的内容。';$('memory-content').focus();});
  $('memory-content').addEventListener('input',()=>{saveRequest=null;});
  $('memory-save').addEventListener('click',async()=>{
    if(busy||!editing)return;const body=$('memory-content').value;if(!body.trim()){status('请填写完整正文。');return;}
    saveRequest??=crypto.randomUUID();lock(true);status('正在保存，等待 MindPond 回执…');
    try{const result=await fetchJSON('memory/change',{roleId,action:editing.id?'update':'save',id:editing.id,expectedUpdatedAt:editing.updatedAt,content:body,inputId:saveRequest});lock(false);await load();status(`已${result.updated?'更正':'保存'} MindPond 记忆：[${result.id}]`);await refresh();}
    catch(e){status(e.message+'。未确认的操作不会自动重发；请刷新列表核对。');}finally{lock(false);}
  });
  $('memory-delete-open').addEventListener('click',()=>{$('memory-delete-area').hidden=false;$('memory-delete-confirm').value='';$('memory-delete-confirm').focus();});
  $('memory-delete').addEventListener('click',async()=>{
    if(busy||!editing?.id)return;if($('memory-delete-confirm').value!==editing.id){status('请输入这条记忆的完整编号后删除。');return;}
    const request=crypto.randomUUID();lock(true);status('正在删除…');
    try{await fetchJSON('memory/change',{roleId,action:'delete',id:editing.id,confirmId:$('memory-delete-confirm').value,expectedUpdatedAt:editing.updatedAt,inputId:request});lock(false);await load();status('已删除这条记忆。');await refresh();}catch(e){status(e.message);}finally{lock(false);}
  });
  $('memory-inherit-search').addEventListener('click',async()=>{
    const current=scope,request=++generation,q=$('memory-inherit-query').value.trim();if(!q){status('请输入要交给角色的记忆关键词。');return;}
    $('memory-inherit-search').disabled=true;status('正在搜索管家原有记忆…');
    try{const data=await fetchJSON('roles/memories?q='+encodeURIComponent(q));if(scope!==current||request!==generation)return;
      const box=$('memory-inherit-results');box.replaceChildren();for(const item of data.results||[]){const n=item.memory||item.node||item,label=node('label',undefined,'memory-choice'),check=node('input'),text=node('span',(n.content||'')+' ['+n.id+']');check.type='checkbox';check.checked=selected.has(n.id);check.addEventListener('change',()=>{if(check.checked)selected.add(n.id);else selected.delete(n.id);inheritRequest=null;$('memory-inherit-count').textContent=`已选择 ${selected.size} 条`;});label.append(check,text);box.append(label);}if(!box.childNodes.length)box.textContent='没有命中，可以换个关键词。';status('');
    }catch(e){status(e.message);}finally{$('memory-inherit-search').disabled=false;}
  });
  $('memory-inherit-save').addEventListener('click',async()=>{
    if(busy)return;if(!selected.size||selected.size>50){status('请选择 1–50 条记忆。');return;}
    inheritRequest??=crypto.randomUUID();lock(true);status('正在分配独立副本…');
    try{const r=await fetchJSON('memory/inherit',{roleId,memoryIds:[...selected],inputId:inheritRequest});selected.clear();inheritRequest=null;$('memory-inherit-count').textContent='已选择 0 条';$('memory-inherit-results').replaceChildren();lock(false);await load();status(`已确认 ${r.assigned} 条独立副本；重复选择不会再复制。原记录的后续修改不会自动覆盖角色副本。`);await refresh();}catch(e){status(e.message+'。可以先刷新列表核对。');}finally{lock(false);}
  });
  function renderReceipt(box,runId,memory){
    if(!memory)return;let details=box.querySelector('.memory-receipt');
    if(!details){details=node('details',undefined,'memory-receipt');details.append(node('summary'),node('div',undefined,'memory-receipt-body'));box.append(details);details.addEventListener('toggle',async()=>{
      if(!details.open)return;const body=details.querySelector('div');body.textContent='正在按当前权限读取…';
      try{const data=await fetchJSON('memory/receipt?runId='+encodeURIComponent(runId));if(!details.isConnected)return;body.replaceChildren(node('p',data.notice,'note'));
        for(const record of data.records){const row=node('section',undefined,'memory-record');row.append(node('p',record.id,'note'));if(record.unavailable)row.append(node('p','当前无法读取：可能已删除、权限发生变化或服务暂不可用。'));else{row.append(node('p',record.content));if(record.changed)row.append(node('p','这条记忆在本轮之后已更新，当前正文与当时不同。','note'));}body.append(row);}if(!data.records.length)body.append(node('p','本轮没有向模型提供记忆正文。'));
      }catch(e){body.textContent=e.message;}
    });}
    details.querySelector('summary').textContent='本轮记忆 · '+receiptText(memory);
  }
  return {open,renderReceipt};
}
