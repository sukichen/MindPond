/* The URL owns the open chapter, so help links also work offline and behind a proxy. */
(() => {
  'use strict';
  const get=id=>document.getElementById(id);
  const index=get('guideIndex'), query=get('guideQuery'), nav=get('guideTopics');
  const small=matchMedia('(max-width:1020px)');
  const topics=new Map([...nav.querySelectorAll('[data-topic]')].map(link=>{
    const id=link.dataset.topic, section=get(id);
    return [id,{link,section,title:section.querySelector('h1'),text:section.textContent.replace(/\s+/g,'').toLowerCase()}];
  }));
  const matches=()=>[...topics.values()].filter(t=>!t.link.hidden);
  function search(){
    const terms=query.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
    for(const t of topics.values())t.link.hidden=!terms.every(term=>t.text.includes(term));
    for(const section of nav.querySelectorAll('section'))section.hidden=!section.querySelector('a:not([hidden])');
    get('guideEmpty').hidden=matches().length>0;
    nav.scrollTop=0;
  }
  function show(focus=true){
    const id=location.hash.slice(1);
    const current=topics.get(id)??topics.get('start');
    if(query.value){query.value='';search();}
    for(const t of topics.values()){
      t.section.hidden=t!==current;
      if(t===current)t.link.setAttribute('aria-current','location');
      else t.link.removeAttribute('aria-current');
    }
    document.title=current.title.textContent+' · MindPond 使用说明';
    get('currentTopic').textContent=current.title.textContent;
    index.open=!small.matches;
    document.querySelector('.guide-main').scrollTop=0;
    if(focus)current.title.focus({preventScroll:true});
    if(index.open)current.link.scrollIntoView({block:'nearest'});
  }
  query.addEventListener('input',search);
  query.addEventListener('keydown',event=>{
    if(event.isComposing)return;
    if(event.key==='Enter'){event.preventDefault();matches()[0]?.link.click();}
    if(event.key==='ArrowDown')matches()[0]?.link.focus();
    if(event.key==='Escape'&&!query.value&&small.matches){
      index.open=false;index.querySelector('summary').focus();
    }
  });
  small.addEventListener('change',()=>{index.open=!small.matches;});
  document.querySelector('.guide-main').addEventListener('click',event=>{
    const link=event.target.closest('a[href^="#"]');
    if(!link||event.button!==0||event.ctrlKey||event.shiftKey||event.altKey||event.metaKey||!topics.has(link.hash.slice(1)))return;
    event.preventDefault();
    if(link.hash!==location.hash)history.pushState(null,'',link.hash);
    show();
  });
  window.addEventListener('hashchange',()=>show());
  show(false);

  const image=get('shotFull'), dialog=get('shotDialog'), viewport=get('shotViewport');
  const size=get('shotSize');
  function setNative(on){
    viewport.classList.toggle('is-native',on);
    size.querySelector('span').textContent=on?'适合窗口':'原图大小';
    size.setAttribute('aria-pressed',String(on));
    viewport.scrollTo(0,0);
  }
  document.addEventListener('click',event=>{
    const button=event.target.closest('[data-zoom]');
    if(!button)return;
    const preview=button.querySelector('img');
    image.src=preview.src;
    image.alt=preview.alt;
    get('zoomTitle').textContent=button.closest('article').querySelector('h3').textContent;
    setNative(false);
    dialog.showModal();
    get('shotClose').focus();
  });
  size.addEventListener('click',()=>setNative(!viewport.classList.contains('is-native')));
  get('shotClose').onclick=()=>dialog.close();
  dialog.addEventListener('click',event=>{
    if(event.target!==dialog)return;
    const r=dialog.getBoundingClientRect();
    if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)dialog.close();
  });
  dialog.addEventListener('close',()=>{if(!dialog.open)image.removeAttribute('src');});

  for(const button of document.querySelectorAll('[data-copy]')){
    button.onclick=async()=>{
      const source=get(button.dataset.copy);
      let message='已复制，可以粘贴到对应聊天。';
      try{
        await navigator.clipboard.writeText(source.textContent.trim());
      }catch{
        const range=document.createRange(), selection=window.getSelection();
        range.selectNodeContents(source);
        selection.removeAllRanges();selection.addRange(range);
        message='已选中示例。请长按复制，或按 Ctrl / ⌘ + C。';
      }
      window.MindPondWorkspace.announce(get('copyStatus'),message);
    };
  }
})();
