/* Operator-only graph. The network renderer continues to own the originals,
 * layout and activity stream. This view draws one supported relationship
 * (or one actual receipt) at a time and never creates a recall. */
'use strict';
window.MindPondEpisodeMap=function({$,state,api,text,nodeLabel,dimensionLabel,color,openPanel,refresh,read,navigate,filtered,fetchNode}){
  const map=$('episodeMap'),panel=$('episodeInfo'),caption=$('mapCaption'),count=$('episodeCount');
  const names={association:'关联依据',experience:'经历',work:'工作经历',rule:'规则',skill:'技能',exception:'例外',
    counterexample:'反例',trigger:'触发点',material:'材料',condition:'条件',recall:'联想',followup:'后续',revision:'修正',
    direct:'首次检索',expand:'手动补读',episode:'经历补读',source:'原文补读',next:'顺延补读',batch:'分组补读'};
  const label=x=>Object.hasOwn(names,x)?names[x]:x;
  const date=ts=>new Date(ts).toLocaleString('zh-CN',{hour12:false});
  const number=w=>Number(w.toFixed(3)).toString();
  const description=s=>text('p',s,'minor');
  const button=(name,click,cls)=>{
    const el=text('button',name,cls);
    el.type='button';el.onclick=click;return el;
  };
  let active=false,version=0,view={kind:'browse'},data,points=new Map(),roots=[],pages=[];
  const located=new Map(),originalFor=id=>located.get(id)||state.nodeById.get(id);
  let center,edgeId,selected,observer;
  function clear(){
    ++version;
    observer?.disconnect();observer=null;
    data=null;points.clear();located.clear();roots=[];
    map.replaceChildren();panel.replaceChildren();count.textContent='';
    $('weightLabel').textContent='有向联想';
    if(active)caption.textContent='点击圆点查看依据';
  }
  function switchMode(on){
    active=on;
    for(const el of [map,panel,$('episodeLegend'),$('reloadEpisodes')])el.hidden=!on;
    for(const el of [$('networkFooter'),$('graphInfo')])el.hidden=on;
    $('graphStage').inert=on;$('bubbles').inert=on;
    $('graphWorkspace').classList.toggle('show-episodes',on);
    $('episodeView').setAttribute('aria-pressed',String(on));
    $('networkView').setAttribute('aria-pressed',String(!on));
    caption.textContent=on?'点击圆点查看依据':'点击记忆查看原文与关联';
  }
  function reset(reconnect){
    clear();pages=[];view={kind:'browse'};center=edgeId=selected=null;
    $('episodeView').disabled=true;
    $('reloadEpisodes').disabled=true;
    if(reconnect)switchMode(false);
    if(active)count.textContent='正在读取图谱…';
  }
  function close(){
    if(active){
      reset(true);
      $('episodeView').disabled=state.loadingScope;
      $('networkView').focus({preventScroll:true});
    }
  }
  function open(next={kind:'browse'}){
    openPanel();switchMode(true);
    $('reloadEpisodes').disabled=false;
    pages=[];change(next);
  }
  function change(next){
    view=next;center=edgeId=selected=null;
    void load();
  }
  const title=id=>points.get(id)?.cues[0]||'经历';
  const showAll=()=>open();
  function feedback(){
    return button('查看任务与反馈',()=>navigate('usage',{kind:'feedback',recallId:view.recallId}),'ep-feedback');
  }
  function reportGap(){
    const line=text('div','','ep-gap');
    line.append(description('确认缺少原件或关联，且没有对应的检索回执时，可以单独记录。'),
      button('报告遗漏',()=>navigate('usage',{kind:'gap'})));
    return line;
  }
  function message(heading,note){
    const box=text('div','','ep-message');
    box.append(text('strong',heading),text('p',note));
    map.replaceChildren(box);count.textContent=heading;
  }
  function pageControls(){
    const bar=text('div','','ep-page');
    if(view.kind!=='browse'){
      bar.append(button('全部经历',showAll));
      if(view.kind==='trace')bar.append(feedback());
      else{
        bar.append(button('管理经历',()=>navigate('usage',{kind:'episode',id:view.id})));
        if(pages.length||data.afterLink){
          const nav=text('div','','ep-links-page');
          if(pages.length)nav.append(button('上一页联想',()=>change({...view,afterLink:pages.pop()})));
          nav.append(text('small','第 '+(pages.length+1)+' 页'));
          if(data.afterLink)nav.append(button('下一页联想',()=>{
            pages.push(view.afterLink);change({...view,afterLink:data.afterLink});
          }));
          bar.append(nav);
        }
      }
      return bar;
    }
    const search=text('form','','ep-find');
    const field=text('input');
    field.type='search';field.maxLength=128;field.placeholder='查找线索或依据';field.autocomplete='off';
    field.setAttribute('aria-label','查找当前图内经历的线索或依据');field.value=view.query||'';
    const find=text('button','查找');find.type='submit';
    search.append(field,find);
    search.onsubmit=e=>{e.preventDefault();open({kind:'browse',nodeId:view.nodeId,query:field.value.trim()||undefined});};
    bar.append(search);
    if(view.nodeId||view.query)bar.append(button('全部经历',showAll));
    if(pages.length)bar.append(button('上一页',()=>change({...view,before:pages.pop()})));
    if(data.before)bar.append(button('下一页',()=>{
      pages.push(view.before);change({...view,before:data.before});
    }));
    return bar;
  }
  function empty(){
    const enabled=data.enabled,trace=view.kind==='trace';
    const title=!enabled?'经历检索已关闭':trace?'当前无法还原这条路径':
      !state.nodes.length?'当前范围没有原件':view.nodeId?'这条记忆暂无可见经历':'当前范围没有可见经历';
    const note=!enabled?'可以在「使用反馈」的「经历与联想」中开启。':
      trace?'回执、版本或权限可能已变化，也可能有原件不在图内。请回到反馈核对。':
      '只展示所有原件都在图内且仍有效的经历。可清除筛选、扩大显示上限，或到记忆库选择原件记录经历。';
    message(title,note);
    const box=text('div','','ep-info');
    box.append(text('h2','经历关联'),pageControls(),description('一段经历可以连接多个原件。点击小圆点看线索，点击大圆点读原文。'));
    box.append(button(enabled?'前往记忆库':'前往经历设置',()=>navigate(enabled?'library':'usage',enabled?undefined:{kind:'settings'})));
    if(enabled&&!trace)box.append(reportGap());
    panel.replaceChildren(box);
  }
  async function load(again=false){
    if(!active)return;
    clear();
    const ticket=version;
    count.textContent='读取经历中…';
    try{
      if(again){
        pages=[];
        if(view.kind==='point')view={...view,afterLink:undefined};
        if(view.kind==='browse')view={...view,before:undefined};
        await refresh();return;
      }
      const pin=state.nodes.filter(n=>n.updatedAt>0).slice(0,2000).map(({id,updatedAt})=>({id,updatedAt}));
      // An explicit jump may land on an old receipt. Locate its exact
      // originals only in an unfiltered graph and read bodies on demand.
      const locate=view.kind==='browse'||filtered()?undefined:$('events').checked?'withEvents':'memories';
      const result=await api('./api/memory/episodes',{action:'graph',window:pin,view:{...view,locate},
        spaceId:$('space').value||undefined,memoryType:$('type').value||undefined});
      if(ticket!==version||!active)return;
      data=result;
      for(const n of data.located||[])located.set(n.id,{...n,content:n.title,stub:true});
      points=new Map(data.points.map(p=>[p.id,p]));
      roots=data.roots;
      if(!roots.length){empty();return;}
      if(!roots.includes(center))center=roots[0];
      if(!data.links.some(e=>e.id===edgeId))edgeId=null;
      const {ids,edges}=current();
      if(!ids.some(id=>id===selected||points.get(id).members.some(m=>m.nodeId===selected))
        &&!edges.some(e=>e.id===selected))selected=data.trace?edges.at(-1)?.id||center:null;
      render();
    }catch(e){
      if(ticket!==version||!active)return;
      clear();
      message('经历暂未载入',e.auth?'请在筛选中重新登录。':e.message);
      panel.append(button('重新加载',()=>load(true)),button('返回记忆网络',close));
    }
  }
  function current(){
    if(data.trace)return {ids:data.roots,edges:data.links};
    const links=data.links.filter(e=>e.src===center||e.dst===center);
    const edge=links.find(e=>e.id===edgeId)||links.find(e=>e.src===center)||links[0];
    return {ids:edge?[edge.src,edge.dst]:[center],edges:edge?[edge]:[],links};
  }
  function select(id,expand=true){
    selected=id;
    if(expand)openPanel();
    details();
    for(const b of map.querySelectorAll('button[data-item]'))b.setAttribute('aria-pressed',String(b.dataset.item===id));
    panel.scrollTop=0;
  }
  async function loadOriginal(stub,body){
    const ticket=version;
    const current=()=>ticket===version&&active&&selected===stub.id&&body.isConnected;
    try{
      const node=await fetchNode(stub.id);
      if(!current())return;
      if(!node||node.updatedAt!==stub.updatedAt){
        body.textContent='原件版本已变化，请刷新图谱后重新核对。';return;
      }
      located.set(node.id,node);
      details();
    }catch{
      if(current())body.textContent='当前无法打开这份原件，请刷新并核对权限。';
    }
  }
  $('episodeView').onclick=()=>{if(!active)open();else openPanel();};
  $('networkView').onclick=close;
  $('reloadEpisodes').onclick=()=>load(true);
  $('episodeView').disabled=true;
  function snapshot(){
    $('episodeView').disabled=false;
    $('reloadEpisodes').disabled=false;
    if(active)void load();
  }

  function picker(heading,items,value,onChange){
    const field=text('label',heading,'ep-picker'),list=text('select');
    // The same cue can be shared by different experiences. Offer a short
    // differentiator instead of a list of indistinguishable names or UUIDs.
    for(const [index,[id,name,hint]] of items.entries()){
      const same=items.some(([other,title])=>other!==id&&title===name);
      list.add(new Option(same?(index+1)+' · '+name+' · '+hint.slice(0,36):name,id));
    }
    list.value=value;list.title=list.selectedOptions[0]?.text||'';
    list.onchange=()=>{onChange(list.value);panel.querySelector('.ep-picker select')?.focus({preventScroll:true});};
    field.append(list);return field;
  }
  function conditions(facts){
    const box=text('div','','ep-facts');
    const fields=new Map([['purpose','目标'],['problem','问题'],['constraint','约束'],['environment','环境']]);
    for(const {key,value} of facts){
      const pair=text('span');
      pair.title=key;
      pair.append(text('b',fields.get(key)||key),document.createTextNode(value));box.append(pair);
    }
    if(!facts.length)box.append(description('没有额外的场景条件'));
    return box;
  }
  function linkInfo(box,edge){
    const section=text('section','','ep-explain');
    const head=text('h3','联想依据 · '+label(edge.relation));
    const line=text('div','','ep-direction');
    line.append(button(title(edge.src),()=>select(edge.src)),text('b','→'),button(title(edge.dst),()=>select(edge.dst)));
    section.append(head,line,text('p',edge.reason),conditions(edge.conditions));
    const weights=text('div','','ep-weights');
    for(const [name,value] of [['初始权重',edge.prior],['同场景当前权重',edge.currentWeight]]){
      if(value===undefined)continue;
      const row=text('span',name);row.append(text('b',number(value)));weights.append(row);
    }
    section.append(weights,description(edge.currentWeight===undefined?
      '任务条件会影响这条联想能否触发。打开实际回执，才能核对该场景的权重。':
      '当前权重按同场景的有效人工评价计算。单次未采用不会自动降权。'));
    box.append(section);
  }
  function details(){
    const {ids,edges,links}=current();
    const box=text('div','','ep-info'),head=text('div','','heading');
    head.append(text('h2',data.trace?'召回路径':view.nodeId?'这条记忆的经历':'经历关联'));
    if(!data.trace&&roots.length>1)head.append(text('small','本页 '+roots.length+' 段'));
    box.append(head,pageControls());
    if(data.trace){
      const r=data.trace;
      box.append(description(date(r.at)+' · '+label(r.method)+' · '+(r.full?'送达全文':'送达部分内容')),
        text('p','当时的路径强度 '+number(r.strength)+' · 匹配 '+r.matchedConditions+' 项条件','ep-score'));
    }else{
      if(roots.length>1)box.append(picker('经历',roots.map(id=>[id,title(id),points.get(id).reason]),center,id=>{
        center=id;edgeId=selected=null;render();
      }));
      if(links.length>1)box.append(picker('方向',links.map(l=>[l.id,
        (l.src===center?'→ ':'← ')+title(l.src===center?l.dst:l.src)+' · '+label(l.relation),l.reason]),edges[0].id,id=>{
        edgeId=id;selected=id;render();
      }));
      if(data.limited&&view.kind==='browse')box.append(description('本页仅绘制最近的部分联想。聚焦一段经历可以逐页查看。'));
      if(!data.hops)box.append(description('已关闭跨经历检索。图中箭头只表示已保存的关系。'));
    }
    if(located.size)box.append(description('已定位当前窗口以外的 '+located.size+' 份原件。'));
    const original=originalFor(selected);
    if(original){
      const sub=text('div','','ep-original');
      sub.append(button('返回路径',()=>select(center),'ep-back'),
        text('h3','原件 · '+dimensionLabel(original.dimension)),
        description([state.ownerLabels.get(original.owner?.kind==='user'?'user':original.owner?.kind+':'+original.owner?.id),
          '更新于 '+date(original.updatedAt)].filter(Boolean).join(' · ')));
      if(original.stub){
        const body=description('正在核对原件…');
        sub.append(body);void loadOriginal(original,body);
      }else sub.append(window.MindPondUI.markdown(original.content||'无可用正文'),button('在记忆网络中查看',()=>read(original.id)));
      box.append(sub);
    }else{
      const edge=edges.find(e=>e.id===selected);
      if(edge)linkInfo(box,edge);
      const p=points.get(selected)||points.get(edge?.dst||center);
      const group=text('section','','ep-point-info');
      group.append(text('small',(p.id===ids[0]?'入口':'关联')+' · '+label(p.kind)),
        text('h3',p.cues[0]),text('p',p.reason));
      if(p.cues.length>1)group.append(description('其他线索　'+p.cues.slice(1).join('、')));
      if(p.expiresAt)group.append(description('有效至 '+date(p.expiresAt)));
      group.append(conditions(p.conditions));
      const originals=text('div','','ep-originals');
      originals.append(text('h4','关联原件 · '+p.members.length));
      for(const m of p.members){
        const original=originalFor(m.nodeId);
        const item=button('',()=>select(m.nodeId));
        const name=text('span',nodeLabel(original));
        name.append(text('small',m.spaceId+' / '+dimensionLabel(m.memoryType)));
        item.append(text('b',label(m.role)),name);
        item.title=m.spaceId+' / '+m.memoryType+' · '+nodeLabel(original);
        originals.append(item);
      }
      group.append(originals);
      const actions=text('div','','ep-actions');
      if(p.id!==center||data.trace||data.limited&&view.kind==='browse')actions.append(button('聚焦这段经历',()=>open({kind:'point',id:p.id})));
      if(view.kind!=='point'||p.id!==view.id)actions.append(button('查看与复核',()=>navigate('usage',{kind:'episode',id:p.id})));
      group.append(actions);box.append(group);
      for(const e of edges)if(e.id!==selected)linkInfo(box,e);
      if(!edges.length)box.append(description(data.trace?'这次由线索直接找回原件。':'当前图内未显示其他有向联想。'));
      if(!data.trace)box.append(reportGap());
    }
    panel.replaceChildren(box);
  }
  function memberNode(source,position){
    const {id,roles}=source,original=originalFor(id);
    const name=nodeLabel(original),b=button('',()=>select(id),'ep-source');
    if(located.has(id))b.dataset.outside='true';
    b.style.setProperty('--tone',color(original));
    b.title=name;b.dataset.item=id;
    const orb=text('i',String(position),'ep-orb');
    const words=text('span','','ep-name');
    words.append(text('b',[...roles].map(label).join(' / ')+(id===data.trace?.nodeId?' · 本次返回':'')),text('span',name));
    b.append(orb,words);
    if(id===data.trace?.nodeId)b.classList.add('returned');
    return b;
  }
  function cueNode(id){
    const p=points.get(id),b=button('',()=>select(id),'ep-hub');
    b.title=title(id);b.dataset.item=id;
    b.append(text('i','','ep-orb'),text('span',p.cues[0],'ep-name'),
      text('small',label(p.kind)+(p.conditions.length?' · '+p.conditions.length+' 项条件':'')));
    return b;
  }

  function render(){
    const {ids,edges}=current();
    observer?.disconnect();
    const plot=text('div','','ep-network');
    plot.style.setProperty('--stops',String(ids.length));
    const hubs=ids.map(cueNode),sources=new Map(),connectors=[];
    // One original can support two points with different roles. It still
    // has one large dot. Role-by-role details live on each point.
    for(const [i,id] of ids.entries()){
      for(const m of points.get(id).members){
        if(!sources.has(m.nodeId))sources.set(m.nodeId,{id:m.nodeId,roles:new Set(),at:[]});
        const source=sources.get(m.nodeId);
        source.roles.add(m.role);source.at.push(i);
      }
    }
    let position=0;
    for(const [i,hub] of hubs.entries()){
      const up=text('div','','ep-pins ep-up'),down=text('div','','ep-pins ep-down');
      const column=i+1;
      for(const el of [hub,up,down]){
        el.style.setProperty('--column',String(column));
        el.style.setProperty('--row',String(i*2+1));
      }
      let j=0;
      for(const source of sources.values()){
        if(source.at[0]!==i)continue;
        const b=memberNode(source,++position);
        ((j+i)%2?down:up).append(b);j++;
        for(const k of source.at)connectors.push({from:hubs[k],to:b});
      }
      const pins=text('div','','ep-pins-wrap');
      pins.style.setProperty('--row',String(i*2+1));pins.append(up,down);
      plot.append(hub,pins);
    }
    for(const [i,e] of edges.entries()){
      const name=label(e.relation)+' · '+number(e.currentWeight??e.prior);
      const tag=button(name,()=>select(e.id),'ep-arrow');
      tag.title=name+'　'+e.reason;
      tag.dataset.item=e.id;
      tag.setAttribute('aria-label',title(e.src)+' 指向 '+title(e.dst)+'，'+name+'，查看依据');
      plot.append(tag);
      connectors.push({from:hubs[i],to:hubs[i+1],tag});
    }
    const NS='http://www.w3.org/2000/svg';
    const lines=document.createElementNS(NS,'svg');
    lines.setAttribute('aria-hidden','true');plot.prepend(lines);
    map.replaceChildren(plot);
    const wire=(d,cls)=>{
      const path=document.createElementNS(NS,'path');
      path.setAttribute('d',d);path.setAttribute('class',cls);lines.append(path);
    };
    function draw(){
      if(!plot.isConnected||!plot.clientWidth)return;
      const vertical=plot.clientWidth<Math.max(510,ids.length*224);
      plot.classList.toggle('ep-vertical',vertical);
      const rect=plot.getBoundingClientRect();
      const pos=el=>{
        const r=el.querySelector('.ep-orb').getBoundingClientRect();
        return [r.left+r.width/2-rect.left,r.top+r.height/2-rect.top];
      };
      // DOM buttons are the interactive graph. SVG is decorative and
      // follows the actual, responsive layout, including font changes.
      const paths=connectors.map(c=>[...pos(c.from),...pos(c.to),c.tag]);
      lines.replaceChildren();
      for(const [x,y,u,v,tag] of paths){
        const mx=(x+u)/2,my=(y+v)/2;
        if(tag){
          wire(`M${x} ${y} L${u} ${v}`,'ep-vector');
          const tip=vertical?`M${u-5} ${v-28} l5 9 5 -9`:`M${u-31} ${v-5} l9 5 -9 5`;
          wire(tip,'ep-tip');
          tag.style.left=(vertical?mx+58:mx)+'px';tag.style.top=my+'px';
        }else{
          wire(vertical?`M${x} ${y} C${mx} ${y} ${mx} ${v} ${u} ${v}`:
            `M${x} ${y} C${x} ${my} ${u} ${my} ${u} ${v}`,'ep-thread');
        }
      }
    }
    draw();
    observer=new ResizeObserver(draw);observer.observe(plot);
    for(const b of plot.querySelectorAll('.ep-source,.ep-hub'))observer.observe(b);
    map.scrollTop=0;
    count.textContent=sources.size+' 份原件 · '+ids.length+' 段经历';
    if(edges.length)$('weightLabel').textContent=data.trace?'同场景当前权重':'初始权重';
    caption.textContent=data.trace?'实际召回 · 同场景当前权重':edges.length?'方向与初始权重':'点击原件或经历查看依据';
    select(selected||center,false);
  }
  return {open,close,snapshot,reset,get active(){return active;}};
};
