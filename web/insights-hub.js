window.MindPondInsights=(()=>{
  const panes=[['生产表现','MindPondPerformance'],['记忆复盘','MindPondKnowledge'],['知识与效果','MindPondKnowledge'],
    ['对照实验','MindPondExperiments'],['岗位与迁移','MindPondMembership']];
  const content=document.getElementById('insightContent'),nav=document.getElementById('insightPanes');
  const refresh=document.getElementById('refreshInsights');
  let selected=0,mounted=false;
  function reset(){
    mounted=false;selected=0;nav.replaceChildren();content.replaceChildren();refresh.onclick=null;
  }
  function mount(api,context){
    if(mounted)return;
    mounted=true;
    async function show(index,task){
      selected=index;
      // Performance and knowledge each refresh their current filters in place.
      refresh.hidden=index<3;
      [...nav.children].forEach((button,i)=>button.setAttribute('aria-pressed',String(i===index)));
      const pane=document.createElement('div');
      pane.dataset.insight=panes[index][1];
      const heading=document.createElement('h2');
      heading.className='sr-only';
      heading.textContent=panes[index][0];
      content.replaceChildren(heading,pane);
      try{await window[panes[index][1]].mount(pane,api,{...context,
        activity:index===1,task,openActivity:filter=>show(1,filter)});}
      catch(error){pane.textContent=error.message;if(pane.isConnected)refresh.hidden=false;}
    }
    panes.forEach(([title],i)=>{
      const b=document.createElement('button');b.type='button';b.textContent=title;
      b.onclick=()=>show(i);nav.append(b);
    });
    refresh.onclick=()=>show(selected);void show(selected);
  }
  return {mount,reset};
})();
