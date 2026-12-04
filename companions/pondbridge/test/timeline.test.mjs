import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {Store} from '../src/store.mjs';
import {Bridge} from '../src/bridge.mjs';
import {timeline} from '../src/timeline.mjs';
import {createServer} from '../src/server.mjs';
import {root} from '../src/config.mjs';
import {createTimelineSync} from '../public/timeline.js';
import {DesktopEngine} from '../src/engines/desktop.mjs';
import {RoleMemory} from '../src/roles.mjs';
const gate=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
function fixture(t,engine){const dir=mkdtempSync('/tmp/pondbridge-timeline-'),store=new Store(dir),bridge=new Bridge({store,defaultEngine:'opencode',engines:{opencode:engine||{create:async()=> 's',run:async({onDelta})=>{onDelta('answer');return 'answer';}}}});t.after(async()=>{await bridge.close();store.close();rmSync(dir,{recursive:true,force:true});});return {bridge,store,dir};}
test('timeline checkpoints recover partial Unicode text and unchanged snapshots omit all message bodies',async t=>{
 const entered=gate(),finish=gate();let input;
 const f=fixture(t,{create:async()=> 's',async run(x){input=x;x.onDelta('部分🌱');entered.resolve();await finish.promise;x.onDelta('完成');return '部分🌱完成';}});
 f.bridge.roles={route:async()=>false,get:()=>({id:'shared',session:'s',status:'active',permissions:{}}),adapter:()=>f.bridge.engines.opencode};
 const work=f.bridge.handle({conversation:'role:shared',text:'QQ question',inputId:'one'});await entered.promise;
 const selections=new Map([['web:a','shared'],['web:b','other']]);f.bridge.roles={selected:c=>{const id=selections.get(c);return id?{id}:null;},locks:new Set()};
 const a=await timeline(f.bridge,'web:a');assert.equal(a.history.length,1);assert.equal(a.history[0].text,'部分🌱');assert.equal(a.busy,true);assert.equal(a.history[0].phase,'model');
 const unchanged=await timeline(f.bridge,'web:a',a.cursor);assert.equal(unchanged.changed,false);assert.equal('history' in unchanged,false);assert.equal('desktop' in unchanged,false);
 input.onDelta('新增');const progress=await timeline(f.bridge,'web:a',a.cursor);assert.equal(progress.changed,true);assert.equal(progress.history[0].text,'部分🌱新增');
 assert.equal((await timeline(f.bridge,'web:b',a.cursor)).history.length,0);assert.equal((await timeline(f.bridge,'web:unbound',a.cursor)).history.length,0);
 finish.resolve();await work;const done=await timeline(f.bridge,'web:a',progress.cursor);assert.equal(done.history[0].status,'completed');assert.equal(done.history[0].text,'部分🌱完成');assert.equal(done.busy,false);assert.ok(done.history[0].timings.modelFirstMs>=0);
});
test('failed and restarted tasks retain genuine partial text without resuming inference',async t=>{
 const f=fixture(t,{create:async()=> 's',async run({onDelta}){onDelta('不能丢掉的正文');throw Error('model disconnected');}});
 await f.bridge.handle({conversation:'web:a',text:'question'});const r=f.store.latest('web:a');assert.equal(r.status,'failed');assert.equal(r.text,'不能丢掉的正文');assert.equal(r.error,'model disconnected');
 f.store.start({id:'unfinished',conversation:'web:a',input_id:'unfinished',engine:'opencode',prompt:'work',started:Date.now()});f.store.progress('unfinished','model',{});f.store.checkpoint('unfinished','重启之前🌱',10);
 f.store.close();f.store.db=new Store(f.dir).db;
 assert.equal(f.store.run('unfinished','web:a').text,'重启之前🌱');assert.equal(f.store.run('unfinished','web:a').status,'interrupted');
});
test('HTTP timeline follows the authorized selection and never honors query-supplied conversation or role IDs',async t=>{
 const f=fixture(t);await f.bridge.handle({conversation:'role:shared',text:'private role question'});
 const server=createServer({bridge:f.bridge,store:f.store,root});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));const base='http://127.0.0.1:'+server.address().port;
 const initial=await fetch(base+'/api/timeline'),cookie=initial.headers.get('set-cookie').split(';')[0],conversation='web:'+cookie.split('=')[1];
 f.bridge.roles={selected:c=>c===conversation?{id:'shared'}:null,locks:new Set()};
 const first=await(await fetch(base+'/api/timeline',{headers:{Cookie:cookie}})).json();assert.equal(first.scope,'role:shared');assert.equal(first.history[0].prompt,'private role question');
 const other=await(await fetch(base+'/api/timeline?conversation=role:shared&role=shared&cursor='+first.cursor)).json();assert.deepEqual(other.history,[]);
 assert.equal((await fetch(base+'/api/timeline',{headers:{Origin:'https://evil.test'}})).status,403);
 const unchanged=await(await fetch(base+'/api/timeline?cursor='+first.cursor,{headers:{Cookie:cookie}})).json();assert.equal(unchanged.changed,false);assert.equal('history' in unchanged,false);
});
test('sync reconciles an existing run once, coalesces polls, and rejects stale role responses',async()=>{
 let scope='role:a',count=0,version=1,block;const writes=[],desktops=[];
 const sync=createTimelineSync({getScope:()=>scope,fetchSnapshot:async cursor=>{count++;if(block)return block.promise;return {scope,cursor:String(version),changed:cursor!==String(version),history:[{id:'run',text:'text'+version}]};},onRun:r=>writes.push(r),onDesktop:d=>desktops.push(d)});
 await sync.refresh();await sync.refresh();assert.equal(writes.length,1);version++;await sync.refresh();assert.equal(writes.length,2);assert.equal(writes[1].id,'run');
 block=gate();const first=sync.refresh(),second=sync.refresh();assert.equal(count,4);scope='role:b';const old=block;block=null;await sync.refresh();old.resolve({scope:'role:a',changed:true,cursor:'old',history:[{id:'leak',text:'old role private text'}]});await Promise.all([first,second]);assert.ok(!writes.some(r=>r.id==='leak'));assert.equal(writes.length,3);
});
test('sync reconnects by reads only and does not commit a cursor after failed retrieval',async()=>{
 let fail=true;const cursors=[],writes=[];const sync=createTimelineSync({getScope:()=> 'role:a',fetchSnapshot:async cursor=>{cursors.push(cursor);if(fail)throw Error('offline');return {scope:'role:a',changed:true,cursor:'v1',history:[{id:'r',text:'saved answer'}]};},onRun:r=>writes.push(r),onDesktop(){}});
 await assert.rejects(sync.refresh(),/offline/);fail=false;await sync.refresh();assert.deepEqual(cursors,['','']);assert.equal(writes.length,1);
});
test('desktop snapshots coalesce read-only access, omit bridge turns and tools, and cannot block local history',async t=>{
 const wait=gate(),calls=[];const engine=new DesktopEngine({app:{call:async(...args)=>{calls.push(args);return wait.promise;},close(){}}});t.after(()=>engine.close());
 assert.equal(engine.recent('native').status,'connecting');assert.equal(engine.recent('native').status,'connecting');assert.equal(calls.length,1);assert.equal(calls[0][1],'read_thread');assert.equal(calls[0][2].includeOutputs,false);
 const f=fixture(t);f.bridge.roles={selected:()=>({id:'desktop',session:'native',desktop:{}}),locks:new Set()};f.bridge.desktop=engine;const snap=await timeline(f.bridge,'web:owner');assert.equal(snap.changed,true);assert.equal(snap.desktop.status,'connecting');
 wait.resolve({thread:{id:'native',kind:'codex',status:{type:'active'}},turns:[{id:'t1',status:'completed',items:[{type:'userMessage',content:[{type:'text',text:'desktop question'}]},{type:'toolOutput',text:'TOOL SECRET'},{type:'agentMessage',phase:'commentary',text:'NOT FINAL'},{type:'agentMessage',phase:'final',text:'desktop final'}]},{id:'bridge',items:[{type:'userMessage',content:[{type:'text',text:'【Pondbridge 接续 T1】PRIVATE MEMORY'}]}]}]});await engine.recentCache.get('native').pending;
 const live=engine.recent('native');assert.equal(live.status,'busy');assert.equal(live.turns.length,1);assert.equal(live.turns[0].text,'desktop final');assert.doesNotMatch(JSON.stringify(live),/SECRET|NOT FINAL|PRIVATE MEMORY/);
 engine.recentCache.get('native').at=0;engine.app.call=async()=>{throw Error('private host error');};engine.recent('native');await engine.recentCache.get('native').pending;assert.equal(engine.recent('native').status,'unavailable');assert.equal(engine.recent('native').turns[0].text,'desktop final');assert.doesNotMatch(JSON.stringify(engine.recent('native')),/private host error/);
});
test('role recall and inheritance orientation start concurrently but fresh role ownership is still mandatory',async()=>{
 const search=gate(),index=gate(),calls=[];const roles={get:()=>({id:'r',status:'active',mindpondId:'mp-r',memoryInheritance:{indexId:'index'}}),office:{call:async(r,name)=>{calls.push(name);return name==='memory_brief'?search.promise:index.promise;}}};const memory=new RoleMemory({},roles);
 const prepared=memory.prepare('role:r','记忆');assert.deepEqual(calls,['memory_brief','memory_get']);search.resolve({results:[{id:'one',content:'memory'}]});index.resolve({id:'index',content:'orientation',owner:{kind:'agent',id:'mp-r'}});assert.match((await prepared).context,/orientation/);
 roles.office.call=async(r,name)=>name==='memory_brief'?{results:[]}:{owner:{kind:'agent',id:'another-role'}};await assert.rejects(memory.prepare('role:r','问题'),/归属不匹配/);
});
test('stage metrics include pre-routing delay and model wait, and contain no conversation text',async t=>{
 const f=fixture(t);let done;await f.bridge.handle({conversation:'web:a',text:'PRIVATE PROMPT',receivedAt:Date.now()-100,inputId:'one',emit:e=>{if(e.type==='done')done=e;}});assert.ok(done.timings.routingMs>=100);assert.ok(done.firstMs>=done.timings.routingMs);assert.equal(done.timings.source,'web');assert.doesNotMatch(JSON.stringify(f.store.timing(done.id)),/PRIVATE PROMPT|answer/);
 const events=[];await f.bridge.handle({conversation:'web:a',text:'/status',emit:e=>events.push(e)});assert.match(events.at(-1).text,/模型首段/);
});
