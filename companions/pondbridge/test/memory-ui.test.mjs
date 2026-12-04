import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {bindMemory} from '../public/memory.js';
// A small DOM/controller fixture, not a browser or visual/iOS acceptance test.
class Element{
  constructor(tag='div'){this.tagName=tag.toUpperCase();this.children=[];this.events=new Map();this.disabled=false;this.hidden=false;this.value='';this.className='';this.isConnected=true;this.text='';}
  append(...nodes){for(const n of nodes){n.isConnected=true;this.children.push(n);}}
  replaceChildren(...nodes){for(const n of this.children)n.isConnected=false;this.children=[];this.append(...nodes);}
  set textContent(value){this.text=String(value);this.replaceChildren();}
  get textContent(){return this.text+this.children.map(n=>n.textContent).join('');}
  get childNodes(){return this.children;}
  add(node){this.append(node);}
  addEventListener(type,fn){if(!this.events.has(type))this.events.set(type,[]);this.events.get(type).push(fn);}
  async fire(type){for(const fn of this.events.get(type)||[])await fn({preventDefault(){},isComposing:false,key:''});}
  querySelectorAll(selector){const selectors=selector.split(','),matches=n=>selectors.some(s=>s.startsWith('.')?n.className.split(' ').includes(s.slice(1)):n.tagName.toLowerCase()===s);return this.children.flatMap(n=>[...(matches(n)?[n]:[]),...n.querySelectorAll(selector)]);}
  querySelector(selector){return this.querySelectorAll(selector)[0]||null;}
  showModal(){this.open=true;}
  close(){this.open=false;void this.fire('close');}
  focus(){}
  scrollIntoView(){}
}
function fixture(t){
  const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8'),nodes=new Map();
  for(const match of html.matchAll(/<([a-z][a-z0-9]*)\b[^>]*\bid="([^"]+)"[^>]*>/g)){const n=new Element(match[1]);n.hidden=/\shidden(?:\s|>)/.test(match[0]);nodes.set(match[2],n);}
  const document={createElement:tag=>new Element(tag),getElementById:id=>nodes.get(id)},$=id=>{assert.ok(nodes.has(id),id);return nodes.get(id);};
  $('memory-dialog').append(...[...nodes].filter(([id])=>id.startsWith('memory-')&&id!=='memory-dialog').map(([,node])=>node));
  const originalFetch=globalThis.fetch,originalOption=globalThis.Option;globalThis.Option=class extends Element{constructor(text,value){super('option');this.textContent=text;this.value=value;}};
  const requests=[],records=new Map([['role-a',[{id:'own',content:'old fact',updatedAt:10,editable:true,owner:{kind:'agent',id:'mp-role-a'}}]]]);let refreshes=0;
  globalThis.fetch=async(url,options={})=>{
    const u=new URL(url,'http://fixture/'),body=options.body?JSON.parse(options.body):null;requests.push({url:u,body});let data;
    const role=body?.roleId||u.searchParams.get('roleId')||'human',list=records.get(role)||[];
    if(u.pathname==='/api/memory/list')data={memories:list,total:list.length,nextOffset:null};
    else if(u.pathname==='/api/memory/get')data=list.find(n=>n.id===u.searchParams.get('id'));
    else if(u.pathname==='/api/memory/suggestions')data={suggestions:[]};
    else if(u.pathname==='/api/memory/change'){
      if(body.action==='save'){list.push({id:'new',content:body.content,updatedAt:20,editable:true});records.set(role,list);data={saved:true,id:'new'};}
      else{const n=list.find(n=>n.id===body.id);assert.equal(body.expectedUpdatedAt,n.updatedAt);n.content=body.content;n.updatedAt++;data={updated:true,id:n.id};}
    }else if(u.pathname==='/api/roles/memories')data={results:[{id:'source',content:'old homework'}]};
    else if(u.pathname==='/api/memory/inherit'){data={assigned:1,independentCopies:true};}
    else if(u.pathname==='/api/memory/receipt')data={records:[{id:'own',content:'<script>untrusted()</script>',changed:true}],notice:'provided does not mean used'};
    else throw Error('Unexpected URL '+url);
    return new Response(JSON.stringify(data),{status:data?200:404,headers:{'Content-Type':'application/json'}});
  };
  t.after(()=>{globalThis.fetch=originalFetch;globalThis.Option=originalOption;});
  const state={id:'web:owner',role:{id:'role-a'},roles:[{id:'role-a',name:'作业助手',status:'active'},{id:'paused',name:'暂停角色',status:'paused'}]},panel=bindMemory({document,getState:()=>state,refresh:async()=>{refreshes++;},closeConsole(){}});
  return {document,$,panel,requests,records,refreshes:()=>refreshes};
}
async function settled(){for(let i=0;i<8;i++)await new Promise(resolve=>setImmediate(resolve));}
test('existing-role memory entry opens, edits with current version, saves new facts and inherits without switching the chat role',async t=>{
  const f=fixture(t);await f.$('memory-open').fire('click');await settled();assert.equal(f.$('memory-dialog').open,true);assert.equal(f.$('memory-target').value,'role-a');assert.equal(f.$('memory-records').children.length,1);
  const open=f.$('memory-records').querySelector('button');await open.fire('click');assert.equal(f.$('memory-content').value,'old fact',JSON.stringify({status:f.$('memory-manage-status').textContent,requests:f.requests.map(r=>r.url.href)}));f.$('memory-content').value='corrected fact';await f.$('memory-content').fire('input');await f.$('memory-save').fire('click');
  const correction=f.requests.find(r=>r.body?.action==='update');assert.equal(correction.body.roleId,'role-a');assert.equal(correction.body.expectedUpdatedAt,10);assert.equal(f.records.get('role-a')[0].content,'corrected fact');assert.match(f.$('memory-manage-status').textContent,/已更正/);
  await f.$('memory-new').fire('click');f.$('memory-content').value='new fact';await f.$('memory-save').fire('click');assert.equal(f.records.get('role-a').length,2);assert.match(f.$('memory-manage-status').textContent,/已保存/);
  f.$('memory-inherit-query').value='作业';await f.$('memory-inherit-search').fire('click');const checkbox=f.$('memory-inherit-results').querySelector('input');checkbox.checked=true;await checkbox.fire('change');await f.$('memory-inherit-save').fire('click');
  assert.equal(f.requests.find(r=>r.url.pathname==='/api/memory/inherit').body.roleId,'role-a');assert.match(f.$('memory-manage-status').textContent,/独立副本/);assert.equal(f.refreshes(),3);assert.equal(f.$('memory-next').disabled,true);
  f.panel.open('paused');await settled();assert.equal(f.$('memory-target').value,'paused','paused role must never silently become the human target');
});
test('receipt expansion loads on demand, preserves its DOM while streaming and renders untrusted memory as plain text',async t=>{
  const f=fixture(t),box=new Element(),summary={label:'已召回',count:1,ms:2,provided:true};f.panel.renderReceipt(box,'T1',summary);assert.equal(f.requests.length,0);
  const details=box.querySelector('details');details.open=true;await details.fire('toggle');assert.match(details.textContent,/<script>untrusted/);assert.equal(details.querySelector('script'),null);assert.match(details.textContent,/已更新/);
  f.panel.renderReceipt(box,'T1',{...summary,ms:3});assert.equal(box.querySelector('details'),details);assert.equal(details.open,true);assert.equal(f.requests.length,1);
});
