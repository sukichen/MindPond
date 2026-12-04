import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {probeMindPond,Dependencies} from '../src/dependencies.mjs';
import {Office} from '../src/office.mjs';
test('dependency health distinguishes management outage from MCP outage and recovers without business mutations',async t=>{
 let management=true,mcp=true;const methods=[];
 const server=http.createServer((req,res)=>{methods.push(req.method);res.writeHead(req.url==='/ready'?(management?200:503):(mcp?401:503)).end();});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();server.close();});
 const url='http://127.0.0.1:'+server.address().port;
 const office=new Office({runtime:'/unused',adminURL:url,mcpURL:url});
 assert.equal((await probeMindPond(url,url)).online,true);
 management=false;
 await assert.rejects(office.ensureAvailable(),error=>error.code==='MINDPOND_UNAVAILABLE'&&error.message.includes('管理接口'));
 management=true;mcp=false;
 await assert.rejects(office.ensureAvailable(),error=>error.message.includes('角色与记忆接口'));
 const health=new Dependencies(office);assert.equal((await health.check()).online,false);mcp=true;assert.equal((await health.check()).online,true);await health.close();
 assert.ok(methods.every(x=>x==='GET'));
});
