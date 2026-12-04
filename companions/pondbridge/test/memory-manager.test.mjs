import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {Store} from '../src/store.mjs';
import {Bridge} from '../src/bridge.mjs';
import {Roles,RoleMemory} from '../src/roles.mjs';
import {memoryIntent,suggestedMemory} from '../src/memory-manager.mjs';
import {createServer} from '../src/server.mjs';
import {root} from '../src/config.mjs';
import {timeline} from '../src/timeline.mjs';
import {receiptText} from '../public/memory.js';
function fixture(t){
  const dir=mkdtempSync('/tmp/pondbridge-memory-manager-'),store=new Store(dir),nodes=new Map(),calls=[],messages=new Map();let serial=0,models=0,invalidations=0;
  const user={kind:'user',id:'default'},memory={authorized:c=>c.startsWith('web:')||c==='qq:c2c:owner',status:()=> 'connected',invalidate(){invalidations++;},async call(name,args,c){return call(user,name,args);},async remember(c,content,key){return call(user,'memory_save',{content,idempotencyKey:key});},async prepare(){return {context:JSON.stringify({records:[]}),ids:[],status:'no_hits',ms:1};},close(){}};
  const saved=new Map(),allocations=new Map();
  async function call(owner,name,args){
    calls.push({owner,name,args});
    const get=id=>{const n=nodes.get(id);if(!n||owner.kind!=='user'&&JSON.stringify(n.owner)!==JSON.stringify(owner))throw Object.assign(Error('scope_denied'),{code:'scope_denied'});return n;};
    if(name==='memory_get')return {...get(args.nodeId)};
    if(name==='memory_directory'){const all=[...nodes.values()].filter(n=>owner.kind==='user'||n.owner.id===owner.id),offset=args.offset||0;return {total:all.length,nextOffset:offset+20<all.length?offset+20:null,memories:all.slice(offset,offset+20).map(n=>({...n,preview:n.content.slice(0,240)}))};}
    if(name==='memory_search'||name==='memory_brief')return {results:[...nodes.values()].filter(n=>(owner.kind==='user'||n.owner.id===owner.id)&&(name==='memory_brief'||n.content.includes(args.query))).map(n=>({...n}))};
    if(name==='memory_save'){if(saved.has(args.idempotencyKey))return {id:saved.get(args.idempotencyKey)};const id='node-'+(++serial);saved.set(args.idempotencyKey,id);nodes.set(id,{id,content:args.content,updatedAt:serial,owner});return {id};}
    if(name==='memory_update'){const n=get(args.nodeId);if(n.updatedAt!==args.expectedUpdatedAt)throw Error('stale_version');n.content=args.content;n.updatedAt=++serial;return {updated:true,revisionId:'v'+serial};}
    if(name==='memory_delete'){get(args.nodeId);nodes.delete(args.nodeId);return {deleted:true};}
    if(name==='memory_identity')return {owner};
    if(name==='office_message'){if(args.action==='send'){const id='msg-'+(++serial);messages.set(id,args.body);return {messageId:id};}if(args.action==='get')return {message:{body:messages.get(args.messageId)},nextOffset:null};return {};}
    throw Error('Unexpected '+name);
  }
  const engine={model:'test/flash',models:async()=>['test/flash'],create:async()=> 'ses-'+(++serial),run:async({onDelta})=>{models++;onDelta('answer');return 'answer';}};
  const bridge=new Bridge({store,engines:{opencode:engine},memory}),office={async provision(r,save){r.session=await engine.create();r.mindpondId='mp-'+r.id;save();},async call(role,name,args){return call({kind:'agent',id:role.mindpondId},name,args);},async admin(route,{roleId,memoryIds}){
    assert.equal(route,'/api/memory/assign');const copies=[];for(const sourceId of memoryIds){const key=roleId+sourceId,old=allocations.get(key);if(old){copies.push({...old,existing:true});continue;}const source=nodes.get(sourceId),copyId='copy-'+(++serial);nodes.set(copyId,{...source,id:copyId,owner:{kind:'agent',id:roleId}});const copy={sourceId,copyId};allocations.set(key,copy);copies.push(copy);}return {roleId,copies};
  }};
  const roles=new Roles({store,bridge,office,personal:memory});bridge.roles=roles;bridge.memory=new RoleMemory(memory,roles);
  t.after(async()=>{await bridge.close();store.close();rmSync(dir,{recursive:true,force:true});});
  const seed=(id,content,owner=user)=>nodes.set(id,{id,content,owner,updatedAt:++serial});
  const create=async name=>(await roles.create('web:owner',{name,introduction:'test',engine:'opencode'},name));
  const handle=async(text,c='web:owner',inputId=crypto.randomUUID())=>{const events=[];await bridge.handle({conversation:c,text,inputId,emit:e=>events.push(e)});return events;};
  return {store,bridge,roles,nodes,calls,memory,seed,create,handle,manager:bridge.memories,models:()=>models,invalidations:()=>invalidations};
}
test('memory intent requires a complete explicit instruction; suggestions never extract assistant text or credentials',()=>{
  assert.equal(memoryIntent('记住孩子现在上四年级了').command,'/remember 孩子现在上四年级了');
  assert.equal(memoryIntent('请记住：以后先给结论').command,'/remember 以后先给结论');
  assert.equal(memoryIntent('更正记忆 node-1：孩子现在上五年级').command,'/memory update node-1 孩子现在上五年级');
  for(const text of ['记住了吗？','记住这件事','记住我是谁','你还记住我的偏好吗？','帮我查资料'])assert.equal(memoryIntent(text),null,text);
  assert.equal(suggestedMemory('我偏好自然类景点'),'我偏好自然类景点');
  for(const text of ['我偏好使用 api key abc','以后请记下我的密码 abc','普通问答','我喜欢什么？'])assert.equal(suggestedMemory(text),null);
});
test('memory management is owner-only and uses each role connection for role knowledge',async t=>{
  const f=fixture(t),r=await f.create('role'),agent={kind:'agent',id:r.mindpondId};f.seed('human','human secret');f.seed('own','role fact',agent);
  await assert.rejects(f.manager.list('qq:c2c:other',{roleId:r.id}),/主人/);assert.equal(f.calls.length,0);
  const list=await f.manager.list('web:owner',{roleId:r.id});assert.deepEqual(list.memories.map(n=>n.id),['own']);assert.equal(list.memories[0].editable,true);
  await assert.rejects(f.manager.get('web:owner',{roleId:r.id,id:'human'}),/scope_denied/);
  const humanList=await f.manager.list('web:owner');assert.equal(humanList.memories.find(n=>n.id==='own').editable,false);
  await assert.rejects(f.manager.change('web:owner',{action:'update',id:'own',expectedUpdatedAt:f.nodes.get('own').updatedAt,content:'bad',inputId:'forbidden'}),/所属角色/);
});
test('versioned correction, duplicate requests and full-body ownership are preserved',async t=>{
  const f=fixture(t);f.seed('a','old');const before=f.nodes.get('a').updatedAt,request={action:'update',id:'a',content:'new',expectedUpdatedAt:before,inputId:'edit'};
  const first=await f.manager.change('web:owner',request),again=await f.manager.change('web:owner',request);assert.deepEqual(first,again);assert.equal(f.calls.filter(x=>x.name==='memory_update').length,1);assert.equal(f.nodes.get('a').content,'new');assert.ok(f.invalidations()>0);
  await assert.rejects(f.manager.change('web:owner',{...request,inputId:'stale'}),/更新/);
  await assert.rejects(f.manager.change('web:owner',{...request,content:'different'}),/其他内容/);
});
test('delete requires explicit confirmation and a current version; removes only selected role copy',async t=>{
  const f=fixture(t),r=await f.create('role');f.seed('original','source');f.seed('copy','source',{kind:'agent',id:r.mindpondId});const input={roleId:r.id,action:'delete',id:'copy',expectedUpdatedAt:f.nodes.get('copy').updatedAt,inputId:'remove'};
  await assert.rejects(f.manager.change('web:owner',input),/确认/);await f.manager.change('web:owner',{...input,confirmId:'copy'});assert.equal(f.nodes.has('copy'),false);assert.equal(f.nodes.has('original'),true);
});
test('additional inheritance is verified, deduplicated remotely and preserves role session, permissions and originals',async t=>{
  const f=fixture(t),r=await f.create('role'),before=f.roles.get(r.id);f.seed('old','old homework');
  const input={roleId:r.id,memoryIds:['old'],inputId:'inherit'};const first=await f.manager.inherit('web:owner',input);await f.manager.inherit('web:owner',input);const second=await f.manager.inherit('web:owner',{...input,inputId:'inherit-again'});
  assert.equal(first.copies[0].copyId,second.copies[0].copyId);assert.equal(second.copies[0].existing,true);assert.equal(f.nodes.size,2);assert.equal(f.roles.get(r.id).session,before.session);assert.deepEqual(f.roles.get(r.id).permissions,before.permissions);assert.deepEqual(f.roles.get(r.id).memoryIds,['old']);assert.equal(f.nodes.get('old').content,'old homework');
});
test('writes delay QQ model dispatch and cannot be replayed with an uncertain result', {timeout:5000}, async t=>{
  const f=fixture(t),r=await f.create('role');f.roles.select('qq:c2c:owner',r.id);const original=f.roles.office.call;let release,enter;const ready=new Promise(resolve=>enter=resolve),gate=new Promise(resolve=>release=resolve);
  f.roles.office.call=async(role,name,args,kind)=>{if(name==='memory_save'){enter();await gate;throw Error('network result unknown');}return original(role,name,args,kind);};
  const input={roleId:r.id,action:'save',content:'fact',inputId:'unknown'},write=assert.rejects(f.manager.change('web:owner',input),/unknown/);await ready;
  let queued;const waiting=new Promise(resolve=>queued=resolve);
  const turn=f.bridge.handle({text:'question',conversation:'qq:c2c:owner',emit:e=>{if(e.type==='queued')queued();}});await waiting;
  try{assert.equal(f.models(),0);assert.throws(()=>f.roles.configurePermissions('web:owner',r.id,{},0),/正在处理/);}
  finally{release();await Promise.all([write,turn]);}
  assert.equal(f.roles.locks.has(r.id),false);
  const saves=f.calls.filter(x=>x.name==='memory_save').length;await assert.rejects(f.manager.change('web:owner',input),/不会重复执行/);assert.equal(f.calls.filter(x=>x.name==='memory_save').length,saves);assert.equal(f.models(),1);
});
test('natural explicit save and correction are local operations with real receipts and zero inference or message handoff',async t=>{
  const f=fixture(t),r=await f.create('role');f.roles.select('web:owner',r.id);
  const events=await f.handle('请记住：以后先给结论');assert.match(events.at(-1).text,/已保存到 MindPond/);const saved=[...f.nodes.values()][0];assert.equal(saved.owner.id,r.mindpondId);
  const edit=await f.handle(`更正记忆 ${saved.id}：以后先给结论，然后给依据`);assert.match(edit.at(-1).text,/已更正/);assert.equal(f.nodes.get(saved.id).content,'以后先给结论，然后给依据');assert.equal(f.models(),0);assert.equal(f.calls.some(c=>c.name==='office_message'),false);
});
test('suggestions remain pending, are original user text, scope isolated and saved only on confirmation',async t=>{
  const f=fixture(t),r=await f.create('role');await f.handle('我偏好自然类景点');assert.equal(f.nodes.size,0);const pending=f.manager.suggestions('web:owner');assert.equal(pending.length,1);assert.equal(pending[0].content,'我偏好自然类景点');assert.equal(f.manager.suggestions('web:owner',r.id).length,0);
  await assert.rejects(f.manager.review('web:owner',{roleId:r.id,id:pending[0].id,action:'accept'}),/没有找到/);
  const input={id:pending[0].id,action:'accept'},saved=await f.manager.review('web:owner',input);await f.manager.review('web:owner',input);assert.equal(f.nodes.size,1);assert.equal(f.nodes.get(saved.id).content,pending[0].content);assert.equal(f.manager.suggestions('web:owner').length,0);
});
test('receipt expansion rechecks current ACL, marks changed content and never returns persisted private bodies',async t=>{
  const f=fixture(t),r=await f.create('role');f.seed('evidence','original',{kind:'agent',id:r.mindpondId});f.roles.select('web:owner',r.id);await f.handle('question');const run=f.store.latest('role:'+r.id),meta=f.manager.summary(run.id);assert.equal(meta.count,1);assert.equal(meta.provided,true);
  const stored=f.store.db.prepare('SELECT data FROM run_memory_details WHERE run_id=?').get(run.id);assert.doesNotMatch(stored.data,/original/);
  f.nodes.get('evidence').content='revised';assert.equal((await f.manager.explain('web:owner',run.id)).records[0].changed,true);
  f.nodes.get('evidence').owner={kind:'agent',id:'somebody-else'};const inaccessible=await f.manager.explain('web:owner',run.id);assert.equal(inaccessible.records[0].unavailable,true);assert.doesNotMatch(JSON.stringify(inaccessible),/original|revised/);
  f.roles.select('web:owner',null);await assert.rejects(f.manager.explain('web:owner',run.id),/未找到/);
});
test('recall failure is distinct from no hits, supplies no cached private memory and still permits ordinary questions',async t=>{
  const f=fixture(t),r=await f.create('role');f.roles.select('web:owner',r.id);const original=f.roles.office.call;
  f.roles.office.call=async(role,name,...rest)=>{if(name==='memory_brief')throw Object.assign(Error('denied'),{code:'scope_denied'});return original(role,name,...rest);};
  await f.handle('question');let run=f.store.latest('role:'+r.id);assert.equal(run.status,'completed');assert.equal(f.manager.summary(run.id).status,'not_authorized');assert.equal(f.manager.summary(run.id).count,0);
  f.roles.office.call=original;await f.handle('no hits');run=f.store.latest('role:'+r.id);assert.equal(f.manager.summary(run.id).status,'no_hits');
});
test('HTTP memory APIs keep Origin checks, validate bodies and expose receipts through incremental timeline',async t=>{
  const f=fixture(t),server=createServer({bridge:f.bridge,store:f.store,root});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port,landing=await fetch(base),cookie=landing.headers.get('set-cookie').split(';')[0],headers={Cookie:cookie,'Content-Type':'application/json'};
  assert.equal((await fetch(base+'/api/memory/list',{headers:{Origin:'https://evil.test'}})).status,403);
  const post=body=>fetch(base+'/api/memory/change',{method:'POST',headers,body:JSON.stringify(body)});
  assert.equal((await post({action:'update',id:'fake',content:'fact',inputId:'invalid'})).status,400);
  const saved=await(await post({action:'save',content:'fact',inputId:'new'})).json();assert.equal(saved.saved,true);
  const list=await(await fetch(base+'/api/memory/list',{headers})).json();assert.equal(list.memories.length,1);
  const r=await f.create('role');f.roles.select('web:'+cookie.split('=')[1],r.id);await f.handle('question','web:'+cookie.split('=')[1]);const snapshot=await timeline(f.bridge,'web:'+cookie.split('=')[1]);assert.equal(snapshot.history[0].memory.status,'no_hits');
});
test('memory receipt formatter distinguishes prepare, model entry, empty results and old records',()=>{
  assert.match(receiptText({status:'no_hits',label:'本轮未命中',count:0,ms:3,provided:true}),/本轮未命中 · 0 条/);
  assert.match(receiptText({label:'已召回',count:2,ms:3,provided:false}),/未进入模型调用/);
  assert.match(receiptText({label:'已召回',count:2,ms:3,provided:null}),/旧记录/);
  const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8'),js=readFileSync(new URL('../public/memory.js',import.meta.url),'utf8');assert.match(html,/id="memory-open"/);assert.match(html,/id="memory-inherit"/);assert.doesNotMatch(js,/innerHTML|insertAdjacentHTML|eval\(/);
});
