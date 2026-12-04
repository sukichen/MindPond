import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync,symlinkSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {Store} from '../src/store.mjs';
import {Bridge} from '../src/bridge.mjs';
import {Roles,RoleMemory} from '../src/roles.mjs';
import {RoleTools} from '../src/role-tools.mjs';
import {Artifacts} from '../src/artifacts.mjs';
import {QQ} from '../src/qq.mjs';
import {uploadQQFile} from '../src/qq-media.mjs';
import {createServer} from '../src/server.mjs';
import {root} from '../src/config.mjs';
import {SpeechSynthesis,speechRequest} from '../src/speech.mjs';
async function fixture(t){
 const dir=mkdtempSync('/tmp/pondbridge-artifact-'),store=new Store(dir),messages=new Map(),calls=[];let runs=0;
 const engine={model:'test/flash',create:async()=>randomUUID(),models:async()=>['test/flash'],run:async input=>{runs++;await input.tools.call({action:'write',path:'输出/作业.pdf',content:'%PDF-1.4 snapshot'});const result=await input.tools.call({action:'deliver',path:'输出/作业.pdf'});assert.equal(result.sent,false);input.onDelta('**已准备好文件**');return '**已准备好文件**';}};
 const personal={authorized:c=>c.startsWith('web:')||c==='qq:c2c:owner',status:()=> 'ok',prepare:async()=>({status:'ok',ids:[],context:'',ms:0}),close(){}};
 const bridge=new Bridge({store,engines:{opencode:engine},memory:personal}),office={async provision(r,save){r.session=await r.engineAdapter.create();r.mindpondId='mp-'+r.id;save();},async call(r,name,args){calls.push({name,args});if(name==='memory_brief')return{results:[]};if(name==='office_message'){if(args.action==='send'){const id=randomUUID();messages.set(id,args.body);return{messageId:id};}if(args.action==='get')return{message:{body:messages.get(args.messageId)}};return{};}throw Error(name);}};
 const roles=bridge.roles=new Roles({store,bridge,office,personal});bridge.memory=new RoleMemory(personal,roles);bridge.roleTools=new RoleTools({runtime:dir,roles,bridge});bridge.artifacts=new Artifacts({runtime:dir,store,bridge});
 const role=await roles.create('web:owner',{name:'a',engine:'opencode',introduction:'做文件',permissions:{read:true,write:true}},'a');roles.select('qq:c2c:owner',role.id);
 const events=[],handle=(text,id=randomUUID(),c='qq:c2c:owner')=>bridge.handle({conversation:c,text,inputId:id,emit:e=>events.push(e)});
 t.after(async()=>{await bridge.close();store.close();rmSync(dir,{recursive:true,force:true});});
 return{dir,store,bridge,roles,role,events,handle,calls,runs:()=>runs};
}
test('native role delivery persists immutable snapshots, MindPond references and replay, with owner/role boundaries',async t=>{
 const f=await fixture(t);await f.handle('制作文件','same');const end=f.events.at(-1);assert.equal(end.type,'done',JSON.stringify(f.events));assert.equal(end.files.length,1);const file=end.files[0];assert.ok(f.calls.some(c=>c.args.metadata?.artifacts?.[0]?.id===file.id));assert.doesNotMatch(JSON.stringify(file),/\/tmp\//);
 writeFileSync(f.bridge.roleTools.root(f.roles.get(f.role.id))+'/输出/作业.pdf','later changes');assert.match((await f.bridge.artifacts.bytes(file.id)).toString(),/snapshot/);
 await f.handle('制作文件','same');assert.equal(f.runs(),1);assert.equal(f.events.at(-1).files[0].id,file.id);
 f.roles.select('web:owner',f.role.id);assert.equal(f.bridge.artifacts.accessible('web:owner',file.id).id,file.id);assert.throws(()=>f.bridge.artifacts.accessible('qq:c2c:other',file.id),/主人/);
 const other=await f.roles.create('web:owner',{name:'b',engine:'opencode',introduction:'b'},'b');f.roles.select('web:owner',other.id);assert.throws(()=>f.bridge.artifacts.accessible('web:owner',file.id),/所属角色/);
 const r=f.roles.get(f.role.id),lease=f.bridge.roleTools.enter(r,'unsafe',new AbortController().signal);symlinkSync('/etc/passwd',f.bridge.roleTools.root(r)+'/escape');await assert.rejects(()=>lease.call({action:'deliver',path:'escape'}),/链接/);lease.release();
 r.permissions={read:false,write:false,execute:false};f.roles.save(r);await assert.rejects(()=>f.bridge.artifacts.publish(r,'revoked','输出/作业.pdf'),/未授权/);
});
test('sendfile bypasses inference, replays once, supports spaces and authorizes web downloads',async t=>{
 const f=await fixture(t),r=f.roles.get(f.role.id);writeFileSync(f.bridge.roleTools.root(r)+'/中文 空格.pdf','%PDF existing');
 await f.handle('/sendfile 中文 空格.pdf','file-command');const file=f.events.at(-1).files[0];await f.handle('/sendfile 中文 空格.pdf','file-command');assert.equal(f.events.at(-1).files[0].id,file.id);assert.equal(f.runs(),0);
 await f.handle('/outputs');assert.match(f.events.at(-1).text,/中文 空格/);assert.equal(f.events.at(-1).files,undefined);
 await assert.rejects(()=>f.handle('/sendfile ../secret'),/相对路径/);
 const server=createServer({bridge:f.bridge,store:f.store,root});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));const base='http://127.0.0.1:'+server.address().port;
 const state=await fetch(base+'/api/state'),cookie=state.headers.get('set-cookie').split(';')[0],c='web:'+cookie.split('=')[1];f.roles.select(c,r.id);
 const response=await fetch(base+'/api/artifacts/'+file.id+'/download',{headers:{Cookie:cookie}});assert.equal(response.status,200);assert.match(response.headers.get('content-disposition'),/filename\*=UTF-8/);assert.equal(await response.text(),'%PDF existing');
 const history=await(await fetch(base+'/api/state',{headers:{Cookie:cookie}})).json();assert.equal(history.outputs[0].id,file.id);
 f.roles.select(c,null);assert.equal((await fetch(base+'/api/artifacts/'+file.id+'/download',{headers:{Cookie:cookie}})).status,400);
});
test('QQ sends private binary as file_info media then Markdown receipt, deduplicates input, and preserves file names',async t=>{
 const f=await fixture(t),requests=[];const qq=new QQ({bridge:f.bridge,store:f.store,env:{},fetcher:async(url,opts)=>{const body=JSON.parse(opts.body);requests.push({url,body});return Response.json(url.endsWith('/files')?{file_info:'uploaded'}:{id:'qq-'+requests.length});}});qq.token=async()=> 'not-a-real-token';
 const m={id:'inbound',conversation:'qq:c2c:owner',target:'owner',sender:'owner',kind:'c2c',text:'制作文件',attachments:[],at:Date.now()};await qq.receive(m);await qq.receive(m);
 assert.equal(f.runs(),1);assert.equal(requests.length,3);assert.equal(requests[0].body.file_name,'作业.pdf');assert.equal(requests[0].body.srv_send_msg,false);assert.match(Buffer.from(requests[0].body.file_data,'base64').toString(),/snapshot/);
 assert.equal(requests[1].body.msg_type,7);assert.equal(requests[1].body.msg_seq,1);assert.equal(requests[2].body.msg_type,2);assert.equal(requests[2].body.msg_seq,2);assert.match(requests[2].body.markdown.content,/QQ 已接收/);assert.equal(requests[2].body.content,undefined);assert.equal(f.store.delivery(m.id).status,'accepted');
});
test('role TTS publishes playable MP3, and /tts sends the attachment without a model turn',async t=>{
 const f=await fixture(t),generated=[];
 const audio=Buffer.concat([Buffer.from('ID3'),Buffer.alloc(520)]);
 f.bridge.speech={async generate(request){generated.push(request);return audio;}};
 let modelTurns=0;
 f.bridge.engines.opencode.run=async({tools,rolePrompt})=>{
  modelTurns++;assert.match(rolePrompt,/action=tts/);
  await assert.rejects(tools.call({action:'tts',text:'试听',speed:3}),error=>error.response().error.field==='speed');
  const args={action:'tts',text:'请朗读这段。',voice:'zh-CN',speed:0.9,filename:'练习朗读.mp3',deliver:true};
  const generated=await tools.call(args);assert.equal(generated.queued,true);assert.equal(generated.sent,false);
  assert.equal((await tools.call(args)).file.id,generated.file.id);
  return '音频已生成';
 };
 await f.handle('请做成语音');const result=f.events.at(-1);assert.equal(result.type,'done');
 const file=result.files[0];assert.equal(file.name,'练习朗读.mp3');assert.equal(file.mime,'audio/mpeg');
 const requests=[];
 const qq=new QQ({bridge:f.bridge,store:f.store,env:{},fetcher:async(url,opts)=>{const body=JSON.parse(opts.body);requests.push(body);return Response.json(url.endsWith('/files')?{file_info:'speech-file'}:{id:'reply'});}});qq.token=async()=> 'fake';
 const message={id:'speech-inbound',conversation:'qq:c2c:owner',target:'owner',sender:'owner',kind:'c2c',text:'/tts Say this in English.',attachments:[],at:Date.now()};
 await qq.receive(message);await qq.receive(message);
 assert.equal(modelTurns,1);assert.equal(generated.length,2);assert.equal(generated[1].voice,'en-US');
 assert.equal(requests[0].file_name,'豆包朗读.mp3');assert.deepEqual(Buffer.from(requests[0].file_data,'base64'),audio);assert.equal(requests[1].media.file_info,'speech-file');
 const server=createServer({bridge:f.bridge,store:f.store,root});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));const base='http://127.0.0.1:'+server.address().port;
 const cookie=(await fetch(base+'/api/state')).headers.get('set-cookie').split(';')[0],conversation='web:'+cookie.split('=')[1];f.roles.select(conversation,f.role.id);
 const url=base+'/api/artifacts/'+file.id+'/audio';
 const response=await fetch(url,{headers:{Cookie:cookie,Range:'bytes=0-2'}});
 assert.equal(response.status,206);assert.equal(response.headers.get('content-type'),'audio/mpeg');assert.equal(await response.text(),'ID3');
 assert.equal((await fetch(url,{headers:{Cookie:cookie,Range:'bytes=999-'}})).status,416);
 f.roles.select(conversation,null);assert.equal((await fetch(url,{headers:{Cookie:cookie}})).status,400);
});
test('Doubao Voice assembles streamed MP3, uses fixed provider auth, and rejects incomplete or unlicensed synthesis',async()=>{
 const audio=Buffer.from('ID3-fake-mp3'),request=speechRequest({text:'朗读。',speed:0.8});
 const context=AbortSignal.timeout(5000);
 let stream=[JSON.stringify({code:0,data:audio.subarray(0,5).toString('base64')}),JSON.stringify({code:0,data:audio.subarray(5).toString('base64')}),JSON.stringify({code:20000000,data:null})].join('\n');
 let status=200;
 const service=new SpeechSynthesis({apiKey:'voice-test-key',fetcher:async(url,options)=>{
  assert.equal(url,'https://openspeech.bytedance.com/api/v3/plan/tts/unidirectional');assert.equal(options.redirect,'error');
  assert.equal(options.headers['X-Api-Key'],'voice-test-key');assert.equal(options.headers['X-Api-Resource-Id'],'seed-tts-2.0');
  assert.match(options.headers['X-Api-Request-Id'],/^[0-9a-f-]{36}$/);
  assert.deepEqual(JSON.parse(options.body).req_params,{text:'朗读。',speaker:'zh_female_vv_uranus_bigtts',audio_params:{format:'mp3',sample_rate:24000,speech_rate:-20}});
  return new Response(new ReadableStream({start(controller){for(const part of [stream.slice(0,8),stream.slice(8,27),stream.slice(27)])controller.enqueue(Buffer.from(part));controller.close();}}),{status});
 }});
 assert.deepEqual(await service.generate(request,context),audio);
 stream=JSON.stringify({code:0,data:audio.toString('base64')});
 await assert.rejects(service.generate(request,context),{code:'DOUBAO_STREAM_INCOMPLETE'});
 stream=JSON.stringify({code:45000000,message:'upstream internal detail'});
 await assert.rejects(service.generate(request,context),error=>error.code==='DOUBAO_VOICE_DENIED'&&error.response().error.providerCode===45000000&&!error.message.includes('internal'));
 const arkRequestId='0123456789abcdef0123456789abcdef';
 stream=JSON.stringify({code:45000030,message:'acquire failed: Forbidden.AgentPlanDeductNotEnabled. Request id: '+arkRequestId});
 await assert.rejects(service.generate(request,context),error=>error.code==='ARK_PLAN_DEDUCTION_DISABLED'&&error.response().error.providerCode===45000030&&error.requestId===arkRequestId);
 stream=JSON.stringify({code:45000000,message:'InvalidSubscription: plan unavailable'});
 await assert.rejects(service.generate(request,context),{code:'ARK_PLAN_SUBSCRIPTION_INVALID'});
 status=401;
 await assert.rejects(service.generate(request,context),{code:'DOUBAO_AUTH_FAILED'});
});
test('QQ only falls back for explicit Markdown rejection; uncertain file sends are never retried',async t=>{
 const f=await fixture(t);await f.handle('制作文件');const file=f.events.at(-1).files[0],requests=[];
 const qq=new QQ({bridge:f.bridge,store:f.store,env:{},fetcher:async(url,opts)=>{const b=JSON.parse(opts.body);requests.push(b);if(url.endsWith('/files'))return Response.json({file_info:'info'});if(b.msg_type===7)throw Error('response lost');if(b.msg_type===2)return Response.json({code:40034127},{status:400});return Response.json({id:'plain'});}});qq.token=async()=> 'test';const m={id:'uncertain',conversation:'qq:c2c:owner',target:'owner',kind:'c2c',text:'制作文件',at:Date.now()};
 await qq.send(m,'**重点**',[file]);assert.equal(f.bridge.artifacts.delivery(m.id,file.id).status,'unknown');assert.equal(requests.at(-1).msg_type,0);assert.match(requests.at(-1).content,/发送结果未确认/);assert.equal(requests.at(-1).msg_seq,requests.at(-2).msg_seq);await qq.send(m,'状态',[file]);assert.equal(requests.filter(b=>b.msg_type===7).length,1);
 const lost=new QQ({bridge:f.bridge,store:f.store,env:{},fetcher:async()=>{throw Error('timeout');}});lost.token=async()=> 'test';await lost.send({...m,id:'text-lost'},'text');assert.equal(f.store.delivery('text-lost').status,'unknown');
});
test('large local files use private multipart upload, checksums and merge, without a public download URL',async()=>{
 const data=Buffer.alloc(6*1024*1024,42),requests=[];const fetcher=async(url,opts)=>{requests.push({url,opts});if(opts.method==='PUT')return new Response('',{status:200});if(url.endsWith('/upload_prepare'))return Response.json({upload_id:'upload',block_size:String(4*1024*1024),parts:[{index:0,presigned_url:'https://cos.qq.com/part0'},{index:1,presigned_url:'https://cos.qq.com/part1'}]});if(url.endsWith('/files'))return Response.json({file_info:'complete'});return Response.json({});};
 assert.equal(await uploadQQFile({base:'https://api.sgroup.qq.com/v2/users/owner',token:'test',file:{name:'large.pdf',mime:'application/pdf'},data,fetcher}),'complete');assert.equal(requests.filter(x=>x.opts.method==='PUT').length,2);const first=JSON.parse(requests[0].opts.body);assert.match(first.md5,/^[a-f0-9]{32}$/);assert.match(first.sha1,/^[a-f0-9]{40}$/);assert.equal(JSON.parse(requests.at(-1).opts.body).srv_send_msg,false);
});
