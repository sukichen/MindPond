window.MindPondMembership=(()=>{
  const node=(tag,text)=>{const el=document.createElement(tag);if(text)el.textContent=text;return el;};
  const button=(label,fn)=>{const b=node('button',label);b.type='button';b.onclick=fn;return b;};
  async function mount(container,api){
    const call=body=>api('insights/membership',body);
    const {roles}=await call({action:'list'});
    const issues=roles.filter(r=>r.seats.length>1||r.nested);
    const heading=node('h3','岗位与交接'),stats=node('p','独立角色 '+roles.filter(r=>!r.seats.length).length+
      ' · 单办公室 '+roles.filter(r=>r.seats.length===1).length+' · 待处理 '+issues.length);
    const query=node('input'),list=node('div'),detail=node('div');
    query.type='search';query.placeholder='查找角色或办公室';query.setAttribute('aria-label',query.placeholder);
    list.className='membership-directory';detail.setAttribute('aria-live','polite');
    container.replaceChildren(heading,stats,node('p','暂停保留岗位，归档释放岗位。多处工作请派遣分身。'),query,detail,list);
    let ticket=0;
    function choose(role){
      const epoch=++ticket;
      const keep=node('select'),feedback=node('p'),box=node('div');
      keep.setAttribute('aria-label','保留的岗位');
      keep.append(new Option('离开全部办公室，独立工作',''));
      if(role.seats.length>1){
        for(const seat of role.seats)keep.append(new Option('只保留 '+seat.title,seat.officeId));
        keep.selectedIndex=1;
      }
      const load=async()=>{
        box.replaceChildren();feedback.textContent='正在核对…';
        const target={roleId:role.id,keep:keep.value||null};
        keep.disabled=true;
        try{
          const data=await call({...target,action:'preview'});
          if(ticket!==epoch)return;
          const rows=node('ul');
          for(const s of data.impact)rows.append(node('li','离开 '+s.title+' · 派单 '+s.tasks+' · 角色任务 '+s.commitments+
            ' · 工作项 '+s.items+' · 会议 '+s.meetings+' · 消息 '+s.messages+(s.supervises?' · 当前主管':'')));
          box.append(rows);
          feedback.textContent=data.blocked?'请先交接上述未结事项，再重新读取。':'离岗会撤销相应工位和办公室访问。保留历史，不复制记忆。';
          if(data.blocked)return;
          const reason=node('input');reason.placeholder='交接原因（必填）';reason.maxLength=500;reason.setAttribute('aria-label','交接原因');
          const disconnect=node('input'),label=node('label');disconnect.type='checkbox';disconnect.checked=data.connected;
          label.append(disconnect,document.createTextNode(' 同时断开当前聊天。涉及保密边界请另开新会话，旧聊天上下文无法清除。'));
          if(data.connected)box.append(label);
          const submit=button('确认离岗',async()=>{
            if(!reason.value.trim()){feedback.textContent='请填写交接原因。';reason.focus();return;}
            submit.disabled=keep.disabled=true;
            try{
              await call({...target,action:'leave',fingerprint:data.fingerprint,reason:reason.value.trim(),disconnect:disconnect.checked});
              await mount(container,api);container.prepend(node('p','已完成交接。可从办公室编辑参与者，安排新岗位。'));
            }catch(e){feedback.textContent=e.message;submit.disabled=keep.disabled=false;}
          });
          box.append(reason,submit);
        }catch(e){feedback.textContent=e.message;}finally{keep.disabled=false;}
      };
      keep.onchange=load;
      detail.replaceChildren(node('strong',role.name),keep,button('返回',()=>{ticket++;detail.replaceChildren();}),feedback,box);
      detail.scrollIntoView({block:'nearest'});void load();
    }
    function render(){
      list.replaceChildren();
      for(const r of [...roles].sort((a,b)=>Number(issues.includes(b))-Number(issues.includes(a)))){
        const offices=r.seats.map(s=>s.title+(s.state==='paused'?'（暂停）':'')).join('、');
        if(!(r.name+' '+offices).toLowerCase().includes(query.value.trim().toLowerCase()))continue;
        const row=node('article');
        row.append(node('strong',r.name+(r.parentId?' · 分身':'')),node('span',offices||'独立角色'));
        if(r.nested)row.append(node('small','多层分身，请在知识与效果中处理归还或独立。'));
        if(r.seats.length)row.append(button(r.seats.length>1?'处理冲突':'预览离岗',()=>choose(r)));
        list.append(row);
      }
    }
    query.oninput=render;render();
  }
  return {mount};
})();
