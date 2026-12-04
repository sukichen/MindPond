import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {Store} from '../src/store.mjs';
import {Bridge} from '../src/bridge.mjs';
import {createServer} from '../src/server.mjs';
import {root} from '../src/config.mjs';
import {Tasks} from '../src/tasks.mjs';
import {timeline} from '../src/timeline.mjs';
import {createTimelineSync,taskText} from '../public/timeline.js';
function fixture(t){const dir=mkdtempSync('/tmp/pondbridge-progress-'),store=new Store(dir),bridge=new Bridge({store,engines:{opencode:{create:async()=> 'session',run:async()=> 'answer'}}});t.after(async()=>{await bridge.close();store.close();rmSync(dir,{force:true,recursive:true});});return {bridge,store};}
const snapshot=(f,c,cursor='')=>timeline(f.bridge,c,cursor,{delta:true});
test('only the changed answer is downloaded from a thirty-turn long conversation',async t=>{
 const f=fixture(t);for(let i=0;i<30;i++){f.store.start({id:'T'+i,conversation:'web:a',input_id:'input'+i,engine:'opencode',prompt:'问题'+i,started:i});f.store.progress('T'+i,'model',{});f.store.finish('T'+i,'completed','历史正文'.repeat(4000),null,10,100);}
 const full=await snapshot(f,'web:a');assert.equal(full.history.length,30);assert.equal(full.reset,true);
 f.store.progress('T29','model',{modelMs:200});const delta=await snapshot(f,'web:a',full.cursor);assert.equal(delta.reset,false);assert.equal(delta.history.length,1);assert.equal(delta.history[0].id,'T29');assert.equal(delta.windowIds.length,30);assert.ok(JSON.stringify(delta).length<JSON.stringify(full).length/20);assert.equal('desktop' in delta,false);assert.equal('outputs' in delta,false);
 const unseen=await snapshot(f,'web:a','unknown');assert.equal(unseen.history.length,30);assert.equal(unseen.reset,true);
 const other=await snapshot(f,'web:other',delta.cursor);assert.deepEqual(other.history,[]);assert.equal(other.reset,true);
});
test('a stage-only update does not read old message bodies and elapsed time does not invalidate a cursor',async t=>{
 const f=fixture(t);const token=f.bridge.tasks.begin('web:a',{engine:'opencode',started:1});f.bridge.tasks.update('web:a',token,'memory');const full=await snapshot(f,'web:a');
 const previous=f.store.history.bind(f.store);let reads=0;f.store.history=(...args)=>{reads++;return previous(...args);};f.bridge.tasks.update('web:a',token,'model');
 const delta=await snapshot(f,'web:a',full.cursor);assert.deepEqual(delta.history,[]);assert.equal(delta.task.phase,'model');assert.equal(reads,0);
 const unchanged=await snapshot(f,'web:a',delta.cursor);assert.equal(unchanged.changed,false);assert.equal(reads,0);assert.equal(unchanged.task.phase,'model');f.bridge.tasks.end('web:a',token);
});
test('expired revision metadata falls back to a complete window after bounded-cache eviction',async t=>{
 const f=fixture(t),token=f.bridge.tasks.begin('web:a',{engine:'opencode'});f.bridge.tasks.update('web:a',token,'model');const original=await snapshot(f,'web:a');
 for(let i=0;i<130;i++){f.bridge.tasks.update('web:a',token,'model');await snapshot(f,'web:a');}
 const reset=await snapshot(f,'web:a',original.cursor);assert.equal(reset.reset,true);f.bridge.tasks.end('web:a',token);
});
test('partial deltas preserve desktop snippets, downloads and unchanged run signatures',async()=>{
 const responses=[{scope:'web:a',cursor:'v1',changed:true,windowIds:['A','B'],history:[{id:'A',text:'first'},{id:'B',text:'second'}],desktop:{status:'connected',turns:[{id:'desktop'}]},outputs:[{id:'file'}]}, {scope:'web:a',cursor:'v2',changed:true,windowIds:['A','B'],history:[{id:'B',text:'second updated'}]}, {scope:'web:a',cursor:'v3',changed:true,windowIds:['A','B'],history:[{id:'A',text:'first'}],desktop:{status:'busy',turns:[{id:'desktop'}]}}],writes=[],views=[];
 const sync=createTimelineSync({getScope:()=> 'web:a',fetchSnapshot:async()=>responses.shift(),onRun:r=>writes.push(r),onDesktop:(desktop,outputs)=>views.push({desktop,outputs})});
 await sync.refresh();await sync.refresh();await sync.refresh();assert.equal(writes.length,3);assert.equal(views[1].desktop.status,'connected');assert.equal(views[1].outputs[0].id,'file');assert.equal(views[2].desktop.status,'busy');assert.equal(views[2].outputs[0].id,'file');
});
test('task snapshots are operational only, stale tokens cannot mutate the next task, and completion is terminal',()=>{
 const tasks=new Tasks(),events=[],token=tasks.begin('role:a',{engine:'opencode',started:1000},e=>events.push(e));
 tasks.update('role:a',token,'tool',{action:'run',runId:'T1',command:'SECRET COMMAND',apiKey:'SECRET KEY',text:'PRIVATE BODY'});assert.equal(tasks.get('role:a').label,'正在运行脚本');assert.doesNotMatch(JSON.stringify(tasks.get('role:a')),/SECRET|PRIVATE/);assert.equal(taskText(tasks.get('role:a'),6500),'正在运行脚本 · 已用 5 秒');
 tasks.end('role:a',token);const next=tasks.begin('role:a',{engine:'opencode'});tasks.update('role:a',next,'model');tasks.update('role:a',token,'stopping');tasks.end('role:a',token);assert.equal(tasks.get('role:a').phase,'model');tasks.end('role:a',next);assert.equal(tasks.get('role:a'),null);assert.equal(events.at(-1).type,'progress');
});
test('progress precedes real execution and terminal done remains the final event',async t=>{
 const f=fixture(t),events=[];await f.bridge.handle({conversation:'web:a',text:'question',emit:e=>events.push(e)});assert.equal(events[0].type,'start');assert.equal(events.at(-1).type,'done');assert.ok(events.some(e=>e.type==='progress'&&e.task.phase==='memory'));assert.equal(f.bridge.tasks.get('web:a'),null);
});

test('HTTP opts into deltas while an older client still receives complete snapshots',async t=>{
 const f=fixture(t),server=createServer({bridge:f.bridge,store:f.store,root});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));const base='http://127.0.0.1:'+server.address().port;
 const initial=await fetch(base+'/api/timeline?delta=1'),cookie=initial.headers.get('set-cookie').split(';')[0],conversation='web:'+cookie.split('=')[1],headers={Cookie:cookie};
 for(let i=0;i<2;i++)await f.bridge.handle({conversation,text:'question '+i,inputId:'i'+i});
 const full=await(await fetch(base+'/api/timeline?delta=1',{headers})).json();f.store.progress(full.history[1].id,'completed',{totalMs:50});
 const delta=await(await fetch(base+'/api/timeline?delta=1&cursor='+full.cursor,{headers})).json();assert.equal(delta.history.length,1);assert.equal('desktop' in delta,false);
 const legacy=await(await fetch(base+'/api/timeline?cursor='+full.cursor,{headers})).json();assert.equal(legacy.history.length,2);assert.equal('desktop' in legacy,true);assert.equal('outputs' in legacy,true);
});
