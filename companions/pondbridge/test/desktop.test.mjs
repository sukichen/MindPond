import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {mkdtempSync,rmSync} from 'node:fs';
import {DesktopApp,DesktopEngine} from '../src/engines/desktop.mjs';
const session='desktop-thread';
const view=(status='idle',turns=[])=>({thread:{id:session,kind:'codex',status:{type:status}},turns});
const turn=(marker,status='completed',text='new answer')=>({status,items:[{type:'userMessage',content:[{type:'text',text:marker}]},{type:'agentMessage',text:'working',phase:'commentary'},{type:'agentMessage',text,phase:'final'}]});
const options=()=>({session,text:'continue here',runId:'unique-run',signal:new AbortController().signal,onDelta(){}});
test('desktop transport uses framed RPC, allows only approved threads, and preserves native settings',async t=>{
  const dir=mkdtempSync('/tmp/pondbridge-app-pipe-'),socketPath=dir+'/desktop.sock',requests=[],sockets=new Set();
  const server=net.createServer(socket=>{sockets.add(socket);socket.on('close',()=>sockets.delete(socket));let buffer=Buffer.alloc(0);socket.on('data',chunk=>{buffer=Buffer.concat([buffer,chunk]);while(buffer.length>=4){const n=buffer.readUInt32LE(0);if(buffer.length<n+4)return;const request=JSON.parse(buffer.subarray(4,n+4));buffer=buffer.subarray(n+4);requests.push(request);const result=request.method==='tools/list'?{tools:['read_thread','send_message_to_thread'].map(name=>({name,namespace:'codex_app'}))}:{success:true,contentItems:[{type:'inputText',text:JSON.stringify(view())}]};const body=Buffer.from(JSON.stringify({jsonrpc:'2.0',id:request.id,result})),header=Buffer.alloc(4);header.writeUInt32LE(body.length);const frame=Buffer.concat([header,body]);socket.write(frame.subarray(0,2));setImmediate(()=>socket.write(frame.subarray(2)));}});});
  await new Promise(resolve=>server.listen(socketPath,resolve));const app=new DesktopApp({pipePath:socketPath,allowedThreads:[session]});
  t.after(async()=>{app.close();for(const s of sockets)s.destroy();await new Promise(resolve=>server.close(resolve));rmSync(dir,{recursive:true,force:true});});
  await assert.rejects(()=>app.call('other','read_thread',{threadId:'other'}),/未获准/);
  await assert.rejects(()=>app.call(session,'send_message_to_thread',{threadId:'other'}),/范围/);
  assert.equal(requests.length,0);
  const data=await app.call(session,'read_thread',{threadId:session,turnLimit:1});assert.equal(data.thread.id,session);
  await app.call(session,'send_message_to_thread',{threadId:session,hostId:'local',prompt:'owner instruction'},'run');
  const sent=requests.at(-1);assert.equal(sent.params.threadId,session);assert.equal(sent.params.arguments.threadId,session);assert.equal(sent.params.callerSource,'codex');assert.equal(sent.params.arguments.model,undefined);assert.equal(sent.params.arguments.thinking,undefined);
});
test('busy desktop is never interrupted or sent another prompt',async()=>{
  const calls=[],engine=new DesktopEngine({app:{call:async(...a)=>{calls.push(a);return view('active');}}});
  await assert.rejects(()=>engine.run(options()),/本条未发送/);assert.equal(calls.length,1);assert.equal(calls[0][1],'read_thread');
});
test('desktop replies correlate to this request, not old results or commentary',async()=>{
  let prompt,reads=0;const sends=[],deltas=[];
  const app={async call(id,name,args){assert.equal(id,session);if(name==='send_message_to_thread'){prompt=args.prompt;sends.push(args);return {};}reads++;if(reads===1)return view('idle',[turn('old','completed','OLD SECRET')]);if(reads===2)return view('active',[turn('unrelated'),turn(prompt,'inProgress')]);return view('idle',[turn('unrelated'),turn(prompt)]);}};
  const engine=new DesktopEngine({app,pollMs:1});assert.equal(await engine.run({...options(),onDelta:x=>deltas.push(x)}),'new answer');assert.equal(sends.length,1);assert.match(prompt,/unique-run/);assert.equal(sends[0].model,undefined);assert.deepEqual(deltas,['new answer']);
});
test('ambiguous send outcomes never retry or create a new thread',async()=>{
  const calls=[],engine=new DesktopEngine({app:{async call(id,name){calls.push(name);if(name==='send_message_to_thread')throw Error('socket closed');return view();}}});
  await assert.rejects(()=>engine.run(options()),/不会重复发送/);assert.deepEqual(calls,['read_thread','send_message_to_thread']);
});
test('QQ stop only cancels waiting; it never cancels or detaches the native thread',async()=>{
  const controller=new AbortController(),calls=[],engine=new DesktopEngine({app:{async call(id,name){calls.push(name);if(name==='send_message_to_thread'){controller.abort();return {};}return view();}}});
  await assert.rejects(()=>engine.run({...options(),signal:controller.signal}),/桌面任务可能仍在运行/);assert.deepEqual(calls,['read_thread','send_message_to_thread']);assert.equal(engine.inFlight.size,0);
});
test('an interrupted native turn or commentary alone cannot be reported as a completed answer',async()=>{
  for(const status of ['interrupted','completed']){let prompt;const engine=new DesktopEngine({app:{async call(id,name,args){if(name==='send_message_to_thread'){prompt=args.prompt;return {};}return prompt?view('idle',[{status,items:[{type:'userMessage',content:[{type:'text',text:prompt}]},{type:'agentMessage',phase:'commentary',text:'not a result'}]}]):view();}}});await assert.rejects(()=>engine.run(options()),status==='interrupted'?/已中断/:/没有最终正文/);}
});
test('missing desktop never falls back to a new CLI session',async()=>{
  const dir=mkdtempSync('/tmp/pondbridge-no-desktop-');try{const engine=new DesktopEngine({pipePath:dir+'/none.sock',allowedThreads:[session]});await assert.rejects(()=>engine.run(options()),/不会创建替代会话/);}finally{rmSync(dir,{recursive:true,force:true});}
});
test('explicit owner-selected model is forwarded on the original desktop thread',async()=>{
 let prompt,args;const engine=new DesktopEngine({app:{async call(id,name,input){assert.equal(id,session);if(name==='send_message_to_thread'){args=input;prompt=input.prompt;return{};}return prompt?view('idle',[turn(prompt)]):view();}}});await engine.run({...options(),model:'gpt-6.1-terra'});assert.equal(args.model,'gpt-6.1-terra');assert.equal(args.threadId,session);assert.equal(args.thinking,undefined);
});
