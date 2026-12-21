// Disposable workbench and loopback provider. Never requires a real key or model.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const dir=await mkdtemp(join(tmpdir(),'curation-'));
let calls=0, ids:string[]=[],ref:string,releaseDuringCall:(()=>Promise<void>)|undefined;
const provider=createServer(async(req,res)=>{
  assert.equal(req.url,'/v1/chat/completions');
  assert.equal(req.headers.authorization,'Bearer fixture-key');
  let text='';
  for await(const chunk of req)text+=chunk;
  const body=JSON.parse(text);
  assert.equal(body.model,'fixture');
  assert.match(body.messages[1].content,/fixture material/);
  assert(!text.includes('other private facts'));
  if(releaseDuringCall)await releaseDuringCall();
  assert(body.messages[1].content.includes(ref));
  const plan={operations:[{kind:'keep',membershipIds:[++calls===1?'00000000-0000-4000-8000-000000000000':ref],reason:'Independent fact'}]};
  res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(plan)}}],usage:{total_tokens:10}}));
});
provider.listen(0,'127.0.0.1');
await once(provider,'listening');
const address=provider.address();
assert(address&&typeof address!=='string');
const env={...process.env,MEMORY_DB_PATH:join(dir,'test.db'),MEMORY_HOST:'127.0.0.1',MEMORY_PORT:'0',
  MEMORY_API_KEY:'',MEMORY_OPERATOR_KEY:'fixture-operator',MEMORY_CONTEXT_SECRET:'',MINDPOND_EMBEDDING_MODE:'text',MINDPOND_SEMANTIC_BUILD:'off',
  MINDPOND_CURATOR_URL:'http://127.0.0.1:'+address.port+'/v1/chat/completions',MINDPOND_CURATOR_MODEL:'fixture',MINDPOND_CURATOR_API_KEY:'fixture-key'};
const server=spawn(process.execPath,['dist/server.js'],{env,stdio:['ignore','pipe','inherit']});
try{
  let base='',log='';
  const timer=setTimeout(()=>server.kill(),20000);
  for await(const chunk of server.stdout){
    log+=chunk;
    const port=log.match(/listening on 127\.0\.0\.1:(\d+)/)?.[1];
    if(port){base='http://127.0.0.1:'+port;break;}
  }
  clearTimeout(timer);
  assert(base);
  const api=async(path:string,body?:unknown,ok=true)=>{
    const res=await fetch(base+'/api/'+path,{method:body?'POST':'GET',headers:{'content-type':'application/json','x-operator-key':env.MEMORY_OPERATOR_KEY},body:JSON.stringify(body)});
    const data=await res.json() as any;
    assert.equal(res.ok,ok,JSON.stringify(data));return data;
  };
  assert.equal((await fetch(base+'/api/curation')).status,403);
  const info=await api('curation');
  assert(!JSON.stringify(info).includes('fixture-key'));
  assert.equal(info.selected,null);
  const save=(content:string,spaceId='demo')=>api('memory/save',{content,memberships:[{spaceId,memoryType:'fact'}]});
  await save('other private facts','different');
  for(const content of ['fixture material about tulips','fixture material about oranges'])ids.push((await save(content)).memberships[0].id);
  const {job,planRefs}=await api('organization/claim',{spaceId:'demo',memoryType:'fact',membershipIds:ids});
  ref=planRefs.find((r:any)=>r.membershipId===ids[0]).ref;
  const args={action:'model',provider:info.model.revision,jobId:job.id};
  await api('curation',args,false);
  const settings=await api('reminders');
  await api('reminders',{action:'configure',revision:settings.revision,options:{...settings.options,model:true}});
  await api('curation',{...args,provider:'b'.repeat(64)},false);
  assert.equal(calls,0);
  const result=await api('curation',args);
  assert.equal(result.calls,2);assert.equal(result.totalTokens,20);assert.equal(result.committed,false);
  assert.deepEqual(result.plan.operations[0].membershipIds,[ids[0]]);
  assert((await api('organization/validate',{jobId:job.id,plan:result.plan})).valid);
  releaseDuringCall=async()=>{await api('organization/release',{jobId:job.id});};
  await api('curation',args,false);
  await api('curation',args,false);
  assert.equal(calls,3);
  console.log('Verified operator opt-in, provider identity, batch isolation, repair, preview and release during generation.');
}finally{
  if(server.exitCode===null&&server.signalCode===null){const exit=once(server,'exit');server.kill();await exit;}
  provider.close();
  await rm(dir,{recursive:true,force:true});
}
