/* Human-only knowledge panel. Use text nodes even for material from a trusted role. */
window.MindPondKnowledge=(()=>{
  const kinds={hint:'短提示',skill:'技能',knowledge:'原理与知识',memory:'记忆',native:'原生记忆',script:'脚本',prompt:'提示词',rule:'守则',case:'样例'};
  const scopes={role:'角色',office:'办公室',project:'项目',shared:'共享'};
  const stages={presented:'已展示',selected:'候选提示',delivered:'宿主报告送达',expanded:'展开',used:'报告采用',rejected:'报告拒绝',
    recalled:'已召回',unassessed:'未评价',verified:'用户核对'};
  const {node} = window.MindPondUI;
  async function mount(container,api){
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
    async function effects(valid,space,roleId){
      const data=await call('effects',{space,roleId});if(!valid())return;
      const who=select('筛选角色',[['','全部角色'],...roles()]);who.value=roleId??'';
      const scenarios=[...new Set(data.records.map(r=>JSON.parse(r.classification||'{}').workType).filter(Boolean))];
      const scene=select('任务类型',[['','全部类型'],...scenarios.map(name=>[name,name])]);
      const versions=new Map(data.records.map(r=>[r.id+'@'+r.sha256,(r.title||'来源不可复现').slice(0,36)+' · v'+r.version+' · '+r.sha256.slice(0,8)]));
      const version=select('资产版本',[['','全部版本'],...versions]);
      const results=node('div');
      main.replaceChildren(row(who,scene,version,button('返回',v=>load(v,space))),
        node('p','当前深度记录窗口内最近 200 条。按任务和版本去重。未记录的环节为未知。拒绝与失败可用于排查，不能单靠这些记录判定因果。'),results);
      who.onchange=()=>run(v=>effects(v,space,who.value||undefined));
      function draw(){
        const groups=new Map();
        let bytes=0;
        for(const item of data.records){
          if(scene.value&&JSON.parse(item.classification||'{}').workType!==scene.value)continue;
          if(version.value&&item.id+'@'+item.sha256!==version.value)continue;
          if(item.stage==='delivered')bytes+=item.bytes||0;
          const key=JSON.stringify([item.roleId,item.uid,item.id,item.version,item.sha256]);
          if(!groups.has(key))groups.set(key,{item,stages:new Set()});
          groups.get(key).stages.add(item.stage);
        }
        const count=stage=>[...groups.values()].filter(g=>g.stages.has(stage)).length;
        results.replaceChildren();
        if(!groups.size)results.append(node('p','尚无满足当前权限与记录条件的样本。'));
        else results.append(card(node('strong','任务与版本组合 '+groups.size+' · 有人工核对 '+count('verified')+' · 主动拒绝 '+count('rejected')),
          node('p','短提示入选 '+count('selected')+' · 宿主回报送达 '+count('delivered')+' · 累计提示正文 '+bytes+' 字节'),
          node('small','字节数仅为提示正文大小，不折算成模型计费 Token。')));
        for(const {item,stages:seen} of groups.values()){
          const title=item.reproducible?item.title:'来源版本不可复现';
          const box=card(node('strong',title+' · v'+item.version),
            node('p',(roles().find(([id])=>id===item.roleId)?.[1]??'')+' · '+item.uid),
            node('p',[...seen].map(k=>stages[k]??k).join(' · ')+(item.kind==='hint'&&item.bytes?' · 提示 '+item.bytes+' 字节':'')),
            node('small',Object.values(JSON.parse(item.classification||'{}')).join(' / ')+' · '+({accept:'通过',revise:'返工',reject:'拒绝'})[item.verdict]));
          if(!item.verdict||item.verdict==='unknown')box.lastChild.textContent='任务结果未验证';
          if(item.reproducible&&!seen.has('verified'))box.append(button('我已核对实际用途',async v=>{
            await call('verify',{space,id:item.id,uid:item.uid,roleId:item.roleId,version:item.version,fingerprint:item.sha256});
            if(v())await effects(v,space,roleId);
          }));
          results.append(box);
        }
      }
      scene.onchange=version.onchange=draw;draw();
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
