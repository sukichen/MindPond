/* Human management. Render untrusted source material as text. No storage,
 * session cache, account-wide event listener or implicit approval. */
'use strict';
window.MindPondEpisodes=function({$,api,run,text,button,when,state,notice,confirm,openMemory,ownerLabel,inspect,openGraph}){
  const dialog=$('episodeDialog'),body=$('episodeBody'),title=$('episodeTitle');
  const send=data=>api('./api/memory/episodes',data);
  const desc={active:'已启用',pending:'待复核',stale:'依据已变',retired:'已停用',all:'全部',
    association:'关联依据',experience:'个人经历',work:'工作经历',rule:'规则',skill:'技能',exception:'例外',
    followup:'后续',revision:'修正',counterexample:'反例',recall:'联想',source:'回到原件',
    episode:'沿经历查找',next:'顺延来源',expand:'手动补读',direct:'首次检索',batch:'分组补读',
    proposed:'整理建议',defined:'已登记',defineField:'核准环境字段',revokeField:'撤销环境字段',material:'材料',condition:'条件',trigger:'触发点'};
  const label=k=>desc[k]||k,short=id=>id.slice(0,8);
  const line=(...children)=>{const n=text('div','','row');n.append(...children);return n;};
  const hint=s=>text('p',s,'muted');
  const owner=p=>p.domain.kind==='personal'&&p.owner&&ownerLabel?ownerLabel(p.owner):p.domain.id;
  const field=(s,input)=>{const l=text('label',s);l.append(input);return l;};
  const select=(keys,current)=>{
    const n=document.createElement('select');
    for(const k of keys)n.append(new Option(label(k),k));
    n.value=current;return n;
  };
  const input=(placeholder='',value='')=>{
    const n=document.createElement('input');n.placeholder=placeholder;n.value=value;n.autocomplete='off';return n;
  };
  const area=(value,placeholder)=>{
    const n=document.createElement('textarea');n.value=value;n.placeholder=placeholder;n.rows=3;return n;
  };
  const check=(s,value)=>{
    const n=input();n.type='checkbox';n.checked=value;
    const l=text('label','','check');l.append(n,document.createTextNode(s));return {n,l};
  };
  const block=()=>text('div','','episode-block');
  let version=0,auth=0,searchId,settings;
  function show(name){
    const v=++version;title.textContent=name;
    body.replaceChildren(hint('正在读取…'));body.scrollTop=0;
    if(!dialog.open)dialog.showModal();
    return v;
  }
  function action(name,fn,cls){
    return button(name,async()=>{
      const v=version;
      try{hideError();await fn();}
      catch(e){
        if(v!==version||!dialog.open)throw e;
        const msg=$('episodeError');msg.textContent=e.message;msg.hidden=false;
      }
    },cls);
  }
  const top=()=>line(action('全部经历',()=>list()),action('环境字段',()=>list(undefined,true)),action('设置',configure,'text-btn'));
  const hideError=()=>{$('episodeError').hidden=true;$('episodeError').textContent='';};
  function values(raw){
    const lines=raw.split(/[\n,，]+/u).map(s=>s.trim()).filter(Boolean);
    return lines.map(s=>{
      const sep=s.indexOf('=');
      if(sep<1||!s.slice(sep+1).trim())throw Error('条件请填写成「名称=值」，多个条件请换行或用逗号分开。');
      return {key:s.slice(0,sep).trim(),value:s.slice(sep+1).trim()};
    });
  }
  function fields(p={}){
    const cues=area(p.cues?.join('\n')||'','每行一条，例如「那天的雨声」');
    const reason=area(p.reason||'','为什么要一起想起这些原件？');
    const conditions=area(p.conditions?.map(c=>c.key+'='+c.value).join('\n')||'','仅保留影响适用性的条件，例如 stage=预发');
    const form=block();
    if(p.kind==='work')form.append(hint('线索可能包含当时的其他检索词。请逐行删除无关或私密内容，保留影响使用的条件。'));
    form.append(field('触发线索',cues),field('关联依据',reason),field('必要条件 · 全部满足才会触发',conditions));
    return {form,data:()=>{
      const lines=[...new Set(cues.value.split('\n').map(s=>s.trim()).filter(Boolean))];
      if(!lines.length||!reason.value.trim())throw Error('请填写线索和已经核对的关联依据。');
      return {cues:lines,reason:reason.value.trim(),conditions:values(conditions.value)};
    }};
  }
  async function configure(){
    const v=show('经历与联想设置');hideError();
    const {settings:cfg,counts,usageContext,cueIndex}=await send({action:'status'});
    if(v!==version)return;
    settings=cfg;
    const on=check('允许独立检索经历，并在需要时补读原件',cfg.enabled);
    const work=check('根据任务中实际使用的记忆，生成待复核工作经历',cfg.capture);
    const semantic=check('用本地向量模型查找意思相近的经历线索',cfg.semantic);
    const hops=select(['0','1','2'],String(cfg.hops));
    const life=input('0 表示不衰减',String(cfg.halfLifeDays));
    life.type='number';life.min='0';life.max='3650';
    const update=()=>{
      work.n.disabled=!on.n.checked||!usageContext;if(work.n.disabled)work.n.checked=false;
      semantic.n.disabled=!on.n.checked;if(semantic.n.disabled)semantic.n.checked=false;
    };
    on.n.onchange=update;update();
    const box=block();
    box.append(text('h3','检索和采集'),on.l,hint('默认开启。保留已有的检索结果，缺材料时可补读。工作采集和本地语义线索需单独开启。'),
      work.l,hint(usageContext?'任务线索与使用依据仅保存在本机。审核通过后，同一归属下有权限的使用者可能通过这些线索找到原件。请勿记录隐私或密钥。':'服务已关闭使用上下文，不能采集工作经历。'),
      semantic.l,hint('只处理已启用的触发线索。换说法或换语言时，效果取决于当前模型。关闭此选项会清除可重建的线索向量。'),
      line(field('最多经过几条连接',hops),field('反馈半衰期（天）',life)),
      hint('设为 0 跳仍可直接查阅经历。半衰期为 0 时旧评价一直有效。工作习惯改变后，可设置半衰期，或在连接详情撤回旧评价。'),
      action('保存设置',async()=>{
        const result=await send({action:'configure',expected:cfg.revision,enabled:on.n.checked,capture:work.n.checked,semantic:semantic.n.checked,hops:Number(hops.value),halfLifeDays:Number(life.value)});
        if(v!==version)return;
        settings=result.settings;notice('已保存经历设置');await list();
      },'primary'));
    body.replaceChildren(line(action('查看经历',()=>list())),text('strong',counts.active+' 条已启用 · '+counts.pending+' 条待复核 · '+counts.links+' 条单向连接'),box);
    if(cfg.enabled&&cfg.semantic){
      const progress=block();
      progress.append(text('h3','本地线索索引'));
      if(!cueIndex.model)progress.append(hint('当前本地模型未就绪。仍可按关键词、原件和已确认的连接查找。'));
      else{
        progress.append(hint(cueIndex.model+' · 已索引 '+cueIndex.indexed+' / '+counts.active+' 条经历'),
          hint(cueIndex.building?'正在本地建立索引…':cueIndex.background?'新线索会在后台分批处理。':'后台处理已关闭，可手动处理下一批。'));
        if(cueIndex.remaining&&!cueIndex.building)progress.append(action('索引下一批',async()=>{
          const r=await send({action:'indexCues',expected:cfg.revision});
          if(v!==version)return;
          notice(r.busy?'后台正在处理':r.available?'已索引 '+r.completed+' 条 · 失败 '+r.failed+' 条 · 已跳过 '+r.skipped+' 条':'本地模型暂不可用');
          await configure();
        }));
      }
      progress.append(action('刷新索引状态',configure,'text-btn'));body.append(progress);
    }
    if(!cfg.enabled&&(counts.total||counts.reads||counts.suppressed||counts.queued))body.append(action('清除本地经历数据',async()=>{
      if(!await confirm('将永久清除经历、连接、权重反馈和补读索引。原件、原有关联和使用回执会保留。再次开启时可重新建立原有的关联入口。',{title:'清除经历数据？',danger:true,accept:'永久清除'}))return;
      if(v!==version)return;
      await send({action:'purge',expected:cfg.revision,confirmed:true});if(v===version)await configure();
    },'text-btn'));
  }
  async function list(nodeId,catalog=false){
    const v=show(catalog?'环境字段':nodeId?'这条记忆的关联经历':'经历与联想');hideError();
    const status=await send({action:'status'});
    if(v!==version)return;
    settings=status.settings;
    const {active,pending,stale}=status.counts;
    const filter=select(catalog?['all','proposed','defined']:['all','pending','active','stale','retired'],'all');
    const query=input(catalog?'名称、别名或触发线索':'查找线索、依据或经历 ID');
    const rows=text('div','','episode-list'),more=action('继续查看',()=>read(true));
    let before,serial=0;
    const read=async(append=false)=>{
      const current=++serial;more.hidden=true;
      const result=await send({action:'list',...(catalog?{fields:filter.value}:{state:filter.value}),nodeId,query:query.value.trim()||undefined,before:append?before:undefined});
      if(v!==version||current!==serial)return;
      if(!append)rows.replaceChildren();
      for(const p of result.items){
        if(catalog){
          for(const item of p.fields||[]){
            if(filter.value==='defined'&&!item.definition||filter.value==='proposed'&&!item.proposal)continue;
            const draft=item.definition||item.proposal,card=block();
            const status=item.current&&settings.enabled?'已启用':item.definition?'已失效':
              p.state==='pending'?'先核对经历':item.proposal?'整理建议':item.version?'已撤销':'未定义';
            card.append(line(text('strong',draft?draft.subject+' · '+draft.label:item.key),text('span',status,'badge')),
              hint([item.key,...draft?.aliases||[]].join('　·　')),
              text('p',p.cues.join(' · ')+'　'+p.reason),
              line(action('核对原文与字段',()=>detail(p.id,item.key)),hint(owner(p))));
            rows.append(card);
          }
          continue;
        }
        const box=block();
        box.append(line(text('strong',p.cues.join(' · ')||'等待补充触发线索'),text('span',p.expired?'已过期':label(p.state),'badge')),
          hint([label(p.kind),owner(p),when(p.createdAt)].join(' · ')),text('p',p.reason),
          line(action('查看与复核',()=>detail(p.id)),text('small',short(p.id),'muted')));
        rows.append(box);
      }
      if(!rows.children.length)rows.append(hint(catalog?'没有匹配的环境字段。可在整理时提出建议，也可在记录经历时用 env.对象.属性 填写适用条件。':'暂无匹配记录。可以从记忆库勾选同一归属的原件，再选择「记录经历」。'));
      before=result.before;more.hidden=!before;
    };
    filter.onchange=()=>run(read.bind(null,false));
    const find=action('查找',()=>read());
    query.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();find.click();}};
    if(catalog)body.replaceChildren(line(action('全部经历',()=>list()),action('设置',configure,'text-btn')),
      hint('从一条经历开始。先读原文，确认条件会改变做法，再核准名称和沿用时间。未登记的字段仍可按原名查找。'),
      line(field('显示',filter),field('搜索',query),find),rows,more);
    else body.replaceChildren(line(text('strong',settings.enabled?'检索已开启':'检索已关闭'),action('设置',configure),action('环境字段',()=>list(undefined,true)),action('记录所选记忆',record,'primary')),
      hint('已启用 '+active+' · 待复核 '+pending+' · 依据已变 '+stale+'。每条经历单独保留当时的线索与适用条件。'),
      line(field('状态',filter),field('搜索',query),find),rows,more);
    await read();
  }
  function selection(previous=[]){
    const selected=[...state.selected.values()];
    if(!selected.length||selected.length>12)throw Error('请先在记忆库勾选同一归属的 1 至 12 条完整记忆。');
    const pins=[];
    const rows=block();
    rows.append(text('h3','确认所选原件'));
    for(const n of selected){
      const prior=previous.find(m=>m.nodeId===n.id);
      const role=select(['material','trigger','condition','exception','counterexample'],prior?.role||'material');
      const membership=select(n.memberships.filter(m=>m.active).map(m=>m.id),n.selectedMembershipId);
      for(const o of membership.options){
        const m=n.memberships.find(m=>m.id===o.value);
        o.textContent=m.spaceId+' · '+m.memoryType;
      }
      rows.append(text('p',n.content.slice(0,160)),line(field('原件分类',membership),field('本次作用',role)));
      pins.push(()=>({nodeId:n.id,membershipId:membership.value,updatedAt:n.updatedAt,role:role.value}));
    }
    return {rows,members:()=>pins.map(f=>f())};
  }
  async function record(){
    const selected=selection(),v=show('记录一次经历');hideError();
    const status=await send({action:'status'});
    if(v!==version)return;
    if(!status.settings.enabled){body.replaceChildren(hint('请先开启经历检索，再回到记忆库记录经历。'),action('去设置',configure));return;}
    const kind=select(['experience','skill','rule','exception'],'experience'),draft=fields();
    const key=crypto.randomUUID?.()||Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
    const expiry=input();expiry.type='datetime-local';
    body.replaceChildren(top(),hint('一次经历可以包含多份原件。线索只用于回忆，无法授予执行权限。技能和规则必须注明适用条件。'),
      selected.rows,line(field('用途',kind),field('失效时间（可选）',expiry)),draft.form,
      action('确认并建立入口',async()=>{
        const p=await send({action:'record',key,kind:kind.value,...draft.data(),members:selected.members(),
          expiresAt:expiry.value?+new Date(expiry.value):undefined});
        if(v===version)await detail(p.id);
      },'primary'));
  }
  // The material and the vocabulary are two separate decisions. Only an
  // operator can see this form. Every field starts with the cited condition.
  function fieldPanel(data,update,v,keyToOpen,container=body){
    const {point:p}=data;
    if(!data.fields?.length)return;
    const ready=data.enabled&&data.current&&!p.expired&&p.state==='active';
    const section=text('section','','episode-fields');
    section.setAttribute('aria-label','环境字段');
    section.append(text('h3','环境字段'),hint(ready
      ?'只登记会改变处理方式的条件。别名必须指向同一个对象和属性，现场取值由任务提供。'
      :p.state==='pending'?'先核对原件并启用这条经历，再逐项审核字段。未经批准的别名不会参与检索。'
      :'原件或经历当前不可用，字段不会参与检索。'));
    for(const row of data.fields){
      if(container!==body&&row.key!==keyToOpen)continue;
      const box=document.createElement('details'),value=p.conditions.find(c=>c.key===row.key)?.value;
      box.className='episode-field';
      box.dataset.key=row.key;
      const draft=row.definition||row.proposal;
      const stateName=row.current&&data.enabled?'已启用':row.definition?'已失效':
        row.proposal?'整理建议':row.version?'已撤销':'未定义';
      const summary=text('summary',''),title=text('strong',draft?draft.subject+' · '+draft.label:row.key);
      summary.append(title,text('span',stateName,'badge'));
      const meaning=text('p','当时的条件　'+row.key+' = '+value,'field-sample');
      box.append(summary,meaning);
      if(ready){
        const subject=input('例如，远程服务器',draft?.subject||'');
        const name=input('例如，操作系统',draft?.label||'');
        const aliases=input('只填同义的 env.* 名称，逗号分隔',draft?.aliases.join(', ')||'');
        for(const repair of row.repairs||[]){
          const evidence=text('section','','field-retries');
          evidence.setAttribute('aria-label','换名重查记录');
          evidence.append(text('strong',repair.name+' 是否指同一属性？'),
            hint(repair.tasks+' 个任务更换字段名后找到了材料。请核对两组原始查询，对象可能不同。'));
          for(const [i,r] of repair.examples.entries()){
            const follow=id=>{if($('usageDialog').open)dialog.close();return inspect(id);};
            evidence.append(line(text('span','第 '+(i+1)+' 组'),action('首次查询',()=>follow(r.ask)),
              action('换名重查',()=>follow(r.follow))));
          }
          evidence.append(action('填入别名供核对',()=>{
            const current=aliases.value.split(/[,，\n]+/u).map(k=>k.trim()).filter(Boolean);
            aliases.value=[...new Set([...current,repair.name])].join(', ');
            aliases.focus();
          },'text-btn'));
          (container.querySelector('.field-origin')||box).append(evidence);
        }
        const duration=input('0',String(draft?.minutes??0));
        duration.type='number';duration.min='0';duration.max='1440';duration.step='1';
        const project=input('留空仅用于没有指定项目的搜索',draft?.sourceContext||'');
        const grid=text('div','','field-editor');
        grid.append(field('这个条件描述谁',subject),field('属性名称',name),
          field('别名（选填）',aliases),field('最长沿用时间（分钟）',duration),
          field('项目标识（选填）',project));
        box.append(grid,hint('0 分钟表示每次重新核实。最长 1440 分钟，从首次观察起算。项目标识须与搜索中的 sourceContext 完全一致。'));
        const save=action(row.definition?'保存修改':'核准字段',async()=>{
          const names=aliases.value.split(/[,，\n]+/u).map(s=>s.trim()).filter(Boolean);
          const minutes=Number(duration.value);
          if(!subject.value.trim()||!name.value.trim())throw Error('请填写描述对象和属性名称。');
          if(!duration.value||!Number.isInteger(minutes)||minutes<0||minutes>1440)throw Error('请输入 0 至 1440 之间的整数分钟。');
          if(names.length>6||names.some(k=>!k.startsWith('env.')||k.length<=4||k.length>48)||
             new Set([row.key,...names]).size!==names.length+1)throw Error('最多填写 6 个不同的 env.* 别名。请去掉重复项和字段原名。');
          const term={key:row.key,subject:subject.value.trim(),label:name.value.trim(),aliases:names,minutes,
            sourceContext:project.value.trim()||undefined};
          const scope=term.sourceContext?'项目 '+term.sourceContext:'未指定项目的搜索';
          const message='仅适用于 '+owner(p)+' 的'+scope+'。'+term.subject+' 的「'+term.label+'」'+
            (names.length?'将接受 '+names.join('、')+' 作为 '+row.key+' 的别名。':'使用原名 '+row.key+'。')+
            (minutes?'角色主动记住的取值最多沿用 '+minutes+' 分钟。':'取值仅在当次使用。')+'不会保存上面的示例值。';
          if(!await confirm(message,{title:'确认这个字段的含义？',accept:'确认启用'})||v!==version)return;
          await update({action:'defineField',id:p.id,expected:p.revision,field:term,previous:row.version,confirmed:true});
          notice('已保存环境字段');
        },'primary');
        for(const [n,limit] of [[subject,48],[name,64],[project,256]])n.maxLength=limit;
        box.append(line(save));
      }else if(draft)box.append(hint((draft.aliases.length?'别名　'+draft.aliases.join('、')+'　':'')+
        '最长沿用 '+draft.minutes+' 分钟'+(draft.sourceContext?'　项目 '+draft.sourceContext:'')));
      if(row.definition||row.proposal){
        const label=row.definition?'撤销字段':'忽略建议';
        const cancel=action(label,async()=>{
          if(!await confirm('将移除这条字段定义或建议。原件和经历保留，仍可按原名查找。',{title:label+'？',accept:label})||v!==version)return;
          await update({action:'revokeField',id:p.id,expected:p.revision,key:row.key,previous:row.version,confirmed:true});
        },'text-btn');
        if(ready)box.lastElementChild.append(cancel);else box.append(cancel);
      }
      box.open=row.key===keyToOpen||!keyToOpen&&(!!row.proposal||data.fields.length===1&&!row.definition);
      section.append(box);
    }
    container.append(section);
  }
  async function detail(id,keyToOpen){
    const v=show('经历详情');hideError();
    const data=await send({action:'detail',id});
    if(v!==version)return;
    const {point:p}=data,edit={id,expected:p.revision};
    const update=async payload=>{
      const value=await send(payload);
      if(v!==version)return;
      if(value.forgotten)await list();else await detail(payload.action==='review'?value.id:id,payload.field?.key||payload.key||keyToOpen);
    };
    if(keyToOpen&&data.fields?.some(c=>c.key===keyToOpen)&&p.state!=='pending'){
      title.textContent='核对环境字段';
      const layout=text('div','','field-review'),source=text('section','','field-origin');
      source.append(text('h3','当时的经历'),text('strong',p.cues.join(' · ')),hint(owner(p)+' · '+when(p.createdAt)),
        text('p',p.reason),text('h3',data.members.every(m=>m.quote)?'原文引用':'原件摘录'));
      for(const [i,m] of data.members.entries())source.append(text('blockquote',m.quote||m.preview),
        action(data.members.length===1?'查看原件':'查看原件 '+(i+1),()=>openMemory(m.nodeId),'text-btn'));
      const conditions=p.conditions.filter(c=>c.key!==keyToOpen);
      if(conditions.length)source.append(hint('其他必要条件　'+conditions.map(c=>c.key+' = '+c.value).join(' · ')));
      layout.append(source);fieldPanel(data,update,v,keyToOpen,layout);
      body.replaceChildren(line(action('环境字段',()=>list(undefined,true)),action('查看完整经历',()=>detail(p.id),'text-btn')),layout);
      return;
    }
    body.replaceChildren(top(),text('strong',p.cues.join(' · ')||'待补充线索'),
      hint([label(p.kind),p.expired?'已过期':label(p.state),owner(p),when(p.createdAt)].join(' · ')),text('p',p.reason));
    for(const receipt of data.witnesses)body.append(action('查阅原任务和使用回执 · '+short(receipt),()=>{
      if($('usageDialog').open)dialog.close();
      return inspect(receipt);
    }));
    if(p.conditions.length)body.append(hint('适用条件　'+p.conditions.map(c=>c.key+'='+c.value).join(' · ')));
    if(openGraph&&data.enabled&&data.current&&p.state==='active'&&!p.expired)
      body.append(button('在图谱中查看经历',()=>openGraph({kind:'point',id:p.id})));
    if(p.expiresAt)body.append(hint('失效时间　'+when(p.expiresAt)));
    if(!data.current)body.append(hint('原件版本、分类或证据已经变化。核对当前原件后再决定是否重新建立入口。'));
    body.append(text('h3','引用的原件'));
    for(const m of data.members)body.append(line(action('查看原件',()=>openMemory(m.nodeId)),hint(label(m.role)+' · '+m.spaceId+' · '+m.memoryType)),
      text('p',m.quote?'原文依据　'+m.quote:m.preview));
    fieldPanel(data,update,v,keyToOpen);
    if(p.expired)body.append(hint('这段经历已过期。如仍适用，请核对当前原件后另行记录。'));
    if(data.enabled&&!p.expired&&(p.state==='stale'||p.state==='pending'&&data.current)){
      const rebind=p.state==='stale',ready=state.selected.size>0&&state.selected.size<=12;
      if(rebind)body.append(hint('请先在记忆库勾选同一归属的 1 至 12 份当前原件，再核对每份原件的作用。旧连接与权重不会转移。'));
      if(!rebind||ready){
        // Render and submit the very same controls. Recreating them at
        // confirmation would silently reset exceptions and conditions.
        const selected=rebind?selection(data.members):null,draft=fields(p);
        if(selected)body.append(selected.rows);
        body.append(draft.form,action(rebind?'用当前勾选的原件重新绑定':'确认依据并启用',async()=>{
          const members=selected?.members(),evidence=draft.data();
          if(members&&!await confirm('将入口绑定到当前勾选的 '+members.length+' 份原件。请确认它们仍能支持这些触发条件。'))return;
          if(v===version)await update({action:'review',...edit,decision:rebind?'rebind':'approve',members,...evidence});
        },'primary'));
      }
    }
    if(data.enabled&&p.state==='active'&&!p.expired&&data.current)connect(data,update);
    for(const e of data.links){
      const box=block(),other=e.src===id?e.dst:e.src;
      const review=decision=>update({action:'reviewLink',id:e.id,expected:e.revision,decision});
      const name=e.otherCue?Array.from(e.otherCue).slice(0,32).join('')+(Array.from(e.otherCue).length>32?'…':''):short(other);
      box.append(line(action((e.src===id?'去往 · ':'来自 · ')+name,()=>detail(other)),hint(label(e.relation)+' · '+label(e.state))),
        text('p',e.reason),hint('基础权重 '+e.prior+' · 当前有效反馈 '+e.votes+' 条'));
      if(e.conditions.length)box.append(hint(e.conditions.map(c=>c.key+'='+c.value).join(' · ')));
      if(data.enabled&&!p.expired&&e.state==='pending')box.append(action('核准这条连接',()=>review('approve')));
      if(e.state==='pending'||e.state==='active')box.append(action('停用这条连接',()=>review('retire'),'text-btn'));
      if(e.votes)box.append(action('撤销这条连接的全部反馈',async()=>{
        if(await confirm('将撤回这条单向连接的全部历史权重反馈，保留连接。',{danger:true,accept:'撤回反馈'})&&v===version)
          await update({action:'resetWeights',id:e.id,expected:e.revision,confirmed:true});
      },'text-btn'));
      body.append(box);
    }
    if(data.history?.length){
      const log=document.createElement('details');
      const actions={migration:'从整理前的经历迁移',source:'上游来源变化',original:'原件变更',membership:'分类变更',
        evidence:'关联依据变化',support:'上游原件变化',rebound:'已另建新经历'};
      log.append(text('summary','变更记录'),hint('经历 ID　'+p.id));
      for(const change of data.history)log.append(hint(when(change.at)+'　'+(actions[change.action]??label(change.action))));
      body.append(log);
    }
    const controls=line();
    if(p.state!=='retired')controls.append(action('停用经历',()=>update({action:'review',...edit,decision:'retire'})));
    controls.append(action('删除经历',async()=>{
      if(await confirm('这次经历及其连接和权重反馈将被删除。原件不受影响。',{danger:true,accept:'删除经历'})&&v===version)
        await update({action:'review',...edit,decision:'forget'});
    },'text-btn'));
    body.append(controls);
  }
  function connect(data,update){
    const p=data.point,v=version,box=document.createElement('details');
    box.append(text('summary','添加单向连接'),hint('从当前经历出发，指向选定的经历。反向需要单独确认。共享原件只提供候选。'));
    const other=input('输入触发线索或目标经历 ID'),relation=select(['recall','followup','revision','exception','counterexample'],'recall');
    const reason=area('','为什么这个任务会让你联想到目标经历？'),conditions=input('可选，例如 stage=review');
    const prior=input('初始强度','0.5');prior.type='number';prior.min='0.01';prior.max='1';prior.step='0.01';
    const target=block(),matches=text('div','','episode-list');
    let request=0;
    const preview=async id=>{
      const current=++request;
      const next=await send({action:'detail',id});
      if(v!==version||current!==request)return;
      const to=next.point;
      if(!next.current||to.state!=='active'||to.expired||to.id===p.id||to.domain.id!==p.domain.id||to.domain.kind!==p.domain.kind)
        throw Error('请选择同一归属、仍在有效期内的另一条已启用经历。');
      matches.replaceChildren();other.value=id;
      target.replaceChildren(text('strong',to.cues.join(' · ')),text('p',to.reason));
      if(to.conditions.length)target.append(hint('目标适用条件　'+to.conditions.map(c=>c.key+'='+c.value).join(' · ')));
      for(const m of next.members)target.append(text('p',m.preview),action('核对目标原件',()=>openMemory(m.nodeId)));
      target.append(action('确认建立单向连接',async()=>{
        if(other.value!==to.id)throw Error('请先重新核对目标经历。');
        if(!reason.value.trim())throw Error('请填写关联依据。');
        await update({action:'link',from:p.id,fromVersion:p.revision,to:to.id,toVersion:to.revision,relation:relation.value,
          prior:Number(prior.value),conditions:values(conditions.value),reason:reason.value.trim()});
      },'primary'));
    };
    for(const r of data.suggestions)box.append(action('共用 '+r.shared+' 份原件 · '+r.cues.join(' · ').slice(0,48),()=>preview(r.id)));
    const lookup=async before=>{
      const current=++request,query=other.value.trim()||undefined;
      const page=await send({action:'list',query,linkFrom:p.id,before,limit:8});
      if(v!==version||current!==request)return;
      if(!before&&page.items.length===1)return preview(page.items[0].id);
      const controls=page.items.map(t=>action((t.cues.join(' · ')||t.reason).slice(0,64)+' · '+short(t.id),()=>preview(t.id)));
      if(page.before)controls.push(action('下一页',()=>lookup(page.before)));
      if(before)controls.push(action('回到第一页',()=>lookup()));
      matches.replaceChildren(...controls.length?controls:[hint('同一归属下没有找到匹配的有效经历。')]);
    };
    const find=action('查找并核对',()=>lookup());
    other.oninput=()=>{++request;target.replaceChildren();matches.replaceChildren();hideError();};
    other.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();find.click();}};
    box.append(line(field('目标经历',other),find),matches,
      line(field('关联类型',relation),field('基础权重',prior)),field('条件',conditions),
      hint('只填必要条件，如 purpose=核对发布, stage=预发。缺一项或值不同都不会走这条连接。用途精确匹配时无需共同词汇。'),
      field('依据',reason),target);
    body.append(box);
  }
  async function choiceReplay(){
    const v=show('自动调权试算');hideError();
    const d=await send({action:'choiceReplay'});
    if(v!==version)return;
    const lead=text('div','','choice-summary');
    lead.append(text('strong','过去的取舍，能预测下次会用哪份原件吗？'),
      hint('仅在本机回放。不会改变搜索顺序、连接权重或记忆内容。'));
    body.replaceChildren(lead);
    if(!d.available){
      lead.append(hint('需要保留使用上下文、启用经历检索并允许至少一跳。'),action('查看设置',configure));
      return;
    }
    const scored=d.gains+d.losses,open=d.switched-scored;
    const stats=text('div','','choice-stats');
    for(const [key,n] of [['有明确取舍',d.choices],['试算会换序',d.switched],['从错到对',d.gains],['从对到错',d.losses]]){
      const item=text('div');item.append(hint(key),text('strong',String(n)));stats.append(item);
    }
    lead.append(stats,hint(scored?'在 '+d.choices+' 组明确取舍中，按原顺序猜中 '+d.baseline+' 组，试算猜中 '+d.predicted+' 组。只核对采用方向，任务是否成功还要另看。':
      '还没有既会换序、又有明确取舍的记录。暂时无法判断试算效果。'));
    if(open)lead.append(hint(open+' 组换序还缺少一致的结果，未计入对错。'));
    const notes=text('details','','choice-notes');
    notes.append(text('summary','这次看了哪些记录？'),
      hint('从最近 '+d.limit+' 条使用记录中找到 '+d.searches+' 次可见检索，含补读共 '+d.reads+' 张回执，其中 '+d.reported+' 张收到使用报告。'+d.directed+' 次检索经过连接。'),
      hint(d.paired+' 次有两条来自同一触发点的路径。跳过 '+d.protected+' 次失效或不宜比较的记录、'+d.manual+' 次已有人工判断的记录。另有 '+d.unidentified+' 次连接检索缺少任务、会话或运行标记。'),
      hint('按任务和路径对合并 '+d.retries+' 次重复，保留 '+d.tasks+' 组，其中 '+d.conflicts+' 组的判断互相矛盾。任务标记只能近似区分独立工作。'),
      hint('只看同一场景、先后都已完整交付的普通原件。一次明确采用、一次明确拒用才算一组取舍。未提及、部分完成或有内容问题的不计。无需补造拒用。'),
      hint('用此前最多 8 个任务试算。排在后面的原件至少两次胜出，净支持量达到 2 才尝试加权，影响低于半次人工确认。'+
        (d.halfLifeDays?'每 '+d.halfLifeDays+' 天支持量减半。':'目前未开启时间衰减。')+'有有效人工判断时整对退出试算。'));
    const check=text('details','','choice-notes');
    const x=d.check,reviewed=x.helpful+x.neutral+x.problem,links=x.usedHelped+x.usedHarmed+x.rejectedHelped+x.rejectedHarmed;
    check.append(text('summary','采用后真的有帮助吗？'+(x.problem?' · '+x.problem+' 次初评发现问题':'')),
      hint(x.adopted?'在 '+x.adopted+' 张有明确采用的回执中，'+reviewed+' 张有人工初评。'+x.helpful+' 次有帮助，'+x.neutral+' 次中性，'+x.problem+' 次发现问题。':'还没有明确记录采用的回执。'),
      hint('初评针对当时的整批结果。后续可能已经解决，点开原记录可核对最新状态。'),
      hint(links?'逐条对照有人工评价的连接。采用后，'+x.usedHelped+' 次确认连接有帮助，'+x.usedHarmed+' 次有干扰。拒用后，'+x.rejectedHelped+' 次有帮助，'+x.rejectedHarmed+' 次有干扰。':'还没有能和采用或拒用逐条对照的人工连接评价。'));
    for(const [i,example] of x.examples.entries()){
      const tag={problem:'采用过但初评有问题',usedHarmed:'采用了但连接有干扰',rejectedHelped:'拒用了但连接有帮助'}[example.kind];
      check.append(line(action('查看'+tag+' · '+(i+1),()=>inspect(example.receipt))));
    }
    body.append(check,notes);
    if(!d.tasks){
      const msg=!d.directed?'这批检索没有经过单向连接，无法判断哪条路径更适合。':
        !d.paired?'还没有在同一次检索和补读里找到两条可比较的普通路径。':'这批路径已有人判断或不符合试算条件。';
      body.append(hint(msg+' 可在「核对连接权重」查看单条路径。'));
    }else{
      body.append(text('h3','按任务核对'),hint('优先展示会换序的记录，最多 12 组。展开一项查看依据和当时的检索。'));
      const list=text('div','','episode-list');
      const fmt=n=>Number(n).toFixed(3);
      for(const [i,s] of d.samples.entries()){
        const item=text('details','','episode-block choice-case');
        const status=s.result==='unknown'?'未确认':s.result==='conflict'?'判断有冲突':
          s.changed?(s.result==='later'?'从错到对':'从对到错'):(s.result==='first'?'原先已猜中':'原先未猜中');
        const summary=text('summary',status+' · '+s.cue);
        item.append(summary,hint([when(s.opened),...s.situation.map(c=>
          (({__proto__:null,environment:'环境',purpose:'目的',constraints:'约束'})[c.key]||c.key)+' '+c.value)].join(' · ')));
        item.append(text('p','先看到「'+s.first+'」\n后看到「'+s.later+'」'));
        item.append(text('strong',s.changed?'试算会让后者优先':'试算保留原顺序'));
        item.append(hint('此前 '+s.earlier+' 次明确取舍中，'+s.wins+' 次采用后者，'+s.losses+' 次采用前者。后者权重 '+fmt(s.prior)+' → '+fmt(s.estimate)+'。'));
        if(s.result==='first'||s.result==='later')item.append(text('p','本次实际采用「'+(s.result==='later'?s.later:s.first)+'」。'));
        const links=line(action('查看检索与反馈',()=>inspect(s.root)));
        if(s.firstReceipt!==s.root)links.append(action('查看前者补读',()=>inspect(s.firstReceipt)));
        if(s.laterReceipt!==s.root&&s.laterReceipt!==s.firstReceipt)links.append(action('查看后者补读',()=>inspect(s.laterReceipt)));
        if(s.verifiedBy)links.append(action('查看后续取舍',()=>inspect(s.verifiedBy)));
        for(const [j,source] of s.sources.entries())links.append(action('此前采用记录 '+(j+1),()=>inspect(source),'text-btn'));
        item.append(links);item.open=i===0;list.append(item);
      }
      body.append(list);
    }
    body.append(line(action('重新试算',choiceReplay)));
  }
  function receipt(id,displayed=[],renderScene,entries=[],assumptions){
    const panel=block(),v=auth;
    const originals=new Map(entries.map(row=>[row.id,row]));
    panel.hidden=true;
    const refresh=async()=>{
      const data=await send({action:'receipt',recallId:id});
      if(v!==auth)return;
      panel.replaceChildren();
      if(assumptions){assumptions.hidden=true;assumptions.replaceChildren();}
      // The task header already presents the situation in plain language.
      const extra=data.situation?.filter(c=>!displayed.some(d=>c.key===d.key&&c.value===d.value));
      panel.hidden=!data.paths.length&&!data.points.length&&!data.parent&&!data.children?.length&&!data.groups?.length&&!extra?.length;
      if(panel.hidden)return;
      panel.append(text('h3','回忆依据与补读'));
      if(data.inherited){
        const {assumed,current}=data.inherited;
        const card=text('section','','usage-sample episode-path');
        card.setAttribute('aria-label','沿用的环境');
        card.append(text('strong','沿用的环境 · 当时未重新核实'),
          renderScene?renderScene(assumed):hint(assumed.map(c=>c.key+'='+c.value).join(' · ')),
          hint(current?'环境已变化时，可停止沿用。下一次搜索将等待新的现场信息。':'这组假设已停用或已被后来的记录替换。'));
        if(current)card.append(button('停止沿用这组环境',async()=>{
          if(!await confirm('停止该角色在这个检索范围内沿用整组环境假设。保留历史回执、记忆和连接权重。',{title:'停止沿用环境？',accept:'停止沿用'}))return;
          if(v!==auth||!panel.isConnected)return;
          await send({action:'forgetEnvironment',recallId:id,confirmed:true});
          await refresh();
        }));
        if(assumptions){assumptions.append(card);assumptions.hidden=false;}
        else panel.append(card);
      }
      if(extra?.length)panel.append(renderScene?renderScene(extra):hint(extra.map(c=>c.key+'='+c.value).join(' · ')));
      if(data.parent)panel.append(line(hint(label(data.method)),button('查看最初检索',()=>inspect(data.parent))));
      for(const [i,g] of (data.groups||[]).entries())
        panel.append(hint('第 '+(i+1)+' 组 · '+label(g.method)+' · '+g.nodeIds.map(short).join('、')));
      for(const x of data.children||[])panel.append(button('查看补读 · '+label(x.method)+' · '+short(x.id),()=>inspect(x.id)));
      for(const p of data.points)panel.append(button('复核经历 · '+label(p.state),()=>detail(p.id)));
      for(const p of data.paths){
        const original=originals.get(p.nodeId);
        const name=original?'第 '+original.position+' 条原件':'原件 '+short(p.nodeId);
        const item=text('section','','usage-sample episode-path');
        item.setAttribute('aria-label',name);
        panel.append(item);
        const links=line(text('strong',name));
        p.route.points.forEach((point,i)=>{
          if(i)links.append(text('span','→'));
          links.append(button(p.routeCues?.[i]||'查看经历 '+(i+1),()=>detail(point)));
        });
        item.append(links);
        if(p.route.interpreted)item.append(hint('检索时按已核准的别名匹配　'+
          Object.entries(p.route.interpreted).map(([a,b])=>a+' → '+b).join('、')+'。评估连接时请按原名重新检索。'));
        if(p.route.semantic)item.append(hint('由本地语义相似的经历线索触发，请核对原件及适用条件。'));
        if(p.route.assumed){
          item.append(hint('这次联想使用了环境假设。确认现场条件后重新检索，再评价连接。'));
          continue;
        }
        if(!p.valid){item.append(hint('这条历史路径已失效或已停用。'));continue;}
        if(original?.preview)item.append(text('p',original.preview,'usage-prompt'));
        if(openGraph)item.append(button('在图谱中查看路径',()=>openGraph({kind:'trace',recallId:id,nodeId:p.nodeId})));
        if(p.route.matchedConditions)item.append(hint('这条路径匹配了 '+p.route.matchedConditions+' 项不同的已核准条件。重复条件只计一次。'));
        if(p.reason){
          if(['used','rejected'].includes(original?.disposition)){
            const use=original.disposition==='used'?'Agent 已采用':'Agent 未采用';
            item.append(hint(use+(original.reason?' · '+original.reason:'')));
          }
          item.append(text('p','连接依据 · '+p.reason),hint('最后一条连接的基础权重 '+p.prior+' · 同场景当前权重 '+Number(p.weight).toFixed(3)));
          if(p.estimate){
            const x=p.estimate;
            item.append(hint((x.positive+x.negative?'同场景已有 '+x.positive+' 次确认有帮助，'+x.negative+' 次确认有干扰。':'同场景还没有判断。')+'未采用也可以不评。'),
              hint('这次若确认有帮助，权重预计为 '+x.helped.toFixed(3)+'。若确认有干扰，预计为 '+x.harmed.toFixed(3)+'。'));
          }
        }
        const rate=async vote=>{
          if(!await confirm('请确认这次实际任务中最后一条单向连接'+(vote==='helped'?'帮助找到了有用的原件。':'引入了干扰。')+'只调整同类任务的权重。'))return;
          if(v!==auth||!panel.isConnected)return;
          await send({action:'rate',recallId:id,nodeId:p.nodeId,vote,confirmed:true});await refresh();
        };
        if(p.decision)item.append(line(text('span',p.decision.vote===1?'已确认有帮助':'已确认有干扰'),button('撤回这次判断',async()=>{
          await send({action:'withdraw',voteId:p.decision.id});await refresh();
        })));
        else if(p.canVote)item.append(line(button('连接有帮助',()=>rate('helped')),button('连接有干扰',()=>rate('harmed'))));
        else if(p.reason&&!p.full)item.append(hint('当前仅交付了部分材料。请读到原件后再评价连接。'));
        else if(p.reason&&!p.independent)item.append(hint('当前任务参与提供了这次经历的依据，不能用于独立评价。'));
      }
    };
    void refresh().catch(()=>{if(v===auth){panel.hidden=false;panel.replaceChildren(hint('经历路径暂时无法读取。'));}});
    return panel;
  }
  function search(pages){
    const p=pages.at(-1),area=$('episodeSupplement');
    const stamp=++searchId;
    area.hidden=true;area.replaceChildren();
    if(!p?.supplementAvailable)return;
    area.hidden=false;
    const mode=select(['source','episode','next'],'episode');
    mode.add(new Option('按需选择','auto'),0);mode.value='auto';mode.setAttribute('aria-label','补读方法');
    const rows=text('div','','episode-list');
    const budget=input('512 至 2000000','2048');
    budget.type='number';budget.min='512';budget.max='2000000';budget.setAttribute('aria-label','补读字节上限');
    const groups=select(['1','2','3','4','5','6','7','8'],'1');
    groups.setAttribute('aria-label','最多补读组数');
    const get=button('补读一组',async()=>{
      const data=await api('./api/memory/supplement',{recallId:p.recallId,supplement:mode.value,contextBudgetBytes:Number(budget.value),maxGroups:Number(groups.value)});
      if(stamp!==searchId)return;
      if(!data.results.length){
        notice(data.requiredBytes?'需要至少 '+data.requiredBytes+' 字节才能完整阅读这组材料。':'本次预算内没有更多匹配内容，可以查阅原件或切换补读方式。');
        return;
      }
      const box=block();
      for(const entry of data.results){
        if(entry.episodeUse==='check_exception')box.append(text('strong','请核对例外和反例'));
        if(entry.episodeUse==='check_conditions')box.append(text('strong','请先核对适用条件'));
        for(const s of entry.evidence||[entry.content])box.append(text('p',s,'usage-record-text'));
        box.append(button('阅读原件',()=>openMemory(entry.id)));
      }
      box.append(line(button('反馈这次补读',()=>inspect(data.recallId)),hint('本次共 '+data.contextBudget.used+' 字节')));
      rows.append(box);
    });
    groups.onchange=()=>{get.textContent=groups.value==='1'?'补读一组':'按预算补读';};
    const options=text('details','');
    options.append(text('summary','还缺信息？补读原文或关联经历'),
      hint('保留上方结果，按需多读一组材料。不确定时可以直接使用默认设置。'),
      line(field('补读方法',mode),field('补读字节上限',budget),field('最多补读组数',groups),get),rows);
    area.append(options);
  }
  let proposal;
  function prepare(job,changed){
    const section=$('orgEpisodeFields'),option=$('suggestEpisodeOption');
    proposal=undefined;
    option.hidden=option.disabled=!job?.allowEpisodeSuggestions;
    section.hidden=true;section.replaceChildren();
    if(option.disabled)return;
    const form=fields(),kind=select(['experience','rule','skill','exception'],'experience');
    const refs=job.members.map((item,i)=>{
      const role=select(['material','trigger','condition','exception','counterexample'],'material');
      const quote=area('','从这份原件中复制一句可以唯一定位的原文');
      const row=block();
      row.append(line(text('strong','来源 '+(i+1)),field('本次作用',role)),field('原文依据',quote));
      return {row,id:item.membership.id,evidence:()=>({quote:quote.value.trim(),role:role.value})};
    });
    section.oninput=changed;
    section.append(hint('仅提议一件有依据的经历。提交后请在「使用反馈 → 经历与联想」核对条件和原件。'),
      field('本次用途',kind),form.form,...refs.map(r=>r.row));
    proposal={
      render:ids=>refs.forEach(r=>{r.row.hidden=!ids.includes(r.id);}),
      data:ids=>{
        if(!ids.length||ids.length>12)throw Error('请选择 1 至 12 份原件。');
        const evidence=ids.map(id=>refs.find(r=>r.id===id).evidence());
        if(evidence.some(e=>!e.quote))throw Error('请为每份原件填写原文依据。');
        return {use:kind.value,...form.data(),evidence};
      },
    };
  }
  function showProposal(ids){
    const on=!!proposal&&$('opKind').value==='suggest_episode';
    $('orgEpisodeFields').hidden=!on;
    if(on)proposal.render(ids);
  }
  function clear(){
    prepare();
    ++auth;++version;settings=undefined;hideError();
    if(dialog.open)dialog.close();
    body.replaceChildren();$('searchSituation').value='';$('searchTaskKey').value='';search([]);
  }
  searchId=0;
  dialog.addEventListener('close',()=>{if(!dialog.open){++version;body.replaceChildren();hideError();}});
  $('openEpisodes').onclick=()=>run(()=>list());
  $('tryChoiceReplay').onclick=()=>run(choiceReplay);
  $('recordEpisode').onclick=()=>run(record);
  $('resetOptions').addEventListener('click',()=>{$('searchSituation').value='';$('searchTaskKey').value='';});
  return {list,detail,clear,search,receipt,prepare,showProposal,proposal:ids=>proposal.data(ids),situation:()=>values($('searchSituation').value)};
};
