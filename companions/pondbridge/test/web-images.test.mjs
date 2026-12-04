import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {randomUUID,createHash} from 'node:crypto';
import {Store} from '../src/store.mjs';
import {Bridge} from '../src/bridge.mjs';
import {Attachments} from '../src/attachments.mjs';
import {Roles,RoleMemory} from '../src/roles.mjs';
import {createServer} from '../src/server.mjs';
import {root} from '../src/config.mjs';
async function fixture(t,{extract}={}){
 const dir=mkdtempSync('/tmp/pondbridge-web-image-'),store=new Store(dir),runs=[],messages=new Map(),calls=[];
 execFileSync('/usr/bin/python3',['-c',"from PIL import Image;import sys;Image.new('RGB',(64,48),'steelblue').save(sys.argv[1])",dir+'/photo.png']);const bytes=readFileSync(dir+'/photo.png');
 const engine={model:'test/vision',create:async()=>randomUUID(),models:async()=>['test/vision'],supportsImages:async()=>true,run:async input=>{runs.push(input);if(input.images.length)assert.ok(readFileSync(input.images[0].path).length);input.onDelta('已看到图片');return '已看到图片';}};
 const personal={authorized:c=>c.startsWith('web:'),status:()=> 'owner',prepare:async()=>({status:'ok',ids:[],context:'',ms:0}),close(){}};
 const bridge=new Bridge({store,engines:{opencode:engine,codex:{...engine}},memory:personal});
 const office={async provision(r,save){r.session||=await r.engineAdapter.create();r.mindpondId='mp-'+r.id;save();},async call(r,name,args){calls.push({r:r.id,name,args});if(name==='memory_brief')return{results:[]};if(name==='office_message'){if(args.action==='send'){const id=randomUUID();messages.set(id,args.body);return{messageId:id};}if(args.action==='get')return{message:{body:messages.get(args.messageId)}};return{};}throw Error(name);}};
 const roles=bridge.roles=new Roles({store,bridge,office,personal});bridge.memory=new RoleMemory(personal,roles);bridge.attachments=new Attachments({runtime:dir,store,bridge,...(extract?{extract}:{})});
 const server=createServer({bridge,store,root});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+server.address().port,response=await fetch(base+'/api/state'),cookie=response.headers.get('set-cookie').split(';')[0],conversation='web:'+cookie.split('=')[1];
 t.after(async()=>{await bridge.close();await new Promise(resolve=>server.close(resolve));store.close();rmSync(dir,{recursive:true,force:true});});
 const get=url=>fetch(base+url,{headers:{Cookie:cookie}}),post=(url,body,headers={})=>fetch(base+url,{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
 const state=async()=>get('/api/state').then(r=>r.json());const payload=async(text='')=>{const s=await state();return{text,inputId:randomUUID(),images:[{name:'照片.png',data:bytes.toString('base64')}],target:JSON.stringify([s.role?.id||'',s.engine,s.binding?.session||'',s.model])};};
 const send=async body=>{const response=await post('/api/chat',body);return{response,events:(await response.text()).trim().split('\n').filter(Boolean).map(s=>JSON.parse(s))};};
 return{dir,store,bridge,roles,runs,calls,bytes,conversation,state,payload,send,get,post};
}
test('browser image-only message saves exact bytes, reaches vision, replays once, restores thumbnails and downloads originals',async t=>{
 const f=await fixture(t),body=await f.payload(),{events}=await f.send(body);assert.equal(events.at(-1).type,'done',JSON.stringify(events));const receipt=events.find(e=>e.type==='attachments'),file=receipt.files[0];assert.equal(file.status,'ready');assert.doesNotMatch(JSON.stringify(receipt),/\/tmp\//);assert.equal(f.runs.length,1);assert.match(f.runs[0].text,/实际收到的图片/);assert.equal(f.runs[0].images.length,1);
 const saved=f.bridge.attachments.get(file.id);assert.deepEqual(readFileSync(saved.path),f.bytes);assert.equal(file.sha256,createHash('sha256').update(f.bytes).digest('hex'));
 const preview=await f.get('/api/attachments/'+file.id+'/preview');assert.equal(preview.status,200);assert.equal(preview.headers.get('content-type'),'image/jpeg');const previewBytes=Buffer.from(await preview.arrayBuffer());assert.equal(previewBytes.subarray(0,2).toString('hex'),'ffd8');
 assert.deepEqual(Buffer.from(await(await f.get('/api/attachments/'+file.id+'/download')).arrayBuffer()),f.bytes);
 const history=(await f.state()).history;assert.equal(history[0].attachments[0].id,file.id);assert.doesNotMatch(JSON.stringify(history),/\/tmp\//);
 const replay=await f.send(body);assert.equal(f.runs.length,1);assert.ok(replay.events.some(e=>e.replay));
});
test('browser images retain selected role scope, MindPond provenance and history; switching role denies old previews',async t=>{
 const f=await fixture(t),a=await f.roles.create(f.conversation,{name:'photos-a',engine:'opencode',introduction:'看图'},'a'),b=await f.roles.create(f.conversation,{name:'photos-b',engine:'opencode',introduction:'看图'},'b');await f.post('/api/roles/select',{id:a.id});
 const {events}=await f.send(await f.payload('解释这张图'));assert.equal(events.at(-1).type,'done',JSON.stringify(events));const file=events.find(e=>e.type==='attachments').files[0];assert.equal(f.runs[0].session,f.roles.get(a.id).session);assert.ok(f.calls.some(c=>c.args.metadata?.attachments?.[0]?.sha256===file.sha256));assert.equal((await f.state()).history[0].attachments[0].id,file.id);
 await f.post('/api/roles/select',{id:b.id});assert.equal((await f.get('/api/attachments/'+file.id+'/preview')).status,400);assert.equal((await f.state()).history.length,0);await f.post('/api/roles/select',{id:a.id});assert.equal((await f.get('/api/attachments/'+file.id+'/preview')).status,200);
});
test('browser upload rejects hostile origins, disguised non-images, malformed base64, counts and size before disk writes',async t=>{
 const f=await fixture(t),body=await f.payload('text');const denied=await f.post('/api/chat',body,{Origin:'https://evil.test'});assert.equal(denied.status,403);
 for(const images of [[{name:'evil.png',data:Buffer.from('<svg onload="alert(1)"></svg>').toString('base64')}],[{name:'bad.png',data:'%%=='}],Array.from({length:5},()=>body.images[0])]){const result=await f.send({...body,inputId:randomUUID(),images});assert.ok(result.events.some(e=>e.type==='error'||e.error),JSON.stringify(result));}
 await assert.rejects(()=>f.bridge.attachments.collectWeb({conversation:f.conversation,id:'huge',target:body.target,images:[{data:'A'.repeat(Math.ceil(10*1024*1024/3)*4+4)}]}),/10 MB/);
 await assert.rejects(()=>f.bridge.attachments.collectWeb({conversation:'qq:c2c:other',id:'denied',images:[]}),/主人/);assert.equal(f.store.db.prepare('SELECT count(*) n FROM attachments').get().n,0);assert.equal(f.runs.length,0);
});
test('role or engine changes during image extraction preserve the original scope and never start inference',async t=>{
 let release,started;const gate=new Promise(resolve=>release=resolve),ready=new Promise(resolve=>started=resolve);
 const f=await fixture(t,{extract:async file=>{started();await gate;return{kind:'image',images:[{path:file.path,mime:'image/png'}],note:'fixture'};}}),body=await f.payload('看图');const pending=f.send(body);await ready;f.store.select(f.conversation,'codex');release();const {events}=await pending;assert.equal(f.runs.length,0);assert.ok(events.some(e=>e.type==='error'&&e.text.includes('发生变化')));assert.equal(f.bridge.attachments.list(f.conversation).total,1);
});
test('a corrupt image never claims vision succeeded; valid images in the same request include explicit omitted evidence',async t=>{
 const f=await fixture(t),body=await f.payload('比较图片'),bad={name:'broken.png',data:Buffer.from([137,80,78,71,13,10,26,10,0]).toString('base64')};
 const {events}=await f.send({...body,images:[...body.images,bad]});assert.equal(events.at(-1).type,'done',JSON.stringify(events));assert.equal(f.runs[0].images.length,1);const records=JSON.parse(f.runs[0].attachmentContext).records;assert.equal(records[1].read,false);assert.equal(records[1].status,'stored');
 const failed=await f.send({...await f.payload(),images:[bad]});assert.ok(failed.events.some(e=>e.type==='error'&&e.text.includes('没有可读取')));assert.equal(f.runs.length,1);
});
test('stop during browser image parsing preserves bytes without starting vision',async t=>{
 let release,started;const gate=new Promise(resolve=>release=resolve),ready=new Promise(resolve=>started=resolve);
 const f=await fixture(t,{extract:async file=>{started();await gate;return{kind:'image',images:[{path:file.path,mime:'image/png'}],note:'fixture'};}}),pending=f.send(await f.payload());await ready;
 const stopped=await f.send({text:'/stop',inputId:'stop-web-image'});assert.ok(stopped.events.some(e=>e.text?.includes('停止附件')));release();const {events}=await pending;assert.ok(events.some(e=>e.type==='error'&&e.text.includes('已停止图片处理')));assert.equal(f.runs.length,0);const file=f.bridge.attachments.list(f.conversation).files[0];assert.equal(file.status,'ready');assert.deepEqual(readFileSync(f.bridge.attachments.get(file.id).path),f.bytes);
});

test('web text and Office files retain exact original bytes, reach the model, restore download cards and replay without another run',async t=>{
 const f=await fixture(t),body=await f.payload('总结这两份附件');delete body.images;
 const text=Buffer.from('# 测试资料\n这份文件用于验证网页附件传输。');
 const docx=f.dir+'/sample.docx';execFileSync('/usr/bin/python3',['-c',"import sys,zipfile;z=zipfile.ZipFile(sys.argv[1],'w');z.writestr('word/document.xml','<document><body><p><t>Office 文件测试内容</t></p></body></document>');z.close()",docx]);const document=readFileSync(docx);
 body.files=[{name:'资料.md',data:text.toString('base64')},{name:'文档.docx',data:document.toString('base64')}];
 const {events}=await f.send(body);assert.equal(events.at(-1).type,'done',JSON.stringify(events));assert.equal(f.runs.length,1);assert.match(f.runs[0].attachmentContext,/Office 文件测试内容/);assert.match(f.runs[0].attachmentContext,/网页附件传输/);assert.equal(f.runs[0].images.length,0);
 assert.equal(events.filter(e=>e.type==='upload').length,3);const files=events.find(e=>e.type==='attachments').files;assert.deepEqual(files.map(x=>x.kind),['text','docx']);
 for(const [i,bytes] of [text,document].entries()){assert.equal(files[i].sha256,createHash('sha256').update(bytes).digest('hex'));assert.deepEqual(Buffer.from(await(await f.get('/api/attachments/'+files[i].id+'/download')).arrayBuffer()),bytes);}
 assert.equal((await f.state()).history[0].attachments.length,2);await f.send(body);assert.equal(f.runs.length,1);
 const mismatch=await f.send({...body,files:[{name:'changed.md',data:Buffer.from('different').toString('base64')}]});assert.ok(mismatch.events.some(e=>e.type==='error'));assert.equal(f.runs.length,1);
});
test('mixed document and photo upload uses the same selected role and denies another role access to either original',async t=>{
 const f=await fixture(t),a=await f.roles.create(f.conversation,{name:'files-a',engine:'opencode',introduction:'读取附件'},'files-a'),b=await f.roles.create(f.conversation,{name:'files-b',engine:'opencode',introduction:'读取附件'},'files-b');f.roles.select(f.conversation,a.id);
 const body=await f.payload('查看附件');body.files=[...body.images,{name:'说明.txt',data:Buffer.from('混合附件测试').toString('base64')}];delete body.images;
 const {events}=await f.send(body);assert.equal(events.at(-1).type,'done',JSON.stringify(events));assert.equal(f.runs[0].images.length,1);assert.match(f.runs[0].attachmentContext,/混合附件测试/);const files=events.find(e=>e.type==='attachments').files;
 f.roles.select(f.conversation,b.id);for(const file of files)assert.equal((await f.get('/api/attachments/'+file.id+'/download')).status,400);assert.equal((await f.state()).history.length,0);
});
test('web files reject oversized or duplicate fields before disk writes and keep unsupported originals without inference',async t=>{
 const f=await fixture(t),body=await f.payload('');
 const duplicate=await f.post('/api/chat',{...body,files:body.images});assert.equal(duplicate.status,400);
 const oversized='A'.repeat(Math.ceil(25*1024*1024/3)*4+4);
 await assert.rejects(f.bridge.attachments.collectWeb({conversation:f.conversation,id:'huge-file',target:body.target,files:[{name:'large.bin',data:oversized}]}),/25 MB/);assert.equal(f.store.db.prepare('SELECT count(*) n FROM attachments').get().n,0);
 delete body.images;body.files=[{name:'原件.bin',data:Buffer.from([0,1,2,3,4]).toString('base64')}];const {events}=await f.send(body);const file=events.find(e=>e.type==='attachments').files[0];assert.equal(file.status,'stored');assert.equal(f.runs.length,0);assert.deepEqual(Buffer.from(await(await f.get('/api/attachments/'+file.id+'/download')).arrayBuffer()),Buffer.from([0,1,2,3,4]));
});
test('web PDF upload reads real extracted text and page previews while preserving the original PDF',async t=>{
 const f=await fixture(t),pdf=f.dir+'/sample.pdf';execFileSync('/usr/bin/python3',['-c',"from reportlab.pdfgen.canvas import Canvas;import sys;c=Canvas(sys.argv[1]);c.drawString(60,720,'Pondbridge PDF fixture 4718');c.save()",pdf]);
 const bytes=readFileSync(pdf),body=await f.payload('总结这份 PDF');delete body.images;body.files=[{name:'PDF样例.pdf',data:bytes.toString('base64')}];
 const {events}=await f.send(body);assert.equal(events.at(-1).type,'done',JSON.stringify(events));assert.match(f.runs[0].attachmentContext,/Pondbridge PDF fixture 4718/);assert.equal(f.runs[0].images.length,1);
 const file=events.find(e=>e.type==='attachments').files[0];assert.equal(file.kind,'pdf');assert.equal(file.status,'ready');assert.deepEqual(Buffer.from(await(await f.get('/api/attachments/'+file.id+'/download')).arrayBuffer()),bytes);
});
