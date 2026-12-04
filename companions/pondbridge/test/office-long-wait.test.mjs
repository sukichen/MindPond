import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {Office} from '../src/office.mjs';

test('Office long waits outlive 20 seconds while ordinary requests and caller cancellation remain bounded', {timeout:26000}, async t=>{
  const timers=new Set();
  const server=http.createServer(async(req,res)=>{
    let raw='';for await(const data of req)raw+=data;
    const body=JSON.parse(raw);
    if(body.method==='notifications/initialized'){res.writeHead(204).end();return;}
    const reply=result=>res.writeHead(200,{'Content-Type':'application/json','Mcp-Session-Id':'local-test'}).end(JSON.stringify({jsonrpc:'2.0',id:body.id,result}));
    if(body.method==='initialize'){reply({});return;}
    if(body.method==='tools/list'){reply({tools:[]});return;}
    const timer=setTimeout(()=>{timers.delete(timer);if(!res.destroyed)reply({content:[{type:'text',text:JSON.stringify({state:'timeout',tool:body.params.name})}]});},20600);
    timers.add(timer);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{for(const timer of timers)clearTimeout(timer);server.closeAllConnections();await new Promise(r=>server.close(r));});
  const office=new Office({mcpURL:'http://127.0.0.1:'+server.address().port});
  office.connector=async()=> 'fixture-connector';
  const role={engine:'codex',session:'local-fixture-session'};
  await assert.rejects(office.call(role,'role_sync',{},'office',true,{signal:AbortSignal.timeout(30)}),{name:'TimeoutError'});
  const started=Date.now();
  const [wait,reply,ordinary,cancelled]=await Promise.allSettled([
    office.call(role,'office_wait',{waitMs:21000}),
    office.call(role,'office_message',{action:'send',body:'fixture',recipient:'fixture-role',key:'once',waitForReply:true,waitSeconds:1}),
    office.call(role,'role_sync',{}),
    office.call(role,'office_wait',{waitMs:300000},'office',true,{signal:AbortSignal.timeout(40)})
  ]);
  assert.equal(wait.status,'fulfilled');assert.equal(wait.value.tool,'office_wait');
  assert.equal(reply.status,'fulfilled');assert.equal(reply.value.tool,'office_message');
  assert.equal(ordinary.status,'rejected');assert.equal(ordinary.reason.name,'TimeoutError');
  assert.equal(cancelled.status,'rejected');assert.equal(cancelled.reason.name,'TimeoutError');
  assert.ok(Date.now()-started>=20000);
});
