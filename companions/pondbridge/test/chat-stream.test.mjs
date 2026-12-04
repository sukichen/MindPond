import test from 'node:test';
import assert from 'node:assert/strict';
import {updateChat,createStreamRenderer,readChatEvents} from '../public/chat-stream.js';
test('a burst of chunks renders first text immediately and final text once, without stale overwrites',()=>{
  const renders=[],timers=new Map();let id=0;
  const renderer=createStreamRenderer(text=>renders.push(text),{schedule:fn=>{timers.set(++id,fn);return id;},cancel:id=>timers.delete(id)});
  renderer.update('首');for(let n=2;n<=1000;n++)renderer.update('文'.repeat(n));
  assert.deepEqual(renders,['首']);assert.equal(timers.size,1);
  const scheduled=[...timers.values()][0];renderer.finish('**最终回答**');
  assert.equal(timers.size,0);scheduled();renderer.update('过时正文');assert.deepEqual(renders,['首','**最终回答**']);
});
test('stream updates preserve older reading position, but follow when at end or explicitly sending',()=>{
 const list={scrollTop:120,clientHeight:400,scrollHeight:2000};updateChat(list,()=>list.scrollHeight+=300);assert.equal(list.scrollTop,120);
 list.scrollTop=1900;updateChat(list,()=>list.scrollHeight+=200);assert.equal(list.scrollTop,2100);
 list.scrollTop=120;updateChat(list,()=>list.scrollHeight+=100,{force:true});assert.equal(list.scrollTop,2200);
});
test('NDJSON accepts fragmented UTF-8, CRLF and a final event without newline',async()=>{
 const bytes=new TextEncoder().encode('{"type":"delta","text":"你好🌱"}\r\n\n{"type":"done","text":"完整"}'),events=[];
 const stream=new ReadableStream({start(controller){for(let i=0;i<bytes.length;i++)controller.enqueue(bytes.slice(i,i+1));controller.close();}});
 await readChatEvents(stream,e=>events.push(e));assert.deepEqual(events,[{type:'delta',text:'你好🌱'},{type:'done',text:'完整'}]);assert.equal(stream.locked,false);
});
test('broken NDJSON reports failure and releases the stream instead of reporting success',async()=>{
 const events=[],stream=new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('{"type":"delta","text":"已有正文"}\n{"type":'));c.close();}});
 await assert.rejects(readChatEvents(stream,e=>events.push(e)),SyntaxError);assert.equal(events[0].text,'已有正文');assert.equal(stream.locked,false);
});
