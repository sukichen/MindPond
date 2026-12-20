/* Human controls for ephemeral discussions and scoped source libraries. */
(() => {
 'use strict';
 const node=(tag,text)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;return n;};
 const errorText=e=>[e.message||String(e),e.nextAction].filter(Boolean).join(' · ');
 const phaseNames={needs_approval:'待用户审批',waiting_join:'等待成员加入',pending_posts:'有未读发言',processing_posts:'有发言待处理',waiting_posts:'服务端正在等待发言',no_wait_observed:'未观测到等待'};
 const roomSummary=(title,status,locked=false)=>status?(locked?'🔒 已锁定 · ':'')+title+' · '+(phaseNames[status.phase]??'状态待确认')+' · '+status.joined+' 人已加入'+(status.pendingRequests?' · '+status.pendingRequests+' 项增员待批':''):(locked?'🔒 已锁定 · ':'')+title;
 const memberSummary=m=>({joined:'已加入',invited:'待加入',left:'已离开',declined:'已婉拒'})[m.state]+(m.state==='joined'?' · '+'未读 '+(m.unreadPosts??m.pendingPosts??0)+' 条 · 未处理 '+(m.unprocessedPosts??'—')+' 条'+(m.hasBinding===false?' · 未绑定聊天':m.isWaiting?' · 服务最近观测到等待':m.pendingPosts?' · 未观测到等待，可提醒该聊天查看':' · 当前运行未知'):'')+(m.lastContactAt?' · 最近联系 '+new Date(m.lastContactAt).toLocaleTimeString():'');
 const editors=new Set();
 function library({container,scope,api,current,notice,confirmAction,download}){
  const root=node('section'),status=node('p'),list=node('div'),more=node('button','继续读取');root.className='office-script-library';
  root.append(node('h3',scope.roleId?'角色专属脚本':'办公室共享脚本'),node('p','保存可复用源码、用途和使用方法。下载不代表执行许可；请先检查源码、依赖及运行环境。'));
  let ticket=0,cursor=null,editor=null;
  const call=args=>api('scripts',{...scope,...args});
  const act=(label,fn)=>{const b=node('button',label);b.type='button';b.onclick=async()=>{b.disabled=true;try{await fn();}catch(e){if(current())status.textContent=errorText(e);}finally{b.disabled=false;}};return b;};
  async function read(record){let offset=0,content='',metadata;do{const r=await call({action:'get',id:record.id,offset,expectedRevision:record.revision});if(!current())throw Error('页面已变化，请重新打开脚本库。');if(r.offset!==offset||r.script.sha256!==(metadata?.sha256??record.sha256))throw Error('脚本下载版本不一致，请刷新重试。');metadata=r.script;content+=r.content;if(r.nextOffset!==null&&r.nextOffset<=offset)throw Error('脚本下载分页未前进');offset=r.nextOffset;}while(offset!==null);
   if(window.crypto?.subtle){const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(content));const hash=[...new Uint8Array(bytes)].map(b=>b.toString(16).padStart(2,'0')).join('');if(hash!==metadata.sha256)throw Error('脚本校验失败，请重新下载。');}
   if(!current())throw Error('页面已变化，请重新打开脚本库。');return {...metadata,content};
  }
  async function load(append=false){const own=++ticket;status.textContent='正在读取脚本…';const previous=cursor;try{const data=await call({action:'list',...(append?{afterId:cursor}:{})});if(own!==ticket||!current())return;if(!append)list.replaceChildren();cursor=data.nextAfterId;for(const r of data.scripts){const card=node('article');card.className='office-item';card.append(node('h4',r.filename),node('p',r.description),node('p',r.language+' · 版本 '+r.revision+' · '+r.bytes+' 字节'+(r.locked?' · 人类只读锁定':'')));const usage=node('details');usage.append(node('summary','使用摘要与校验值（完整说明见查看 / 编辑）'),window.MindPondOfficeMarkdown.render(r.usage),node('pre','SHA-256: '+r.sha256));card.append(usage);
    card.append(act('查看 / 编辑',async()=>edit(await read(r))),act('下载源码',async()=>{const source=await read(r);if(current()){download(source.content,source.filename);notice(window.crypto?.subtle?'已校验并下载脚本；请先审阅再运行。':'源码已下载，请在本地核对页面所列 SHA-256。');}}),act(r.locked?'解除只读锁定':'设为角色只读',async()=>{const source=await read(r);await save(source,{locked:!r.locked});if(current())await load();}),act('删除',async()=>{if(!await confirmAction('永久删除脚本「'+r.filename+'」？已下载的本地文件不受影响。',{destructive:true}))return;if(!current())return;await call({action:'delete',id:r.id,expectedRevision:r.revision});if(current())await load();}));list.append(card);}
    status.textContent=data.scripts.length?'':'此脚本库暂无源码。可以添加脚本，也可以让已连接角色通过 office_script 保存。';more.hidden=!data.hasMore;
   }catch(e){if(own===ticket&&current()){cursor=previous;status.textContent=errorText(e);more.hidden=!append;}}
  }
  async function save(source,extra={}){const {id,filename,description,usage,language,content,revision}=source;return call({action:'save',id,filename,description,usage,language,content,expectedRevision:revision,key:crypto.randomUUID(),...extra});}
  async function edit(record={}){if(!current())return;if(editor?.open){editor.focus();return;}const d=node('dialog'),form=node('form'),fields=node('fieldset'),message=node('p');editor=d;editors.add(d);d.className='office-role-dialog office-script-editor';d.append(node('h2',record.id?'查看 / 编辑脚本':'添加脚本'));form.append(fields);const inputs={};
   for(const [name,label,max] of [['filename','文件名（如 check-env.py）',120],['language','语言 / 运行器（如 Python 3）',40],['description','用途',1000],['usage','使用方法、依赖与适用环境',3000],['content','完整源码',131072]]){const wrap=node('label',label),input=node(['usage','content'].includes(name)?'textarea':'input');input.value=record[name]??'';input.name=name;input.maxLength=max;input.required=true;if(name==='content')input.className='office-source-input';inputs[name]=input;wrap.append(input);fields.append(wrap);}
   let dirty=false,saving=false,key=crypto.randomUUID(),prior='';form.addEventListener('input',()=>{dirty=true;d.dataset.dirty='true';});
   async function close(){if(saving)return;if(dirty&&!await confirmAction('放弃尚未保存的脚本修改？'))return;d.close();}
   const controls=node('div'),submit=node('button','保存脚本'),cancel=act('取消',close);submit.type='submit';controls.className='office-toolbar';controls.append(submit,cancel);fields.append(controls);message.setAttribute('role','alert');form.append(message);d.append(form);d.addEventListener('cancel',e=>{e.preventDefault();void close();});d.addEventListener('close',()=>{d.remove();editors.delete(d);editor=null;});
   form.onsubmit=async e=>{e.preventDefault();if(saving||!form.reportValidity()||!current())return;const payload={action:'save',...(record.id?{id:record.id}:{}),expectedRevision:record.revision??0,...Object.fromEntries(Object.entries(inputs).map(([k,n])=>[k,n.value]))};const fingerprint=JSON.stringify(payload);if(prior&&prior!==fingerprint){message.textContent='上次提交结果未确认，请刷新核对版本后重新编辑。';return;}prior=fingerprint;saving=true;fields.disabled=true;
    try{await call({...payload,key});dirty=false;d.close();if(current()){notice('脚本已保存。');await load();}}catch(error){if(error.status>=400&&error.status<500){prior='';key=crypto.randomUUID();}message.textContent=errorText(error);}finally{saving=false;fields.disabled=false;}
   };document.body.append(d);d.showModal();inputs.filename.focus();
  }
  more.type='button';more.hidden=true;more.onclick=()=>{void load(true);};const actions=node('div');actions.className='office-toolbar';actions.append(act('刷新脚本',()=>load()),act('添加脚本',()=>edit()));root.append(actions,status,list,more);container.append(root);void load();return {refresh:()=>load(),hasDraft:()=>editor?.dataset.dirty==='true'};
 }
 function mount({getState,api,run,setRoomTab,notice,confirmAction,download}){
  const panels={},cards=new Map();let generation=0,loadedRoom=null,inflight=null,listFailed=false,signature='',scriptLibrary=null,scriptRoom=null,snapshotOrder=0;
  const current=(officeId,epoch)=>getState().logged&&getState().authEpoch===epoch&&getState().office?.office.id===officeId;
  for(const [name,title] of [['discussions','讨论室'],['scripts','办公室脚本']]){const p=node('section');p.id='officeResource-'+name;p.dataset.roomPanel='';p.hidden=true;p.setAttribute('role','tabpanel');const tab=node('button',title);tab.type='button';tab.id='officeResourceTab-'+name;tab.dataset.roomTab=p.id;tab.setAttribute('role','tab');tab.setAttribute('aria-controls',p.id);tab.setAttribute('aria-selected','false');tab.tabIndex=-1;p.setAttribute('aria-labelledby',tab.id);tab.onclick=()=>{setRoomTab(p.id);void refresh();};document.querySelector('.office-workspace-tabs').append(tab);document.getElementById('officeView').append(p);panels[name]=p;}
  const panel=panels.discussions,status=node('p'),body=node('div');
  const head=node('div'), help=node('details'), refreshButton=node('button','刷新讨论室');
  head.className='discussion-head';
  status.setAttribute('role','status');
  refreshButton.type='button';
  refreshButton.onclick=()=>{void refresh(true);};
  head.append(node('h3','小组讨论室'),status,refreshButton);
  help.className='discussion-help';
  help.append(node('summary','怎么看消息进度和会议锁？'),
    node('p','未读指角色还没取走的发言。未处理包括未读，取走后由角色用 finish 确认处理。你查看讨论不会改变计数。绑定了聊天也不能保证角色正在运行。'),
    node('p','入会后角色只能在会内交流，普通消息留在工位。角色申请增员后，由你审批，受邀者再决定是否加入。锁定后，角色不能自行进出或结束会议，到期计时暂停。'));
  panel.append(head,help,body);
  function updateRoomState(card,room,order){
   // Room versions order changes; request order also protects read/wait counters
   // that can change without advancing the discussion revision.
   const revision=card.policy?.revision;
   if(Number.isSafeInteger(revision)&&Number.isSafeInteger(room.revision)&&(room.revision<revision||(room.revision===revision&&order!==undefined&&order<(card.snapshotOrder??0))))return false;
   if(order!==undefined)card.snapshotOrder=Math.max(card.snapshotOrder??0,order);
   if(!card.policy||!Number.isSafeInteger(card.policy.revision)||room.revision>=card.policy.revision)card.policy={id:room.id??card.policy?.id,revision:room.revision,lockRevision:room.lockRevision,locked:!!room.locked};
   if(room.status)card.roomStatus=room.status;
   card.lockButton.textContent=card.policy.locked?'解锁会议室':'锁定会议室';
   card.lockButton.setAttribute('aria-label',card.lockButton.textContent+'：'+card.title);
   card.lockButton.disabled=!!card.lockBusy||!Number.isSafeInteger(card.policy.lockRevision);
   return true;
  }
  function act(label,fn){const b=node('button',label);b.type='button';b.onclick=()=>run(async()=>{b.disabled=true;try{await fn();}finally{b.disabled=false;}},b);return b;}
  function renderDiscussionPosts(card,data,older){
   const overlaps=card.posts.size>0&&data.posts.some(post=>card.posts.has(post.seq));
   if(!older&&!overlaps)card.posts.clear();
   // A head refresh keeps the loaded tail only if it overlaps. Otherwise there
   // may be missing pages between the new head and previously loaded history.
   if(older||!overlaps){
    card.beforeSeq=data.nextBeforeSeq;
    card.more.hidden=!data.hasMore||card.beforeSeq==null;
   }
   for(const post of data.posts)card.posts.set(post.seq,post);
   const posts=[...card.posts.values()].sort((a,b)=>b.seq-a.seq);
   const printed=JSON.stringify(posts);
   if(printed===card.printed)return;
   card.printed=printed;
   card.messages.replaceChildren(...posts.map(post=>{
    const article=node('article');
    article.className='office-item';
    article.append(node('strong',post.authorName??post.author),node('small',' · '+new Date(post.created_at).toLocaleString()),window.MindPondOfficeMarkdown.render(post.body));
    return article;
   }));
  }
  async function draw(roomId,card,officeId,epoch,older=false){
   if(card.loadingOlder){
    if(!older)card.refreshAfterOlder=true;
    return;
   }
   if(older&&card.beforeSeq==null)return;
   const version=++card.version,order=++snapshotOrder;
   if(older){
    card.loadingOlder=true;
    if(card.headVersion)card.refreshAfterOlder=true;
   }else{
    card.headVersion=version;
   }
   try{
    const data=await api('discussion-history',{id:roomId,...(older?{beforeSeq:card.beforeSeq}:{}),limit:20,contextBudgetBytes:65536});
    if(version!==card.version||!current(officeId,epoch)||cards.get(roomId)!==card)return;
    if(!updateRoomState(card,{...data.room,status:data.status},order)){
     if(older)renderDiscussionPosts(card,data,true);
     return;
    }
    renderDiscussionPosts(card,data,older);
    card.record=data.room;card.taskId=data.room.guided_task_id;card.taskButton.hidden=!card.taskId;card.taskLabel.hidden=!card.taskId;card.summary.textContent=roomSummary(data.room.title,data.status,card.policy.locked);card.progress.textContent=data.status?(phaseNames[data.status.phase]??'状态待确认')+' · 未读 '+(data.status.unreadPosts??data.status.pendingPosts)+' 条 · 未处理 '+(data.status.unprocessedPosts??'—')+' 条（按成员累计，未处理包含未读） · 等待调用 '+data.status.waiting+' 路 · '+(data.status.lastPostAt?'最近发言 '+new Date(data.status.lastPostAt).toLocaleString():'尚无发言'):'状态读取中';card.meta.title='未读：尚未通过 get/wait 返回给该角色。未处理：其他成员的发言中，该角色尚未用 finish 明确确认处理的条数，包含未读。发言、退会或人类查看页面不会自动清零。';card.meta.textContent='目标：'+data.room.done_when+(card.policy.locked?' · 已锁定：成员不能自行进出或结束会议，到期计时暂停；讨论与记忆操作照常。':' · 到期：'+new Date(data.room.expires_at).toLocaleString());card.question.textContent=data.room.question;card.members.replaceChildren(...data.members.map(m=>{const entry=node('article');entry.className='office-discussion-member';entry.append(node('strong',m.name),node('p',memberSummary(m)));return entry;}));renderRequests(data.participantRequests??[],card,roomId,officeId,epoch);
    card.exports.textContent=data.exports?.length?'已带出独立记忆：'+data.exports.map(x=>x.memoryId).join('、'):'尚未登记带出的记忆。';card.message.textContent='';
   }catch(e){
    if(version===card.version&&current(officeId,epoch))card.message.textContent=errorText(e);
   }finally{
    if(older){
     card.loadingOlder=false;
     if(card.refreshAfterOlder){
      card.refreshAfterOlder=false;
      if(card.details.open&&current(officeId,epoch)&&cards.get(roomId)===card)void draw(roomId,card,officeId,epoch);
     }
    }else if(card.headVersion===version){
     card.headVersion=0;
    }
   }
  }
  function renderRequests(records,card,roomId,officeId,epoch){
   const signature=JSON.stringify(records);if(signature===card.requestSignature)return;card.requestSignature=signature;card.requests.replaceChildren();
   if(!records.length)return;card.requests.append(node('h4','增员申请 · 仅用户可以审批'),node('p','显示全部待审批及最近记录，最多 12 项。长说明可单独读取。'));
   for(const request of records){const row=node('article');row.className='office-participant-request';
    const names=request.participants.map(p=>p.name+(p.officeMember?'':request.state==='pending'?'（需先加入办公室）':'（当前不在办公室）')).join('、');
    row.append(node('strong',request.requesterName+' 申请邀请：'+names),window.MindPondOfficeMarkdown.render(request.reason),node('p',({pending:'等待你审批',approved:'已批准邀请；当前成员状态见上方',rejected:'已拒绝',cancelled:'已取消'})[request.state]));
    if(request.reasonTruncated||request.noteTruncated){const complete=node('section');row.append(act('读取完整申请与审批意见',async()=>{const detail=await api('discussions',{action:'request_get',id:roomId,requestId:request.id});if(!current(officeId,epoch)||card.requestSignature!==signature)return;complete.replaceChildren(window.MindPondOfficeMarkdown.render(detail.request.reason),...(detail.request.note?[window.MindPondOfficeMarkdown.render(detail.request.note)]:[]));}),complete);}
    if(request.state==='pending'){
     const note=node('textarea');note.rows=2;note.maxLength=800;note.placeholder='审批意见，可说明拒绝原因';note.value=card.reviewDrafts.get(request.id)??'';note.oninput=()=>card.reviewDrafts.set(request.id,note.value);note.setAttribute('aria-label','审批意见');
     const review=decision=>async()=>{if(!current(officeId,epoch))return;if(!await confirmAction(decision==='approve'?'批准邀请这些角色？只添加会议邀请，对方仍需自行加入；不会增加办公室或记忆权限。':'拒绝这份增员申请？'))return;if(!current(officeId,epoch))return;await api('discussions',{action:'review_participants',id:roomId,requestId:request.id,expectedRevision:request.revision,decision,...(note.value.trim()?{note:note.value.trim()}:{})});if(current(officeId,epoch)){card.reviewDrafts.delete(request.id);await draw(roomId,card,officeId,epoch);await refresh(true);}};
     const approve=act('批准邀请',review('approve'));approve.disabled=request.participants.some(p=>!p.officeMember||!p.available);row.append(note,approve,act('拒绝申请',review('reject')));
     if(approve.disabled)row.append(node('p','先在办公室成员设置中明确添加并启用这些角色，再批准邀请；会议审批不会暗中授予知识权限。'));
    }else if(request.note)row.append(window.MindPondOfficeMarkdown.render(request.note));
    card.requests.append(row);
   }
  }
  function makeRoom(r,officeId,epoch){const details=node('details'),summary=node('summary',roomSummary(r.title,r.status,r.locked)),progress=node('p'),requests=node('section'),meta=node('p'),question=node('p'),members=node('div'),messages=node('div'),exports=node('p'),message=node('p'),conclusion=node('textarea'),form=node('form');details.className='office-discussion-card';
   progress.className='discussion-progress';
   question.className='discussion-question';
   messages.className='discussion-thread';
   message.setAttribute('role','alert');
   members.className='office-discussion-members';conclusion.placeholder='只写需要长期保留的结论、验证步骤和适用条件，不必复制全部讨论。';conclusion.required=true;conclusion.maxLength=10000;const label=node('label','整理为办公室记忆');label.append(conclusion);form.append(label);const save=node('button','保存这份结论');save.type='submit';form.append(save);const card={details,summary,progress,requests,requestSignature:'',reviewDrafts:new Map(),meta,question,members,messages,exports,message,conclusion,record:null,version:0,posts:new Map(),printed:'',beforeSeq:null,loadingOlder:false,headVersion:0,refreshAfterOlder:false,more:null};let key=crypto.randomUUID(),prior='';
   card.taskId=r.guided_task_id;card.taskButton=act('查看关联任务',()=>window.MindPondOfficeGuidedTasks.openTask(card.taskId));card.taskButton.hidden=!card.taskId;
   card.taskLabel=node('fieldset');card.taskLabel.className='office-task-outcome';card.taskLabel.hidden=!card.taskId;
   card.taskLabel.append(node('legend','结束时带回任务（可选）'));
   card.taskOutcome={};
   for(const [name,title,placeholder] of [
    ['decision','决定','小组得出了什么结论？'],['evidence','依据','引用验证结果，或写明仍缺少什么证据。'],
    ['nextStep','下一步','任务负责人下一步做什么？']
   ]){
    const input=node('textarea');input.maxLength=800;input.rows=2;input.placeholder=placeholder;
    const label=node('label',title);label.append(input);card.taskLabel.append(label);card.taskOutcome[name]=input;
   }
   card.title=r.title;card.lockBusy=false;card.lockButton=act('锁定会议室',async()=>{if(!card.policy||!current(officeId,epoch))return;const desired=!card.policy.locked;card.lockBusy=true;try{const result=await api('discussion-lock',{id:r.id,locked:desired,expectedLockRevision:card.policy.lockRevision});if(!current(officeId,epoch)||cards.get(r.id)!==card)return;updateRoomState(card,result);card.summary.textContent=roomSummary(card.title,card.roomStatus,card.policy.locked);notice(card.policy.locked?'会议室已锁定，成员进出由你控制。':'会议室已解锁，角色可以正常进出。');await refresh(true);}catch(error){if(current(officeId,epoch))card.message.textContent=errorText(error);throw error;}finally{card.lockBusy=false;}});updateRoomState(card,r);
   form.onsubmit=e=>{e.preventDefault();void run(async()=>{if(!card.record||!current(officeId,epoch)||!form.reportValidity())return;const payload={id:r.id,expectedRevision:card.record.revision,content:conclusion.value.trim()};if(prior){const pending=JSON.parse(prior);if(pending.content!==payload.content)throw Error('上次保存结果未确认，请先核对记忆与最新讨论。');payload.expectedRevision=pending.expectedRevision;}prior=JSON.stringify(payload);save.disabled=true;conclusion.disabled=true;try{const saved=await api('discussion-memory',{...payload,key});if(current(officeId,epoch)){conclusion.value='';prior='';key=crypto.randomUUID();notice('结论已保存到办公室记忆：'+saved.memoryId);await draw(r.id,card,officeId,epoch);}}catch(error){if(error.status>=400&&error.status<500){prior='';key=crypto.randomUUID();}throw error;}finally{save.disabled=false;conclusion.disabled=false;}});};
   const more=act('加载更早消息',()=>draw(r.id,card,officeId,epoch,true));more.hidden=true;card.more=more;const actions=node('div');
   actions.className='discussion-actions';
   actions.append(card.taskButton,card.lockButton);
   details.append(summary,actions,question,meta,progress,members,requests,message,messages,more,exports,form,card.taskLabel,act('结束并删除临时讨论',async()=>{if(!card.record)return;
    const fields=Object.entries(card.taskOutcome).map(([key,input])=>[key,input.value.trim()]);
    const keep=card.taskId&&fields.some(([,value])=>value);
    if(keep&&fields.some(([,value])=>!value))throw Error('带回任务时，请填写决定、依据和下一步。');
    const revision=card.record.revision;
    const message='结束并永久删除「'+r.title+'」的临时讨论？'+(keep?'填写的决定、依据和下一步将留在任务中。':'本次不会保留任务结论。')+'已保存的独立记忆保留。';
    if(!await confirmAction(message,{destructive:true}))return;
    if(!current(officeId,epoch)||cards.get(r.id)!==card)return;
    await api('discussions',{action:'close',id:r.id,expectedRevision:revision,...(keep?{taskOutcome:Object.fromEntries(fields)}:{})});
    if(current(officeId,epoch))await refresh(true);}));details.addEventListener('toggle',()=>{if(details.open)void draw(r.id,card,officeId,epoch);});return card;
  }
  async function refresh(force=false){const state=getState(),officeId=state.office?.office.id,epoch=state.authEpoch;if(!state.logged||!officeId)return;
   if(loadedRoom!==officeId){generation++;inflight=null;loadedRoom=officeId;signature='';cards.clear();body.replaceChildren();}
   if(!panels.scripts.hidden&&scriptRoom!==officeId){scriptRoom=officeId;panels.scripts.replaceChildren();scriptLibrary=library({container:panels.scripts,scope:{officeId},api,current:()=>current(officeId,epoch),notice,confirmAction,download});}
   if(panel.hidden)return;
   if(inflight)return inflight;
   const version=generation,order=++snapshotOrder;
   const pending=loadDiscussionList(officeId,epoch,version,order,force);
   inflight=pending;
   try{await pending;}finally{if(inflight===pending)inflight=null;}
  }
  async function loadDiscussionList(officeId,epoch,version,order,force){
   try{const data=await api('discussions',{action:'list',officeId,limit:20,contextBudgetBytes:65536});if(version!==generation||!current(officeId,epoch))return;const nextSignature=JSON.stringify(data.rooms);if(force||nextSignature!==signature||listFailed){signature=nextSignature;const ids=new Set(data.rooms.map(r=>r.id));for(const [id,card] of cards)if(!ids.has(id)){card.details.remove();cards.delete(id);}for(const r of data.rooms){let card=cards.get(r.id);if(!card){card=makeRoom(r,officeId,epoch);cards.set(r.id,card);body.append(card.details);}updateRoomState(card,r,order);card.summary.textContent=roomSummary(card.title,card.roomStatus,card.policy.locked);if(card.details.open)void draw(r.id,card,officeId,epoch);}listFailed=false;
    status.textContent=data.rooms.length?'共 '+data.rooms.length+' 间':'暂无讨论。角色可在同一办公室邀请同事开会。';}}
   catch(e){if(version===generation&&current(officeId,epoch)){listFailed=true;status.textContent=errorText(e);}}
  }
  return {refresh,async openDiscussion(id){const state=getState(),officeId=state.office?.office.id,epoch=state.authEpoch;if(!officeId||!state.logged)return;setRoomTab(panel.id);await refresh(true);if(!current(officeId,epoch)||panel.hidden)return;
    const card=cards.get(id);
    if(card){
      card.details.open=true;
      card.summary.focus?.({preventScroll:true});
      card.summary.scrollIntoView?.({block:'start'});
    }else if(!listFailed)status.textContent='这间会议室已不在当前列表中，请刷新后查看。';},reset(){for(const editor of editors)editor.close();generation++;inflight=null;loadedRoom=null;scriptRoom=null;signature='';cards.clear();body.replaceChildren();panels.scripts.replaceChildren();},hasDraft(){return [...editors].some(d=>d.dataset.dirty==='true')||[...cards.values()].some(c=>c.conclusion.value||Object.values(c.taskOutcome).some(input=>input.value)||[...c.reviewDrafts.values()].some(Boolean))||scriptLibrary?.hasDraft();}};
 }
 window.MindPondOfficeResources={mount,library};
})();
