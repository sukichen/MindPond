import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {updateChat} from '../public/chat-stream.js';
const source=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
function fixture(){
 const list={scrollTop:100,scrollHeight:2000,clientHeight:400},created=[],nodes=new Map();
 const node=()=>({body:{},speaker:{},pictures:{},metrics:{},box:{classList:{toggle(){}},files:[]}});
 const context={memoryPanel:null,messages:list,runNodes:nodes,updateChat,add:(role,text,files,force)=>{assert.notEqual(force,true);const n=node();created.push({role,n});list.scrollHeight+=100;return n;},renderPictures:(box,files)=>{box.files=files;},renderMarkdown:(body,text)=>{body.text=text;},renderOutputs:(box,files)=>{box.files=files;},time:n=>n===null||n===undefined?'—':n+'ms',timingText:()=>'',$:()=>({})};
 vm.createContext(context);vm.runInContext(source.slice(source.indexOf('function upsertRun'),source.indexOf('function showDesktop')),context);
 return {context,list,nodes,created,node,upsert:r=>context.upsertRun(r)};
}
test('remote message progress updates the same pair, keeps the older reading position and retains errors beside partial text',()=>{
 const f=fixture(),run={id:'T1',prompt:'问题',text:'',engine:'opencode',status:'running',phase:'memory',timings:{source:'qq'}};f.upsert(run);assert.equal(f.created.length,2);assert.equal(f.list.scrollTop,100);assert.match(f.nodes.get('T1').assistant.body.text,/记忆/);assert.equal(f.nodes.get('T1').user.speaker.textContent,'你 · QQ');
 f.upsert({...run,text:'部分🌱',phase:'model'});f.upsert({...run,text:'部分🌱',status:'failed',error:'连接失败'});assert.equal(f.created.length,2);assert.equal(f.nodes.get('T1').assistant.body.text,'部分🌱');assert.match(f.nodes.get('T1').assistant.metrics.textContent,/连接失败/);assert.equal(f.list.scrollTop,100);
});
test('snapshot reconciliation reuses the optimistic local stream and adds final download cards without duplicate messages',()=>{
 const f=fixture(),pair={user:f.node(),assistant:f.node()};f.nodes.set('T1',pair);f.upsert({id:'T1',text:'最终 **正文**',engine:'opencode',status:'completed',files:[{id:'file'}],timings:{source:'web'}});assert.equal(f.created.length,0);assert.equal(pair.assistant.body.text,'最终 **正文**');assert.equal(pair.assistant.box.files.length,1);
});
