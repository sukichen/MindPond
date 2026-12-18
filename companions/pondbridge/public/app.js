import {createTimelineSync,taskText} from './timeline.js?v=20261029-memory';
import {renderMarkdown} from './markdown.js?v=20261029-memory';
import {updateChat,createStreamRenderer,readChatEvents} from './chat-stream.js?v=20261029-memory';
import {bindMemory} from './memory.js?v=20261029-memory';
import {bindSettings} from './settings.js?v=20261208-office-dispatch';
let settingsPanel=null,memoryPanel=null,shownTask=null;
const $=s=>document.querySelector(s),messages=$('#messages');
let currentState=null,inFlight=0,stateRequest=0;
const runNodes=new Map();let desktopCard=null,desktopSignature='';
const scopeOf=s=>s?(s.role?'role:'+s.role.id:s.id):null;
const timingText=t=>t?` · 转交 ${time(t.routingMs)} · 记忆 ${time(t.memoryMs)} · 模型首段 ${time(t.modelFirstMs)}${t.handoffTurns?' · 接续 '+t.handoffTurns+' 轮':''}`:'';
let attachmentDrafts=[],attachmentSend=null;
const mediaURLs=new Set();
const targetOf=s=>JSON.stringify([s?.role?.id||'',s?.engine,s?.binding?.session||'',s?.model]);
const mobileLayout=window.matchMedia('(max-width: 750px)');
const consolePanel=$('#console'),consoleToggle=$('#console-toggle');
let consoleOpen=false;
function setConsole(open){
  consoleOpen=mobileLayout.matches&&open;
  document.body.classList.toggle('console-open',consoleOpen);
  consoleToggle.setAttribute('aria-expanded',String(consoleOpen));
  $('#console-backdrop').hidden=!consoleOpen;
  consolePanel.inert=mobileLayout.matches&&!consoleOpen;
  $('header').inert=consoleOpen;$('.chat').inert=consoleOpen;
  if(mobileLayout.matches){consolePanel.setAttribute('role','dialog');consolePanel.setAttribute('aria-modal','true');}
  else{consolePanel.removeAttribute('role');consolePanel.removeAttribute('aria-modal');}
}
function closeConsole(restoreFocus=true){setConsole(false);if(restoreFocus&&mobileLayout.matches)consoleToggle.focus();}
consoleToggle.addEventListener('click',()=>{setConsole(true);requestAnimationFrame(()=>{if(consoleOpen)$('#console-close').focus({preventScroll:true});});});
$('#console-close').addEventListener('click',()=>closeConsole());
$('#console-backdrop').addEventListener('click',()=>closeConsole());
document.addEventListener('keydown',event=>{
  if(!consoleOpen)return;
  if(event.key==='Escape'){if(document.querySelector('dialog[open]'))return;event.preventDefault();closeConsole();}
  if(event.key==='Tab'&&!document.querySelector('dialog[open]')){
    const controls=[...consolePanel.querySelectorAll('button,select,input,a[href],summary,[tabindex="0"]')].filter(el=>!el.disabled&&!el.hidden&&el.getClientRects().length);
    const first=controls[0],last=controls.at(-1);
    if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}
    else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
  }
});
function resizeLayout(){
  const wasOpen=consoleOpen;setConsole(false);
  if(!mobileLayout.matches&&consolePanel.contains(document.activeElement))document.activeElement.blur();
  else if(wasOpen)consoleToggle.focus();
}
mobileLayout.addEventListener('change',resizeLayout);
// Keep the app inside the visible viewport: iOS pans it as well as shrinking it
// when the keyboard opens. Only the message list, drawer and dialogs may scroll.
function bindChatViewport(win,doc,list,mobile){
  const viewport=win.visualViewport,style=doc.documentElement.style;
  let frame=0,atBottom=true,lastHeight=0,lastTop=0;
  list.addEventListener('scroll',()=>{atBottom=list.scrollHeight-list.scrollTop-list.clientHeight<48;},{passive:true});
  function fit(){
    frame=0;
    // Keep pinch zoom available; do not continually reflow the page under it.
    if(mobile.matches&&viewport&&Math.abs(viewport.scale-1)>.01)return;
    const height=Math.round(viewport?.height||win.innerHeight);
    const top=mobile.matches?Math.max(0,Math.round(viewport?.offsetTop||0)):0;
    if(height===lastHeight&&top===lastTop)return;
    lastHeight=height;lastTop=top;
    style.setProperty('--app-height',height+'px');
    style.setProperty('--app-top',top+'px');
    if(atBottom)list.scrollTop=Math.max(0,list.scrollHeight-list.clientHeight);
  }
  function schedule(){if(!frame)frame=win.requestAnimationFrame(fit);}
  for(const source of [viewport,win]){
    source?.addEventListener('resize',schedule,{passive:true});
    source?.addEventListener('scroll',schedule,{passive:true});
    source?.addEventListener('scrollend',schedule,{passive:true});
  }
  // Safari may finish its keyboard pan after the focus event/resize callback.
  let settle=[];
  function refit(){
    settle.forEach(id=>win.clearTimeout(id));schedule();
    settle=[80,250,500].map(delay=>win.setTimeout(schedule,delay));
  }
  doc.addEventListener('focusin',refit);doc.addEventListener('focusout',refit);
  win.addEventListener('pageshow',refit);mobile.addEventListener('change',refit);
  fit();
}
bindChatViewport(window,document,messages,mobileLayout);
setConsole(false);
for(const id of ['role-dialog','manage-dialog','settings-key-dialog','memory-dialog'])$('#'+id).addEventListener('close',()=>{if(mobileLayout.matches&&!document.querySelector('dialog[open]'))consoleToggle.focus();});
const time=n=>n===null||n===undefined?'—':`${(n/1000).toFixed(2)} 秒`;
function add(role,text='',files=[],force=role==='user'){
  $('.welcome')?.remove();const box=document.createElement('article');box.className='message '+role;
  const speaker=document.createElement('div');speaker.className='speaker';speaker.textContent=role==='user'?'你':'助手';
  const body=document.createElement('div');body.className='body';body.textContent=text;
  if(role==='assistant')renderMarkdown(body,text);
  const metrics=document.createElement('div');metrics.className='metrics';const pictures=document.createElement('div');pictures.className='message-images';box.append(speaker,pictures,body,metrics);renderPictures(pictures,files);updateChat(messages,()=>messages.append(box),{force});
  return {box,body,speaker,metrics,pictures};
}
function renderOutputs(box,files){
  if(!files.length){box.querySelector('.output-files')?.remove();return;}let cards=box.querySelector('.output-files');if(!cards){cards=document.createElement('div');cards.className='output-files';box.append(cards);}
  const ids=files.map(file=>file.id).join(' ');if(cards.dataset.ids===ids)return;cards.dataset.ids=ids;cards.replaceChildren();
  for(const file of files){
    if(!/^A[a-f0-9]{32}$/.test(file.id))continue;
    const url='./api/artifacts/'+file.id;
    if(file.mime==='audio/mpeg'){
      const player=document.createElement('audio');player.controls=true;player.preload='none';player.src=url+'/audio';player.setAttribute('aria-label',file.name);cards.append(player);
    }
    const link=document.createElement('a');link.href=url+'/download';link.download=file.name;link.dataset.artifact=file.id;link.textContent='↓ '+file.name+' · '+(file.size/1024).toFixed(1)+' KB';cards.append(link);
  }
}
function upsertRun(r){
  updateChat(messages,()=>{
    let pair=runNodes.get(r.id);
    if(!pair){pair={user:add('user',r.prompt,r.attachments||[],false),assistant:add('assistant','')};runNodes.set(r.id,pair);}
    const a=pair.assistant;
    if(r.status==='archived'){
      pair.user.box.hidden=!r.prompt;a.box.hidden=!r.text;a.speaker.textContent='旧 rpbot';
      renderMarkdown(a.body,r.text||'');
      const date=new Date(r.started).toLocaleDateString('zh-CN');
      a.metrics.textContent=`${r.id} · 旧对话 · ${date}`;
      pair.user.metrics.textContent=`旧对话 · ${date}`;
      return;
    }
    pair.user.speaker.textContent='你'+({qq:' · QQ',web:' · 网页'}[r.timings?.source]||'');
    renderPictures(pair.user.pictures,r.attachments||[]);
    const waiting={session:'正在准备会话…',memory:'正在读取记忆…',attachments:'正在准备附件…',model:'等待模型正文…'};
    const body=r.text||(r.status==='running'?(waiting[r.phase]||'正在回答…'):(r.error||`[${r.status}] 回答未完成，使用 /status 查询。`));
    renderMarkdown(a.body,body);a.speaker.textContent=r.engine;
    memoryPanel?.renderReceipt(a.box,r.id,r.memory);
    a.box.classList.toggle('error',!['running','completed'].includes(r.status));renderOutputs(a.box,r.files||[]);
    a.metrics.textContent=`${r.id} · ${r.status==='running'?'正在生成':r.status==='completed'?'已完成':r.status} · 首段正文 ${time(r.first_ms)} · 完成 ${time(r.total_ms)}`+timingText(r.timings)+(r.error&&r.text?' · '+r.error:'')+(r.timings?.receiptStatus==='unconfirmed'?' · 回答已保存，完成回执未确认':'');
    $('#first').textContent=time(r.first_ms);$('#total').textContent=time(r.total_ms);
  });
}
function showDesktop(data,outputs){
  const signature=JSON.stringify(data);
  if(signature!==desktopSignature){desktopSignature=signature;
    updateChat(messages,()=>{
      if(!data){desktopCard?.remove();desktopCard=null;return;}
      if(!desktopCard){desktopCard=document.createElement('details');desktopCard.className='desktop-recent';messages.append(desktopCard);}
      const open=desktopCard.open;desktopCard.replaceChildren();desktopCard.open=open;
      const summary=document.createElement('summary');summary.textContent='Codex 桌面 · 最近对话 · '+({connected:'已同步',busy:'正在执行',unavailable:'暂时离线',connecting:'正在连接'}[data.status]||data.status);desktopCard.append(summary);
      const note=document.createElement('p');note.className='note';note.textContent=data.notice;desktopCard.append(note);
      for(const turn of data.turns||[]){
        const item=document.createElement('section'),question=document.createElement('p'),answer=document.createElement('div'),status=document.createElement('p');question.textContent='你：'+turn.prompt;answer.className='body';renderMarkdown(answer,turn.text||'正在执行，尚无最终正文。');status.className='metrics';status.textContent='桌面 · '+turn.status;item.append(question,answer,status);desktopCard.append(item);
      }
    });
  }
  const shown=new Set([...messages.querySelectorAll('[data-artifact]')].map(n=>n.dataset.artifact)),remaining=outputs.filter(f=>!shown.has(f.id));if(remaining.length)renderOutputs(add('assistant','近期交付文件：').box,remaining);
}
function showTask(task){shownTask=task;const box=$('#task-progress');box.textContent=taskText(task);box.hidden=!task;}
const liveTimeline=createTimelineSync({getScope:()=>scopeOf(currentState),fetchSnapshot:async cursor=>{
  const r=await fetch('./api/timeline?delta=1&cursor='+encodeURIComponent(cursor),{signal:AbortSignal.timeout(15000)});if(r.status===401){location.reload();throw Error('需要登录');}if(!r.ok)throw Error('消息同步暂不可用');return r.json();
},onRun:upsertRun,onDesktop:showDesktop,onStatus:s=>{showTask(s.task);$('#sync-status').textContent=s.desktopStatus==='unavailable'?'聊天已同步 · 桌面暂时离线':'聊天自动同步'+(s.busy?' · 正在回答':'');}});
async function syncMessages(){if(document.hidden||inFlight||!currentState)return;try{await liveTimeline.refresh();}catch{$('#sync-status').textContent='同步中断，重新连接后自动恢复';}}
async function state(history=false){
  const request=++stateRequest;
  try{
    const r=await fetch('./api/state?history=0',{signal:AbortSignal.timeout(15000)});if(r.status===401){location.reload();return;}if(!r.ok)throw Error('连接失败');const s=await r.json();if(request!==stateRequest)return;
    const changed=currentState&&scopeOf(s)!==scopeOf(currentState);
    if(currentState&&targetOf(s)!==targetOf(currentState)&&attachmentDrafts.length){clearDrafts();imageNotice('会话已切换，请重新选择要发给当前助手的附件。');}
    if(changed){messages.replaceChildren();runNodes.clear();desktopCard=null;desktopSignature='';liveTimeline.reset(scopeOf(s));}
    currentState=s;renderRoles(s);for(const id of ['attach-image','attach-file'])$('#'+id).disabled=inFlight>0;
    if(!inFlight)showTask(s.task);
    $('#engine').textContent=s.engine;$('#qq').textContent=s.qq;$('#connection').textContent=s.engine==='mock'?'模拟模式 · 不调用模型':s.dependencies?.online===false?'MindPond 离线 · 服务异常':s.busy?'正在回答':'已连接 · 私人入口';
    $('#model').textContent=s.role?.desktop?(s.role.desktop.modelOverride||'跟随 Codex 桌面'):s.model.split('/').at(-1);$('#memory').textContent=s.memory;
    if(s.engine==='opencode')document.querySelector('[data-command="/use opencode"] span').textContent=s.model.split('/').at(-1);
    document.querySelectorAll('.engine').forEach(b=>b.classList.toggle('selected',b.dataset.command===`/use ${s.engine}`));
    if(history||changed)await syncMessages();
  }catch{if(request===stateRequest)$('#connection').textContent='连接断开';}
}
async function send(text,{files=[]}={}){
  if(!text.trim()&&!files.length)return;
  closeConsole(false);inFlight++;liveTimeline.reset(scopeOf(currentState));
  $('#role-select').disabled=true;for(const id of ['attach-image','attach-file'])$('#'+id).disabled=true;
  const user=add('user',text,files),a=add('assistant','');
  a.speaker.textContent=files.length?'发送附件':'等待引擎';a.body.textContent=files.length?'正在准备附件…':'…';
  const sentScope=scopeOf(currentState),target=targetOf(currentState),mediaRequest=files.length?{controller:new AbortController(),received:false}:null;
  if(mediaRequest)attachmentSend=mediaRequest;
  let accumulated='',terminal=false,started=performance.now();
  const renderer=createStreamRenderer(text=>updateChat(messages,()=>renderMarkdown(a.body,text)));
  try{
    const encoded=await Promise.all(files.map(async item=>({name:item.file.name,data:await encodeImage(item.file)})));
    mediaRequest?.controller.signal.throwIfAborted();if(files.length)a.body.textContent='正在发送附件…';
    const r=await fetch('./api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({text,inputId:crypto.randomUUID(),...(encoded.length?{files:encoded,target}:{})}),signal:mediaRequest?.controller.signal});
    if(mediaRequest)mediaRequest.received=true;
    if(!r.ok){let reason;try{reason=(await r.json()).error;}catch{}throw new Error(reason||`HTTP ${r.status}`);}
    await readChatEvents(r.body,e=>{
      if(e.type==='heartbeat')return;
      if(e.type==='memory'){memoryPanel?.renderReceipt(a.box,e.id,e.memory);return;}
      if(e.type==='progress'){if(sentScope===scopeOf(currentState)){showTask(e.task);a.metrics.textContent=taskText(e.task);if(!accumulated&&e.task)a.body.textContent=e.task.label;}return;}
      if(e.type==='delta'){accumulated+=e.text;renderer.update(accumulated);$('#first').textContent=time(e.firstMs);return;}
      updateChat(messages,()=>{
        if(e.type==='upload')a.body.textContent=e.text;
        if(e.type==='attachments'){
          renderPictures(user.pictures,e.files);
          user.metrics.textContent=e.files.map(file=>`${file.name} · ${file.status==='ready'?'已保存，可读取':file.status==='failed'?'接收失败':'原件已保存，未解析'}`).join('；');
          for(const file of files)releaseURL(file.url);
        }
        if(e.type==='start'){if(sentScope===scopeOf(currentState))runNodes.set(e.id,{user,assistant:a});a.speaker.textContent=e.engine;a.metrics.textContent=`${e.id} · 正在生成`;}
        if(e.type==='reply'){terminal=true;renderer.finish(e.text);a.speaker.textContent='系统';renderOutputs(a.box,e.files||[]);a.metrics.textContent=`本地往返 ${time(performance.now()-started)}`;}
        if(e.type==='done'){if(sentScope===scopeOf(currentState))showTask(null);terminal=true;renderer.finish(e.text);memoryPanel?.renderReceipt(a.box,e.id,e.memory);renderOutputs(a.box,e.files||[]);a.metrics.textContent=`${e.id} · 首段正文 ${time(e.firstMs)} · 完成 ${time(e.totalMs)}`+timingText(e.timings);$('#first').textContent=time(e.firstMs);$('#total').textContent=time(e.totalMs);}
        if(e.type==='error'){if(sentScope===scopeOf(currentState))showTask(null);terminal=true;a.box.classList.add('error');renderer.finish(accumulated||e.text);renderOutputs(a.box,e.files||[]);a.metrics.textContent=(e.id?e.id+' · ':'')+(accumulated?e.text:'');}
      });
    });
    if(!terminal)throw Error('回复连接提前结束');
  }catch(e){
    updateChat(messages,()=>{
      a.box.classList.add('error');renderer.finish(accumulated||'本次回复未完成。');
      a.metrics.textContent=mediaRequest?.controller.signal.aborted?'已停止等待附件发送；已受理的请求请用 /status 核对，不会自动重发。':`连接中断：${e.message}。已受理的请求不会自动重发，用 /status 查询。`;
    });
  }finally{renderer.close();}
  if(attachmentSend===mediaRequest)attachmentSend=null;
  inFlight--;$('#role-select').disabled=inFlight>0;await state();
  await syncMessages();
}
$('#form').addEventListener('submit',e=>{e.preventDefault();const text=$('#input').value;if(!text.trim()&&!attachmentDrafts.length)return;if(attachmentDrafts.length&&text.trim().startsWith('/')){imageNotice('附件请配普通文字问题发送；命令请单独发送。');return;}if(inFlight&&attachmentDrafts.length){imageNotice('请等待当前消息完成后再发送附件。');return;}const files=attachmentDrafts;attachmentDrafts=[];renderDrafts();$('#input').value='';void send(text,{files});});
$('#input').addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();$('#form').requestSubmit();}});
document.querySelectorAll('[data-command]').forEach(b=>b.addEventListener('click',()=>send(b.dataset.command)));
document.querySelectorAll('[data-prompt]').forEach(b=>b.addEventListener('click',()=>send(b.dataset.prompt)));
$('#stop').addEventListener('click',()=>{if(attachmentSend&&!attachmentSend.received)attachmentSend.controller.abort();void send('/stop');});
if(location.pathname.startsWith('/pondbridge/'))$('#workspace').hidden=false;


