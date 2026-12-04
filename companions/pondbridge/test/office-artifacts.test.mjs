import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,createHmac,randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync,writeFileSync,readFileSync} from 'node:fs';
import {OfficeArtifacts} from '../src/office-artifacts.mjs';
import {Artifacts} from '../src/artifacts.mjs';
import {Store} from '../src/store.mjs';
import {RoleTools} from '../src/role-tools.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
function fixture(engine='opencode'){
 const data=Buffer.from('immutable file\n'),id=randomUUID(),role={engine,session:engine==='codex'?randomUUID():'ses_actual_host_id'},calls=[],requests=[];
 let state='pending',allowed=true,corrupt=false,route='/artifacts/'+id+'/content';
 const meta=()=>({artifact:{artifactId:id,filename:'报告.pdf',mime:'application/pdf',size:data.length,sha256:hash(data),state,expiresAt:Date.now()+86400000},transfer:{path:route}});
 const office={mcpURL:'https://example.test/prefix',connector:async()=> 'private-host-token',call:async(r,name,args)=>{calls.push({r,name,args});if(!allowed)throw Error('scope_denied');return meta();}};
 const transport=new OfficeArtifacts(office,{fetcher:async(url,opts)=>{requests.push({url:String(url),opts});if(!allowed)return Response.json({code:'scope_denied'},{status:403});if(opts.method==='PUT'){assert.deepEqual(opts.body,data);state='ready';return Response.json(meta());}return new Response(corrupt?'wrong bytes':data);}});
 return{data,id,role,calls,requests,transport,meta,deny(){allowed=false;},corrupt(){corrupt=true;},badRoute(){route='https://other.test/leak';}};
}
test('binary transfer binds signed OpenCode session, method and artifact, preserves prefix, and never exposes credentials in metadata',async()=>{
 const f=fixture();const ready=await f.transport.upload(f.role,{name:'报告.pdf',mime:'application/pdf',size:f.data.length,sha256:hash(f.data),data:f.data,key:'stable',recipients:['recipient']});assert.equal(ready.state,'ready');
 const upload=f.requests[0];assert.equal(upload.url,'https://example.test/prefix/artifacts/'+f.id+'/content');const proof=upload.opts.headers['X-MindPond-Host-Context'].split('.'),p=JSON.parse(Buffer.from(proof[0],'base64url'));assert.equal(p.sessionId,f.role.session);assert.equal(p.tool,'office_artifact_transfer');assert.equal(proof[1],createHmac('sha256','private-host-token').update(proof[0]).digest('base64url'));
 assert.equal(p.digest,hash(JSON.stringify({artifactId:f.id,method:'PUT'})));assert.equal(f.calls[0].args.scope,'recipients');assert.equal(f.calls[0].args.data,undefined);assert.doesNotMatch(JSON.stringify(ready),/private-host-token/);
 assert.deepEqual((await f.transport.read(f.role,f.id)).data,f.data);const get=JSON.parse(Buffer.from(f.requests[1].opts.headers['X-MindPond-Host-Context'].split('.')[0],'base64url'));assert.notEqual(get.digest,p.digest);
 await f.transport.upload(f.role,{name:'报告.pdf',mime:'application/pdf',size:f.data.length,sha256:hash(f.data),data:f.data,key:'stable'});assert.equal(f.requests.filter(r=>r.opts.method==='PUT').length,1,'ready idempotent prepare does not upload again');
});
test('Codex uses host-supplied native metadata; invalid routes, mismatched content and revoked access fail closed',async()=>{
 const f=fixture('codex');await f.transport.upload(f.role,{name:'报告.pdf',mime:'application/pdf',size:f.data.length,sha256:hash(f.data),data:f.data,key:'x'});assert.deepEqual(JSON.parse(f.requests[0].opts.headers['X-MindPond-Meta']),{threadId:f.role.session});
 f.corrupt();await assert.rejects(()=>f.transport.read(f.role,f.id),/校验失败/);f.deny();await assert.rejects(()=>f.transport.read(f.role,f.id),/scope_denied/);
 const bad=fixture();bad.badRoute();await assert.rejects(()=>bad.transport.upload(bad.role,{name:'报告.pdf',mime:'application/pdf',size:bad.data.length,sha256:hash(bad.data),data:bad.data,key:'x'}),/路径无效/);assert.equal(bad.requests.length,0);
 await assert.rejects(()=>bad.transport.read(bad.role,'../../secret'),/编号无效/);
});
test('failed remote publication stays hidden, retries same snapshot/key, and local bytes never bypass remote revocation',async t=>{
 const runtime=mkdtempSync('/tmp/pond-artifact-adapter-'),store=new Store(runtime),role={id:'worker',session:'ses_worker',status:'active',permissions:{read:true,write:true,execute:false}},roles={store,get:()=>role},bridge={roles};let fail=true,denied=false;const keys=[];
 const transport={async upload(r,f){keys.push(f.key);if(fail)throw Error('network interrupted');return{artifactId:randomUUID(),expiresAt:Date.now()+86400000,state:'ready'};},async read(){if(denied)throw Error('artifact_unavailable');return{artifact:{},data:Buffer.from('content')};}};
 bridge.roleTools=new RoleTools({runtime,roles,bridge});bridge.artifacts=new Artifacts({runtime,store,bridge,transport});t.after(()=>{bridge.roleTools.close();store.close();rmSync(runtime,{recursive:true,force:true});});
 const folder=bridge.roleTools.root(role);writeFileSync(folder+'/report.txt','content');await assert.rejects(()=>bridge.artifacts.publish(role,'run','report.txt'),/interrupted/);assert.equal(bridge.artifacts.forRun('run').length,0);assert.equal(bridge.artifacts.recent(role.id).length,0);
 fail=false;const result=await bridge.artifacts.publish(role,'run','report.txt');assert.equal(keys[0],keys[1]);assert.equal(store.db.prepare('SELECT count(*) n FROM artifacts').get().n,1);assert.equal(result.file.storage,'mindpond');assert.deepEqual(await bridge.artifacts.bytes(result.file.id),Buffer.from('content'));
 const snapshot=readFileSync(bridge.artifacts.root+'/'+result.file.id);assert.equal(snapshot.toString(),'content');denied=true;await assert.rejects(()=>bridge.artifacts.bytes(result.file.id),/artifact_unavailable/);
 const lease=bridge.roleTools.enter(role,'import',new AbortController().signal);await assert.rejects(()=>lease.call({action:'import_artifact',artifactId:result.file.artifactId,path:'copy.txt'}),/artifact_unavailable/);denied=false;transport.read=async()=>({artifact:{artifactId:result.file.artifactId,sha256:hash('content')},data:Buffer.from('content')});await lease.call({action:'import_artifact',artifactId:result.file.artifactId,path:'copy.txt'});assert.equal(readFileSync(folder+'/copy.txt','utf8'),'content');lease.release();
});
