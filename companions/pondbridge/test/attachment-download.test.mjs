import test from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import {downloadQQ} from '../src/attachment-download.mjs';
test('QQ downloader follows only validated redirects, streams with byte limits, and sends no bot credentials',async t=>{
 const original=https.get,calls=[];let responses=[];https.get=(url,options,handler)=>{calls.push({url,options});const req=new EventEmitter();queueMicrotask(()=>{const next=responses.shift(),res=Readable.from(next.chunks||[]);res.statusCode=next.status||200;res.headers=next.headers||{};handler(res);});return req;};t.after(()=>https.get=original);
 let bytes=[];responses=[{status:302,headers:{location:'https://gchat.qpic.cn/final'}},{chunks:[Buffer.from('ab'),Buffer.from('cd')],headers:{'content-type':'text/plain'}}];const result=await downloadQQ('//multimedia.nt.qq.com.cn/first',{maxBytes:10,signal:AbortSignal.timeout(1000),onChunk:async c=>bytes.push(c)});assert.equal(Buffer.concat(bytes).toString(),'abcd');assert.equal(result.size,4);assert.equal(typeof calls[0].options.lookup,'function');assert.equal(calls[0].options.headers.Authorization,undefined);
 calls.length=0;responses=[{status:302,headers:{location:'http://127.0.0.1:7903/secret'}}];await assert.rejects(()=>downloadQQ('https://qq.com/redirect',{maxBytes:10,onChunk:async()=>{}}),/QQ HTTPS/);assert.equal(calls.length,1);
 responses=[{chunks:[Buffer.from('123456')]}];let received=0;await assert.rejects(()=>downloadQQ('https://qq.com/large',{maxBytes:5,onChunk:async c=>received+=c.length}),/大小上限/);assert.equal(received,0);
 responses=[{headers:{'content-length':'100'}}];await assert.rejects(()=>downloadQQ('https://qq.com/header-large',{maxBytes:5,onChunk:async()=>assert.fail('must not write')}),/大小上限/);
 responses=[{status:403}];await assert.rejects(()=>downloadQQ('https://qq.com/expired',{maxBytes:5,onChunk:async()=>{}}),/链接可能已过期/);
});