async function api(route,body){const r=await fetch('./api/roles'+route,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const data=await r.json();if(!r.ok||data.error)throw new Error(data.error||`HTTP ${r.status}`);return data;}
function renderRoles(s){
  $('#mobile-contact').textContent=s.role?.name||'管家';
  const select=$('#role-select'),value=s.role?.id||'';select.replaceChildren(new Option('管家 · 原有记忆',''));
  for(const r of s.roles||[]){const option=new Option(`${r.name} · ${r.engine}${r.status==='active'?'':' · '+({creating:'创建中',failed:'创建失败',paused:'已暂停',blocked:'需检查',switching:'切换待核对'}[r.status]||r.status)}`,r.id);select.add(option);}
  select.value=value;$('#role-description').textContent=s.role?`${s.role.name}：${s.role.introduction} · 独立记忆${s.role.assignedMemories?`，已继承 ${s.role.assignedMemories} 条`:'，未分配管家记忆'} · 权限：${s.role.desktop?'跟随 Codex 桌面会话':permissionLabel(s.role.permissions)}`:`管家沿用原有私人记忆。执行模式：${s.butlerExecution?.executionMode==='host'?'主机 · 直接操作本机':'沙箱'}；可在 API Key / Provider 设置中修改。`;
  if(currentState&&s.role?.id!==$('#files-panel').dataset.role){$('#files-panel').dataset.role=s.role?.id||'';if($('#files-panel').open)void loadFiles();}
  $('#role-manage').hidden=!(s.roles||[]).length;
  document.querySelectorAll('.engine').forEach(b=>b.disabled=Boolean(s.role));
}
$('#role-select').addEventListener('change',async e=>{const picked=currentState?.roles?.find(r=>r.id===e.target.value);if(picked&&picked.status!=='active'){closeConsole(false);manage(picked);$('#manage-dialog').showModal();e.target.value=currentState.role?.id||'';return;}try{await api('/select',{id:e.target.value||null});await state(true);closeConsole();}catch(err){add('assistant',err.message);await state();}});
let selectedMemories=new Set(),createKey=null,modelLoad=0;
async function loadModels(){const generation=++modelLoad;$('#role-model').replaceChildren(new Option('正在加载…',''));$('#role-submit').disabled=true;try{const data=await api('/models?engine='+encodeURIComponent($('#role-engine').value));if(generation!==modelLoad)return;$('#role-model').replaceChildren(new Option('引擎默认',''));for(const model of data.models)$('#role-model').add(new Option(model,model));$('#role-model').value=data.defaultModel||'';$('#role-submit').disabled=false;$('#role-form-status').textContent='';}catch(e){if(generation===modelLoad)$('#role-form-status').textContent='模型目录加载失败：'+e.message;}}
$('#create-role').addEventListener('click',()=>{if(!createKey)createKey=crypto.randomUUID();closeConsole(false);$('#role-dialog').showModal();void loadModels();});
$('#role-close').addEventListener('click',()=>$('#role-dialog').close());$('#role-engine').addEventListener('change',()=>loadModels());
$('#role-memory-search').addEventListener('click',async()=>{const button=$('#role-memory-search');button.disabled=true;try{const data=await api('/memories?q='+encodeURIComponent($('#role-memory-query').value));const list=$('#role-memory-results');list.replaceChildren();for(const item of data.results||[]){const n=item.memory||item.node||item;const label=document.createElement('label'),check=document.createElement('input'),text=document.createElement('span');check.type='checkbox';check.checked=selectedMemories.has(n.id);check.addEventListener('change',()=>{if(check.checked)selectedMemories.add(n.id);else selectedMemories.delete(n.id);$('#role-memory-count').textContent=`已选择 ${selectedMemories.size} 条`;});text.textContent=`${n.content||''} [${n.id}]`;label.className='memory-choice';label.append(check,text);list.append(label);}if(!list.childNodes.length)list.textContent='没有命中记录，可以换个关键词。';}catch(e){$('#role-form-status').textContent=e.message;}finally{button.disabled=false;}});
$('#role-form').addEventListener('submit',async e=>{e.preventDefault();$('#role-submit').disabled=true;$('#role-form-status').textContent='正在创建真实会话并绑定 MindPond 身份…';const payload={inputId:createKey,name:$('#role-name').value,introduction:$('#role-introduction').value,engine:$('#role-engine').value,model:$('#role-model').value,memoryIds:[...selectedMemories],permissions:readPermissions('create-permission')};try{const {role}=await api('',payload);if(role.status!=='active'){createKey=null;await state();throw new Error(`${role.error||'创建尚未完成'}。已保留记录，可在“管理”中重试。`);}await api('/select',{id:role.id});$('#role-dialog').close();$('#role-form').reset();selectedMemories.clear();$('#role-memory-results').replaceChildren();$('#role-memory-count').textContent='已选择 0 条';createKey=null;await state(true);add('assistant',`${role.name} 已就绪。直接发消息即可，也可以在 QQ 使用 /role use ${role.name}。`);}catch(err){$('#role-form-status').textContent=err.message;}finally{$('#role-submit').disabled=false;}});
let manageRole=null,manageModelLoad=0;let managedModels=new Set(),modelSaving=false;
function manageInfo(r){return r.desktop?`已接续 Codex 桌面会话：${r.desktop.title}\n${r.desktop.threadId}\n工作目录：${r.desktop.cwd}\n模型：${r.desktop.modelOverride||'跟随 Codex 桌面会话'}\n工具和权限在 Codex 桌面管理。桌面需保持运行；忙碌时新消息不会发送。/stop 仅停止 QQ 等待。`:`${r.engine} · ${r.model||'引擎默认'} · ${r.status}\nMindPond：${r.mindpondId||'尚未绑定'}`;}
function manage(r){
  manageRole=r;$('#manage-name').textContent=r.name;
  $('#manage-info').textContent=manageInfo(r);$('#manage-engine-field').hidden=Boolean(r.desktop);$('#manage-engine').value=r.engine;$('#manage-engine').disabled=Boolean(r.busy||r.switchPending||modelSaving||r.status!=='active');$('#engine-recover').hidden=!r.switchPending;$('#engine-recover').disabled=Boolean(r.busy||modelSaving);renderProvider(r);void loadManagedModels();
  $('#manage-status').textContent=(r.status==='failed'&&r.provisionStage?`创建停在：${({native_session:'模型会话',mindpond_application:'MindPond 角色申请',mindpond_identity:'MindPond 角色身份',memory_identity:'记忆身份核对',memory_inheritance:'记忆继承'})[r.provisionStage]||r.provisionStage}。`:'')+(r.error||'');setPermissions('manage-permission',r.permissions);$('#manage-image-provider').value=r.imageProvider||'off';$('#manage-image-provider').disabled=Boolean(r.busy||r.desktop);
  $('#manage-search-enabled').checked=r.searchEnabled===true;$('#manage-search-enabled').disabled=Boolean(r.busy||r.desktop);
  $('#manage-print-field').hidden=!r.printAvailable;$('#manage-print-enabled').checked=r.printEnabled===true;$('#manage-print-enabled').disabled=Boolean(r.busy||r.desktop);
  $('#manage-execution-field').hidden=!r.hostWorkspace;$('#manage-execution-mode').value=r.executionMode||'sandbox';$('#manage-execution-mode').disabled=Boolean(r.busy||r.desktop);
  renderExecutionNote();
  for(const k of ['read','write','execute'])$('#manage-permission-'+k).disabled=Boolean(r.desktop||r.executionMode==='host');
  $('#manage-dialog .permission-fields').hidden=Boolean(r.desktop);$('#permissions-save').hidden=Boolean(r.desktop);$('#permissions-save').disabled=Boolean(r.busy||r.desktop);
  $('#role-workspace').open=false;$('#role-workspace').hidden=Boolean(r.desktop);workspacePath='.';$('#role-retry').hidden=!['failed','creating'].includes(r.status);$('#role-pause').hidden=r.status!=='active';$('#role-resume').hidden=r.status!=='paused';
}
function modelBlocked(role,engine){return modelSaving||role.busy||role.switchPending||!['active','paused'].includes(role.status)||role.status!=='active'&&engine!==role.engine;}
async function loadManagedModels(keepSelection=false){
  if(!manageRole)return;const role=manageRole,generation=++manageModelLoad,select=$('#manage-model'),engine=$('#manage-engine').value||role.engine,changing=engine!==role.engine;
  const previous=keepSelection?select.value:null;
  managedModels=new Set();select.replaceChildren(new Option('正在加载…',''));select.disabled=true;$('#model-save').disabled=true;$('#model-save').textContent=changing?'切换引擎':'保存模型';$('#model-status').textContent='';
  $('#model-hint').textContent=role.switchPending?'上次切换尚未核对，点击“检查切换状态”。':changing?'角色记忆、附件、成果和权限会保留。切换后下一轮会接续近期对话。':role.desktop?'模型将在下一条桌面接续消息生效，原会话保留。':'下一条 QQ 或网页消息生效，会话保留，近期对话会随首轮请求带入。';
  if(role.switchPending)return;
  try{const data=await api('/models?engine='+encodeURIComponent(engine)+'&id='+encodeURIComponent(role.id));if(generation!==manageModelLoad||manageRole?.id!==role.id)return;
    const value=previous??(changing?(data.models.includes(data.previousModel)?data.previousModel:data.defaultModel||''):role.desktop?role.desktop.modelOverride||'':role.model||'');
    managedModels=new Set(['',...data.models]);select.replaceChildren(new Option(role.desktop?'跟随 Codex 桌面当前模型':engine==='opencode'&&role.provider?.mode==='custom'?'此 Provider 的默认模型':'引擎默认',''));for(const model of data.models)select.add(new Option(model,model));
    if(value&&!managedModels.has(value)){const old=new Option(value+'（目录未返回）',value);old.disabled=true;select.add(old);}
    select.value=value;select.disabled=modelBlocked(role,engine);$('#model-save').disabled=select.disabled||!managedModels.has(value);
    if(changing)$('#model-hint').textContent=(data.previousSession?'切换会接回此引擎原会话。':'首次使用此引擎会新建会话，旧对话仍可查看。')+'角色记忆、附件、成果和权限会保留。';
    if(role.busy)$('#model-status').textContent='角色正在忙，请完成后再切换。';
  }catch(e){if(generation===manageModelLoad)$('#model-status').textContent='模型列表加载失败：'+e.message;}
}
let providerSaving=false;
function renderProvider(role){
  const profile=role.provider||{mode:'default',revision:0};$('#provider-settings').hidden=role.engine!=='opencode';
  $('#provider-preset').value='';$('#provider-mode').value=profile.mode;$('#provider-id').value=profile.provider||'';$('#provider-api').value=profile.api||'openai-chat';$('#provider-url').value=profile.baseURL||'';$('#provider-model').value=profile.modelId||'';$('#provider-key').value='';
  $('#provider-images').checked=Boolean(profile.supportsImages);$('#provider-context').value=profile.contextWindow||128000;$('#provider-output').value=profile.maxOutputTokens||8192;
  $('#provider-key').placeholder=profile.keyConfigured?'已设置，留空保留当前 Key':'首次设置请输入 API Key';
  $('#provider-key-hint').textContent=profile.keyConfigured?'Key 已设置，不回显。留空保留；更换 Provider、接口地址或协议时需重新填写。':'Key 仅保存在宿主私有目录，不返回页面或进入聊天内容。';
  $('#provider-default-actions').hidden=profile.mode==='custom';$('#provider-fields').hidden=profile.mode!=='custom';$('#provider-status').textContent=role.engine==='opencode'&&!role.provider?.available?'当前 OpenCode 未由 Pondbridge 托管，暂不能保存角色 Provider。':'';
  for(const control of $('#provider-settings').querySelectorAll('input,select,button'))control.disabled=Boolean(role.busy||providerSaving||!role.provider?.available);
}
$('#provider-mode').addEventListener('change',()=>{$('#provider-default-actions').hidden=$('#provider-mode').value==='custom';$('#provider-fields').hidden=$('#provider-mode').value!=='custom';$('#provider-status').textContent='尚未保存。';});
$('#provider-default-key').addEventListener('click',()=>{$('#manage-dialog').close();void settingsPanel?.open();});
$('#provider-role-key').addEventListener('click',()=>{$('#provider-mode').value='custom';$('#provider-default-actions').hidden=true;$('#provider-fields').hidden=false;$('#provider-key').focus();$('#provider-status').textContent='已填写当前默认 Provider 的参数。输入这个角色的新 Key 后保存即可。';});
$('#provider-preset').addEventListener('change',()=>{
  const preset=$('#provider-preset').value;if(!['ark-plan','ark-platform'].includes(preset))return;
  $('#provider-id').value=preset==='ark-plan'?'volcengine-agent-plan':'volcengine';$('#provider-url').value=preset==='ark-plan'?'https://ark.cn-beijing.volces.com/api/plan/v3':'https://ark.cn-beijing.volces.com/api/v3';$('#provider-api').value='openai-chat';$('#provider-model').value=preset==='ark-plan'?'deepseek-v4.1-flash':'';$('#provider-key').value='';$('#provider-images').checked=preset==='ark-plan';$('#provider-status').textContent='模板已填写，请核对模型 ID 并输入对应 API Key 后保存。';
});
$('#provider-save').addEventListener('click',async()=>{
  if(providerSaving||!manageRole)return;const role=manageRole,id=role.id;
  const settings={mode:$('#provider-mode').value};
  if(settings.mode==='custom')Object.assign(settings,{provider:$('#provider-id').value,baseURL:$('#provider-url').value,api:$('#provider-api').value,modelId:$('#provider-model').value,apiKey:$('#provider-key').value,supportsImages:$('#provider-images').checked,contextWindow:Number($('#provider-context').value),maxOutputTokens:Number($('#provider-output').value)});
  providerSaving=true;for(const control of $('#provider-settings').querySelectorAll('input,select,button'))control.disabled=true;$('#provider-status').textContent='正在保存并重新加载当前角色的 Provider…';
  try{
    const {role:updated}=await api('/provider',{id,settings,expectedRevision:role.provider?.revision||0});
    if(manageRole?.id!==id)return;manageRole=updated;$('#manage-info').textContent=manageInfo(updated);renderProvider(updated);$('#provider-key').value='';
    $('#provider-status').textContent=settings.mode==='custom'?'已保存，下一条 QQ 或网页消息使用此 Provider。保存时未调用模型。':'已恢复系统默认配置，已清除这个角色的自定义 Key。';
    await loadManagedModels();await state();
  }catch(e){if(manageRole?.id===id)$('#provider-status').textContent=e.message;}
  finally{settings.apiKey='';providerSaving=false;if(manageRole){for(const control of $('#provider-settings').querySelectorAll('input,select,button'))control.disabled=Boolean(manageRole.busy||!manageRole.provider?.available);}}
});
$('#manage-dialog').addEventListener('close',()=>{$('#provider-key').value='';});
$('#manage-engine').addEventListener('change',()=>loadManagedModels());
$('#manage-model-refresh').addEventListener('click',()=>loadManagedModels(true));
$('#manage-model').addEventListener('change',()=>{const engine=$('#manage-engine').value;$('#model-save').disabled=!manageRole||modelBlocked(manageRole,engine)||!managedModels.has($('#manage-model').value);$('#model-status').textContent='尚未保存。';});
async function saveManagedEngine(recover=false){
  const role=manageRole;if(!role||modelSaving)return;
  const engine=$('#manage-engine').value||role.engine,model=$('#manage-model').value,changing=engine!==role.engine;
  if(!recover&&(modelBlocked(role,engine)||!managedModels.has(model)))return;
  modelSaving=true;for(const id of ['model-save','manage-model','manage-engine','engine-recover'])$('#'+id).disabled=true;
  $('#model-status').textContent=recover?'正在核对绑定…':changing?'正在准备会话并核对角色绑定…':'正在保存模型…';
  let notice;
  try{const {role:updated,reused}=await api(recover?'/engine/recover':changing?'/engine':'/model',{id:role.id,engine,model,expectedRevision:role.modelRevision||0});
    notice=recover?'已核对，当前引擎：'+updated.engine:changing?(reused?'已接回目标引擎的原会话。':'已切换到新会话。')+'下一条 QQ 或网页消息生效。':'模型已保存，下一条消息生效。';
    await state();if(manageRole?.id===role.id){modelSaving=false;manage(updated);$('#model-status').textContent=notice;}
  }catch(e){await state();if(manageRole?.id===role.id){modelSaving=false;manage(currentState?.roles?.find(r=>r.id===role.id)||role);$('#model-status').textContent=e.message;}}
  finally{modelSaving=false;if(manageRole&&manageRole.id!==role.id)manage(manageRole);}
}
$('#model-save').addEventListener('click',()=>saveManagedEngine());
$('#engine-recover').addEventListener('click',()=>saveManagedEngine(true));
$('#role-manage').addEventListener('click',()=>{const roles=currentState?.roles||[];manage(currentState.role||roles.find(r=>r.status!=='active')||roles[0]);closeConsole(false);$('#manage-dialog').showModal();});
$('#manage-memory-open').addEventListener('click',()=>{const id=manageRole?.id;$('#manage-dialog').close();memoryPanel?.open(id);});
$('#manage-close').addEventListener('click',()=>$('#manage-dialog').close());
for(const action of ['retry','pause','resume'])$('#role-'+action).addEventListener('click',async()=>{document.querySelectorAll('.manage-actions button').forEach(b=>b.disabled=true);$('#manage-status').textContent='正在处理…';try{const {role}=await api('/action',{id:manageRole.id,action});manage(role);await state();}catch(e){$('#manage-status').textContent=e.message;}finally{document.querySelectorAll('.manage-actions button').forEach(b=>b.disabled=false);}});


let filesPage=1;
async function loadFiles(page=1){const box=$('#files-list');try{const r=await fetch('./api/attachments?page='+page),data=await r.json();if(!r.ok)throw new Error(data.error||'附件列表加载失败');box.replaceChildren();for(const file of data.files){const row=document.createElement('div'),label=document.createElement('div');row.className='file-row';label.textContent=`${file.name} · ${file.status} · ${(file.size/1024).toFixed(1)} KB\n${file.id} · ${file.note}`;row.append(label);if(file.status!=='failed'){const link=document.createElement('a');link.href='./api/attachments/'+encodeURIComponent(file.id)+'/download';link.textContent='下载原件';link.setAttribute('download','');row.append(link);}const button=document.createElement('button');button.type='button';button.textContent='继续询问';button.disabled=file.status!=='ready';button.addEventListener('click',()=>{$('#input').value='/file ask '+file.id+' ';closeConsole(false);$('#input').focus();});row.append(button);box.append(row);}if(!data.files.length)box.textContent='当前管家或角色还没有收到附件。';filesPage=data.page;$('#files-page').textContent=data.page+'/'+data.pages;$('#files-prev').disabled=data.page<=1;$('#files-next').disabled=data.page>=data.pages;}catch(e){box.textContent=e.message;}}
$('#files-panel').addEventListener('toggle',()=>{if($('#files-panel').open)void loadFiles();});$('#files-refresh').addEventListener('click',()=>loadFiles(filesPage));$('#files-prev').addEventListener('click',()=>loadFiles(filesPage-1));$('#files-next').addEventListener('click',()=>loadFiles(filesPage+1));

function readPermissions(prefix){return Object.fromEntries(['read','write','execute'].map(k=>[k,$('#'+prefix+'-'+k).checked]));}
function setPermissions(prefix,value={}){for(const k of ['read','write','execute'])$('#'+prefix+'-'+k).checked=Boolean(value[k]);}
function permissionLabel(p={}){return p.execute?'读取、编辑、脚本':p.write?'读取、编辑':p.read?'读取文件':'仅聊天';}
function renderExecutionNote(){$('#manage-execution-note').textContent=!manageRole?.hostWorkspace?'':$('#manage-execution-mode').value==='host'?`起始目录 ${manageRole.hostWorkspace}。命令直接在本机账号运行，无需逐条确认；可访问本机、局域网和任意有权访问的文件，需要时可调用管理员命令。`:'脚本在角色目录的隔离环境内运行。';}
$('#manage-execution-mode').addEventListener('change',()=>{const host=$('#manage-execution-mode').value==='host';if(host)setPermissions('manage-permission',{read:true,write:true,execute:true});for(const k of ['read','write','execute'])$('#manage-permission-'+k).disabled=host;renderExecutionNote();});
$('#manage-print-enabled').addEventListener('change',e=>{if(e.target.checked)$('#manage-permission-read').checked=true;});
for(const prefix of ['create-permission','manage-permission'])for(const key of ['read','write','execute'])$('#'+prefix+'-'+key).addEventListener('change',()=>{const p=readPermissions(prefix);if(key==='execute'&&p.execute)p.read=p.write=true;if(key==='write'&&p.write)p.read=true;if(key==='read'&&!p.read)p.write=p.execute=false;if(key==='write'&&!p.write)p.execute=false;if(prefix==='manage-permission'){if(!p.write)$('#manage-image-provider').value='off';if(!p.read)$('#manage-print-enabled').checked=false;}setPermissions(prefix,p);});
$('#permissions-save').addEventListener('click',async()=>{const button=$('#permissions-save');button.disabled=true;$('#manage-status').textContent='正在保存权限…';try{const {role}=await api('/permissions',{id:manageRole.id,permissions:readPermissions('manage-permission'),imageProvider:$('#manage-image-provider').value,searchEnabled:$('#manage-search-enabled').checked,...(manageRole.hostWorkspace?{executionMode:$('#manage-execution-mode').value}:{}),...(manageRole.printAvailable?{printEnabled:$('#manage-print-enabled').checked}:{}),expectedRevision:manageRole.permissionsRevision||0});manageRole=role;setPermissions('manage-permission',role.permissions);$('#manage-status').textContent='权限已保存，QQ 和网页的下一条消息立即生效。';await state();}catch(e){$('#manage-status').textContent=e.message;}finally{button.disabled=false;}});
let workspacePath='.';
async function loadWorkspace(relative=workspacePath){if(!manageRole)return;const id=manageRole.id,box=$('#workspace-files');try{const data=await api('/files?id='+encodeURIComponent(id)+'&path='+encodeURIComponent(relative));if(manageRole.id!==id)return;workspacePath=data.path;$('#workspace-path').textContent='/'+(data.path==='.'?'':data.path);box.replaceChildren();for(const file of data.files){const row=document.createElement('div');row.className='file-row';const label=document.createElement('span');label.textContent=file.name+(file.directory?'/':` · ${(file.size/1024).toFixed(1)} KB`);row.append(label);if(file.directory){const button=document.createElement('button');button.type='button';button.textContent='打开';button.addEventListener('click',()=>loadWorkspace(file.path));row.append(button);}else{const link=document.createElement('a');link.href='./api/roles/file?id='+encodeURIComponent(id)+'&path='+encodeURIComponent(file.path);link.textContent='下载';link.download=file.name;link.dataset.artifact=file.id;row.append(link);}box.append(row);}if(!data.files.length)box.textContent='暂无文件。开启编辑权限后，可以让角色保存模板、脚本或文档。';$('#workspace-up').disabled=data.path==='.';}catch(e){box.textContent=e.message;}}
$('#role-workspace').addEventListener('toggle',()=>{if($('#role-workspace').open)void loadWorkspace();});$('#workspace-refresh').addEventListener('click',()=>loadWorkspace());$('#workspace-up').addEventListener('click',()=>loadWorkspace(workspacePath.split('/').slice(0,-1).join('/')||'.'));

function releaseURL(url){if(mediaURLs.delete(url))URL.revokeObjectURL(url);}
function renderPictures(container,files=[]){
  container.replaceChildren();
  for(const file of files){
    const image=file.url||(file.kind==='image'&&file.status==='ready');
    if(image){
      const img=document.createElement('img');img.alt=file.name||file.file?.name||'图片';img.loading='lazy';img.src=file.url||'./api/attachments/'+encodeURIComponent(file.id)+'/preview';
      if(file.id){const link=document.createElement('a');link.href=img.src;link.target='_blank';link.rel='noopener';link.title='查看图片';link.append(img);container.append(link);}else container.append(img);
    }else{
      const card=document.createElement(file.id&&file.status!=='failed'?'a':'span');card.className='attachment-card';
      card.textContent='📎 '+(file.name||file.file?.name||'附件');
      if(card.tagName==='A'){card.href='./api/attachments/'+encodeURIComponent(file.id)+'/download';card.download=file.name;}
      container.append(card);
    }
  }
}
function imageNotice(text=''){const node=$('#image-status');node.textContent=text;node.hidden=!text;}
function clearDrafts(){for(const image of attachmentDrafts)releaseURL(image.url);attachmentDrafts=[];renderDrafts();}
function renderDrafts(){
  const list=$('#image-drafts');list.replaceChildren();list.hidden=!attachmentDrafts.length;imageNotice('');
  for(const item of attachmentDrafts){
    const tile=document.createElement('div');tile.className='image-draft';
    const preview=document.createElement(item.url?'img':'span');
    if(item.url){preview.src=item.url;preview.alt=item.file.name;}else{preview.className='file-draft';preview.textContent='📎 '+item.file.name;preview.title=item.file.name;}
    const remove=document.createElement('button');remove.type='button';remove.textContent='×';remove.setAttribute('aria-label','移除附件 '+item.file.name);
    remove.addEventListener('click',()=>{attachmentDrafts=attachmentDrafts.filter(other=>other!==item);releaseURL(item.url);renderDrafts();});
    tile.append(preview,remove);list.append(tile);
  }
}
function chooseImages(files){
  if(!currentState||inFlight){imageNotice('请等待当前连接或回答完成后再添加附件。');return;}
  let notice='';
  for(const file of files){
    if(attachmentDrafts.length>=4){notice='一次最多发送 4 个附件，请分批发送。';break;}
    const isImage=['image/jpeg','image/png','image/webp','image/gif'].includes(file.type)||/\.(jpe?g|png|webp|gif)$/i.test(file.name);
    if(!file.size){notice='空文件无法发送：'+file.name;continue;}
    if(file.size>(isImage?10:25)*1024*1024){notice=isImage?'每张图片最大 10 MB。':'单个文件最大 25 MB。';continue;}
    if(attachmentDrafts.reduce((n,item)=>n+item.file.size,0)+file.size>25*1024*1024){notice='本次附件合计最多 25 MB，请分批发送。';continue;}
    const url=isImage?URL.createObjectURL(file):null;if(url)mediaURLs.add(url);attachmentDrafts.push({file,url});
  }
  renderDrafts();imageNotice(notice);
}
function encodeImage(file){return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=()=>reject(Error('附件读取失败，请重新选择'));reader.readAsDataURL(file);});}
$('#attach-file').addEventListener('click',()=>$('#file-input').click());
$('#file-input').addEventListener('change',event=>{chooseImages([...event.target.files]);event.target.value='';});
$('#attach-image').addEventListener('click',()=>$('#image-input').click());
$('#image-input').addEventListener('change',event=>{chooseImages([...event.target.files]);event.target.value='';});
$('#input').addEventListener('paste',event=>{const files=[...event.clipboardData.files];if(files.length){event.preventDefault();chooseImages(files);}});
$('#form').addEventListener('dragover',event=>{if([...event.dataTransfer.types].includes('Files')){event.preventDefault();$('#form').classList.add('dragging-image');}});
$('#form').addEventListener('dragleave',event=>{if(!$('#form').contains(event.relatedTarget))$('#form').classList.remove('dragging-image');});
$('#form').addEventListener('drop',event=>{if(event.dataTransfer.files.length){event.preventDefault();$('#form').classList.remove('dragging-image');chooseImages([...event.dataTransfer.files]);}});
window.addEventListener('pagehide',event=>{if(event.persisted)return;for(const url of mediaURLs)URL.revokeObjectURL(url);mediaURLs.clear();});

memoryPanel=bindMemory({document,getState:()=>currentState,refresh:()=>state(),closeConsole});
settingsPanel=bindSettings({document,getState:()=>currentState,closeConsole,refresh:()=>state(),openRole:role=>{manage(role);$('#manage-dialog').showModal();}});
await state(true);setInterval(()=>{if(!document.hidden)void state();},10000);setInterval(()=>{if(!document.hidden&&shownTask)$('#task-progress').textContent=taskText(shownTask);void syncMessages();},2000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)void state(true);});
