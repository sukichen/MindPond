import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
const code=source.slice(source.indexOf('function bindChatViewport('),source.indexOf('bindChatViewport(window,'));
function setup({visual=true,mobile=true}={}){
  const events=()=>({handlers:{},addEventListener(type,fn){(this.handlers[type]??=[]).push(fn);},emit(type){for(const fn of this.handlers[type]||[])fn();}});
  const props={};let frames=[],timers=[];
  const viewport=Object.assign(events(),{height:780,offsetTop:0,scale:1});
  const win=Object.assign(events(),{visualViewport:visual?viewport:null,innerHeight:780,requestAnimationFrame(fn){frames.push(fn);return frames.length;},setTimeout(fn){timers.push(fn);return timers.length;},clearTimeout(id){timers[id-1]=null;}});
  const doc=Object.assign(events(),{documentElement:{style:{setProperty(key,value){props[key]=value;}}}});
  const list=Object.assign(events(),{scrollHeight:2000,scrollTop:0,get clientHeight(){return parseInt(props['--app-height']||780)-200;}});
  const media=Object.assign(events(),{matches:mobile});
  vm.runInNewContext(code+';bindChatViewport(win,doc,list,media);',{win,doc,list,media});
  return {win,doc,viewport,list,props,flush(){const pending=frames;frames=[];pending.forEach(fn=>fn());},settle(){const pending=timers;timers=[];pending.forEach(fn=>fn?.());this.flush();}};
}
test('keyboard resize AND delayed Safari viewport pan retain visible chat bounds and latest messages',()=>{
  const s=setup();s.viewport.height=390;s.viewport.emit('resize');s.flush();
  assert.equal(s.props['--app-height'],'390px');
  s.viewport.offsetTop=220;s.viewport.emit('scroll');s.flush();
  assert.equal(s.props['--app-top'],'220px');
  assert.equal(s.list.scrollTop+s.list.clientHeight,s.list.scrollHeight);
  s.viewport.height=780;s.viewport.offsetTop=0;s.viewport.emit('resize');s.flush();
  assert.equal(s.props['--app-top'],'0px');assert.equal(s.props['--app-height'],'780px');
});
test('resizing does not jump a reader from older messages to the end',()=>{
  const s=setup();s.list.scrollTop=100;s.list.emit('scroll');s.viewport.height=400;s.viewport.emit('resize');s.flush();assert.equal(s.list.scrollTop,100);
});
test('focus settling catches late keyboard close even without a resize notification',()=>{
  const s=setup();s.doc.emit('focusin');s.viewport.height=400;s.viewport.offsetTop=180;s.settle();assert.equal(s.props['--app-top'],'180px');
  s.doc.emit('focusout');s.flush();s.viewport.height=780;s.viewport.offsetTop=0;s.settle();assert.equal(s.props['--app-height'],'780px');assert.equal(s.props['--app-top'],'0px');
});
test('pinch zoom is not reflowed and desktop does not inherit mobile pan',()=>{
  const s=setup();s.viewport.scale=2;s.viewport.height=390;s.viewport.offsetTop=120;s.viewport.emit('resize');s.flush();assert.equal(s.props['--app-height'],'780px');
  s.viewport.scale=1;s.viewport.emit('resize');s.flush();assert.equal(s.props['--app-height'],'390px');
  const d=setup({mobile:false});d.viewport.offsetTop=150;d.viewport.emit('scroll');d.flush();assert.equal(d.props['--app-top'],'0px');
});
test('older browsers fall back to window height',()=>{
  const s=setup({visual:false});s.win.innerHeight=420;s.win.emit('resize');s.flush();assert.equal(s.props['--app-height'],'420px');assert.equal(s.props['--app-top'],'0px');
});
