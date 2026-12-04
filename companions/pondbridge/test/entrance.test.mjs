import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import {Readable} from 'node:stream';
import {createEntrance} from '../src/entrance.mjs';
import {config,defaultOpenCodeModel} from '../src/config.mjs';

// Raw HTTP preserves Host for reverse-proxy tests; fetch normalizes it.
function request(url,options={}){return new Promise((resolve,reject)=>{
  const req=http.request(url,{method:options.method||'GET',headers:options.headers},reply=>{
    const headers=new Headers();for(let i=0;i<reply.rawHeaders.length;i+=2)headers.append(reply.rawHeaders[i],reply.rawHeaders[i+1]);
    resolve(new Response(options.method==='HEAD'?null:Readable.toWeb(reply),{status:reply.statusCode,headers}));
  });req.on('error',reject);req.end(options.body);
});}

async function fixture(t){
  const requests=[],sockets=new Set();
  const backend=http.createServer(async(req,res)=>{
    let body='';for await(const chunk of req)body+=chunk;
    requests.push({path:req.url,headers:req.headers,body});
    if(req.url==='/slow'){
      res.writeHead(200,{'Content-Type':'application/x-ndjson'});res.write('{"type":"delta"}\n');
      setTimeout(()=>res.end('{"type":"done"}\n'),250);return;
    }
    res.writeHead(200,{'Content-Type':'application/json','Set-Cookie':'pondbridge=browser; HttpOnly; SameSite=Strict; Path=/'});
    res.end(JSON.stringify({path:req.url,body}));
  });
  backend.on('upgrade',(req,socket,head)=>{
    requests.push({path:req.url,headers:req.headers,upgrade:true});
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\nfirst');
    if(head.length)socket.write(head);socket.on('data',data=>socket.write(data));
  });
  await new Promise(r=>backend.listen(0,'127.0.0.1',r));
  const upstream=`http://127.0.0.1:${backend.address().port}`;
  const access={cookieName:'rp_auth',cookie:'fixture-token',verify:req=>(req.headers.cookie||'').split(';').some(x=>x.trim()==='rp_auth=fixture-token'),login:pw=>pw==='fixture-password'};
  const entrance=createEntrance({access,publicOrigin:'https://pondbridge.example.test',rpbot:upstream,pondbridge:upstream});
  for(const server of [backend,entrance])server.on('connection',socket=>{sockets.add(socket);socket.on('close',()=>sockets.delete(socket));});
  await new Promise(r=>entrance.listen(0,'127.0.0.1',r));
  const base=`http://127.0.0.1:${entrance.address().port}`;
  t.after(async()=>{for(const socket of sockets)socket.destroy();await Promise.all([backend,entrance].map(server=>new Promise(r=>server.close(r))));});
  return {base,upstream,requests,entrance,headers:{Host:'pondbridge.example.test',Cookie:'rp_auth=fixture-token; pondbridge=browser',Origin:'https://pondbridge.example.test'}};
}
test('default Ark model is DeepSeek v4.1 Flash; explicit model choice still wins',()=>{
  assert.equal(config({}).opencodeModel,'volcengine-agent-plan/deepseek-v4.1-flash');
  assert.equal(config({OPENCODE_MODEL:'ark/custom'}).opencodeModel,'ark/custom');
  assert.equal(defaultOpenCodeModel,config({}).opencodeModel);
});
test('public entrance requires existing login on every Pondbridge path, preserves return path and scopes cookies',async t=>{
  const {base,headers,requests}=await fixture(t);
  let r=await request(base+'/pondbridge/',{headers:{Host:headers.Host}});assert.equal(r.status,200);assert.match(await r.text(),/name="next" value="\/pondbridge\/"/);
  r=await request(base+'/pondbridge/',{headers:{Host:headers.Host,'Sec-Fetch-Site':'cross-site','Sec-Fetch-Mode':'navigate'}});assert.equal(r.status,200);assert.match(await r.text(),/访问密码/);
  for(const path of ['/pondbridge/api/state','/pondbridge/app.js','/api/state','/assets/main.js']){
    r=await request(base+path,{headers:{Host:headers.Host}});assert.equal(r.status,401);await r.text();
  }
  assert.equal(requests.length,0);
  r=await request(base+'/__auth',{method:'POST',headers:{Host:headers.Host,Origin:headers.Origin,'Content-Type':'application/x-www-form-urlencoded'},body:'pw=fixture-password&next=%2Fpondbridge%2F',redirect:'manual'});
  assert.equal(r.status,303);assert.equal(r.headers.get('location'),'/pondbridge/');assert.match(r.headers.get('set-cookie'),/rp_auth=fixture-token;.*HttpOnly.*Secure/);
  r=await request(base+'/pondbridge?x=1',{headers,redirect:'manual'});assert.equal(r.status,308);assert.equal(r.headers.get('location'),'/pondbridge/?x=1');
  r=await request(base+'/pondbridge/api/state?x=1',{headers});assert.equal(r.status,200);assert.equal((await r.json()).path,'/api/state?x=1');
  assert.match(r.headers.get('set-cookie'),/Path=\/pondbridge\/; Secure/);
  assert.equal(requests.at(-1).headers.cookie,'pondbridge=browser');
});
test('CSRF and Host are checked before rewriting; public POST body survives; original rpbot credentials survive',async t=>{
  const {base,upstream,headers,requests}=await fixture(t);
  for(const bad of [{...headers,Origin:'https://evil.test'},{...headers,Host:'evil.test'},{...headers,'Sec-Fetch-Site':'cross-site'}]){
    const r=await request(base+'/pondbridge/api/chat',{method:'POST',headers:bad,body:'blocked'});assert.equal(r.status,403);await r.text();
  }
  assert.equal(requests.length,0);
  const body=JSON.stringify({text:'你好🐟'.repeat(2000)});
  const r=await request(base+'/pondbridge/api/chat',{method:'POST',headers:{...headers,'Content-Type':'application/json','x-api-key':'must-not-leak-to-pondbridge'},body});assert.equal((await r.json()).body,body);
  const sent=requests.at(-1);assert.equal(sent.headers.host,new URL(upstream).host);assert.equal(sent.headers.origin,upstream);assert.equal(sent.headers['x-api-key'],undefined);
  await (await request(base+'/api/models',{headers})).text();assert.equal(requests.at(-1).path,'/api/models');assert.equal(requests.at(-1).headers.origin,headers.Origin);assert.match(requests.at(-1).headers.cookie,/rp_auth=fixture-token/);
});
test('proxy forwards the first stream event before completion',async t=>{
  const {base,headers}=await fixture(t);
  const r=await request(base+'/pondbridge/slow',{headers}),reader=r.body.getReader();
  const first=await reader.read();assert.match(new TextDecoder().decode(first.value),/delta/);assert.doesNotMatch(new TextDecoder().decode(first.value),/done/);
  const second=await reader.read();assert.match(new TextDecoder().decode(second.value),/done/);assert.equal((await reader.read()).done,true);
});
test('existing Socket.IO upgrade preserves both first packets and duplex traffic',async t=>{
  const {entrance}=await fixture(t);
  const socket=net.connect(entrance.address().port,'127.0.0.1');t.after(()=>socket.destroy());
  const result=new Promise((resolve,reject)=>{
    let body='';const timer=setTimeout(()=>reject(Error('upgrade timed out')),3000);
    socket.on('error',reject);socket.on('data',chunk=>{body+=chunk.toString();if(body.includes('firstpingpong')){clearTimeout(timer);resolve(body);}else if(body.includes('firstping')&&!body.includes('pong'))socket.write('pong');});
  });
  socket.write('GET /socket.io/?transport=websocket HTTP/1.1\r\nHost: pondbridge.example.test\r\nOrigin: https://pondbridge.example.test\r\nCookie: rp_auth=fixture-token\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\nping');
  assert.match(await result,/101 Switching Protocols/);
});
test('scoped Office MCP bearer reaches only its exact endpoint without exposing website APIs or skipping Origin checks',async t=>{
 const {base,headers,requests}=await fixture(t),auth={Host:headers.Host,Authorization:'Bearer '+'a'.repeat(64),'Content-Type':'application/json'};
 const reply=await request(base+'/pondbridge/mcp/work',{method:'POST',headers:auth,body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})});assert.equal(reply.status,200);await reply.text();
 assert.equal(requests.length,1);assert.equal(requests[0].path,'/mcp/work');assert.equal(requests[0].headers.authorization,auth.Authorization);assert.equal(requests[0].headers.cookie,'');
 for(const path of ['/pondbridge/api/state','/pondbridge/api/settings/collaboration-connections','/api/state','/pondbridge/mcp/work?other=1']){
   const r=await request(base+path,{method:'POST',headers:auth,body:'{}'});assert.equal(r.status,401);await r.text();
 }
 const bad=await request(base+'/pondbridge/mcp/work',{method:'POST',headers:{...auth,Origin:'https://evil.test'},body:'{}'});assert.equal(bad.status,403);await bad.text();assert.equal(requests.length,1);
});
