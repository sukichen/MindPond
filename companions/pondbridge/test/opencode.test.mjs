import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {OpenCodeEngine} from '../src/engines/opencode.mjs';
test('OpenCode protocol streams Unicode, filters user text, uses final answer and confirms abort',async t=>{
  const feeds=new Set();let mode='normal',abortCalls=0;
  const server=http.createServer(async(req,res)=>{
    if(req.url==='/event'){res.writeHead(200,{'Content-Type':'text/event-stream'});res.write('data: {"type":"server.connected"}\n\n');feeds.add(res);req.on('close',()=>feeds.delete(res));return;}
    if(req.url==='/session/s/message'&&req.method==='GET'){res.writeHead(200,{'Content-Type':'application/json'}).end('[]');return;}
    if(req.url==='/session/s/abort'){abortCalls++;res.writeHead(200,{'Content-Type':'application/json'}).end('true');return;}
    if(req.url==='/session/s/message'){
      let body='';for await(const c of req)body+=c;const p=JSON.parse(body);assert.equal(p.agent,mode==='role'?'pond-role':'pond-chat');assert.equal(p.model.providerID,'ark');
      if(mode==='role'){
        assert.equal(p.agent,'pond-role');
        assert.equal(p.parts[0].synthetic,true);assert.match(p.parts[0].text,/本轮宿主角色与权限/);assert.match(p.parts[0].text,/创建和编辑文件 开启/);assert.match(p.parts[0].text,/不要求主人重开会话/);assert.match(p.parts[1].text,/source-memory-123/);assert.equal(p.parts.at(-1).text,'hi');
      }else if(mode==='normal'){
        assert.doesNotMatch(p.system,/source-memory-123/);
        assert.equal(p.parts[0].synthetic,true);assert.match(p.parts[0].text,/source-memory-123/);
        assert.deepEqual(p.parts.at(-1),{type:'text',text:'hi'});
      }else assert.deepEqual(p.parts,[{type:'text',text:'hi'}]);
      if(mode==='hang'){req.on('close',()=>res.end());return;}
      const send=e=>{for(const f of feeds)f.write('data: '+JSON.stringify(e)+'\n\n');};
      if(mode==='retry'){send({type:'session.status',properties:{sessionID:'s',status:{type:'retry',attempt:1}}});return;}
      send({type:'message.updated',properties:{info:{sessionID:'s',id:'u',role:'user'}}});
      send({type:'message.part.updated',properties:{part:{id:'up',sessionID:'s',messageID:'u',type:'text',text:'不应显示用户输入'}}});
      send({type:'message.part.updated',properties:{part:{id:'ap',sessionID:'s',messageID:'a',type:'text',text:'你好🐟'}}});
      res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({info:{},parts:[{type:'text',text:'你好🐟'}]}));return;
    }
    res.writeHead(404).end();
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(async()=>{for(const f of feeds)f.end();server.closeAllConnections();await new Promise(r=>server.close(r));});
  const engine=new OpenCodeEngine({url:`http://127.0.0.1:${server.address().port}`,model:'ark/test',directory:'/tmp'});
  let output='';assert.equal(await engine.run({session:'s',text:'hi',memoryContext:'source-memory-123',signal:new AbortController().signal,onDelta:d=>output+=d}),'你好🐟');assert.equal(output,'你好🐟');
  mode='role';assert.equal(await engine.run({session:'s',text:'hi',rolePrompt:'创建和编辑文件 开启；运行脚本 开启',tools:{},memoryContext:'source-memory-123',signal:new AbortController().signal,onDelta:()=>{}}),'你好🐟');
  mode='retry';await assert.rejects(engine.run({session:'s',text:'hi',signal:new AbortController().signal,onDelta:()=>{}}),/停止自动重试/);assert.equal(abortCalls,1);
  mode='hang';const controller=new AbortController();const pending=engine.run({session:'s',text:'hi',signal:controller.signal,onDelta:()=>{}});setTimeout(()=>controller.abort(),100);
  await assert.rejects(pending,e=>e.confirmed===true);assert.equal(abortCalls,2);
});
