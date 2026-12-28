/* Human-only knowledge panel. Use text nodes even for material from a trusted role. */
window.MindPondKnowledge=(()=>{
  const kinds={hint:'短提示',skill:'技能',knowledge:'原理与知识',memory:'记忆',native:'原生记忆',script:'脚本',prompt:'提示词',rule:'守则',case:'样例'};
  const scopes={role:'角色',office:'办公室',project:'项目',shared:'共享'};
  const stages={presented:'已展示',selected:'候选提示',delivered:'宿主报告送达',expanded:'展开',used:'报告采用',rejected:'报告拒绝',
    recalled:'已召回',unassessed:'未评价',verified:'用户核对'};
  const {node} = window.MindPondUI;
  function openReceipt(id,origin){
    // One ephemeral selector. The memory page checks its own authorization.
    // No credentials, transcript, URL parameters or browser storage.
    const child=window.open(window.MindPondWorkspace?.routes.get('usage')?.href||'./#usage','_blank');
    if(!child)throw Error('新标签页被浏览器拦截。可在使用反馈中按任务编号查找。');
    const stop=()=>{clearTimeout(timeout);window.removeEventListener('message',ready);};
    function ready(e){
      if(e.origin!==location.origin||e.source!==child||e.data?.type!=='mindpond:usage-ready')return;
      stop();
      if(origin.isConnected)child.postMessage({type:'mindpond:open-receipt',id},location.origin);
    }
    const timeout=setTimeout(stop,120000);
    window.addEventListener('message',ready);
  }
  async function mount(container,api,context={}){
    const status=node('p'),controls=node('div'),main=node('div'),admin=node('div');
    const root=node('section');root.className='office-continuity';status.setAttribute('role','status');
    root.append(controls,status,main,admin);container.replaceChildren(root);
    let state,generation=0;
    const current=()=>container.contains(root);
    async function run(fn){
      const ticket=++generation;status.textContent='正在核对权限与版本…';
      try{await fn(()=>current()&&generation===ticket);if(generation===ticket)status.textContent='';}
      catch(e){if(generation===ticket)status.textContent=e.message;}
    }
    const call=(action,args={})=>api('insights/knowledge',{action,...args});
    const button=(text,fn)=>{
      const b=node('button',text);b.type='button';b.onclick=async()=>{
        if(b.disabled)return;b.disabled=true;
        try{await run(fn);}finally{b.disabled=false;}
      };return b;
    };
    const select=(name,entries)=>{
      const field=node('select');field.setAttribute('aria-label',name);field.style.maxWidth='100%';
      for(const [key,text] of entries)field.append(new Option(text,key));return field;
    };
    const row=(...children)=>{const d=node('div');d.className='office-continuity-controls';d.append(...children);return d;};
    const card=(...children)=>{const d=node('article');d.className='office-continuity-card';d.style.overflowWrap='anywhere';d.append(...children);return d;};
    const field=(name,value='',area=false)=>{
      const input=node(area?'textarea':'input');input.value=value;input.placeholder=name;input.setAttribute('aria-label',name);
      if(area){input.rows=8;input.style.width='100%';}return input;
    };
    const roles=()=>state.spaces.filter(r=>r.space.startsWith('role:')).map(r=>[r.space.slice(5),r.title]);
    const typename=s=>scopes[s.split(':')[0]];
    async function load(valid,initial){
      state=await call('spaces');if(!valid())return;
      if(context.activity){
        const scopes=select('记忆归属',[['','全部归属'],...state.spaces.map(s=>[s.space,typename(s.space)+' · '+s.title])]);
        if(initial)scopes.value=initial;
        const reload=v=>load(v,scopes.value);
        const guide=node('a','复盘示例');guide.href='./collaboration/guide#feedback';guide.target='_blank';guide.rel='noopener';
        const bar=row(scopes,button('刷新复盘',reload),guide);
        if(context.task)bar.append(node('strong',context.task.title||'已限定单项任务'),button('查看所有任务',()=>context.openActivity()));
        controls.replaceChildren(bar);
        scopes.onchange=()=>run(v=>effects(v,scopes.value));
        return effects(valid,scopes.value);
      }
      const spaces=select('知识归属',state.spaces.map(s=>[s.space,typename(s.space)+' · '+s.title]));
      if(initial)spaces.value=initial;
      const create=field('新共享空间名称');
      async function show(ok){
        const space=spaces.value;
        main.replaceChildren();admin.replaceChildren();
        if(space){
          const search=field('搜索已发布的标题或正文');
          const content=node('div');
          const list=async(live,afterId)=>{
            const data=await call('list',{space,afterId,query:search.value.trim()||undefined});if(!live())return;
            if(!afterId)content.replaceChildren();
            for(const asset of data.assets)content.append(card(node('strong',asset.title),
              row(node('small',kinds[asset.kind]+' · v'+asset.version),
                button('查看与编辑',v=>read(v,space,asset)))));
            if(data.nextAfterId)content.append(button('更多',v=>list(v,data.nextAfterId)));
            if(!content.childNodes.length)content.append(node('p','本范围暂无匹配的发布内容。'));
          };
          const inventory=async(live,afterId)=>{
            const data=await call('inventory',{space,afterId});if(!live())return;
            if(!afterId)content.replaceChildren(node('small','当前来源版本。原文与修改沿用记忆库、脚本及守则入口。'));
            for(const item of data.assets)content.append(card(node('strong',item.title),
              node('p',kinds[item.kind]+' · v'+item.version+' · '+item.id),node('code',item.sha256)));
            if(data.nextAfterId)content.append(button('更多',v=>inventory(v,data.nextAfterId)));
          };
          const bar=row(search,button('查找',list),button('发布',()=>edit(space)),button('知识效果',v=>effects(v,space)));
          if(/^(role|office):/.test(space))bar.append(button('现有来源',inventory));
          main.append(bar,content);
          if(/^(shared|project):/.test(space)){
            const who=select('授权对象',roles()),levels={read:'只读',contribute:'贡献',maintain:'维护',none:'撤销'};
            const level=select('权限',Object.entries(levels));
            const grant=()=>state.grants.find(g=>g.space===space&&g.roleId===who.value);
            who.onchange=()=>{level.value=grant()?.level??'none';};who.onchange();
            admin.append(card(node('strong','空间权限'),row(who,level,button('更新权限',async v=>{
              await call('grant',{space,roleId:who.value,level:level.value,expectedRevision:grant()?.revision??0});
              if(v())await load(v,space);
            })),node('small','贡献者可新建和更新本人发布的内容。维护者可维护全部条目与引用。项目访问还需拥有当前项目的有效工位。')));
          }
          await list(ok);
        }else main.append(node('p','先建立共享空间，或创建角色与办公室。'));
      }
      spaces.onchange=()=>run(show);
      const add=node('details');add.append(node('summary','新建共享空间'),row(create,button('创建空间',async v=>{
        const created=await call('create',{title:create.value.trim()});if(v())await load(v,created.space);
      })));
      const review=node('a','记忆审核');
      review.href=window.MindPondWorkspace?.routes.get('review')?.href||'./#review';
      controls.replaceChildren(row(spaces,button('刷新',v=>load(v,spaces.value)),review),add);
      if(state.clones.length){
        const clones=select('派遣分身',state.clones.map(c=>[c.roleId,c.name+(c.returnedAt?' · 待整理':'')]));
        const panel=node('details');panel.append(node('summary','分身授权与归还核对'),row(clones,button('预览并核对',v=>preview(v,clones.value))));
        controls.append(panel);
      }
      await show(valid);
    }
    function edit(space,origin){
      const kind=select('类型',Object.entries(kinds).filter(([key])=>!['script','native','hint'].includes(key)&&
        (key!=='memory'||/^(shared|project):/.test(space))));
      if(origin){kind.value=origin.kind;kind.disabled=true;}
      const title=field('标题',origin?.title),body=field('正文 · 技能写步骤和验证方法，知识写原理和依赖',origin?.body,true);
      main.replaceChildren(card(row(kind,title),body,node('small','授权范围内的所有成员可查看。只发布获准共享的内容，附上可公开的来源。'),
        row(button('确认发布',async v=>{
          const item=await call('save',{space,id:origin?.id,kind:kind.value,title:title.value,body:body.value,expectedRevision:origin?.version??0});
          if(v())await read(v,space,item);
        }),button('取消',v=>load(v,space)))));
    }
    async function read(valid,space,asset){
      let item,body='',offset=0;
      do{
        item=await call('get',{space,id:asset.id,version:asset.version,offset});if(!valid())return;
        body+=item.body;offset=item.nextOffset;
      }while(offset!=null);
      const source=node('pre',body);source.style.whiteSpace='pre-wrap';
      const other=field('另一条发布记录的完整 ID');
      const connect=async(action,otherId,ok)=>{
        await call(action,{space,id:item.id,expectedRevision:item.version,otherId});if(ok())await read(ok,space,item);
      };
      const detail=card(node('strong',item.title+' · v'+item.version),node('p',item.id),node('code',item.sha256),source,
        row(button('返回',v=>load(v,space)),button('编辑新版本',()=>edit(space,{...item,body})),button('撤销发布',async v=>{
          if(!window.confirm('撤销后，关联引用和分身授权也会失效。确认撤销？'))return;
          await call('withdraw',{space,id:item.id,expectedRevision:item.version});if(v())await load(v,space);
        })),row(other,button('建立双向引用',v=>connect('link',other.value.trim(),v))));
      for(const link of item.links)detail.append(row(button(link.title,v=>read(v,link.space,link)),
        button('移除引用',v=>connect('unlink',link.id,v))));
      main.replaceChildren(detail);
    }
    function usageLink(){
      const a=node('a','打开使用反馈');
      a.href=window.MindPondWorkspace?.routes.get('usage')?.href||'./#usage';
      a.target='_blank';a.rel='noopener';return a;
    }
    async function effects(valid,space,roleId,retain){
      main.replaceChildren();admin.replaceChildren();
      const data=await call(context.activity?'activity':'effects',{space:space||undefined,roleId,uid:context.task?.uid});
      if(!valid())return;
      const back=button('返回',v=>load(v,space));
      main.dataset.recordingWindow=data.recording.revision;
      if(data.recording.mode!=='deep'){
        const lead=data.recording.mode==='off'?'效能记录目前关闭。':'基础统计只记录任务表现。';
        main.append(card(node('strong',lead),node('p','核对某一次检索，可以直接去「使用反馈」查看已保存的搜索词和 Agent 反馈，无需改变记录设置。'),
          row(usageLink(),...(!context.activity?[back]:[])),
          node('p','要按任务追踪记忆，可到「连接设置 → 效能记录」了解深度评估。启用后只统计新的执行，且会切换所有角色的记录窗口。'),
          ...(context.openRecording?[row(button('查看记录设置',context.openRecording))]:[])));
        return;
      }
      const who=select('筛选角色',[['','全部角色'],...roles()]);who.value=roleId??'';
      const scenarios=[...new Set(data.records.map(r=>JSON.parse(r.classification||'{}').workType).filter(Boolean))];
      const scene=select('任务类型',[['','全部类型'],...scenarios.map(name=>[name,name])]);
      const key=r=>JSON.stringify([r.space,r.kind,r.id,r.version,r.sha256]);
      const versionName=r=>r.kind==='native'?new Date(r.version).toLocaleString('zh-CN',{hour12:false}):'v'+r.version;
      const versions=new Map(data.records.map(r=>[key(r),(r.title||'来源不可复现').slice(0,36)+' · '+versionName(r)+' · '+r.sha256.slice(0,8)]));
      const version=select('资产版本',[['','全部版本'],...versions]);
      const search=field('查找任务、记忆、原因或编号');search.type='search';search.autocomplete='off';
      const status=select('筛选记忆影响',[['','全部记录'],['returned','当次返工或未通过'],['rejected','有未采用'],['used','有采用'],['unknown','缺少使用判断'],['unchecked','尚未人工核对']]);
      const results=node('div'),advanced=node('details');
      advanced.append(node('summary','按角色、任务类型和版本筛选'),row(who,scene,version));
      main.append(row(search,status,...(context.activity?[]:[back])),advanced,results);
      if(retain){
        search.value=retain.query;advanced.open=retain.advanced;
        for(const [field,choice] of [[status,retain.impact],[scene,retain.scene],[version,retain.version]]){
          if(choice&&Array.from(field.options).some(o=>o.value===choice))field.value=choice;
        }
      }
      const filters=()=>({query:search.value,impact:status.value,advanced:advanced.open,scene:scene.value,version:version.value});
      who.onchange=()=>run(v=>effects(v,space,who.value||undefined,filters()));
      const tasks=new Map(),roleNames=new Map(roles()),spaceNames=new Map(state.spaces.map(s=>[s.space,typename(s.space)+' · '+s.title]));
      for(const item of data.records){
        const taskKey=JSON.stringify([item.roleId,item.uid]);
        if(!tasks.has(taskKey))tasks.set(taskKey,{task:item,groups:new Map()});
        const {groups}=tasks.get(taskKey),k=JSON.stringify([key(item),item.runId]);
        if(!groups.has(k))groups.set(k,{item,seen:new Set(),events:[]});
        const g=groups.get(k);g.seen.add(item.stage);g.events.push(item);
      }
      const describe=raw=>{
        const info=JSON.parse(raw||'{}');
        const dims={workType:'任务',specialty:'专业',difficulty:'难度',risk:'风险',workload:'工作量',verifiability:'可验证性'};
        const terms=new Map([['normal','常规'],['low','低'],['medium','中'],['high','高']]);
        return Object.entries(dims).filter(([k])=>info[k]).map(([k,label])=>
          label+' '+(['difficulty','risk','workload'].includes(k)?terms.get(info[k])||info[k]:info[k]));
      };
      const outcome=v=>({accept:'通过',revise:'要求返工',reject:'未通过',unknown:'未验证'})[v]||'暂无验收结论';
      const known=g=>g.seen.has('used')||g.seen.has('rejected');
      const returned=g=>known(g)&&g.item.delivery&&['reject','revise'].includes(g.item.deliveryVerdict);
      const priority=g=>returned(g)?0:g.seen.has('rejected')?1:g.seen.has('used')?2:3;
      const time=n=>new Date(n).toLocaleString('zh-CN',{hour12:false});
      function deliveryLine(g,n){
        const {item}=g;
        const when=item.delivery?'本次交付 v'+item.delivery+' · '+outcome(item.deliveryVerdict):'本次使用没有可核实的对应交付';
        const later=item.delivery&&item.latestVersion>item.delivery?' · 后续版本的验收不计入本次':'';
        const notice=node('p',when+(n>1?' · 涉及 '+n+' 条记忆':'')+later,'mp-effect-delivery');
        if(returned(g))notice.classList.add('mp-effect-returned');
        return notice;
      }
      function line(g,shared=false){
        const {item,seen,events}=g;
        const box=node('div',null,'mp-effect-item'),bar=node('div',null,'mp-effect-head');
        const used=seen.has('used'),rejected=seen.has('rejected');
        const disposition=used&&rejected?'有采用也有拒用':rejected?'未采用':used?'已采用':'用途未确认';
        const title=item.reproducible?item.title:'来源版本不可复现';
        box.dataset.impact=rejected?'rejected':used?'used':'unknown';
        bar.append(node('b',disposition),node('strong',title));
        if(seen.has('verified'))bar.append(node('small','已人工核对'));
        box.append(bar);
        const decisions=['rejected','used'].filter(stage=>seen.has(stage)).map(stage=>
          events.find(e=>e.stage===stage&&e.reason)||events.find(e=>e.stage===stage&&e.recallId)||events.find(e=>e.stage===stage));
        if(decisions.length&&!shared)box.append(deliveryLine(g,1));
        for(const e of decisions)if(e.reason)box.append(node('p',(e.stage==='used'?'采用理由 · ':'未采用理由 · ')+e.reason));
        if(!item.reproducible)box.append(node('p','来源已变化或不可访问，无法用当前正文还原当时的内容。'));
        else if(decisions.length&&!decisions.some(e=>e.reason))box.append(node('p','记录了选择，缺少可核实的理由。'));
        const detail=node('details'),traces=new Map();
        // A more recent unassessed recall may describe a different situation.
        // Link the displayed reason to that same report, never a later search.
        for(const e of events)if(e.recallId&&!traces.has(e.recallId))traces.set(e.recallId,e);
        const controls=row(),direct=decisions.length?decisions:[traces.values().next().value];
        for(const e of direct)if(e?.recallId){
          const label=direct.length===1?'查看这次检索':e.stage==='used'?'查看采用时的检索':'查看拒用时的检索';
          controls.append(button(label,()=>openReceipt(e.recallId,box)));
        }
        const labels=[spaceNames.get(item.space),kinds[item.kind]||item.kind].filter(Boolean).join(' · ');
        detail.append(node('summary','核对用途与版本'),node('p',labels+' · '+versionName(item)),
          node('p',[...seen].map(k=>stages[k]||k).join(' · ')),
          node('small','任务 '+item.uid+' · 来源 '+item.id+' · SHA-256 '+item.sha256));
        for(const e of events.filter(e=>e.stage==='used'||e.stage==='rejected')){
          const delivery=e.delivery?' · 对应交付 v'+e.delivery+' '+outcome(e.deliveryVerdict):' · 未锁定交付版本';
          detail.append(node('p',time(e.at)+' · '+stages[e.stage]+delivery+(e.reason?' · '+e.reason:'')));
        }
        if(!traces.size&&item.kind==='native')detail.append(node('p','没有与本次执行和当前来源版本同时匹配的回执。'));
        if(traces.size>1||[...traces.keys()].some(id=>!direct.some(e=>e?.recallId===id))){
          for(const [id,e] of traces)detail.append(button('查看检索 · '+time(e.at)+' · '+stages[e.stage],()=>openReceipt(id,box)));
        }
        if(item.reproducible&&!seen.has('verified')){
          detail.append(node('p','核对任务、适用条件和实际选择后再确认。该操作只标记已核对，不代表有帮助。'),
            button('我已核对实际用途',async v=>{
              await call('verify',{space:item.space,id:item.id,uid:item.uid,runId:item.runId,roleId:item.roleId,version:item.version,fingerprint:item.sha256});
              if(v())await effects(v,space,who.value||undefined,filters());
            }));
        }
        controls.append(detail);box.append(controls);
        return box;
      }
      function draw(){
        const q=search.value.trim().toLowerCase(),shown=[];
        for(const {task,groups} of tasks.values()){
          const matches=[...groups.values()].filter(g=>{
            if(scene.value&&JSON.parse(g.item.classification||'{}').workType!==scene.value)return false;
            if(version.value&&key(g.item)!==version.value)return false;
            if(status.value==='returned'&&!returned(g))return false;
            if(status.value==='unknown'&&known(g))return false;
            if(status.value==='unchecked'&&g.seen.has('verified'))return false;
            if(['used','rejected'].includes(status.value)&&!g.seen.has(status.value))return false;
            return !q||[task.taskTitle,task.uid,roleNames.get(task.roleId),g.item.title,g.item.id,...g.events.map(e=>e.reason)]
              .some(text=>text?.toLowerCase().includes(q));
          }).sort((a,b)=>priority(a)-priority(b));
          if(matches.length)shown.push({task,matches});
        }
        shown.sort((a,b)=>priority(a.matches[0])-priority(b.matches[0]));
        results.replaceChildren();
        if(!shown.length){
          const empty=data.records.length?'没有匹配的记录，请调整上方的筛选条件。':
            '当前深度记录窗口内没有可核对的使用记录。角色需要在一项明确进行中的任务里调用记忆，并报告实际使用情况。并行任务归属不清时不会自动关联。';
          results.append(node('p',empty));
          if(!data.records.length)results.append(row(usageLink()));
          if(search.value||status.value||scene.value||version.value||who.value)
            results.append(button('清除筛选',v=>effects(v,space)));
          return;
        }
        const groups=shown.flatMap(t=>t.matches),count=stage=>groups.filter(g=>g.seen.has(stage)).length;
        // A single returned delivery may have many associated memories.
        const returnedCount=new Set(groups.filter(returned).map(({item})=>JSON.stringify([item.uid,item.delivery]))).size;
        const totals=node('div',null,'mp-effect-totals');
        for(const [name,n] of [['任务',shown.length],['已采用',count('used')],['未采用',count('rejected')],['用途未确认',groups.filter(g=>!known(g)).length]]){
          const metric=node('span',name);metric.append(node('b',String(n)));totals.append(metric);
        }
        if(returnedCount){
          const only=status.value==='returned';
          const toggle=button('返工或未通过的交付 · '+returnedCount+(only?'　取消筛选':''),()=>{
            status.value=only?'':'returned';draw();status.focus({preventScroll:true});
          });
          toggle.classList.add('mp-effect-attention');totals.append(toggle);
        }
        const stats=node('details'),bytes=groups.flatMap(g=>g.events).reduce((n,e)=>n+(e.stage==='delivered'?e.bytes||0:0),0);
        stats.append(node('summary','查看统计口径与送达情况'),node('p','当前深度记录窗口内最近 200 条事件。按任务、角色、执行和来源版本去重，相同版本可能既被采用又被拒用。只召回或展示时用途未知。返工和未通过只统计有使用判断的交付，同一任务每个交付版本只算一次。'),
          node('p','共 '+groups.length+' 条分组记录 · 人工核对 '+count('verified')+' · 短提示入选 '+count('selected')+' · 宿主报告送达 '+count('delivered')+' · 提示正文 '+bytes+' 字节。字节数不折算为模型计费 Token。'));
        const next=returnedCount?'先查当次返工或未通过的原因。可能只是缺少验收材料，仍要核对记忆是否有用。':
          count('rejected')?'先看未采用的理由。任务最终通过，也可能有记忆不适用。':
          count('used')?'对照采用理由和当次交付，核对这条记忆帮到了哪一步。':'这些记录尚无使用判断。仅凭送达或召回无法确定是否有用。';
        results.append(totals,node('p',next+(data.hasMore?'仅含最近 200 条事件，请按归属或角色缩小范围。':''),'mp-effect-note'),stats);
        for(const {task,matches} of shown){
          const panel=node('article',null,'mp-effect-task'),head=node('div',null,'mp-effect-head');
          head.append(node('strong',task.taskTitle||'当前任务名不可用'),node('span',
            (task.taskStatus==='done'?'任务最终验收 · ':'最近一次交付 · ')+outcome(task.verdict)+(task.latestVersion?' · v'+task.latestVersion:'')),
            button('查看任务详情',()=>window.MindPondTaskInsights.open(api,task.taskSource)));
          panel.append(head,node('small',[roleNames.get(task.roleId),time(task.at),...describe(task.classification)].filter(Boolean).join(' · ')));
          const unknown=matches.filter(g=>!known(g));
          const runs=new Map();
          for(const g of matches.filter(known)){
            const {runId,delivery,deliveryVerdict}=g.item;
            const key=runId&&delivery?JSON.stringify([runId,delivery,deliveryVerdict]):g;
            if(!runs.has(key))runs.set(key,[]);
            runs.get(key).push(g);
          }
          for(const group of runs.values()){
            if(group.length===1){panel.append(line(group[0]));continue;}
            const block=node('div',null,'mp-effect-run'),header=deliveryLine(group[0],group.length);
            block.setAttribute('role','group');block.setAttribute('aria-label',header.textContent);
            block.append(header,...group.map(g=>line(g,true)));panel.append(block);
          }
          if(unknown.length){
            const more=node('details',null,'mp-effect-unknown');
            more.append(node('summary',unknown.length+' 条缺少使用判断'));
            for(const g of unknown)more.append(line(g));
            more.open=unknown.length===matches.length;
            panel.append(more);
          }
          results.append(panel);
        }
      }
      search.oninput=scene.onchange=version.onchange=status.onchange=draw;draw();
    }
    async function preview(valid,roleId){
      const data=await call('preview',{roleId});if(!valid())return;
      const options=card(node('strong','本体发布内容 · 只读授权'),node('p','同步勾选项的当前版本，取消勾选将立即撤权。原派遣的记忆与脚本副本保持原样。'));
      const inputs=data.offers.map(o=>{
        const label=node('label',o.title+' · '+(o.pinned?'v'+o.pinned:'未授权')+' → v'+o.version);
        const input=node('input');input.type='checkbox';input.value=o.id;input.checked=!!o.pinned;label.prepend(input);options.append(label);return input;
      });
      const apply=async(action,v,onClaim=false)=>{
        if(!window.confirm(action==='promote'?'转为独立本体并撤销分身授权？此操作不可撤销。':'确认使用以上版本与范围？'))return;
        await call(action,{roleId,fingerprint:data.fingerprint,approved:true,onClaim,
          selected:action==='sync'?inputs.filter(e=>e.checked).map(e=>e.value):undefined});
        if(v())await load(v,'role:'+roleId);
      };
      options.append(row(button('同步授权',v=>apply('sync',v)),button('下次记录任务时同步',v=>apply('sync',v,true)),
        button('转为本体',v=>apply('promote',v))),node('small','转为本体前，请先完成交接、断开聊天并审阅归还。继承的记忆保持只读。'));
      if(data.returnReport)options.replaceChildren(node('strong','已收回 · 待整理'),node('small','只读 · 归还报告 '+data.returnReport));
      const verdicts={accept:'通过',reject:'拒绝',revise:'要求返工',unknown:'未验证'};
      main.replaceChildren(options,node('p','执行记录 · 当前窗口最多 50 项。归还差异和采纳请前往角色档案。'));admin.replaceChildren();
      for(const t of data.outcomes)main.append(card(node('strong',t.title),node('small',t.uid),
        node('p',(verdicts[t.verdict]||'未验收')+' · '+(t.tokens??'未知')+' Tokens · 已报费用 '+(t.missing||t.reportedMicrousd==null?'未知':t.reportedMicrousd+' 微美元'))));
    }
    await run(load);
  }
  return {mount};
})();
